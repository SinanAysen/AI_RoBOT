"""Unified environment variable parsing helpers.

Previously duplicated across:
  - crypto_bot/config.py (env_float, env_int, env_bool)
  - app/core/settings.py (_float_env, _int_env, _bool_env)
  - crypto_bot/config/optimized_config.py (inline float(os.getenv(...)))
"""
import os


def env_float(key: str, default: float) -> float:
    """Parse an environment variable as float, returning default on failure."""
    try:
        return float(os.getenv(key, str(default)))
    except (TypeError, ValueError):
        return float(default)


def env_int(key: str, default: int) -> int:
    """Parse an environment variable as int, returning default on failure."""
    try:
        return int(float(os.getenv(key, str(default))))
    except (TypeError, ValueError):
        return int(default)


def env_bool(key: str, default: bool = False) -> bool:
    """Parse an environment variable as bool (truthy: 1/true/yes/on/y)."""
    raw = os.getenv(key)
    if raw is None:
        return bool(default)
    return raw.strip().lower() in {"1", "true", "yes", "on", "y"}
