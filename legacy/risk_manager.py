from app_state import APP_STATE

class RiskManager:
    def __init__(self, state=APP_STATE):
        self.state = state

    def validate_signal(self, signal_data: dict):
        blockers = []
        score = float(signal_data.get("score", 0) or 0)
        volatility = float(signal_data.get("volatility", 0) or 0)
        expected_r = float(signal_data.get("expected_R", signal_data.get("expected_r", 0)) or 0)
        side = str(signal_data.get("side", "") or "").lower()
        price = float(signal_data.get("price", self.state.price) or 0)
        position_age = int(signal_data.get("position_age", 0) or 0)
        tf = signal_data.get("tf", {}) or {}
        tf_entry = float(tf.get("entry_confidence", 0) or 0)
        tf_reversal = float(tf.get("reversal_probability", 0) or 0)
        tf_quality = float(tf.get("quality_score", 0) or 0)
        
        if self.state.stats.get("realized_pnl", 0) < -500:
            blockers.append("Daily DD Limit Reached")
        if abs(score) < 1.0:
            blockers.append("Score below threshold")
        if volatility > 0.05:
            blockers.append("High Volatility Guard")
        if expected_r and expected_r < 1.2:
            blockers.append("Low Expected R")
        if price <= 0:
            blockers.append("Price Missing")
        if side not in {"long", "short", ""}:
            blockers.append("Invalid Side")
        if position_age > 300:
            blockers.append("Position Too Old")
        if tf_entry and tf_entry < 0.45:
            blockers.append("TF Entry Confidence Low")
        if tf_quality and tf_quality < -1.0:
            blockers.append("TF Quality Weak")
        if side == "long" and tf_reversal >= 0.75 and score > 0:
            blockers.append("TF Suggests Reversal")
        if side == "short" and tf_reversal >= 0.75 and score < 0:
            blockers.append("TF Suggests Reversal")

        approved = len(blockers) == 0
        self.state.risk_manager = {
            "approved": approved,
            "blockers": blockers,
            "reason": blockers[0] if blockers else "",
            "tf": tf,
        }
        return self.state.risk_manager

risk_manager = RiskManager()
