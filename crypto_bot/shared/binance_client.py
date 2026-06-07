"""Unified Binance REST API helpers.

Previously duplicated across:
  - crypto_bot/api/routes_v850.py (fetch_klines)
  - crypto_bot/signals/mtf.py (inline fetch_fallback)
  - crypto_bot/radar/enhanced.py (fetch_24h_tickers)
  - crypto_bot/radar/optimized_radar.py (inline aiohttp fetch)
"""
import os
from typing import List, Dict, Any

import requests
import pandas as pd
import aiohttp

REST_BASE_FUTURES = os.getenv("REST_BASE_FUTURES", "https://fapi.binance.com")
REST_BASE_SPOT = "https://api.binance.com"


def fetch_klines(symbol: str, interval: str = "1m", limit: int = 500) -> pd.DataFrame:
    """Fetch OHLCV klines from Binance (futures first, spot fallback).

    Returns a DataFrame with columns: time, open, high, low, close, volume,
    taker_buy_base, taker_buy_quote.
    """
    clamped_limit = min(limit, 1000)
    last_error = None

    for base, path in [(REST_BASE_FUTURES, "/fapi/v1/klines"), (REST_BASE_SPOT, "/api/v3/klines")]:
        try:
            r = requests.get(
                f"{base}{path}",
                params={"symbol": symbol.upper().strip(), "interval": interval, "limit": clamped_limit},
                timeout=15,
            )
            r.raise_for_status()
            return pd.DataFrame([
                {
                    "time": pd.to_datetime(x[0], unit="ms"),
                    "open": float(x[1]),
                    "high": float(x[2]),
                    "low": float(x[3]),
                    "close": float(x[4]),
                    "volume": float(x[5]),
                    "taker_buy_base": float(x[9]),
                    "taker_buy_quote": float(x[10]),
                }
                for x in r.json()
            ])
        except Exception as e:
            last_error = e

    raise RuntimeError(f"kline_fetch_failed:{symbol}:{last_error}")


async def fetch_24h_tickers_async() -> List[Dict[str, Any]]:
    """Fetch 24h ticker data for all USDT futures pairs (async)."""
    async with aiohttp.ClientSession() as session:
        async with session.get(f"{REST_BASE_FUTURES}/fapi/v1/ticker/24hr") as resp:
            data = await resp.json()
            if not isinstance(data, list):
                return []
            return [item for item in data if item.get("symbol", "").endswith("USDT")]
