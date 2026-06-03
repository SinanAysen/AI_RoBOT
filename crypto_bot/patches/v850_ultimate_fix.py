# crypto_bot/patches/v850_ultimate_fix.py
import asyncio
import time
import json
import numpy as np
import pandas as pd
from collections import deque
from typing import Dict, List, Optional, Tuple, Any
from dataclasses import dataclass, field

try:
    from app_state import APP_STATE
except ImportError:
    from ..app_state import APP_STATE

try:
    from config import (
        USE_ML_FILTER, ML_THRESHOLD_LONG, ML_THRESHOLD_SHORT,
        BUY_THRESHOLD, SELL_THRESHOLD,
        RISK_PERCENT, USE_ATR_POSITION_SIZING, ATR_SL_MULTIPLIER,
        MAX_POSITION_USDT, MIN_POSITION_USDT, DEFAULT_LEVERAGE,
        MAX_OPEN_POSITIONS, TP_PERCENT_1, SL_PERCENT
    )
except ImportError:
    try:
         from ..config import (
              USE_ML_FILTER, ML_THRESHOLD_LONG, ML_THRESHOLD_SHORT,
              BUY_THRESHOLD, SELL_THRESHOLD,
              RISK_PERCENT, USE_ATR_POSITION_SIZING, ATR_SL_MULTIPLIER,
              MAX_POSITION_USDT, MIN_POSITION_USDT, DEFAULT_LEVERAGE,
              MAX_OPEN_POSITIONS, TP_PERCENT_1, SL_PERCENT
         )
    except ImportError:
         USE_ML_FILTER = True
         ML_THRESHOLD_LONG = 0.60
         ML_THRESHOLD_SHORT = 0.40
         BUY_THRESHOLD = 2.5
         SELL_THRESHOLD = -2.5
         RISK_PERCENT = 1.0
         USE_ATR_POSITION_SIZING = True
         ATR_SL_MULTIPLIER = 1.5
         MAX_POSITION_USDT = 200.0
         MIN_POSITION_USDT = 10.0
         DEFAULT_LEVERAGE = 5
         MAX_OPEN_POSITIONS = 2
         TP_PERCENT_1 = 1.2
         SL_PERCENT = 0.8

try:
    from config import CORRELATION_LIMIT
except ImportError:
    try:
        from ..config import CORRELATION_LIMIT
    except ImportError:
        CORRELATION_LIMIT = 0.7

try:
    from ledger import Ledger
except ImportError:
    try:
        from ..ledger import Ledger
    except ImportError:
        class Ledger:
            def record_open(self, *args, **kwargs): pass
            def record_close(self, *args, **kwargs): pass

# ---------- Helper to find functions dynamically ----------
def get_global_func(name: str):
    import sys
    for mod_name in ["crypto_ultimate_v6", "_combined_test"]:
        mod = sys.modules.get(mod_name)
        if mod is not None and hasattr(mod, name):
            return getattr(mod, name)
    return None

# ---------- 1. AKTİF ML ----------
try:
    import tensorflow as tf
    TF_AVAILABLE = True
except ImportError:
    TF_AVAILABLE = False

_model = None
_model_loaded = False

def load_ml_model():
    global _model, _model_loaded
    if not TF_AVAILABLE or not USE_ML_FILTER:
        return
    try:
        from config import MODEL_PATH
        _model = tf.keras.models.load_model(MODEL_PATH)
        _model_loaded = True
        APP_STATE.tf_ready = True
        APP_STATE.tf_last_error = ""
    except Exception as e:
        APP_STATE.tf_last_error = str(e)
        _model_loaded = False

def ml_predict(features: np.ndarray) -> float:
    if not _model_loaded:
        return 0.5
    try:
        prob = _model.predict(features, verbose=0)[0][0]
        return float(prob)
    except:
        return 0.5

# ---------- 2. FEATURE STORE (Cache + Worker) ----------
class IndicatorStore:
    def __init__(self, maxlen=500):
        self.cache: Dict[str, pd.DataFrame] = {}
        self.ring: Dict[str, deque] = {}
        self.lock = asyncio.Lock()
        self.maxlen = maxlen

    async def update(self, symbol: str, df: pd.DataFrame):
        async with self.lock:
            self.cache[symbol] = df.tail(self.maxlen)
            if symbol not in self.ring:
                self.ring[symbol] = deque(maxlen=self.maxlen)
            for _, row in df.tail(10).iterrows():
                self.ring[symbol].append(row.to_dict())

    def get(self, symbol: str) -> Optional[pd.DataFrame]:
        return self.cache.get(symbol)

indicator_store = IndicatorStore()

# ---------- 3. REVERSAL MEKANİZMASI ----------
REVERSAL_THRESHOLD = 0.7   # yeni sinyal şiddeti / mevcut pozisyon şiddeti oranı

def should_reverse(current_side: str, new_side: str, current_score: float, new_score: float) -> bool:
    if current_side == new_side:
        return False
    if current_side == "long" and new_side == "short":
        return new_score > abs(current_score) * REVERSAL_THRESHOLD
    if current_side == "short" and new_side == "long":
        return new_score > abs(current_score) * REVERSAL_THRESHOLD
    return False

