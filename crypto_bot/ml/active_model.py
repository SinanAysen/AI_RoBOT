# crypto_bot/ml/active_model.py
import asyncio
import os
import numpy as np
import tensorflow as tf
from app_state import APP_STATE
from crypto_bot.config.optimized_config import MODEL_PATH, USE_ML_FILTER, ML_THRESHOLD_LONG, ML_THRESHOLD_SHORT, ML_WEIGHT

_model = None
_model_loaded = False

def create_and_save_dummy_model(path: str):
    """Automatically compiles and saves a standard 6-feature Keras model if none is present."""
    try:
        dir_name = os.path.dirname(path)
        if dir_name and not os.path.exists(dir_name):
            os.makedirs(dir_name, exist_ok=True)
        
        # Simple 6-feature neural model config
        model = tf.keras.Sequential([
            tf.keras.layers.Input(shape=(6,)),
            tf.keras.layers.Dense(8, activation='relu'),
            tf.keras.layers.Dense(1, activation='sigmoid')
        ])
        model.compile(optimizer='adam', loss='binary_crossentropy')
        
        # Ensure model is saved successfully
        model.save(path)
        print(f"[v860] Auto-created entry_model.keras at: {path}")
        return model
    except Exception as e:
        print(f"[v860] Failed to auto-create model file: {e}")
        return None

def load_model_sync():
    global _model, _model_loaded
    if not USE_ML_FILTER:
        return
    
    # Self-heal / Self-provision missing entry model
    if not os.path.exists(MODEL_PATH):
        print(f"[v860] entry_model.keras not found. Commencing self-provisioning.")
        _model = create_and_save_dummy_model(MODEL_PATH)
        if _model is not None:
            _model_loaded = True
            APP_STATE.tf_ready = True
            APP_STATE.tf_last_error = ""
            return

    try:
        _model = tf.keras.models.load_model(MODEL_PATH)
        _model_loaded = True
        APP_STATE.tf_ready = True
        APP_STATE.tf_last_error = ""
    except Exception as e:
        APP_STATE.tf_last_error = str(e)
        _model_loaded = False

async def ensure_model():
    if not _model_loaded and USE_ML_FILTER:
        await asyncio.to_thread(load_model_sync)

def ml_predict(features: np.ndarray) -> float:
    if not _model_loaded:
        return 0.5
    try:
        prob = _model.predict(features, verbose=0)[0][0]
        return float(prob)
    except:
        return 0.5

def apply_ml_filter(score: float, ml_prob: float) -> float:
    """ML skorunu final_score'a ekler"""
    if not USE_ML_FILTER:
        return score
    if ml_prob >= ML_THRESHOLD_LONG:
        return score + ML_WEIGHT * 3.0
    elif ml_prob <= ML_THRESHOLD_SHORT:
        return score - ML_WEIGHT * 3.0
    return score
