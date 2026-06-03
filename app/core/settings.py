import os

def _bool_env(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return bool(default)
    return str(raw).strip().lower() in {'1','true','yes','on','y'}

def _float_env(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, str(default)))
    except Exception:
        return float(default)

def _int_env(name: str, default: int) -> int:
    try:
        return int(float(os.getenv(name, str(default))))
    except Exception:
        return int(default)

class Settings:
    APP_VERSION: str = os.getenv('APP_VERSION', 'v8.4.16-stabilized-final')
    APP_NAME: str = 'crypto_ultimate_v833'
    PRICE_FALLBACK_ENABLED: bool = _bool_env('PRICE_FALLBACK_ENABLED', True)
    WS_REQUIRED_FOR_VERIFY: bool = _bool_env('WS_REQUIRED_FOR_VERIFY', True)
    WS_CONNECT_TIMEOUT_SEC: float = _float_env('WS_CONNECT_TIMEOUT_SEC', 15.0)
    WS_RECONNECT_BACKOFF_SEC: float = _float_env('WS_RECONNECT_BACKOFF_SEC', 2.0)
    WS_RECONNECT_MAX_SEC: float = _float_env('WS_RECONNECT_MAX_SEC', 30.0)
    CACHE_LAST_PRICE_SEC: int = _int_env('CACHE_LAST_PRICE_SEC', 30)
    STARTUP_NONBLOCKING: bool = _bool_env('STARTUP_NONBLOCKING', True)
    VERIFY_ALLOW_STALE_PRICE: bool = _bool_env('VERIFY_ALLOW_STALE_PRICE', False)
    VERSION_SOURCE: str = 'settings'

settings = Settings()
