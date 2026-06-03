from fastapi import APIRouter
from app.services.price_resolver import price_resolver
from app.services.ws_state import ws_state
router = APIRouter()

@router.get('/api/v833/radar')
def radar(symbol: str = 'AUTO'):
    active = symbol if symbol and symbol != 'AUTO' else 'BTCUSDT'
    price, source = price_resolver.get_price(active)
    return {'ok': True, 'symbol': symbol, 'active': active, 'price': price, 'source': source, 'ws': ws_state.to_dict()}
