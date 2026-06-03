import pytest
from crypto_bot.risk.manager import calculate_position_size, check_drawdown
from crypto_bot.app_state import APP_STATE

def test_calculate_position_size():
    # Test position sizing calculation
    size = calculate_position_size(
        price=100.0,
        atr=2.0,
        side="long",
        equity=1000.0
    )
    # ATR Sizing: (equity * 0.01) / (atr * 1.5) * price = 10 / 3 * 100 which exceeds max usdt limits
    # So capped and sized correctly
    assert size > 0.0
    assert isinstance(size, float)

def test_check_drawdown():
    # Reset pause state
    APP_STATE.bot_paused = False
    
    # Under limit
    res = check_drawdown(900.0, 1000.0)
    assert res is True
    assert APP_STATE.bot_paused is False

    # Over limit (MAX_DRAWDOWN_TOTAL = 25%)
    res2 = check_drawdown(700.0, 1000.0) # 30% drawdown
    assert res2 is False
    assert APP_STATE.bot_paused is True
    assert "drawdown" in APP_STATE.pause_reason
