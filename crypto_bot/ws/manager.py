import asyncio
import json
import time
import random
from typing import List, Dict, Any
import websockets

from ..app_state import APP_STATE
from ..config import WS_PUBLIC_BASE, WS_MARKET_BASE, WS_PRIVATE_BASE, SYMBOLS, INTERVAL, WS_STREAM_LIMIT, HEARTBEAT_TIMEOUT
from ..utils import safe_float

_queue: asyncio.Queue = asyncio.Queue(maxsize=4096)
_shared = {"running": True, "last_msg": 0.0, "reconnects": 0}
_ws_active = False

async def _reader(feed: str, base: str):
    backoff = 1.0
    while _shared["running"]:
        syms = list(set(SYMBOLS + [APP_STATE.selected_symbol]))[:WS_STREAM_LIMIT]
        if feed == "public":
            streams = "/".join(f"{s.lower()}@bookTicker" for s in syms)
        else:  # market
            streams = "/".join(f"{s.lower()}@kline_{INTERVAL}" for s in syms)
        url = base + streams
        try:
            async with websockets.connect(url, ping_interval=None, open_timeout=45, close_timeout=5) as ws:
                _shared["last_msg"] = time.time()
                backoff = 1.0
                async for raw in ws:
                    _shared["last_msg"] = time.time()
                    if _queue.full():
                        try: _queue.get_nowait()
                        except: pass
                    await _queue.put((feed, raw))
        except Exception as e:
            _shared["reconnects"] += 1
            APP_STATE.last_ws_error = str(e)[:200]
            await asyncio.sleep(backoff + random.uniform(0, backoff*0.25))
            backoff = min(backoff * 2, 60)

async def _worker():
    while _shared["running"]:
        try:
            feed, raw = await asyncio.wait_for(_queue.get(), timeout=2.0)
            data = json.loads(raw)
            if feed == "public" and "bookTicker" in str(data.get("stream","")):
                d = data.get("data", {})
                sym = d.get("s", "").upper()
                bid = safe_float(d.get("b"))
                ask = safe_float(d.get("a"))
                if bid and ask and sym.endswith("USDT"):
                    price = (bid + ask) / 2
                    APP_STATE.price = price
                    APP_STATE.price_source = "websocket_bookTicker"
                    APP_STATE.ws_online = True
                    APP_STATE.ws_active_generation = APP_STATE.ws_symbol_generation
            elif feed == "market" and "@kline" in str(data.get("stream","")):
                k = data.get("data", {}).get("k", {})
                if k.get("x", False):  # bar closed
                    sym = k.get("s", "").upper()
                    close = safe_float(k.get("c"))
                    if close:
                        APP_STATE.price = close
                        APP_STATE.price_source = "websocket_kline_close"
                        # ring buffer güncelleme burada yapılabilir
        except asyncio.TimeoutError:
            pass
        except Exception as e:
            APP_STATE.last_ws_error = str(e)[:200]

async def start_ws():
    global _ws_active
    if _ws_active:
        return
    _ws_active = True
    asyncio.create_task(_reader("public", WS_PUBLIC_BASE))
    asyncio.create_task(_reader("market", WS_MARKET_BASE))
    asyncio.create_task(_worker())
