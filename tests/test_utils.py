import math
import time
import pytest
from crypto_bot.utils import safe_float, clamp, now_ts, now_iso


class TestSafeFloat:
    def test_valid_int(self):
        assert safe_float(42) == 42.0

    def test_valid_float(self):
        assert safe_float(3.14) == 3.14

    def test_valid_string(self):
        assert safe_float("2.5") == 2.5

    def test_none_returns_default(self):
        assert safe_float(None) == 0.0
        assert safe_float(None, 99.0) == 99.0

    def test_non_numeric_string(self):
        assert safe_float("abc") == 0.0
        assert safe_float("abc", -1.0) == -1.0

    def test_inf_returns_default(self):
        assert safe_float(float("inf")) == 0.0
        assert safe_float(float("-inf")) == 0.0

    def test_nan_returns_default(self):
        assert safe_float(float("nan")) == 0.0

    def test_empty_string(self):
        assert safe_float("") == 0.0

    def test_bool_coercion(self):
        assert safe_float(True) == 1.0
        assert safe_float(False) == 0.0

    def test_negative(self):
        assert safe_float(-7.5) == -7.5

    def test_zero(self):
        assert safe_float(0) == 0.0


class TestClamp:
    def test_value_within_bounds(self):
        assert clamp(5.0, 0.0, 10.0) == 5.0

    def test_value_below_lower(self):
        assert clamp(-1.0, 0.0, 10.0) == 0.0

    def test_value_above_upper(self):
        assert clamp(15.0, 0.0, 10.0) == 10.0

    def test_value_at_lower_bound(self):
        assert clamp(0.0, 0.0, 10.0) == 0.0

    def test_value_at_upper_bound(self):
        assert clamp(10.0, 0.0, 10.0) == 10.0

    def test_negative_range(self):
        assert clamp(-5.0, -10.0, -1.0) == -5.0
        assert clamp(-15.0, -10.0, -1.0) == -10.0


class TestNowTs:
    def test_returns_float(self):
        result = now_ts()
        assert isinstance(result, float)

    def test_close_to_time(self):
        before = time.time()
        result = now_ts()
        after = time.time()
        assert before <= result <= after


class TestNowIso:
    def test_returns_string(self):
        result = now_iso()
        assert isinstance(result, str)

    def test_iso_format(self):
        result = now_iso()
        assert "T" in result
        assert "+" in result or "Z" in result or result.endswith("+00:00")
