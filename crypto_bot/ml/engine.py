import asyncio
import numpy as np
import tensorflow as tf
from ..app_state import APP_STATE
from ..config import MODEL_PATH, USE_ML_FILTER, ML_THRESHOLD_LONG, ML_THRESHOLD_SHORT

_model = None
_scaler = None

def _load_model_sync():
    global _model, _scaler
    try:
        _model = tf.keras.models.load_model(MODEL_PATH)
        # scaler JSON'dan yüklenebilir
        APP_STATE.tf_ready = True
    except Exception as e:
        APP_STATE.tf_last_error = str(e)
        _model = None

async def ensure_model():
    if not APP_STATE.tf_ready and _model is None:
        await asyncio.to_thread(_load_model_sync)

def predict(features: np.ndarray) -> float:
    if _model is None:
        return 0.5
    try:
        prob = _model.predict(features, verbose=0)[0][0]
        return float(prob)
    except:
        return 0.5

def ml_filter(score: float, ml_prob: float) -> float:
    if not USE_ML_FILTER:
        return score
    if ml_prob >= ML_THRESHOLD_LONG:
        return score + 2.0
    elif ml_prob <= ML_THRESHOLD_SHORT:
        return score - 2.0
    return score
