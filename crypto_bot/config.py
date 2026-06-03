import os
from .utils import safe_float

def env_float(key: str, default: float) -> float:
    try:
        return float(os.getenv(key, str(default)))
    except:
        return default

def env_int(key: str, default: int) -> int:
    try:
        return int(os.getenv(key, str(default)))
    except:
        return default

def env_bool(key: str, default: bool = False) -> bool:
    val = os.getenv(key, str(default)).lower()
    return val in ("1", "true", "yes", "on")

# ---- Binance Futures ----
REST_BASE_FUTURES = os.getenv("REST_BASE_FUTURES", "https://fapi.binance.com")
WS_PUBLIC_BASE = os.getenv("V836_WS_BASE", "wss://fstream.binance.com/stream?streams=")
WS_MARKET_BASE = WS_PUBLIC_BASE
WS_PRIVATE_BASE = os.getenv("V833_WS_PRIVATE_BASE", "wss://fstream.binance.com/private")

SYMBOLS = [s.strip().upper() for s in os.getenv("SYMBOLS", "BTCUSDT,ETHUSDT,SOLUSDT").split(",") if s]
INTERVAL = os.getenv("INTERVAL", "1m")
KLINES_LIMIT = env_int("KLINES_LIMIT", 1000)

# ---- Trading parametreleri ----
START_BALANCE = env_float("START_BALANCE", 1000.0)
DEFAULT_PAPER_BALANCE = env_float("DEFAULT_PAPER_BALANCE", START_BALANCE)
MAX_OPEN_POSITIONS = env_int("MAX_OPEN_POSITIONS", 2)
MIN_POSITION_USDT = env_float("MIN_POSITION_USDT", 10.0)
MAX_POSITION_USDT = env_float("MAX_POSITION_USDT", 200.0)
RISK_PERCENT = env_float("RISK_PERCENT", 1.0)
DEFAULT_LEVERAGE = env_int("DEFAULT_LEVERAGE", 5)
COMMISSION = env_float("COMMISSION", 0.0002)
SLIPPAGE = env_float("SLIPPAGE", 0.0005)

# ---- Strateji eşikleri (v9.0) ----
BUY_THRESHOLD = env_float("BUY_THRESHOLD", 2.5)      # düşürüldü, daha duyarlı
SELL_THRESHOLD = -BUY_THRESHOLD
TP_PERCENT_1 = env_float("TP_PERCENT_1", 1.2)
TP_PERCENT_2 = env_float("TP_PERCENT_2", 2.5)
TP_PERCENT_3 = env_float("TP_PERCENT_3", 4.0)
SL_PERCENT = env_float("SL_PERCENT", 0.8)
TRAILING_PERCENT = env_float("TRAILING_PERCENT", 0.4)

# ---- ML ----
USE_ML_FILTER = env_bool("USE_ML_FILTER", True)
ML_THRESHOLD_LONG = env_float("ML_THRESHOLD_LONG", 0.60)
ML_THRESHOLD_SHORT = env_float("ML_THRESHOLD_SHORT", 0.40)
MODEL_PATH = os.getenv("MODEL_PATH", "/app/data/models/entry_model.keras")

# ---- Risk ----
MAX_DRAWDOWN_DAILY = env_float("MAX_DRAWDOWN_DAILY", 8.0)
MAX_DRAWDOWN_TOTAL = env_float("MAX_DRAWDOWN_TOTAL", 25.0)
USE_ATR_POSITION_SIZING = env_bool("USE_ATR_POSITION_SIZING", True)
ATR_SL_MULTIPLIER = env_float("ATR_SL_MULTIPLIER", 1.5)
TIME_BASED_EXIT_MINUTES = env_float("TIME_BASED_EXIT_MINUTES", 30)

# ---- WS ----
WS_STREAM_LIMIT = env_int("V833_WS_STREAM_LIMIT", 3)
HEARTBEAT_TIMEOUT = env_float("V833_WS_MAX_MSG_AGE_SEC", 30.0)
ENABLE_TESTNET = env_bool("ENABLE_TESTNET", False)
