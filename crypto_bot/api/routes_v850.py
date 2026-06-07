# crypto_bot/api/routes_v850.py
import time
import asyncio
import pandas as pd
from fastapi import APIRouter, Request

try:
    from app_state import APP_STATE
except ImportError:
    from ..app_state import APP_STATE

from crypto_bot.backtest.engine import backtest_ohlc
from crypto_bot.execution.live import live_executor, BINANCE_API_KEY, ENABLE_TESTNET
from crypto_bot.radar.optimized_radar import refresh_optimized_radar
from crypto_bot.config import BUY_THRESHOLD, SELL_THRESHOLD
from crypto_bot.shared.binance_client import fetch_klines

router = APIRouter(prefix="/api/v850", tags=["v850_ultimate"])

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

@router.post("/reverse/force")
async def force_reverse(symbol: str, request: Request):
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

@router.post("/backtest/run")
async def run_backtest(symbol: str, days: int = 30):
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

@router.post("/radar/refresh")
async def radar_refresh():
    await refresh_optimized_radar()
    return {"radar_symbols": APP_STATE.radar_symbols, "updated_at": APP_STATE.radar_last_refresh_at}
