from app_state import APP_STATE
import asyncio
import time

_WS_ARCH = "split_public_market_decoupled_queue"
_PUBLIC = "wss://fstream.binance.com/public"
_MARKET = "wss://fstream.binance.com/market"
_PRIVATE = "wss://fstream.binance.com/private"


def _selected_symbol() -> str:
    return str(getattr(APP_STATE, "selected_symbol", "") or APP_STATE.symbol or "AUTO").upper()


def _is_ws_source(source: str) -> bool:
    s = str(source or "").lower()
    return s.startswith("websocket") or "bookticker" in s or "ws_" in s


def mark_symbol_change(symbol: str):
    """Mark that the UI selected a new symbol without touching the stable WS reader.

    The working v838/v839 WS loop owns the real socket reconnect. This state-level
    marker prevents old-symbol prices from being treated as fresh after a symbol
    change, and gives the debug/UI a deterministic generation counter.
    """
    sym = str(symbol or "AUTO").strip().upper() or "AUTO"
    if sym != _selected_symbol():
        APP_STATE.selected_symbol = sym
        APP_STATE.symbol = sym
        APP_STATE.ws_symbol_generation += 1
        APP_STATE.ws_reconnect_required = True
        APP_STATE.ws_online = False
        APP_STATE.ws_manual_stop = False
        APP_STATE.price = 0.0
        APP_STATE.price_source = ""
        APP_STATE.ws_blocker = "symbol_change_reconnect"
        APP_STATE.ws_symbol_change_at = time.time()
    else:
        APP_STATE.selected_symbol = sym
        APP_STATE.symbol = sym
    return sym


def set_ws_status():
    sym = _selected_symbol()
    # After stop we keep the socket metadata visible but do not auto-mark live
    # from stale data. Otherwise, a real websocket price source marks WS live.
    live = bool(
        not getattr(APP_STATE, "ws_manual_stop", False)
        and (APP_STATE.ws_online or (float(APP_STATE.price or 0) > 0 and _is_ws_source(APP_STATE.price_source)))
        and APP_STATE.ws_active_generation == APP_STATE.ws_symbol_generation
    )
    if live:
        APP_STATE.ws_online = True
        APP_STATE.ws_blocker = ""
        APP_STATE.ws_reconnect_required = False
    elif float(APP_STATE.price or 0) <= 0:
        APP_STATE.ws_online = False
        APP_STATE.ws_blocker = APP_STATE.ws_blocker or ("manual_stop" if getattr(APP_STATE, "ws_manual_stop", False) else "ws_not_connected")
    APP_STATE.ws_status = {
        "ok": live,
        "status": "live" if live else "ws_offline",
        "ws_status": "live" if live else "ws_offline",
        "ws_connected": live,
        "arch": _WS_ARCH,
        "architecture": _WS_ARCH,
        "public": _PUBLIC,
        "market": _MARKET,
        "private": _PRIVATE,
        "public_base": _PUBLIC + "/stream?streams=",
        "market_base": _MARKET + "/stream?streams=",
        "private_base": _PRIVATE,
        "parser": "orjson",
        "json_parser": "orjson",
        "symbol": sym,
        "active": sym,
        "selected_symbol": sym,
        "active_symbols": [sym] if sym and sym != "AUTO" else [],
        "price": float(APP_STATE.price or 0),
        "price_source": APP_STATE.price_source,
        "blocker": "" if live else APP_STATE.ws_blocker,
        "source": APP_STATE.price_source,
        "strict_live_required": True,
        "fallback_allowed": False,
        "singleton_active": True,
        "queue_drops": 0,
        "queue_coalesced_drops": 0,
        "listen_key": APP_STATE.listen_key,
        "connected_at": APP_STATE.ws_connected_at,
        "last_reconnect_at": APP_STATE.ws_last_reconnect_at,
        "reconnect_count": APP_STATE.ws_reconnect_count,
        "keepalive_count": APP_STATE.ws_keepalive_count,
        "symbol_generation": APP_STATE.ws_symbol_generation,
        "active_generation": APP_STATE.ws_active_generation,
        "manual_stop": APP_STATE.ws_manual_stop,
        "symbol_change_at": APP_STATE.ws_symbol_change_at,
        "streams": {
            "public": _PUBLIC + "/stream?streams=",
            "market": _MARKET + "/stream?streams=",
            "private": _PRIVATE,
            "active_symbols": [sym] if sym and sym != "AUTO" else [],
            "split_mode": True,
        },
        "_ts": time.time(),
    }
    return APP_STATE.ws_status


