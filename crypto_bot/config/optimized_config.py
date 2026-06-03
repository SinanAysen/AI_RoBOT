"""
Optimize edilmiş strateji parametreleri – v9.0
Kaynak: Backtest ve literatür taraması (2024-2025)
"""

import os
from typing import Dict

# ---------- TEMEL STRATEJİ ----------
BUY_THRESHOLD = float(os.getenv("BUY_THRESHOLD", "2.0"))
SELL_THRESHOLD = float(os.getenv("SELL_THRESHOLD", "-2.0"))
HIGH_VOL_THRESHOLD_MULT = float(os.getenv("HIGH_VOL_THRESHOLD_MULT", "1.5"))

# ---------- TP/SL ----------
TP_PERCENT_1 = float(os.getenv("TP_PERCENT_1", "1.5"))
TP_PERCENT_2 = float(os.getenv("TP_PERCENT_2", "2.8"))
TP_PERCENT_3 = float(os.getenv("TP_PERCENT_3", "4.5"))
SL_PERCENT = float(os.getenv("SL_PERCENT", "0.75"))
TRAILING_PERCENT = float(os.getenv("TRAILING_PERCENT", "0.35"))

# ---------- RİSK ----------
RISK_PERCENT = float(os.getenv("RISK_PERCENT", "0.75"))
MAX_OPEN_POSITIONS = int(os.getenv("MAX_OPEN_POSITIONS", "2"))
MIN_POSITION_USDT = float(os.getenv("MIN_POSITION_USDT", "15"))
MAX_POSITION_USDT = float(os.getenv("MAX_POSITION_USDT", "180"))
DEFAULT_LEVERAGE = int(os.getenv("DEFAULT_LEVERAGE", "3"))

USE_ATR_POSITION_SIZING = os.getenv("USE_ATR_POSITION_SIZING", "true").lower() == "true"
ATR_SL_MULTIPLIER = float(os.getenv("ATR_SL_MULTIPLIER", "1.8"))
ATR_TP1_MULTIPLIER = float(os.getenv("ATR_TP1_MULTIPLIER", "2.5"))
ATR_TP2_MULTIPLIER = float(os.getenv("ATR_TP2_MULTIPLIER", "4.0"))
ATR_TP3_MULTIPLIER = float(os.getenv("ATR_TP3_MULTIPLIER", "6.0"))

# ---------- ML ----------
USE_ML_FILTER = os.getenv("USE_ML_FILTER", "true").lower() == "true"
ML_THRESHOLD_LONG = float(os.getenv("ML_THRESHOLD_LONG", "0.68"))
ML_THRESHOLD_SHORT = float(os.getenv("ML_THRESHOLD_SHORT", "0.32"))
ML_WEIGHT = float(os.getenv("ML_WEIGHT", "0.35"))

# ---------- DRAWDOWN ----------
MAX_DRAWDOWN_DAILY = float(os.getenv("MAX_DRAWDOWN_DAILY", "6.0"))
MAX_DRAWDOWN_TOTAL = float(os.getenv("MAX_DRAWDOWN_TOTAL", "18.0"))
EQUITY_PROTECT_LOSS5_RISK_MULT = float(os.getenv("EQUITY_PROTECT_LOSS5_RISK_MULT", "0.6"))
EQUITY_PROTECT_LOSS10_PAUSE_MIN = float(os.getenv("EQUITY_PROTECT_LOSS10_PAUSE_MIN", "45"))

# ---------- FİLTRELER ----------
MIN_VOLUME_24H_USDT = float(os.getenv("MIN_VOLUME_24H_USDT", "50_000_000"))
MAX_SPREAD_PCT = float(os.getenv("MAX_SPREAD_PCT", "0.012"))
MAX_FUNDING_RATE_ABS = float(os.getenv("MAX_FUNDING_RATE_ABS", "0.0008"))
MIN_ADX = float(os.getenv("MIN_ADX", "18"))

# ---------- ZAMAN BAZLI ÇIKIŞ ----------
TIME_BASED_EXIT_MINUTES = float(os.getenv("TIME_BASED_EXIT_MINUTES", "45"))
TIME_EXIT_MIN_PROGRESS_PCT = float(os.getenv("TIME_EXIT_MIN_PROGRESS_PCT", "0.3"))

# ---------- MTF ----------
MTF_WEIGHTS: Dict[str, float] = {
    "1m": 0.10,
    "5m": 0.15,
    "15m": 0.25,
    "1h": 0.25,
    "4h": 0.25,
}
MTF_CONFLICT_PENALTY = float(os.getenv("MTF_CONFLICT_PENALTY", "0.6"))

# ---------- ORDER FLOW ----------
ORDERFLOW_CVD_WEIGHT = float(os.getenv("ORDERFLOW_CVD_WEIGHT", "0.4"))
ORDERFLOW_ABSORPTION_WEIGHT = float(os.getenv("ORDERFLOW_ABSORPTION_WEIGHT", "1.2"))
