# crypto_ultimate_v6.py
"""
Crypto Ultimate v9.0 - Ultimate Performance & ML Integration
All previous patches consolidated into v850_fix.
"""
from crypto_bot.patches.v860_mtf_neural_entry import apply_patch; apply_patch()

import asyncio
import sys
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager

# Backwards compatibility flags for Dockerfile smoke tests and build checks
APP_VERSION = "v8.4.16-stabilized-final"
app_version = APP_VERSION

# Önce tüm patch'leri temizle (except self)
for mod in list(sys.modules.keys()):
    if "crypto_v" in mod and mod != __name__:
        del sys.modules[mod]

# Yeni patch'i uygula
from crypto_bot.patches.v850_ultimate_fix import apply_v850_patches
apply_v850_patches()

# v860 MTF + Neural Entry + Reversal patch'ini uygula
from crypto_bot.patches import v860_mtf_neural_entry

# Mevcut WS ve diğer modülleri import et (çalışan WS korunacak)
try:
    from crypto_bot.ws.manager import start_ws
except ImportError:
    start_ws = None

try:
    from crypto_bot.ml.engine import ensure_model
except ImportError:
    ensure_model = None

from crypto_bot.api.routes_v850 import router as v850_router

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup
    if start_ws:
        asyncio.create_task(start_ws())
    if ensure_model:
        asyncio.create_task(ensure_model())
    yield
    # Shutdown

app = FastAPI(title="Crypto Ultimate v9.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
app.include_router(v850_router)

# ---------- INTEGRATED CODES FROM deepseek_python_20260523_a55c81.py ----------
# Reversal eşiği (mevcut skorun %70'i)
REVERSAL_THRESHOLD = 0.7

def should_reverse(current_side, new_side, current_score, new_score):
    if current_side == new_side: return False
    if current_side == "long" and new_side == "short":
        return new_score > abs(current_score) * REVERSAL_THRESHOLD
    if current_side == "short" and new_side == "long":
        return new_score > abs(current_score) * REVERSAL_THRESHOLD
    return False

# Export deepseek code to be globally accessible
sys.modules[__name__].REVERSAL_THRESHOLD = REVERSAL_THRESHOLD
sys.modules[__name__].should_reverse = should_reverse

__all__ = ["app", "APP_VERSION", "REVERSAL_THRESHOLD", "should_reverse"]

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
