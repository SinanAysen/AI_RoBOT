import os
from crypto_bot.shared.env_helpers import env_bool, env_float, env_int


class Settings:
    APP_VERSION: str = os.getenv('APP_VERSION', 'v8.4.16-stabilized-final')
    APP_NAME: str = 'crypto_ultimate_v833'
    PRICE_FALLBACK_ENABLED: bool = env_bool('PRICE_FALLBACK_ENABLED', True)
    WS_REQUIRED_FOR_VERIFY: bool = env_bool('WS_REQUIRED_FOR_VERIFY', True)
    WS_CONNECT_TIMEOUT_SEC: float = env_float('WS_CONNECT_TIMEOUT_SEC', 15.0)
    WS_RECONNECT_BACKOFF_SEC: float = env_float('WS_RECONNECT_BACKOFF_SEC', 2.0)
    WS_RECONNECT_MAX_SEC: float = env_float('WS_RECONNECT_MAX_SEC', 30.0)
    CACHE_LAST_PRICE_SEC: int = env_int('CACHE_LAST_PRICE_SEC', 30)
    STARTUP_NONBLOCKING: bool = env_bool('STARTUP_NONBLOCKING', True)
    VERIFY_ALLOW_STALE_PRICE: bool = env_bool('VERIFY_ALLOW_STALE_PRICE', False)
    VERSION_SOURCE: str = 'settings'

settings = Settings()
