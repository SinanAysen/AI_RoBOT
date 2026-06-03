import time
from app_state import APP_STATE
from ws_manager import ensure_min_cockpit_schema


def _empty_ledger():
    return {
        "opens": 0,
        "closes": 0,
        "wins": 0,
        "losses": 0,
        "flats": 0,
        "realized_pnl": 0.0,
        "total_pnl": 0.0,
        "open_now": 0,
        "closed_now": 0,
        "opened_total": 0,
        "closed_total": 0,
        "total_trades": 0,
        "executed_total": 0,
        "winning_trades": 0,
        "losing_trades": 0,
        "winrate_%": 0.0,
        "total_entries": 0,
    }


def ensure_strategy_candidates():
    desired = [
        {"id": "trend_rider", "score": 1.00, "risk": 0.60},
        {"id": "breakout_scalper", "score": 0.95, "risk": 0.55},
        {"id": "mean_reverter", "score": 0.90, "risk": 0.45},
        {"id": "profit_hunter", "score": 0.85, "risk": 0.50},
        {"id": "volatility_guard", "score": 0.80, "risk": 0.35},
    ]
    existing_ids = [str((c or {}).get("id", "")) for c in (APP_STATE.strategy_candidates or [])] if isinstance(APP_STATE.strategy_candidates, list) else []
    if not APP_STATE.strategy_candidates or len(APP_STATE.strategy_candidates) < 5 or existing_ids[:5] != [c["id"] for c in desired] or any("risk" not in (c or {}) for c in (APP_STATE.strategy_candidates or [])):
        APP_STATE.strategy_candidates = desired
    return APP_STATE.strategy_candidates


def ensure_trade_rules():
    if not APP_STATE.trade_rules:
        APP_STATE.trade_rules = {
            "risk_per_trade": 0.01,
            "leverage_cap": 3,
            "tp_rr": 2.0,
            "trail_activation_rr": 1.0,
            "trail_distance_rr": 0.5,
        }
    return APP_STATE.trade_rules




def ensure_radar_universe():
    if not APP_STATE.radar_universe:
        APP_STATE.radar_universe = [
            "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "SUIUSDT", "AVAXUSDT", "DOGEUSDT", "LINKUSDT", "TONUSDT", "ADAUSDT", "NEARUSDT",
            "APTUSDT", "ARBUSDT", "OPUSDT", "INJUSDT", "SEIUSDT", "TRXUSDT", "LTCUSDT", "ATOMUSDT", "WIFUSDT", "PEPEUSDT", "FETUSDT", "RNDRUSDT",
            "TIAUSDT", "ORDIUSDT", "ENAUSDT", "JUPUSDT", "SANDUSDT", "MATICUSDT", "AVAUSDT", "HBARUSDT", "NEIROUSDT", "1000BONKUSDT", "1000PEPEUSDT", "1000SHIBUSDT", "CAKEUSDT"
        ]
    return APP_STATE.radar_universe


def _score_symbol(symbol: str):
    selected = str(APP_STATE.selected_symbol or APP_STATE.symbol or "BTCUSDT").upper()
    base = 1.0 if symbol == selected else 0.5
    return {"symbol": symbol, "score": base, "side": "long" if base >= 1.0 else "flat", "price": 0.0, "volume": 0.0, "quote_volume": 0.0, "volatility": 0.0}


def build_radar_symbols():
    ensure_radar_universe()
    APP_STATE.radar_refresh_count += 1
    APP_STATE.radar_last_refresh_at = time.time()
    scored = [_score_symbol(s) for s in APP_STATE.radar_universe]
    scored.sort(key=lambda x: (x["score"], x["volume"], x["volatility"]), reverse=True)
    APP_STATE.radar_symbols = scored[:12]
    return APP_STATE.radar_symbols


def _live_score(symbol: str):
    d = (APP_STATE.radar_sources or {}).get(symbol, {})
    p = float(d.get("price") or 0.0)
    prev = float(d.get("prev_price") or p or 0.0)
    v = float(d.get("volume") or 0.0)
    qv = float(d.get("quote_volume") or 0.0)
    vola = float(d.get("volatility") or 0.0)
    delta = abs(p - prev) / prev if prev > 0 else 0.0
    score = round(min((delta * 120.0) + (qv / 10_000_000.0) + (v / 2_000_000.0) + (vola * 25.0), 3.0), 2)
    side = "long" if score >= 1.0 else "flat"
    return {"symbol": symbol, "score": score, "side": side, "price": p, "volume": v, "quote_volume": qv, "volatility": vola}


