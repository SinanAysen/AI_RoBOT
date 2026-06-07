import numpy as np
import pandas as pd
import pytest
from crypto_bot.signals.reversal import ReversalDetector


def _make_df(n=50, close_start=100.0, trend="flat", include_rsi=True,
             include_macd_hist=True, include_adx=True):
    """Build a pandas DataFrame for ReversalDetector tests (len(df) returns row count)."""
    close = [close_start + i * (0.5 if trend == "up" else (-0.5 if trend == "down" else 0))
             for i in range(n)]
    data = {"close": close}
    if include_rsi:
        data["rsi"] = [50.0 + (i % 10 - 5) for i in range(n)]
    if include_macd_hist:
        data["macd_hist"] = [0.1 * (i % 6 - 3) for i in range(n)]
    if include_adx:
        data["adx"] = [25.0 - 0.1 * i for i in range(n)]
    return pd.DataFrame(data)


class TestReversalDetector:
    def test_insufficient_data(self):
        df = pd.DataFrame({"close": [100.0] * 10})
        result = ReversalDetector.detect(df, "long")
        assert result["signal"] is False
        assert result["reason"] == "insufficient_data"

    def test_none_data(self):
        result = ReversalDetector.detect(None, "long")
        assert result["signal"] is False

    def test_no_signal_on_neutral_data(self):
        df = _make_df(50, trend="flat", include_macd_hist=False, include_adx=False)
        df["rsi"] = [50.0] * 50
        result = ReversalDetector.detect(df, "long")
        assert isinstance(result, dict)
        assert "signal" in result

    def test_macd_hist_declining_triggers_long_reversal(self):
        df = _make_df(50, trend="flat", include_rsi=False, include_adx=False)
        # Override MACD with declining values at the end
        df["macd_hist"] = [0.5] * 47 + [0.3, 0.2, 0.1]
        result = ReversalDetector.detect(df, "long")
        assert result["signal"] is True
        assert result["reason"] == "macd_hist_declining"
        assert result["confidence"] == 0.6

    def test_adx_weakening_triggers_reversal(self):
        df = _make_df(50, trend="flat", include_rsi=False, include_macd_hist=False)
        # ADX below 20 and declining at the end
        df["adx"] = [25.0] * 48 + [19.0, 15.0]
        result = ReversalDetector.detect(df, "long")
        assert result["signal"] is True
        assert result["reason"] == "adx_weakening"
        assert result["confidence"] == 0.5

    def test_adx_not_weakening_when_above_20(self):
        df = _make_df(50, trend="flat", include_rsi=False, include_macd_hist=False)
        df["adx"] = [30.0] * 48 + [25.0, 22.0]
        result = ReversalDetector.detect(df, "long")
        assert result["signal"] is False

    def test_short_side_no_rsi_divergence(self):
        df = _make_df(50, trend="down", include_macd_hist=False, include_adx=False)
        result = ReversalDetector.detect(df, "short")
        assert isinstance(result, dict)

    def test_returns_dict_with_expected_keys(self):
        df = _make_df(50)
        result = ReversalDetector.detect(df, "long")
        assert "signal" in result
        assert "confidence" in result
        assert "reason" in result
