# crypto_bot/execution/live.py
import asyncio
import hashlib
import hmac
import time
import os
import aiohttp
from typing import Dict, Optional

try:
    from app_state import APP_STATE
except ImportError:
    from ..app_state import APP_STATE

try:
    from config import REST_BASE_FUTURES, ENABLE_TESTNET
except ImportError:
    from ..config import REST_BASE_FUTURES, ENABLE_TESTNET

BINANCE_API_KEY = os.getenv("BINANCE_API_KEY", "")
BINANCE_API_SECRET = os.getenv("BINANCE_API_SECRET", "")

class LiveExecutor:
    def __init__(self):
        self.session: Optional[aiohttp.ClientSession] = None
        self.rate_limiter = asyncio.Semaphore(5)  # saniyede 5 istek

    async def _ensure_session(self):
        if self.session is None or self.session.closed:
            self.session = aiohttp.ClientSession()

    def _sign(self, params: Dict) -> str:
        query = "&".join(f"{k}={v}" for k, v in sorted(params.items()))
        signature = hmac.new(BINANCE_API_SECRET.encode(), query.encode(), hashlib.sha256).hexdigest()
        return query + f"&signature={signature}"

    async def place_order(self, symbol: str, side: str, qty: float, order_type="MARKET") -> Dict:
        if not BINANCE_API_KEY or not BINANCE_API_SECRET:
            return {"error": "API keys missing"}
        await self._ensure_session()
        async with self.rate_limiter:
            params = {
                "symbol": symbol,
                "side": "BUY" if side == "long" else "SELL",
                "type": order_type,
                "quantity": round(qty, 8),
                "timestamp": int(time.time() * 1000),
            }
            signed_qs = self._sign(params)
            url = f"{REST_BASE_FUTURES}/fapi/v1/order"
            headers = {"X-MBX-APIKEY": BINANCE_API_KEY}
            async with self.session.post(url, params=signed_qs, headers=headers) as resp:
                return await resp.json()

    async def close_position(self, symbol: str, side: str) -> Dict:
        # reduce-only close (mevcut pozisyonu kapat)
        # önce pozisyon bilgisini al
        pos_info = await self.get_position(symbol)
        qty = abs(float(pos_info.get("positionAmt", 0))) if pos_info else 0
        if qty == 0:
            return {"error": "no_position"}
        close_side = "SELL" if side == "long" else "BUY"
        return await self.place_order(symbol, close_side, qty, "MARKET")

    async def get_position(self, symbol: str) -> Dict:
        await self._ensure_session()
        params = {"symbol": symbol, "timestamp": int(time.time() * 1000)}
        signed_qs = self._sign(params)
        url = f"{REST_BASE_FUTURES}/fapi/v2/positionRisk"
        headers = {"X-MBX-APIKEY": BINANCE_API_KEY}
        async with self.session.get(url, params=signed_qs, headers=headers) as resp:
            data = await resp.json()
            for item in data:
                if item["symbol"] == symbol:
                    return item
        return {}

live_executor = LiveExecutor()
