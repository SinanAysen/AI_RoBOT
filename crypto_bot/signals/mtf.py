# crypto_bot/signals/mtf.py
import time
from typing import Dict, List, Any
from collections import deque
import numpy as np

from ..shared.binance_client import fetch_klines
from ..shared.module_resolver import get_func

# Önbellek (60 saniye)
_mtf_cache: Dict[str, Dict[str, Any]] = {}
_MTF_TFS = ["5m", "15m", "1h", "4h"]
_MTF_WEIGHTS = {"5m": 0.20, "15m": 0.30, "1h": 0.30, "4h": 0.20}
_CONFLICT_PENALTY = 0.6


async def mtf_breakdown(symbol: str, df_1m: Any) -> Dict[str, Any]:
    """MTF skoru + uyum analizi (asenkron, cache'li)"""
    now = time.time()
    cached = _mtf_cache.get(symbol)
    if cached and (now - cached.get("ts", 0)) < 60:
        return cached["data"]
    
    scores = []
    details = []
    direction = {"long": 0, "short": 0}
    
    for tf in _MTF_TFS:
        try:
            # Use shared klines fetcher (with module-level fallback for legacy)
            fetch_fn = get_func("fetch_klines_for_interval", ["_combined_test", "crypto_ultimate_v6", "crypto_bot.api.routes_v850"])
            if fetch_fn is None:
                fetch_fn = get_func("fetch_klines", ["_combined_test", "crypto_ultimate_v6", "crypto_bot.api.routes_v850"])
            if fetch_fn is None:
                fetch_fn = lambda sym, interval, limit=200: fetch_klines(sym, interval, limit)
            
            df = fetch_fn(symbol, tf, limit=200)
            if df is None or len(df) < 50:
                continue
            
            # consensus_score dynamic lookup
            consensus_fn = get_func("consensus_score", ["_combined_test", "crypto_ultimate_v6", "crypto_bot.signals.consensus"])
            
            if consensus_fn:
                score = consensus_fn(df)
            else:
                score = 0.0
                
            scores.append(score)
            side = "long" if score > 0 else "short" if score < 0 else "neutral"
            direction[side] += 1
            details.append({"tf": tf, "score": score, "side": side})
        except Exception:
            continue
    
    if not scores:
        return {"avg_score": 0.0, "alignment": "unknown", "items": [], "conflict": False}
    
    avg_score = np.average(scores, weights=[_MTF_WEIGHTS.get(tf, 0.25) for tf in _MTF_TFS[:len(scores)]])
    # Uyum: 4h ile 5m zıt yönde mi?
    higher_side = next((d["side"] for d in details if d["tf"] == "4h"), None)
    lower_side = next((d["side"] for d in details if d["tf"] in ("5m", "15m")), None)
    conflict = (higher_side == "long" and lower_side == "short") or (higher_side == "short" and lower_side == "long")
    
    result = {
        "avg_score": round(avg_score, 2),
        "alignment": "bull" if avg_score > 0.5 else "bear" if avg_score < -0.5 else "neutral",
        "conflict": conflict,
        "conflict_penalty": _CONFLICT_PENALTY if conflict else 1.0,
        "items": details,
        "timestamp": now
    }
    _mtf_cache[symbol] = {"ts": now, "data": result}
    return result
