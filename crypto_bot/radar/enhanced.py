# crypto_bot/radar/enhanced.py
import asyncio
import aiohttp
import time
from typing import List, Dict

try:
    from app_state import APP_STATE
except ImportError:
    from ..app_state import APP_STATE

async def fetch_24h_tickers() -> List[Dict]:
    async with aiohttp.ClientSession() as session:
        async with session.get("https://fapi.binance.com/fapi/v1/ticker/24hr") as resp:
            data = await resp.json()
            return [item for item in data if item["symbol"].endswith("USDT")]

def compute_radar_score(item: Dict) -> float:
    volume = float(item["quoteVolume"])
    change = float(item["priceChangePercent"])
    high = float(item["highPrice"])
    low = float(item["lowPrice"])
    volatility = ((high - low) / low) * 100 if low > 0 else 0
    volume_score = min(3.0, volume / 100_000_000)  # 100M hacim = 3 puan
    change_score = min(2.0, abs(change) / 5) * (1 if change > 0 else -1)
    volatility_score = 2.0 if 4 <= volatility <= 10 else -1.0
    return volume_score + change_score + volatility_score

async def refresh_radar():
    tickers = await fetch_24h_tickers()
    scored = []
    for t in tickers:
        score = compute_radar_score(t)
        scored.append({
            "symbol": t["symbol"],
            "price": float(t["lastPrice"]),
            "change24h_pct": float(t["priceChangePercent"]),
            "volume_24h_usdt": float(t["quoteVolume"]),
            "volatility_pct": ((float(t["highPrice"]) - float(t["lowPrice"])) / float(t["lowPrice"])) * 100,
            "score": score,
            "decision": "trade" if score > 2.0 else "wait"
        })
    scored.sort(key=lambda x: x["score"], reverse=True)
    APP_STATE.radar_symbols = scored[:12]
    APP_STATE.radar_last_refresh_at = time.time()
