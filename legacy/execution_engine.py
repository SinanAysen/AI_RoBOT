import time
from app_state import APP_STATE
from ledger import Ledger
from risk_manager import risk_manager

class ExecutionEngine:
    def __init__(self, state=APP_STATE):
        self.state = state
        self.ledger = state.ledger if state.ledger else Ledger(state)

    async def execute_order(self, symbol: str, side: str, qty: float, price: float):
        signal = {
            "symbol": symbol,
            "side": side,
            "price": price,
            "score": float(self.state.score_analysis.get("score", 0) or 0),
            "expected_R": float(self.state.score_analysis.get("expected_R", 0) or 0),
            "tf": getattr(self.state, "tf_outputs", {}),
        }
        validation = risk_manager.validate_signal(signal)
        if not validation.get("approved"):
            return {"ok": False, "reason": "Risk Rejected", "blockers": validation.get("blockers", [])}
        ts = int(time.time() * 1000)
        payload = self.ledger.record_open(symbol, side, qty, price, ts=ts, tf=signal["tf"], score=signal["score"])
        return {"ok": True, "order_id": f"PAPER_{ts}", "status": "FILLED", "symbol": symbol, "side": side, "qty": qty, "price": price, "ledger": payload}

execution_engine = ExecutionEngine()
