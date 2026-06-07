import pandas as pd
import numpy as np
import pytest
from crypto_bot.backtest.engine import backtest_ohlc


def _make_ohlc(n=300, base=100.0, volatility=2.0):
    """Generate a synthetic OHLC DataFrame."""
    np.random.seed(42)
    prices = base + np.cumsum(np.random.randn(n) * volatility)
    prices = np.maximum(prices, 1.0)
    data = {
        "open": prices,
        "high": prices + np.abs(np.random.randn(n)) * volatility,
        "low": prices - np.abs(np.random.randn(n)) * volatility,
        "close": prices + np.random.randn(n) * 0.5,
    }
    return pd.DataFrame(data)


def _always_long(df, idx):
    return {"side": "long", "score": 3.0}


def _always_short(df, idx):
    return {"side": "short", "score": -3.0}


def _never_trade(df, idx):
    return {"side": "none", "score": 0.0}


class TestBacktestOhlc:
    def test_returns_expected_keys(self):
        df = _make_ohlc(350)
        result = backtest_ohlc(df, _always_long)
        assert "total_return" in result
        assert "sharpe" in result
        assert "wins" in result
        assert "losses" in result
        assert "winrate" in result
        assert "trades" in result
        assert "equity_curve" in result

    def test_no_trades_strategy(self):
        df = _make_ohlc(350)
        result = backtest_ohlc(df, _never_trade)
        assert result["trades"] == 0
        assert result["wins"] == 0
        assert result["losses"] == 0
        assert result["winrate"] == 0

    def test_always_long_produces_trades(self):
        df = _make_ohlc(350)
        result = backtest_ohlc(df, _always_long)
        assert result["trades"] > 0

    def test_always_short_produces_trades(self):
        df = _make_ohlc(350)
        result = backtest_ohlc(df, _always_short)
        assert result["trades"] > 0

    def test_equity_curve_length(self):
        df = _make_ohlc(350)
        result = backtest_ohlc(df, _always_long)
        # Loop runs range(200, len(df)-1), appending once per iteration + 1 initial
        expected_len = 1 + (len(df) - 1 - 200)
        assert len(result["equity_curve"]) == expected_len

    def test_wins_plus_losses_equals_trades(self):
        df = _make_ohlc(350)
        result = backtest_ohlc(df, _always_long)
        assert result["wins"] + result["losses"] == result["trades"]

    def test_winrate_bounded(self):
        df = _make_ohlc(350)
        result = backtest_ohlc(df, _always_long)
        if result["trades"] > 0:
            assert 0.0 <= result["winrate"] <= 1.0
