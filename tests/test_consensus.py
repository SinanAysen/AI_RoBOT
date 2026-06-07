import pandas as pd
import pytest
from crypto_bot.signals.consensus import consensus_score, process_signal
from crypto_bot.app_state import APP_STATE


def _make_df(n=30, close_trend="up", rsi_val=55.0):
    """Build a pandas DataFrame for consensus tests (len(df) returns row count)."""
    if close_trend == "up":
        close = [100.0 + i * 0.5 for i in range(n)]
    elif close_trend == "down":
        close = [100.0 - i * 0.5 for i in range(n)]
    else:
        close = [100.0] * n
    data = {"close": close, "rsi": [rsi_val] * n}
    return pd.DataFrame(data)


class TestConsensusScore:
    def test_returns_zero_on_none(self):
        assert consensus_score(None) == 0.0

    def test_returns_zero_on_short_data(self):
        df = pd.DataFrame({"close": [100.0] * 5, "rsi": [50.0] * 5})
        assert consensus_score(df) == 0.0

    def test_positive_score_uptrend_high_rsi(self):
        df = _make_df(30, close_trend="up", rsi_val=65.0)
        score = consensus_score(df)
        # close[-1] > close[-2] → +1.0, rsi > 60 → +1.5 = 2.5
        assert score == pytest.approx(2.5)

    def test_negative_score_downtrend_low_rsi(self):
        df = _make_df(30, close_trend="down", rsi_val=35.0)
        score = consensus_score(df)
        # close[-1] < close[-2] → -1.0, rsi < 40 → -1.5 = -2.5
        assert score == pytest.approx(-2.5)

    def test_mixed_uptrend_mid_rsi(self):
        df = _make_df(30, close_trend="up", rsi_val=50.0)
        score = consensus_score(df)
        # close[-1] > close[-2] → +1.0, rsi between 40 and 60 → 0
        assert score == pytest.approx(1.0)

    def test_no_rsi_column(self):
        df = pd.DataFrame({"close": [100.0 + i for i in range(30)]})
        score = consensus_score(df)
        # Only trend component, no RSI
        assert score == pytest.approx(1.0)


class TestProcessSignal:
    def setup_method(self):
        APP_STATE.open_positions = {}
        APP_STATE.last_action = "idle"

    def test_hold_when_no_positions(self):
        df = _make_df(30, close_trend="up", rsi_val=50.0)
        sig, action = process_signal("BTCUSDT", df)
        assert sig["symbol"] == "BTCUSDT"
        assert isinstance(sig["score"], float)
        assert action == "hold"

    def test_long_side_signal(self):
        df = _make_df(30, close_trend="up", rsi_val=65.0)
        sig, _ = process_signal("BTCUSDT", df)
        assert sig["side"] == "long"

    def test_short_side_signal(self):
        df = _make_df(30, close_trend="down", rsi_val=35.0)
        sig, _ = process_signal("BTCUSDT", df)
        assert sig["side"] == "short"

    def test_none_side_when_score_neutral(self):
        df = _make_df(30, close_trend="up", rsi_val=50.0)
        sig, _ = process_signal("BTCUSDT", df)
        # score = 1.0, below threshold of 2.0
        assert sig["side"] == "none"
