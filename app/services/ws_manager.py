import asyncio
from contextlib import suppress
from app.core.settings import settings
from app.services.ws_state import mark_ws_online, mark_ws_offline, ws_state

class WSManager:
    """Compatibility manager for modular patches.

    The real market websocket remains the stable v838/v839 loop inside
    crypto_ultimate_v6.py. This manager only exposes non-blocking lifecycle
    semantics and mirrors liveness; it never opens a second market socket.
    """
    def __init__(self):
        self._task = None
        self._stop = asyncio.Event()
        self._singleton_guard = False

    async def connect(self) -> bool:
        await self.start()
        # Do not block startup on an external network call. If the stable WS loop
        # has already provided liveness, report true; otherwise recovery continues.
        return bool(ws_state.ready)

    async def start(self):
        if self._singleton_guard:
            return
        self._singleton_guard = True
        self._stop.clear()
        if self._task and not self._task.done():
            return
        self._task = asyncio.create_task(self._run(), name='ws-manager-compat')

    async def stop(self):
        self._stop.set()
        if self._task:
            self._task.cancel()
            with suppress(BaseException):
                await self._task
        self._singleton_guard = False
        mark_ws_offline('stopped', 'none')

    async def _run(self):
        backoff = settings.WS_RECONNECT_BACKOFF_SEC
        while not self._stop.is_set():
            try:
                await asyncio.sleep(1.0)
                if ws_state.ready:
                    backoff = settings.WS_RECONNECT_BACKOFF_SEC
            except Exception:
                ws_state.reconnects += 1
                mark_ws_offline('ws_not_connected', 'none')
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, settings.WS_RECONNECT_MAX_SEC)

ws_manager = WSManager()
