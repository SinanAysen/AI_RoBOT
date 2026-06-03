# crypto_bot/patches/v860_mtf_neural_entry.py
"""
Bu patch, mevcut botun process_signal ve open_position fonksiyonlarını
MTF analizi, nöral model ve destek/direnç limit entry ile güçlendirir.
Ayrıca deepseek_python_20260523_a55c81.py reversal eşiği entegre edilmiştir.
"""
import sys
import asyncio
import time
import numpy as np
from typing import Dict, Any

# Reversal eşiği (mevcut skorun %70'i)
REVERSAL_THRESHOLD = 0.7

def should_reverse(current_side, new_side, current_score, new_score):
    if current_side == new_side: return False
    if current_side == "long" and new_side == "short":
        return new_score > abs(current_score) * REVERSAL_THRESHOLD
    if current_side == "short" and new_side == "long":
        return new_score > abs(current_score) * REVERSAL_THRESHOLD
    return False

# Mevcut fonksiyonları sakla
_original_process_signal = None
_original_open_position = None

def apply_patch():
    global _original_process_signal, _original_open_position
    
    # Dynamic search for original functions
    for mod_name in ["_combined_test", "crypto_ultimate_v6"]:
        mod = sys.modules.get(mod_name)
        if mod is not None:
            if hasattr(mod, "process_signal") and _original_process_signal is None:
                _original_process_signal = getattr(mod, "process_signal")
            if hasattr(mod, "open_position") and _original_open_position is None:
                _original_open_position = getattr(mod, "open_position")
    
    if _original_process_signal is None:
        try:
            from crypto_bot.signals.consensus import process_signal
            _original_process_signal = process_signal
        except ImportError:
            def dummy_process_signal(symbol, df):
                return {"final_score": 0.0}, "hold"
            _original_process_signal = dummy_process_signal
            
    if _original_open_position is None:
        try:
            from crypto_bot.execution.live import open_position
            _original_open_position = open_position
        except ImportError:
            def dummy_open_position(symbol, side, price, reason, meta):
                return "opened"
            _original_open_position = dummy_open_position
    
    # Yeni modülleri import et
    from crypto_bot.signals.mtf import mtf_breakdown
    from crypto_bot.signals.entry_point import calculate_limit_entry
    from crypto_bot.ml.active_model import ml_predict, apply_ml_filter, ensure_model
    
    # Market structure search
    try:
        from crypto_bot.signals.structure import v712_market_structure
    except ImportError:
        def v712_market_structure(symbol, df, price):
            return {"nearest_support": {"price": price * 0.99}, "nearest_resistance": {"price": price * 1.01}}
    
    async def patched_process_signal(symbol: str, df):
        # 1. Orijinal sinyali al
        sig, action = _original_process_signal(symbol, df)
        price = float(df["close"].iloc[-1])
        
        # 2. MTF analizi (asenkron)
        mtf_data = await mtf_breakdown(symbol, df)
        sig["mtf"] = mtf_data
        mtf_score = mtf_data["avg_score"]
        conflict_penalty = mtf_data.get("conflict_penalty", 1.0)
        
        # 3. Yapısal seviyeler
        structure = v712_market_structure(symbol, df, price)
        sig["structure"] = structure
        
        # 4. ML inference
        await ensure_model()
        # Basit feature vektörü (son 5 barın özeti)
        features = np.array([[
            df["rsi"].iloc[-1] if "rsi" in df else 50.0, 
            df["macd_hist"].iloc[-1] if "macd_hist" in df else 0.0, 
            df["adx"].iloc[-1] if "adx" in df else 20.0,
            df["volume_ratio"].iloc[-1] if "volume_ratio" in df else 1.0, 
            (df["atr"].iloc[-1] if "atr" in df else price * 0.01) / price,
            mtf_score
        ]])
        ml_prob = ml_predict(features)
        
        # 5. Final skor hesaplama
        base_score = sig.get("final_score", 0)
        final_score = base_score + mtf_score * 0.4
        final_score = apply_ml_filter(final_score, ml_prob)
        final_score *= conflict_penalty
        
        # 6. Yön tespiti (threshold 2.0)
        from crypto_bot.config.optimized_config import BUY_THRESHOLD, SELL_THRESHOLD
        side = "long" if final_score >= BUY_THRESHOLD else "short" if final_score <= SELL_THRESHOLD else "none"
        
        blockers = []
        oi_change = df["oi_change"].iloc[-1] if "oi_change" in df else 0
        if oi_change < -0.5 and side != "none":
            side = "none"
            blockers.append("negative_oi_change")
            
        sig["side"] = side
        sig["final_score"] = round(final_score, 2)
        sig["ml_confidence"] = ml_prob
        sig["mtf_score"] = mtf_score
        sig["reasons"] = blockers
        
        # Active position check for Reversal
        position = None
        try:
            from app_state import APP_STATE
            if hasattr(APP_STATE, "positions") and isinstance(APP_STATE.positions, dict):
                position = APP_STATE.positions.get(symbol)
        except Exception:
            pass
            
        close_position_fn = None
        for mod_name in ["_combined_test", "crypto_ultimate_v6"]:
            m = sys.modules.get(mod_name)
            if m and hasattr(m, "close_position"):
                close_position_fn = getattr(m, "close_position")
                break
        if not close_position_fn:
            try:
                from crypto_bot.execution.live import close_position as cp
                close_position_fn = cp
            except ImportError:
                pass

        # 7. Reversal or entry action
        if position and action == "hold" and side != "none":
            curr_side = position.get("side", "long")
            curr_score = position.get("entry_score", 3.0)
            if should_reverse(curr_side, side, curr_score, final_score):
                if close_position_fn:
                    try:
                        close_position_fn(symbol, curr_side, price, 1.0, "reversal")
                    except Exception as e:
                        print(f"[v860] close_position_fn failed during reversal: {e}")
                entry_price, reason = calculate_limit_entry(symbol, side, price, structure)
                meta = {"final_score": final_score, "mtf": mtf_data, "structure": structure, "entry_reason": "reversal_signal"}
                action = patched_open_position(symbol, side, entry_price, "reversal_signal", meta)
                return sig, action

        if action == "hold" and side != "none":
            # Limit fiyat hesapla
            entry_price, reason = calculate_limit_entry(symbol, side, price, structure)
            meta = {"final_score": final_score, "mtf": mtf_data, "structure": structure, "entry_reason": reason}
            action = patched_open_position(symbol, side, entry_price, reason, meta)
        
        return sig, action
    
    def patched_open_position(symbol, side, price, reason, meta):
        return _original_open_position(symbol, side, price, reason, meta)
    
    # Patches applied to all active modules
    for mod_name in ["_combined_test", "crypto_ultimate_v6"]:
        mod = sys.modules.get(mod_name)
        if mod is not None:
            mod.process_signal = patched_process_signal
            mod.open_position = patched_open_position
    
    print("[v860] MTF + Neural Entry + Reversal patch active.")

# Apply automatically
apply_patch()
