# crypto_bot/api/routes_v850.py
import os
import re
import time
import asyncio
import pandas as pd
import requests
from fastapi import APIRouter, Depends, HTTPException, Request, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

_bearer_scheme = HTTPBearer(auto_error=False)
_API_AUTH_TOKEN = os.getenv("API_AUTH_TOKEN", "")
_VALID_SYMBOL_RE = re.compile(r"^[A-Z0-9]{2,20}$")

def _require_auth(credentials: HTTPAuthorizationCredentials = Security(_bearer_scheme)):
    if not _API_AUTH_TOKEN:
        return  # auth disabled
    if not credentials or credentials.credentials != _API_AUTH_TOKEN:
        raise HTTPException(status_code=401, detail="unauthorized")

def _sanitize_symbol(raw: str, fallback: str = "BTCUSDT") -> str:
    s = (raw or fallback).upper().strip()
    return s if _VALID_SYMBOL_RE.match(s) else fallback

try:
    from app_state import APP_STATE
except ImportError:
    from ..app_state import APP_STATE

from crypto_bot.backtest.engine import backtest_ohlc
from crypto_bot.execution.live import live_executor, BINANCE_API_KEY, ENABLE_TESTNET
from crypto_bot.radar.optimized_radar import refresh_optimized_radar
from crypto_bot.config import BUY_THRESHOLD, SELL_THRESHOLD

router = APIRouter(prefix="/api/v850", tags=["v850_ultimate"])

def fetch_klines(symbol: str, limit: int = 500) -> pd.DataFrame:
    # Prefer Binance USD-M Futures data so every UI-selected futures symbol also works in the WebSocket stream.
    last_error = None
    REST_BASE_FUTURES = os.getenv("REST_BASE_FUTURES", "https://fapi.binance.com")
    REST_BASE_SPOT = "https://api.binance.com"
    clamped_limit = min(limit, 1000)
    for base, path in [(REST_BASE_FUTURES, "/fapi/v1/klines"), (REST_BASE_SPOT, "/api/v3/klines")]:
        try:
            r = requests.get(f"{base}{path}", params={"symbol": symbol.upper().strip(), "interval": "1m", "limit": clamped_limit}, timeout=15)
            r.raise_for_status()
            return pd.DataFrame([{
                "time": pd.to_datetime(x[0], unit="ms"), "open": float(x[1]), "high": float(x[2]), "low": float(x[3]),
                "close": float(x[4]), "volume": float(x[5]), "taker_buy_base": float(x[9]), "taker_buy_quote": float(x[10])
            } for x in r.json()])
        except Exception as e:
            last_error = e
    raise RuntimeError(f"kline_fetch_failed:{symbol}:{last_error}")

@router.get("/reverse/status")
async def reverse_status(symbol: str):
    pos = APP_STATE.open_positions.get(symbol.upper())
    if not pos:
        return {"has_position": False}
    return {
        "has_position": True,
        "side": pos.get("side"),
        "entry": pos.get("entry_price"),
        "score": pos.get("entry_score")
    }

@router.post("/reverse/force", dependencies=[Depends(_require_auth)])
async def force_reverse(symbol: str, request: Request):
    symbol = _sanitize_symbol(symbol)
    data = await request.json()
    new_side = data.get("side")
    if new_side not in ("long", "short"):
        return {"error": "invalid side"}
    # pozisyonu kapat
    pos = APP_STATE.open_positions.get(symbol.upper())
    if pos:
        await live_executor.close_position(symbol.upper(), pos["side"])
        # state temizle
        APP_STATE.open_positions.pop(symbol.upper(), None)
    # yeni pozisyon aç
    price = APP_STATE.price or 1000.0
    qty = 1000 / price  # sabit
    await live_executor.place_order(symbol.upper(), new_side, qty)
    APP_STATE.open_positions[symbol.upper()] = {
        "side": new_side,
        "entry_price": price,
        "qty": qty,
        "entry_time": time.time()
    }
    return {"status": "reversed", "new_side": new_side}

@router.post("/backtest/run", dependencies=[Depends(_require_auth)])
async def run_backtest(symbol: str, days: int = 30):
    symbol = _sanitize_symbol(symbol)
    try:
        df = fetch_klines(symbol, limit=days*1440)  # 1m
        from crypto_bot.signals.consensus import consensus_score
        def strategy(df, idx):
            # son 200 bar ile skor hesapla
            sub = df.iloc[:idx+1]
            score = consensus_score(sub)
            side = "long" if score >= BUY_THRESHOLD else ("short" if score <= SELL_THRESHOLD else "none")
            return {"side": side, "score": score}
        result = backtest_ohlc(df, strategy)
        return result
    except Exception as e:
        return {"error": str(e)}

@router.get("/live/status")
async def live_status():
    if not BINANCE_API_KEY:
        return {"live_ready": False, "reason": "API keys missing"}
    return {
        "live_ready": True,
        "testnet": ENABLE_TESTNET,
        "paper_only_lock": APP_STATE.paper_only_lock,
        "open_positions": len(APP_STATE.open_positions)
    }

@router.post("/radar/refresh", dependencies=[Depends(_require_auth)])
async def radar_refresh():
    await refresh_optimized_radar()
    return {"radar_symbols": APP_STATE.radar_symbols, "updated_at": APP_STATE.radar_last_refresh_at}
