# signals/reversal.py
import numpy as np
from typing import Dict, Any, Optional

try:
    from app_state import APP_STATE
    from utils import safe_float
except ImportError:
    try:
        from ..app_state import APP_STATE
        from ..utils import safe_float
    except ImportError:
        # Fallback placeholders if needed for tests
        APP_STATE = None
        def safe_float(x, default=0.0):
            try: return float(x)
            except: return default

class ReversalDetector:
    """
    Trend dönüşlerini erken tespit etmek için divergence + momentum zayıflaması
    """
    @staticmethod
    def detect(df, position_side: str) -> Dict[str, Any]:
        if df is None or len(df) < 30:
            return {"signal": False, "confidence": 0.0, "reason": "insufficient_data"}

        # support both dict and pandas DataFrame
        if isinstance(df, dict):
            # Convert simple dict lists to np arrays
            close = np.array(df.get("close", []))
            rsi = np.array(df.get("rsi", [])) if "rsi" in df else None
            macd_hist = np.array(df.get("macd_hist", [])) if "macd_hist" in df else None
            adx = np.array(df.get("adx", [])) if "adx" in df else None
        else:
            close = df["close"].values
            rsi = df["rsi"].values if "rsi" in df.columns else None
            macd_hist = df["macd_hist"].values if "macd_hist" in df.columns else None
            adx = df["adx"].values if "adx" in df.columns else None

        # 1. RSI divergence (fiyat yeni dip yapıyor ama RSI yapmıyorsa – long için)
        if position_side == "long" and len(close) >= 20:
            price_lows = close[-20:]
            rsi_lows = rsi[-20:] if rsi is not None else None
            # basit divergence kontrolü
            if rsi_lows is not None and len(rsi_lows) >= 20:
                price_low_idx = np.argmin(price_lows)
                rsi_low_val = rsi_lows[price_low_idx]
                if price_lows[-1] < price_lows[price_low_idx] and rsi[-1] > rsi_low_val:
                    return {"signal": True, "confidence": 0.7, "reason": "rsi_bull_divergence"}

        # 2. MACD hist düşüş trendi (long için)
        if position_side == "long" and macd_hist is not None and len(macd_hist) >= 5:
            if len(macd_hist) >= 3 and macd_hist[-1] < macd_hist[-2] < macd_hist[-3]:
                return {"signal": True, "confidence": 0.6, "reason": "macd_hist_declining"}

        # 3. ADX düşüşü (trend zayıflıyor)
        if adx is not None and len(adx) >= 5:
            if adx[-1] < adx[-2] and adx[-1] < 20:
                return {"signal": True, "confidence": 0.5, "reason": "adx_weakening"}

        return {"signal": False, "confidence": 0.0, "reason": "none"}
