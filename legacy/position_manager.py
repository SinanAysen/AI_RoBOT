import time
from app_state import APP_STATE
from ledger import Ledger
from risk_manager import risk_manager
from execution_engine import execution_engine
from strategy.feature_logger import log_trade_outcome

class PositionManager:
    def __init__(self, state=APP_STATE):
        self.state = state
        self.ledger = state.ledger if state.ledger else Ledger(state)

    async def manage_position(self, symbol: str, current_price: float, signal: dict | None = None):
        sym = str(symbol or "").upper()
        pos = self.state.open_positions.get(sym)
        if not pos:
            return {"ok": True, "action": "none"}

        side = pos.get("side")
        score = float((signal or {}).get("score", 0.0))
        expected_r = float((signal or {}).get("expected_R", 0.0))
        
        # Simple exit logic based on signals
        exits = []
        if side == "long" and score < -3.0: exits.append("signal_reversal")
        if side == "short" and score > 3.0: exits.append("signal_reversal")
        
        if sym in exits:
            pnl = float(pos.get("unrealized_pnl", 0.0))
            self.ledger.record_close(sym, current_price, pnl, reason="tp_sl_trail_exit", ts=int(time.time() * 1000), tf=getattr(self.state, "tf_outputs", {}))
            log_trade_outcome(f"{sym}_close", {"reason": "tp_sl_trail_exit", "pnl": pnl, "tf": getattr(self.state, "tf_outputs", {})})
            return {"ok": True, "action": "close", "reason": "tp_sl_trail_exit", "pnl": pnl}

        # Reverse logic
        if signal and signal.get("decision") == "reverse":
            pnl = float(pos.get("unrealized_pnl", 0.0))
            self.ledger.record_close(sym, current_price, pnl, reason="reverse_signal", ts=int(time.time() * 1000), tf=getattr(self.state, "tf_outputs", {}))
            new_side = "short" if side == "long" else "long"
            qty = float(pos.get("qty", 0.0) or 0.0)
            validation = risk_manager.validate_signal({
                "symbol": sym,
                "side": new_side,
                "score": score,
                "expected_R": expected_r,
                "price": float(current_price or 0),
                "tf": getattr(self.state, "tf_outputs", {}),
            })
            if validation.get("approved"):
                await execution_engine.execute_order(sym, new_side, qty, float(current_price or 0))
                log_trade_outcome(f"{sym}_reverse", {"from": side, "to": new_side, "pnl": pnl, "tf": getattr(self.state, "tf_outputs", {})})
                return {"ok": True, "action": "reverse", "from": side, "to": new_side, "pnl": pnl}
            return {"ok": False, "action": "reverse_blocked", "blockers": validation.get("blockers", [])}

        return {"ok": True, "action": "hold", "pnl": float(pos.get("unrealized_pnl", 0.0))}

position_manager = PositionManager()