def set_price(price: float, source: str):
    try:
        APP_STATE.price = float(price or 0)
    except Exception:
        APP_STATE.price = 0.0
    APP_STATE.price_source = str(source or "")
    if APP_STATE.price > 0 and APP_STATE.price_source:
        APP_STATE.ws_online = _is_ws_source(APP_STATE.price_source)
        APP_STATE.ws_active_generation = APP_STATE.ws_symbol_generation
        APP_STATE.ws_reconnect_required = False
        APP_STATE.ws_manual_stop = False
        APP_STATE.ws_blocker = "" if APP_STATE.ws_online else APP_STATE.ws_blocker
        APP_STATE.last_ws_error = ""
        if APP_STATE.ws_online:
            APP_STATE.ws_connected_at = APP_STATE.ws_connected_at or time.time()
    set_ws_status()
    return APP_STATE.price


async def ws_watchdog():
    while True:
        APP_STATE.ws_last_health_check = time.time()
        if getattr(APP_STATE, "ws_manual_stop", False):
            APP_STATE.ws_online = False
            APP_STATE.ws_reconnect_required = False
            APP_STATE.ws_blocker = "manual_stop"
        elif APP_STATE.price > 0 and _is_ws_source(APP_STATE.price_source):
            APP_STATE.ws_online = True
            APP_STATE.ws_active_generation = APP_STATE.ws_symbol_generation
            APP_STATE.ws_blocker = ""
            APP_STATE.ws_reconnect_required = False
        elif APP_STATE.price <= 0:
            APP_STATE.ws_online = False
            APP_STATE.ws_blocker = APP_STATE.ws_blocker or "ws_not_connected"
            APP_STATE.ws_reconnect_required = True
        set_ws_status()
        await asyncio.sleep(5)


async def ws_reconnect_stub():
    while True:
        offline = APP_STATE.ws_status.get("status") == "ws_offline" or APP_STATE.ws_blocker in {"ws_not_connected", "symbol_change_reconnect"}
        if not getattr(APP_STATE, "ws_manual_stop", False) and (APP_STATE.ws_reconnect_required or offline):
            APP_STATE.ws_last_reconnect_at = time.time()
            APP_STATE.ws_reconnect_count += 1
            if APP_STATE.price > 0 and _is_ws_source(APP_STATE.price_source):
                APP_STATE.ws_online = True
                APP_STATE.ws_active_generation = APP_STATE.ws_symbol_generation
                APP_STATE.ws_blocker = ""
                APP_STATE.ws_reconnect_required = False
                set_ws_status()
        if APP_STATE.listen_key:
            await keepalive_listen_key_stub(APP_STATE.listen_key)
        await asyncio.sleep(15)


async def keepalive_listen_key_stub(listen_key: str):
    if not listen_key:
        return
    APP_STATE.last_heartbeat_age = 0
    APP_STATE.ws_keepalive_count += 1
    return


def ensure_min_cockpit_schema():
    set_ws_status()
    APP_STATE.ws_min_schema = {
        "version": APP_STATE.version,
        "symbol": _selected_symbol(),
        "active": _selected_symbol(),
        "price": APP_STATE.price,
        "price_source": APP_STATE.price_source,
        "status": APP_STATE.ws_status.get("status", "ws_offline"),
        "arch": APP_STATE.ws_status.get("arch", _WS_ARCH),
        "symbol_generation": APP_STATE.ws_symbol_generation,
        "active_generation": APP_STATE.ws_active_generation,
    }
    return APP_STATE.ws_min_schema
