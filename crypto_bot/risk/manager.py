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
from ..shared.position_sizing import calculate_position_size as _shared_calculate


def calculate_position_size(price: float, atr: float, side: str, equity: float) -> float:
    return _shared_calculate(
        price, atr, side, equity,
        risk_percent=RISK_PERCENT,
        use_atr=USE_ATR_POSITION_SIZING,
        atr_sl_multiplier=ATR_SL_MULTIPLIER,
        sl_percent=SL_PERCENT,
        max_position_usdt=MAX_POSITION_USDT,
        min_position_usdt=MIN_POSITION_USDT,
    )


def check_drawdown(equity: float, peak: float) -> bool:
    dd = (peak - equity) / peak * 100 if peak else 0
    if dd >= MAX_DRAWDOWN_TOTAL:
        APP_STATE.bot_paused = True
        APP_STATE.pause_reason = f"drawdown_{dd:.1f}%"
        return False
    return True
