"""Unified position sizing logic.

Previously duplicated across:
  - crypto_bot/risk/manager.py (calculate_position_size)
  - crypto_bot/patches/v850_ultimate_fix.py (dynamic_position_size)
"""
from typing import Dict, Any


def calculate_position_size(
    price: float,
    atr: float,
    side: str,
    equity: float,
    *,
    risk_percent: float = 1.0,
    use_atr: bool = True,
    atr_sl_multiplier: float = 1.5,
    sl_percent: float = 0.8,
    max_position_usdt: float = 200.0,
    min_position_usdt: float = 10.0,
    open_positions: Dict[str, Any] | None = None,
    correlation_penalty_per_position: float = 0.0,
) -> float:
    """Calculate position size in base asset units.

    Parameters
    ----------
    price : current market price
    atr : Average True Range value (0 disables ATR-based sizing)
    side : "long" or "short" (reserved for future directional adjustments)
    equity : account equity in quote currency
    risk_percent : percentage of equity to risk per trade
    use_atr : whether to use ATR for stop-loss distance
    atr_sl_multiplier : ATR multiplier for stop distance
    sl_percent : fallback SL as percentage of price when ATR is disabled
    max_position_usdt : hard cap on position value
    min_position_usdt : minimum position value
    open_positions : dict of currently open positions (for correlation penalty)
    correlation_penalty_per_position : reduce size by this fraction per open position
    """
    risk_fraction = risk_percent / 100.0

    if use_atr and atr > 0:
        sl_distance = atr * atr_sl_multiplier
    else:
        sl_distance = price * (sl_percent / 100.0)

    if sl_distance <= 0:
        return 0.0

    risk_amount = equity * risk_fraction
    position_value = (risk_amount / sl_distance) * price
    position_value = min(position_value, max_position_usdt)
    position_value = max(position_value, min_position_usdt)

    # Correlation penalty: reduce size when other positions are open
    if open_positions and correlation_penalty_per_position > 0:
        penalty = max(0.5, 1.0 - correlation_penalty_per_position * len(open_positions))
        position_value *= penalty

    return position_value / price
