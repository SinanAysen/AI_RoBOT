import math
from ..app_state import APP_STATE
from ..config import (
    RISK_PERCENT, 
    USE_ATR_POSITION_SIZING, 
    ATR_SL_MULTIPLIER, 
    MAX_POSITION_USDT, 
    MIN_POSITION_USDT, 
    DEFAULT_LEVERAGE,
    SL_PERCENT,
    MAX_DRAWDOWN_TOTAL
)

def calculate_position_size(price: float, atr: float, side: str, equity: float) -> float:
    risk_fraction = RISK_PERCENT / 100.0
    if USE_ATR_POSITION_SIZING and atr > 0:
        sl_distance = atr * ATR_SL_MULTIPLIER
    else:
        sl_distance = price * (SL_PERCENT / 100.0)
    if sl_distance <= 0:
        return 0.0
    risk_amount = equity * risk_fraction
    position_value = (risk_amount / sl_distance) * price
    position_value = min(position_value, MAX_POSITION_USDT)
    position_value = max(position_value, MIN_POSITION_USDT)
    return position_value / price

def check_drawdown(equity: float, peak: float) -> bool:
    dd = (peak - equity) / peak * 100 if peak else 0
    if dd >= MAX_DRAWDOWN_TOTAL:
        APP_STATE.bot_paused = True
        APP_STATE.pause_reason = f"drawdown_{dd:.1f}%"
        return False
    return True