# ---------- 4. MTF ÇATIŞMA YÖNETİMİ ----------
MTF_HIGHER_TFS = ["1h", "4h"]
MTF_LOWER_TFS = ["1m", "5m"]
MTF_CONFLICT_PENALTY = 0.5   # çatışma durumunda skor çarpanı

def mtf_conflict_penalty(mtf_scores: Dict[str, float]) -> float:
    higher_avg = np.mean([mtf_scores.get(tf, 0) for tf in MTF_HIGHER_TFS]) if mtf_scores else 0
    lower_avg = np.mean([mtf_scores.get(tf, 0) for tf in MTF_LOWER_TFS]) if mtf_scores else 0
    if higher_avg * lower_avg < 0:   # zıt işaret
        return MTF_CONFLICT_PENALTY
    return 1.0

# ---------- 5. GELİŞMİŞ ORDER FLOW ----------
def compute_order_flow(df: pd.DataFrame) -> Dict[str, float]:
    if df is None or len(df) < 5:
        return {"taker_delta": 0, "cvd": 0, "absorption": 0}
    
    # ensure required columns exist
    for col in ["taker_buy_base", "volume", "close"]:
        if col not in df.columns:
            return {"taker_delta": 0, "cvd": 0, "absorption": 0}

    delta = df["taker_buy_base"] - (df["volume"] - df["taker_buy_base"])
    cvd = delta.cumsum().iloc[-1]
    cvd_slope = cvd - delta.cumsum().iloc[-6] if len(delta) >= 6 else 0
    absorption = 0
    
    close_pct = df["close"].pct_change()
    if len(close_pct) > 0:
        if cvd_slope > 0 and close_pct.iloc[-1] < 0:
            absorption = 1   # buy absorption
        elif cvd_slope < 0 and close_pct.iloc[-1] > 0:
            absorption = -1  # sell absorption
            
    return {"taker_delta": delta.iloc[-1], "cvd": cvd, "cvd_slope": cvd_slope, "absorption": absorption}

# ---------- 6. DİNAMİK RİSK (ATR + Korelasyon) ----------
def dynamic_position_size(price: float, atr: float, side: str, equity: float, open_positions: dict) -> float:
    base_risk = RISK_PERCENT / 100.0
    if USE_ATR_POSITION_SIZING and atr > 0:
        sl_distance = atr * ATR_SL_MULTIPLIER
    else:
        sl_distance = price * (SL_PERCENT / 100.0)
    if sl_distance <= 0:
        return 0.0
    risk_amount = equity * base_risk
    position_value = (risk_amount / sl_distance) * price
    position_value = min(position_value, MAX_POSITION_USDT)
    position_value = max(position_value, MIN_POSITION_USDT)

    # Korelasyon düzeltmesi
    corr_penalty = 1.0
    if len(open_positions) > 0:
        # basit: her açık pozisyon için %15 azalt
        corr_penalty = max(0.5, 1.0 - 0.15 * len(open_positions))
    position_value *= corr_penalty

    return position_value / price

# ---------- 7. KAYIP ÖNLEYİCİ TRAIL (Loss Prevention Trail) ----------
def loss_prevention_trail(entry: float, current: float, side: str, loss_threshold: float = 0.005) -> Optional[float]:
    """
    Zarar threshold'u aşıldığında stop'u entry'nin hemen üzerine/altına koyar.
    loss_threshold: %0.5 (0.005)
    """
    move_pct = (current - entry) / entry if side == "long" else (entry - current) / entry
    if move_pct < -loss_threshold:   # zarar eşiği aşıldı
        if side == "long":
            return entry * (1 + loss_threshold * 0.5)   # entry + yarısı
        else:
            return entry * (1 - loss_threshold * 0.5)
    return None

# ---------- 9. PATCH: process_signal override ----------
_original_process_signal = None

