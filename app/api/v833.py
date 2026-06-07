import os
import re
from fastapi import APIRouter, Depends, HTTPException, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from app.core.version import get_app_version
from app.core.settings import settings
from app.services.price_resolver import price_resolver
from app.services.ws_state import ws_state
from app.services.ws_manager import ws_manager
from app_state import APP_STATE
from strategy.adaptive_engine import score_log_and_attach_tf
from strategy.tf_inference import tf_ensemble

_bearer_scheme = HTTPBearer(auto_error=False)
_API_AUTH_TOKEN = os.getenv("API_AUTH_TOKEN", "")
_VALID_SYMBOL_RE = re.compile(r"^[A-Z0-9]{2,20}$")

def _require_auth(credentials: HTTPAuthorizationCredentials = Security(_bearer_scheme)):
    if not _API_AUTH_TOKEN:
        return
    if not credentials or credentials.credentials != _API_AUTH_TOKEN:
        raise HTTPException(status_code=401, detail="unauthorized")

def _sanitize_symbol(raw: str, fallback: str = "BTCUSDT") -> str:
    s = (raw or fallback).upper().strip()
    return s if _VALID_SYMBOL_RE.match(s) else fallback

router = APIRouter()

def _active(symbol: str = 'AUTO') -> str:
    return symbol if symbol and symbol != 'AUTO' else 'BTCUSDT'

@router.get('/api/v833/version')
def version():
    return {'ok': True, 'version': get_app_version(), 'app_version': get_app_version(), 'source': 'settings.APP_VERSION'}

@router.get('/api/v833/health')
def health():
    return {'ok': True, 'version': get_app_version(), 'app_version': get_app_version(), 'ws': ws_state.to_dict()}

@router.get('/api/v833/cockpit')
def cockpit(symbol: str = 'AUTO'):
    active = _active(symbol)
    price, source = price_resolver.get_price_with_fallback(active, rest_price=None, ws_status=ws_state.status)
    return {'ok': True, 'version': get_app_version(), 'symbol': symbol, 'active': active, 'price': price, 'price_source': source, 'source': source, 'ws': ws_state.to_dict(), 'tf': getattr(APP_STATE, "tf_outputs", {}), 'risk_manager': getattr(APP_STATE, "risk_manager", {})}

@router.get('/api/v833/ws/status')
def ws_status():
    return ws_state.to_dict()

@router.get('/api/v833/verify')
def verify(symbol: str = 'AUTO'):
    active = _active(symbol)
    price, source = price_resolver.get_price_with_fallback(active, rest_price=None, ws_status=ws_state.status)
    ws_ok = ws_state.ready and ws_state.status == 'ws_online'
    is_price_ok = price > 0
    ok = is_price_ok and ws_ok
    blockers = [b for b in [('price_missing' if not is_price_ok else None), ('ws_disconnected' if not ws_ok else None)] if b]
    return {'ok': ok, 'blockers': blockers, 'issues': blockers, 'price': price, 'price_source': source, 'ws': ws_state.to_dict(), 'tf': getattr(APP_STATE, "tf_outputs", {}), 'version': get_app_version()}

@router.post('/api/v833/start', dependencies=[Depends(_require_auth)])
async def start(symbol: str = 'AUTO'):
    await ws_manager.start()
    return {'ok': True, 'symbol': symbol, 'ws': ws_state.to_dict(), 'version': get_app_version()}

@router.post('/api/v833/stop', dependencies=[Depends(_require_auth)])
async def stop():
    await ws_manager.stop()
    return {'ok': True, 'ws': ws_state.to_dict(), 'version': get_app_version()}

@router.post('/api/v833/score', dependencies=[Depends(_require_auth)])
def score(symbol: str = 'AUTO'):
    active = _active(symbol)
    price, source = price_resolver.get_price_with_fallback(active, rest_price=None, ws_status=ws_state.status)
    ctx = {
        "symbol": active,
        "price": price,
        "ema_gap": 0.0,
        "adx": 0.0,
        "rsi": 0.0,
        "macd_hist": 0.0,
        "momentum_expansion": 0.0,
        "bb_width": 0.0,
        "atr_pct": 0.0,
        "volume_ratio": 0.0,
        "oi_change": 0.0,
        "ml_confidence_x10": 0.0,
        "neural_convergence": 0.0,
        "expected_R": 0.0,
        "support_distance": 0.0,
        "resistance_distance": 0.0,
        "is_squeeze": 0.0,
        "volume_spike": 0.0,
        "position_side": 0.0,
        "score": 0.0,
        "buy_threshold": 0.0,
        "sell_threshold": 0.0,
    }
    tf_out = tf_ensemble.predict(ctx)
    return {"ok": True, "symbol": active, "price": price, "price_source": source, "tf": tf_out}
