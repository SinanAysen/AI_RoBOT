import os
import pytest
from crypto_bot.config import env_float, env_int, env_bool


class TestEnvFloat:
    def test_default_when_unset(self):
        key = "_TEST_FLOAT_UNSET_ABC123"
        os.environ.pop(key, None)
        assert env_float(key, 3.14) == 3.14

    def test_reads_from_env(self):
        key = "_TEST_FLOAT_SET"
        os.environ[key] = "7.5"
        try:
            assert env_float(key, 0.0) == 7.5
        finally:
            del os.environ[key]

    def test_invalid_value_returns_default(self):
        key = "_TEST_FLOAT_INVALID"
        os.environ[key] = "not_a_number"
        try:
            assert env_float(key, 1.0) == 1.0
        finally:
            del os.environ[key]

    def test_negative_value(self):
        key = "_TEST_FLOAT_NEG"
        os.environ[key] = "-2.5"
        try:
            assert env_float(key, 0.0) == -2.5
        finally:
            del os.environ[key]


class TestEnvInt:
    def test_default_when_unset(self):
        key = "_TEST_INT_UNSET_ABC123"
        os.environ.pop(key, None)
        assert env_int(key, 42) == 42

    def test_reads_from_env(self):
        key = "_TEST_INT_SET"
        os.environ[key] = "10"
        try:
            assert env_int(key, 0) == 10
        finally:
            del os.environ[key]

    def test_invalid_value_returns_default(self):
        key = "_TEST_INT_INVALID"
        os.environ[key] = "xyz"
        try:
            assert env_int(key, 5) == 5
        finally:
            del os.environ[key]

    def test_float_string_returns_default(self):
        key = "_TEST_INT_FLOAT"
        os.environ[key] = "3.14"
        try:
            assert env_int(key, 0) == 0
        finally:
            del os.environ[key]


class TestEnvBool:
    @pytest.mark.parametrize("val", ["1", "true", "True", "TRUE", "yes", "on"])
    def test_truthy_values(self, val):
        key = "_TEST_BOOL_TRUE"
        os.environ[key] = val
        try:
            assert env_bool(key) is True
        finally:
            del os.environ[key]

    @pytest.mark.parametrize("val", ["0", "false", "False", "no", "off", ""])
    def test_falsy_values(self, val):
        key = "_TEST_BOOL_FALSE"
        os.environ[key] = val
        try:
            assert env_bool(key) is False
        finally:
            del os.environ[key]

    def test_default_false(self):
        key = "_TEST_BOOL_DEFAULT_F"
        os.environ.pop(key, None)
        assert env_bool(key) is False

    def test_default_true(self):
        key = "_TEST_BOOL_DEFAULT_T"
        os.environ.pop(key, None)
        assert env_bool(key, True) is True
