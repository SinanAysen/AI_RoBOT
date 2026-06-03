from dataclasses import dataclass
from typing import Dict, Any
from strategy.feature_logger import log_feature_event
from strategy.tf_inference import tf_ensemble

def score_entry(ctx: Dict[str, Any], params: Dict[str, Any] = None) -> Dict[str, Any]:
    # Placeholder implementation if not provided elsewhere
    score = float(ctx.get("score", 0.0))
    return {
        "score": score,
        "parts": ctx,
        "decision": {"side": "long" if score > 2.5 else ("short" if score < -2.5 else "flat")}
    }

def attach_tf_signals(ctx_dict: Dict[str, Any], score_pack: Dict[str, Any]) -> Dict[str, Any]:
    tf_out = tf_ensemble.predict(ctx_dict)
    score_pack["tf"] = tf_out
    return score_pack

def emit_ml_context(ctx, score_pack, decision, position_side=None):
    event = {
        "symbol": ctx.get("symbol"),
        "price": ctx.get("price"),
        "score": score_pack.get("score"),
        "decision": decision,
        "position_side": position_side
    }
    log_feature_event(event)

def score_log_and_attach_tf(ctx, params, position_side=None):
    score_pack = score_entry(ctx, params)
    decision = score_pack.get("decision", {})
    ctx_dict = score_pack.get("parts", {}).copy()
    ctx_dict.update({
        "symbol": ctx.get("symbol"),
        "price": ctx.get("price"),
        "position_side": 1.0 if position_side == "long" else (-1.0 if position_side == "short" else 0.0)
    })
    score_pack = attach_tf_signals(ctx_dict, score_pack)
    score_pack["decision"]["tf_ok"] = bool(score_pack.get("tf", {}).get("entry_confidence", 0) >= 0.5)
    emit_ml_context(ctx, score_pack, decision, position_side=position_side)
    return score_pack
