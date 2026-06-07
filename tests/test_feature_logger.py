import json
import os
import tempfile
import pytest
from pathlib import Path
from unittest.mock import patch

import strategy.feature_logger as fl


class TestLogFeatureEvent:
    def test_writes_json_line(self, tmp_path):
        log_file = tmp_path / "events.jsonl"
        with patch.object(fl, "LOG_PATH", log_file):
            fl.log_feature_event({"symbol": "BTCUSDT", "score": 3.5})
        lines = log_file.read_text().strip().split("\n")
        assert len(lines) == 1
        data = json.loads(lines[0])
        assert data["symbol"] == "BTCUSDT"
        assert data["score"] == 3.5
        assert "ts" in data

    def test_appends_multiple_events(self, tmp_path):
        log_file = tmp_path / "events.jsonl"
        with patch.object(fl, "LOG_PATH", log_file):
            fl.log_feature_event({"a": 1})
            fl.log_feature_event({"b": 2})
        lines = log_file.read_text().strip().split("\n")
        assert len(lines) == 2


class TestLogTradeOutcome:
    def test_writes_outcome(self, tmp_path):
        log_file = tmp_path / "events.jsonl"
        with patch.object(fl, "LOG_PATH", log_file):
            fl.log_trade_outcome("evt-001", {"pnl": 12.5, "side": "long"})
        data = json.loads(log_file.read_text().strip())
        assert data["event_id"] == "evt-001"
        assert data["outcome"]["pnl"] == 12.5
        assert "ts" in data


class TestLogTfInference:
    def test_writes_tf_event(self, tmp_path):
        log_file = tmp_path / "events.jsonl"
        with patch.object(fl, "LOG_PATH", log_file):
            fl.log_tf_inference("evt-002", {"confidence": 0.8}, ctx={"price": 100})
        data = json.loads(log_file.read_text().strip())
        assert data["event_id"] == "evt-002"
        assert data["kind"] == "tf_inference"
        assert data["tf"]["confidence"] == 0.8
        assert data["ctx"]["price"] == 100

    def test_writes_without_ctx(self, tmp_path):
        log_file = tmp_path / "events.jsonl"
        with patch.object(fl, "LOG_PATH", log_file):
            fl.log_tf_inference("evt-003", {"val": 1})
        data = json.loads(log_file.read_text().strip())
        assert data["ctx"] == {}
