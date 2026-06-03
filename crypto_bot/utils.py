import math
import time
from typing import Any
from datetime import datetime, timezone

def safe_float(x: Any, default: float = 0.0) -> float:
    try:
        if x is None:
            return default
        v = float(x)
        if math.isfinite(v):
            return v
    except:
        pass
    return default

def clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))

def now_ts() -> float:
    return time.time()

def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()
