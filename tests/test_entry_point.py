import pytest
from crypto_bot.signals.entry_point import calculate_limit_entry


class TestCalculateLimitEntry:
    def test_long_with_support(self):
        structure = {"nearest_support": {"price": 99.0}}
        entry, reason = calculate_limit_entry("BTCUSDT", "long", 100.0, structure)
        expected = round(99.0 * 1.001 / 0.01) * 0.01
        assert entry == pytest.approx(expected, abs=0.01)
        assert "limit_buy_near_support" in reason

    def test_long_without_support(self):
        structure = {}
        entry, reason = calculate_limit_entry("BTCUSDT", "long", 100.0, structure)
        assert entry == pytest.approx(100.0, abs=0.01)
        assert reason == "market_order_no_support"

    def test_long_support_above_current(self):
        structure = {"nearest_support": {"price": 105.0}}
        entry, reason = calculate_limit_entry("BTCUSDT", "long", 100.0, structure)
        assert entry == pytest.approx(100.0, abs=0.01)
        assert reason == "market_order_no_support"

    def test_short_with_resistance(self):
        structure = {"nearest_resistance": {"price": 110.0}}
        entry, reason = calculate_limit_entry("BTCUSDT", "short", 100.0, structure)
        expected = round(110.0 * 0.999 / 0.01) * 0.01
        assert entry == pytest.approx(expected, abs=0.01)
        assert "limit_sell_near_resistance" in reason

    def test_short_without_resistance(self):
        structure = {}
        entry, reason = calculate_limit_entry("BTCUSDT", "short", 100.0, structure)
        assert entry == pytest.approx(100.0, abs=0.01)
        assert reason == "market_order_no_resistance"

    def test_short_resistance_below_current(self):
        structure = {"nearest_resistance": {"price": 95.0}}
        entry, reason = calculate_limit_entry("BTCUSDT", "short", 100.0, structure)
        assert entry == pytest.approx(100.0, abs=0.01)
        assert reason == "market_order_no_resistance"

    def test_tick_size_usdt_pair(self):
        structure = {"nearest_support": {"price": 99.123456}}
        entry, _ = calculate_limit_entry("ETHUSDT", "long", 100.0, structure)
        # USDT pair: tick_size = 0.01, so should be rounded to 2 decimals
        assert entry == round(entry, 2)

    def test_tick_size_non_usdt_pair(self):
        structure = {"nearest_support": {"price": 0.0001234}}
        entry, _ = calculate_limit_entry("BTCETH", "long", 0.0002, structure)
        # Non-USDT: tick_size = 0.00001
        assert entry == round(entry / 0.00001) * 0.00001
