import pytest
import importlib
import crypto_bot.app_state as app_state_mod


def _fresh_state():
    """Create a fresh APP_STATE instance by calling the class constructor."""
    # The module shadows the class name with an instance:
    #   class APP_STATE: ...
    #   APP_STATE = APP_STATE()
    # Reload the module to access the class before it's shadowed.
    mod = importlib.reload(app_state_mod)
    return mod.APP_STATE


class TestAppState:
    def test_default_symbol(self):
        s = _fresh_state()
        assert s.symbol == "BTCUSDT"

    def test_default_price(self):
        s = _fresh_state()
        assert s.price == 0.0

    def test_default_bot_paused(self):
        s = _fresh_state()
        assert s.bot_paused is True

    def test_default_ws_online(self):
        s = _fresh_state()
        assert s.ws_online is False

    def test_default_trading_enabled(self):
        s = _fresh_state()
        assert s.trading_enabled is False

    def test_version_format(self):
        s = _fresh_state()
        assert s.version.startswith("v")

    def test_open_positions_default_empty(self):
        s = _fresh_state()
        assert s.open_positions == {}

    def test_closed_trades_default_empty(self):
        s = _fresh_state()
        assert s.closed_trades == []

    def test_stats_default_keys(self):
        s = _fresh_state()
        for key in ("opens", "closes", "wins", "losses", "realized_pnl"):
            assert key in s.stats

    def test_ws_offline_guard_needed_no_price(self):
        s = _fresh_state()
        s.ws_status = {"status": "offline"}
        s.price = 0.0
        assert s.ws_offline_guard_needed() is False

    def test_ws_offline_guard_needed_has_price(self):
        s = _fresh_state()
        s.ws_status = {"status": "offline"}
        s.price = 50000.0
        assert s.ws_offline_guard_needed() is True

    def test_ws_offline_guard_not_needed_when_live(self):
        s = _fresh_state()
        s.ws_status = {"status": "live"}
        s.price = 50000.0
        assert s.ws_offline_guard_needed() is False

    def test_pause_reason_mutable(self):
        s = _fresh_state()
        s.pause_reason = "test_pause"
        assert s.pause_reason == "test_pause"

    def test_radar_symbols_default_empty(self):
        s = _fresh_state()
        assert s.radar_symbols == []
