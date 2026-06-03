import numpy as np
import tensorflow as tf
from pathlib import Path
from typing import Dict, Any
from app_state import APP_STATE
from strategy.feature_logger import log_tf_inference

MODEL_DIR = Path("output/tf_models")

class TFEnsemble:
    def __init__(self):
        self.entry_conf = None
        self.reversal_prob = None
        self.quality_reg = None
        self.pnl_reg = None
        self.feature_cols = [
            "score", "buy_threshold", "sell_threshold", "price",
            "ema_gap", "adx", "rsi", "macd_hist", "momentum_expansion",
            "bb_width", "atr_pct", "volume_ratio", "oi_change",
            "ml_confidence_x10", "neural_convergence", "expected_R",
            "support_distance", "resistance_distance", "is_squeeze",
            "volume_spike", "position_side"
        ]

    def load(self):
        if not MODEL_DIR.exists():
            APP_STATE.tf_last_error = f"Model directory {MODEL_DIR} not found"
            return
        try:
            import tensorflow as tf
            import numpy as np
            self.entry_conf = tf.keras.models.load_model(MODEL_DIR / "entry_conf_clf.keras", compile=False)
            self.reversal_prob = tf.keras.models.load_model(MODEL_DIR / "reversal_prob_clf.keras", compile=False)
            self.quality_reg = tf.keras.models.load_model(MODEL_DIR / "quality_reg.keras", compile=False)
            self.pnl_reg = tf.keras.models.load_model(MODEL_DIR / "pnl_reg.keras", compile=False)
            APP_STATE.tf_ready = True
        except ImportError:
            APP_STATE.tf_ready = False
            APP_STATE.tf_last_error = "tensorflow or numpy not installed"
        except Exception as e:
            APP_STATE.tf_ready = False
            APP_STATE.tf_last_error = str(e)

    def _vectorize(self, ctx: Dict[str, Any]) -> np.ndarray:
        row = np.array([float(ctx.get(k, 0.0) or 0.0) for k in self.feature_cols], dtype=np.float32)
        return row.reshape(1, -1)

    def predict(self, ctx: Dict[str, Any]) -> Dict[str, float]:
        if not APP_STATE.tf_ready:
            return {}
        try:
            x = self._vectorize(ctx)
            entry_conf = float(self.entry_conf.predict(x, verbose=0)[0][0])
            reversal_prob = float(self.reversal_prob.predict(x, verbose=0)[0][0])
            quality = float(self.quality_reg.predict(x, verbose=0)[0][0])
            pnl = float(self.pnl_reg.predict(x, verbose=0)[0][0])
            out = {
                "entry_confidence": entry_conf,
                "reversal_probability": reversal_prob,
                "quality_score": quality,
                "expected_pnl": pnl,
            }
            APP_STATE.tf_outputs = out
            APP_STATE.tf_last_infer_at = float(__import__("time").time())
            log_tf_inference(event_id=str(ctx.get("symbol", "AUTO")), tf_out=out, ctx=ctx)
            return out
        except Exception as e:
            APP_STATE.tf_last_error = str(e)
            return {}

tf_ensemble = TFEnsemble()
