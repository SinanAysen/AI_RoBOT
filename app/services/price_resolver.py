import time
from typing import Optional
from app.core.settings import settings

class PriceResolver:
    def __init__(self):
        self._last_price: dict[str, tuple[float, float, str]] = {}

    def set_last_price(self, symbol: str, price: float, source: str = 'ws') -> None:
        if not symbol:
            return
        try:
            p = float(price)
        except Exception:
            return
        if p <= 0:
            return
        self._last_price[str(symbol).upper()] = (p, time.time(), str(source or 'ws'))

    def get_price(self, symbol: str) -> tuple[float, str]:
        s = str(symbol or '').upper()
        item = self._last_price.get(s)
        if not item:
            return 0.0, 'none'
        price, ts, source = item
        if not settings.VERIFY_ALLOW_STALE_PRICE and time.time() - ts > settings.CACHE_LAST_PRICE_SEC:
            # Keep cached value visible, but mark it stale.
            return float(price), f'stale_{source}'
        return float(price), source

    def get_price_with_fallback(self, symbol: str, rest_price: Optional[float] = None, ws_status: str = 'ws_online') -> tuple[float, str]:
        price, source = self.get_price(symbol)
        if price > 0 and ws_status in ('ws_online', 'live') and not str(source).startswith('stale_'):
            return price, source
        if settings.PRICE_FALLBACK_ENABLED and rest_price is not None:
            try:
                rp = float(rest_price)
                if rp > 0:
                    self.set_last_price(symbol, rp, 'binance_rest_fallback')
                    return rp, 'binance_rest_fallback'
            except Exception:
                pass
        if price > 0:
            return price, source
        return 0.0, 'none'

price_resolver = PriceResolver()