def patched_process_signal(symbol: str, df: pd.DataFrame):
    global _original_process_signal
    if _original_process_signal is None:
        _original_process_signal = get_global_func("process_signal")
        if _original_process_signal is None:
            # fallback mock
            return {"final_score": 0.0, "side": "none"}, "hold"

    price = float(df["close"].iloc[-1])
    # 1. ML prediction
    ml_prob = 0.5
    if USE_ML_FILTER and _model_loaded:
        # özellik vektörü oluştur (basit)
        features = np.array([[
            df["rsi"].iloc[-1] if "rsi" in df.columns else 50,
            df["macd_hist"].iloc[-1] if "macd_hist" in df.columns else 0,
            df["adx"].iloc[-1] if "adx" in df.columns else 20,
            df["volume_ratio"].iloc[-1] if "volume_ratio" in df.columns else 1.0,
            (df["atr"].iloc[-1] if "atr" in df.columns else 0.0) / price
        ]])
        ml_prob = ml_predict(features)

    # 2. Mevcut sinyali al
    sig, action = _original_process_signal(symbol, df)
    final_score = sig.get("final_score", 0)

    # 3. ML etkisini ekle
    if ml_prob >= ML_THRESHOLD_LONG:
        final_score += 2.0
    elif ml_prob <= ML_THRESHOLD_SHORT:
        final_score -= 2.0

    # 4. MTF çatışma cezası (mtf_scores dict gelmeli)
    mtf_scores = sig.get("mtf_scores", {})
    penalty = mtf_conflict_penalty(mtf_scores)
    final_score *= penalty

    # 5. Order flow ekle
    of = compute_order_flow(df)
    final_score += of["absorption"] * 1.5

    side = "long" if final_score >= BUY_THRESHOLD else "short" if final_score <= SELL_THRESHOLD else "none"

    # 6. Reversal kontrolü
    pos = APP_STATE.open_positions.get(symbol)
    if pos and action == "hold" and side != "none" and side != pos.get("side"):
        current_score = pos.get("entry_score", 0)
        if should_reverse(pos["side"], side, current_score, final_score):
            close_position = get_global_func("close_position")
            open_position = get_global_func("open_position")
            # pozisyonu kapat
            if close_position:
                close_position(symbol, pos["side"], price, 1.0, "reversal")
            # yeni pozisyonu aç
            if open_position:
                action = open_position(symbol, side, price, "reversal_signal", {"final_score": final_score})
            sig["side"] = side
            sig["final_score"] = final_score
            return sig, action

    # 7. Kayıp önleyici stop
    if pos and action == "hold":
        new_sl = loss_prevention_trail(pos["entry_price"], price, pos["side"])
        if new_sl:
            # stop'u güncelle
            key = "long_sl" if pos["side"] == "long" else "short_sl"
            APP_STATE.open_positions[symbol][key] = new_sl
            sig["decision_reasons"] = sig.get("decision_reasons", []) + ["loss_prevention_trail_activated"]

    sig["final_score"] = final_score
    sig["side"] = side
    return sig, action

# ---------- 10. PATCH: open_position override (dinamik risk) ----------
_original_open_position = None

def patched_open_position(symbol: str, side: str, price: float, reason: str, meta: dict):
    global _original_open_position
    if _original_open_position is None:
        _original_open_position = get_global_func("open_position")

    # Açık pozisyon sayısını kontrol et
    if len(APP_STATE.open_positions) >= MAX_OPEN_POSITIONS:
        return "max_positions"

    df = indicator_store.get(symbol)
    atr = df["atr"].iloc[-1] if df is not None and "atr" in df.columns else 0.0
    equity = 1000 + APP_STATE.stats.get("realized_pnl", 0.0)  # basit equity
    qty = dynamic_position_size(price, atr, side, equity, APP_STATE.open_positions)
    if qty <= 0:
        return "invalid_qty"

    # Orijinal open_position varsa onu çağırıp state yazmasını sağlayalım
    if _original_open_position:
        res = _original_open_position(symbol, side, price, reason, meta)
    else:
        res = f"{side}_open"

    # Orijinal open_position'a ek destek olarak state yaz (paper trading)
    pos_key = "long" if side == "long" else "short"
    APP_STATE.open_positions[symbol] = {
        "side": side,
        "entry_price": price,
        "qty": qty,
        "entry_score": meta.get("final_score", 0),
        "entry_time": time.time(),
        "tp1": price * (1 + TP_PERCENT_1/100) if side == "long" else price * (1 - TP_PERCENT_1/100),
        "sl": price * (1 - SL_PERCENT/100) if side == "long" else price * (1 + SL_PERCENT/100),
        "trail_sl": price * (1 - SL_PERCENT/100) if side == "long" else price * (1 + SL_PERCENT/100),
    }
    APP_STATE.stats["opens"] = APP_STATE.stats.get("opens", 0) + 1
    # ledger kaydı
    try:
        Ledger().record_open(symbol, side, qty, price, ts=int(time.time()*1000), score=meta.get("final_score",0))
    except Exception:
        pass
    return res

# ---------- 11. Apply all patches ----------
def apply_v850_patches():
    import sys
    # Monkey patch all matches dynamically on import or startup
    for name in ["crypto_ultimate_v6", "_combined_test"]:
        mod = sys.modules.get(name)
        if mod is not None:
            global _original_process_signal, _original_open_position
            if hasattr(mod, 'process_signal') and mod.process_signal != patched_process_signal:
                _original_process_signal = mod.process_signal
                mod.process_signal = patched_process_signal
                print(f"[v850] Patched process_signal dynamically on module: {name}")
            if hasattr(mod, 'open_position') and mod.open_position != patched_open_position:
                _original_open_position = mod.open_position
                mod.open_position = patched_open_position
                print(f"[v850] Patched open_position dynamically on module: {name}")
    # ML model yükle
    load_ml_model()
    print("[v850] Ultimate fix patches applied. ML active, reversal ready, dynamic risk on.")

# Eğer doğrudan çalıştırılırsa
if __name__ == "__main__":
    apply_v850_patches()
