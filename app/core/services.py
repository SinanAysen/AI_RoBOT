from app.services.price_resolver import price_resolver
from app.services.ws_state import ws_state
from app.services.ws_manager import ws_manager

class CoreServices:
    def __init__(self):
        self.state = {}
        self.ws_manager = ws_manager
        self.price_resolver = price_resolver

    async def get_price(self, symbol: str):
        price, _source = self.price_resolver.get_price_with_fallback(symbol, ws_status=ws_state.status)
        return price

    async def startup(self):
        self.state['status'] = 'starting'
        self.state['blocker'] = None
        success = await self.ws_manager.connect()
        if not success:
            self.state['ws_status'] = 'ws_connecting'
        return {'ok': True, 'ws_ready': success}

services = CoreServices()
