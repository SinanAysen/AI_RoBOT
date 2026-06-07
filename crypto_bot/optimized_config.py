"""
Optimize edilmiş strateji parametreleri – v9.0
Kaynak: Backtest ve literatür taraması (2024-2025)
"""

import os
from typing import Dict
from crypto_bot.shared.env_helpers import env_float, env_int, env_bool

# ---------- TEMEL STRATEJİ ----------
BUY_THRESHOLD = env_float("BUY_THRESHOLD", 2.0)
SELL_THRESHOLD = env_float("SELL_THRESHOLD", -2.0)
HIGH_VOL_THRESHOLD_MULT = env_float("HIGH_VOL_THRESHOLD_MULT", 1.5)

# ---------- TP/SL ----------
TP_PERCENT_1 = env_float("TP_PERCENT_1", 1.5)
TP_PERCENT_2 = env_float("TP_PERCENT_2", 2.8)
TP_PERCENT_3 = env_float("TP_PERCENT_3", 4.5)
SL_PERCENT = env_float("SL_PERCENT", 0.75)
TRAILING_PERCENT = env_float("TRAILING_PERCENT", 0.35)

# ---------- RİSK ----------
RISK_PERCENT = env_float("RISK_PERCENT", 0.75)
MAX_OPEN_POSITIONS = env_int("MAX_OPEN_POSITIONS", 2)
MIN_POSITION_USDT = env_float("MIN_POSITION_USDT", 15.0)
MAX_POSITION_USDT = env_float("MAX_POSITION_USDT", 180.0)
DEFAULT_LEVERAGE = env_int("DEFAULT_LEVERAGE", 3)

USE_ATR_POSITION_SIZING = env_bool("USE_ATR_POSITION_SIZING", True)
ATR_SL_MULTIPLIER = env_float("ATR_SL_MULTIPLIER", 1.8)
ATR_TP1_MULTIPLIER = env_float("ATR_TP1_MULTIPLIER", 2.5)
ATR_TP2_MULTIPLIER = env_float("ATR_TP2_MULTIPLIER", 4.0)
ATR_TP3_MULTIPLIER = env_float("ATR_TP3_MULTIPLIER", 6.0)

# ---------- ML ----------
USE_ML_FILTER = env_bool("USE_ML_FILTER", True)
ML_THRESHOLD_LONG = env_float("ML_THRESHOLD_LONG", 0.68)
ML_THRESHOLD_SHORT = env_float("ML_THRESHOLD_SHORT", 0.32)
ML_WEIGHT = env_float("ML_WEIGHT", 0.35)
MODEL_PATH = os.getenv("MODEL_PATH", "/app/data/models/entry_model.keras")

# ---------- DRAWDOWN ----------
MAX_DRAWDOWN_DAILY = env_float("MAX_DRAWDOWN_DAILY", 6.0)
MAX_DRAWDOWN_TOTAL = env_float("MAX_DRAWDOWN_TOTAL", 18.0)
EQUITY_PROTECT_LOSS5_RISK_MULT = env_float("EQUITY_PROTECT_LOSS5_RISK_MULT", 0.6)
EQUITY_PROTECT_LOSS10_PAUSE_MIN = env_float("EQUITY_PROTECT_LOSS10_PAUSE_MIN", 45.0)

# ---------- FİLTRELER ----------
MIN_VOLUME_24H_USDT = env_float("MIN_VOLUME_24H_USDT", 50_000_000.0)
MAX_SPREAD_PCT = env_float("MAX_SPREAD_PCT", 0.012)
MAX_FUNDING_RATE_ABS = env_float("MAX_FUNDING_RATE_ABS", 0.0008)
MIN_ADX = env_float("MIN_ADX", 18.0)

# ---------- ZAMAN BAZLI ÇIKIŞ ----------
TIME_BASED_EXIT_MINUTES = env_float("TIME_BASED_EXIT_MINUTES", 45.0)
TIME_EXIT_MIN_PROGRESS_PCT = env_float("TIME_EXIT_MIN_PROGRESS_PCT", 0.3)

# ---------- MTF ----------
MTF_WEIGHTS: Dict[str, float] = {
    "1m": 0.10,
    "5m": 0.15,
    "15m": 0.25,
    "1h": 0.25,
    "4h": 0.25,
}
MTF_CONFLICT_PENALTY = env_float("MTF_CONFLICT_PENALTY", 0.6)

# ---------- ORDER FLOW ----------
ORDERFLOW_CVD_WEIGHT = env_float("ORDERFLOW_CVD_WEIGHT", 0.4)
ORDERFLOW_ABSORPTION_WEIGHT = env_float("ORDERFLOW_ABSORPTION_WEIGHT", 1.2)
