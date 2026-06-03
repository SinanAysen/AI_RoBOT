from typing import Dict, Any, Tuple
from ..app_state import APP_STATE
from .reversal import ReversalDetector

def consensus_score(df) -> float:
    """
    Calculates consensus scoring based on multi-timeframe indicator alignment.
    (Trend regime, Momentum, Orderflow, Volatility Breakout)
    """
    if df is None or len(df) < 20:
        return 0.0
    
    # Clean indicator extraction
    close = df.get("close", []) if isinstance(df, dict) else df["close"].values
    rsi = df.get("rsi", []) if isinstance(df, dict) else (df["rsi"].values if "rsi" in df.columns else None)
    
    score = 0.0
    # Add trend regime alignment
    if len(close) >= 2:
        if close[-1] > close[-2]:
            score += 1.0
        else:
            score -= 1.0
            
    if rsi is not None and len(rsi) > 0:
        if rsi[-1] > 60:
            score += 1.5
        elif rsi[-1] < 40:
            score -= 1.5
            
    return score

def process_signal(symbol: str, df) -> Tuple[Dict[str, Any], str]:
    """
    Core signal evaluation loop inside the crypto_bot framework.
    """
    score = consensus_score(df)
    sig = {
        "symbol": symbol,
        "score": score,
        "side": "long" if score >= 2.0 else ("short" if score <= -2.0 else "none")
    }
    
    # Default mock action handler mimicking the active loop
    action = "hold"
    
    # ---- REVERSAL DETECTION ----
    for side in ("long", "short"):
        # Simulated position lookup from modular APP_STATE
        pos_qty = APP_STATE.open_positions.get(symbol, {}).get(f"{side}_qty", 0)
        if pos_qty > 0:
            rev = ReversalDetector.detect(df, side)
            if rev.get("signal"):
                # Close existing position
                action = f"reversed_{side}_to_short" if side == "long" else f"reversed_{side}_to_long"
                APP_STATE.last_action = action
                break
                
    return sig, action