def ingest_radar_tick(symbol: str, price: float, volume: float = 0.0, quote_volume: float = 0.0, volatility: float = 0.0):
    symbol = str(symbol or "").strip().upper()
    if not symbol:
        return
    if APP_STATE.radar_sources is None:
        APP_STATE.radar_sources = {}
    prev = APP_STATE.radar_sources.get(symbol, {})
    APP_STATE.radar_sources[symbol] = {
        "price": float(price or 0.0),
        "prev_price": float(prev.get("price") or price or 0.0),
        "volume": float(volume or prev.get("volume") or 0.0),
        "quote_volume": float(quote_volume or prev.get("quote_volume") or 0.0),
        "volatility": float(volatility or prev.get("volatility") or 0.0),
        "ts": time.time(),
    }
    APP_STATE.radar_live_last_symbol = symbol


def build_live_radar_symbols():
    ensure_radar_universe()
    APP_STATE.radar_refresh_count += 1
    APP_STATE.radar_last_refresh_at = time.time()
    scored = [_live_score(s) for s in APP_STATE.radar_universe if s in (APP_STATE.radar_sources or {})]
    if not scored:
        return build_radar_symbols()
    scored.sort(key=lambda x: (x["score"], x["quote_volume"], x["volume"], x["volatility"]), reverse=True)
    APP_STATE.radar_symbols = scored[:12]
    APP_STATE.radar_live_scores = {x["symbol"]: x for x in scored}
    return APP_STATE.radar_symbols


def build_cockpit():
    led = APP_STATE.ledger.snapshot() if APP_STATE.ledger else _empty_ledger()
    if not isinstance(APP_STATE.score_analysis, dict):
        APP_STATE.score_analysis = {}
    for key in ("technical", "strategies", "ml", "risk"):
        APP_STATE.score_analysis.setdefault(key, {})
    min_schema = ensure_min_cockpit_schema()
    signal = dict(APP_STATE.router or {})
    signal.setdefault("side", "none")
    signal.setdefault("selected_side", signal.get("side", "none"))
    signal.setdefault("final_score", 0.0)
    signal.setdefault("score", signal.get("final_score", 0.0))
    signal.setdefault("decision", "watch_signal" if signal.get("side") in ("long", "short") else "no_trade")
    signal.setdefault("parts", {})
    signal.setdefault("groups", APP_STATE.score_analysis)
    score_analysis = {
        "parts": signal.get("parts") or {"router": {"name": "router", "score": signal.get("final_score", 0.0), "side": signal.get("side", "none")}},
        "groups": APP_STATE.score_analysis,
        "indicator_count": len(signal.get("parts") or {"router": 1}),
        "blockers": [],
        "reasons": [],
    }
    return {
        "ok": True,
        "version": APP_STATE.version,
        "symbol": APP_STATE.symbol,
        "active": APP_STATE.selected_symbol or APP_STATE.symbol,
        "selected_symbol": APP_STATE.selected_symbol or APP_STATE.symbol,
        "active_symbol": APP_STATE.symbol,
        "price": APP_STATE.price,
        "price_source": APP_STATE.price_source,
        "signal": signal,
        "router": APP_STATE.router,
        "ml_router": APP_STATE.router,
        "score_analysis": score_analysis,
        "ledger": led,
        "trade_stats": led,
        "summary": {
            "equity": 1000 + float(led.get("realized_pnl") or 0),
            "cash": 1000 + float(led.get("realized_pnl") or 0),
            "open_positions": led.get("open_now", 0),
            "open_now": led.get("open_now", 0),
            "opened_total": led.get("opened_total", 0),
            "closed_total": led.get("closed_total", 0),
            "winning_trades": led.get("winning_trades", 0),
            "losing_trades": led.get("losing_trades", 0),
            "wins": led.get("wins", 0),
            "losses": led.get("losses", 0),
            "winrate_%": led.get("winrate_%", 0),
            "total_pnl": led.get("total_pnl", 0),
        },
        "ws_status": APP_STATE.ws_status,
        "verify": APP_STATE.verify,
        "trading_enabled": APP_STATE.trading_enabled,
        "open_positions": APP_STATE.open_positions,
        "closed_trades": APP_STATE.closed_trades,
        "min_schema": min_schema,
        "state_ok": bool(APP_STATE.price > 0 or APP_STATE.price_source),
        "strategy_candidates": APP_STATE.strategy_candidates,
        "trade_rules": APP_STATE.trade_rules,
    }
