import json
from datetime import datetime, timezone
from pathlib import Path

LOG_PATH = Path("output/ml_feature_events.jsonl")
LOG_PATH.parent.mkdir(parents=True, exist_ok=True)

def log_feature_event(event: dict) -> None:
    payload = {"ts": datetime.now(timezone.utc).isoformat(), **event}
    with LOG_PATH.open("a", encoding="utf-8") as f:
        f.write(json.dumps(payload, ensure_ascii=False) + "\n")

def log_trade_outcome(event_id: str, outcome: dict) -> None:
    payload = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "event_id": event_id,
        "outcome": outcome,
    }
    with LOG_PATH.open("a", encoding="utf-8") as f:
        f.write(json.dumps(payload, ensure_ascii=False) + "\n")

def log_tf_inference(event_id: str, tf_out: dict, ctx: dict | None = None) -> None:
    payload = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "event_id": event_id,
        "kind": "tf_inference",
        "tf": tf_out,
        "ctx": ctx or {},
    }
    with LOG_PATH.open("a", encoding="utf-8") as f:
        f.write(json.dumps(payload, ensure_ascii=False) + "\n")
