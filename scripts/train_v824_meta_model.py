#!/usr/bin/env python3
"""Offline trainer for Crypto Ultimate v8.2.4 TensorFlow shadow meta-labeler.

Input:
  /app/data/ml_feature_snapshots_v824.jsonl or a host-side copied JSONL.

The trainer expects rows with features and, after labeling, one of:
  label.hit in {tp_before_sl, sl_before_tp, timeout}
  label.realized_R numeric
  realized_R numeric

It writes:
  v824_meta_model.keras
  v824_feature_schema.json
  v824_scaler.json

This is intentionally offline. Do not train inside the live trading loop.
"""
import argparse
import json
from pathlib import Path

import numpy as np
import tensorflow as tf

EXCLUDE = {"symbol", "ts", "price_source"}


def read_jsonl(path: Path):
    rows = []
    if not path.exists():
        raise FileNotFoundError(path)
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            rows.append(json.loads(line))
        except Exception:
            pass
    return rows


def get_label(row):
    label = row.get("label") or {}
    if isinstance(label, dict):
        hit = str(label.get("hit") or "").lower()
        if hit == "tp_before_sl":
            return 1.0, float(label.get("realized_R") or 1.0)
        if hit == "sl_before_tp":
            return 0.0, float(label.get("realized_R") or -1.0)
        if "realized_R" in label:
            rr = float(label.get("realized_R") or 0.0)
            return (1.0 if rr > 0 else 0.0), rr
    if "realized_R" in row:
        rr = float(row.get("realized_R") or 0.0)
        return (1.0 if rr > 0 else 0.0), rr
    return None


def extract_features(rows):
    labeled = []
    for row in rows:
        features = row.get("features") or row
        lab = get_label(row)
        if not isinstance(features, dict) or lab is None:
            continue
        labeled.append((features, lab))
    if len(labeled) < 50:
        raise RuntimeError(f"Need at least 50 labeled examples; got {len(labeled)}")
    feature_names = sorted(k for k, v in labeled[0][0].items() if k not in EXCLUDE and isinstance(v, (int, float)))
    xs, ys = [], []
    for features, (hit, rr) in labeled:
        xs.append([float(features.get(k) or 0.0) for k in feature_names])
        # output: p_success, expected_R, size_factor target
        size = 1.0 if hit > 0 and rr >= 1.4 else 0.5 if hit > 0 else 0.0
        ys.append([hit, max(-2.0, min(4.0, rr)), size])
    return feature_names, np.asarray(xs, dtype="float32"), np.asarray(ys, dtype="float32")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default="/app/data/ml_feature_snapshots_v824.jsonl")
    ap.add_argument("--out", default="/app/data/models")
    ap.add_argument("--epochs", type=int, default=25)
    args = ap.parse_args()

    rows = read_jsonl(Path(args.input))
    names, x, y = extract_features(rows)
    mean = x.mean(axis=0)
    std = x.std(axis=0)
    std[std == 0] = 1.0
    xz = (x - mean) / std

    n = len(xz)
    split = max(1, int(n * 0.8))
    x_train, x_val = xz[:split], xz[split:]
    y_train, y_val = y[:split], y[split:]

    model = tf.keras.Sequential([
        tf.keras.layers.Input(shape=(xz.shape[1],)),
        tf.keras.layers.Dense(64, activation="relu"),
        tf.keras.layers.Dropout(0.15),
        tf.keras.layers.Dense(32, activation="relu"),
        tf.keras.layers.Dense(3, activation="linear"),
    ])
    model.compile(optimizer=tf.keras.optimizers.Adam(1e-3), loss="mse")
    model.fit(x_train, y_train, validation_data=(x_val, y_val), epochs=args.epochs, batch_size=64, verbose=2)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    model.save(out / "v824_meta_model.keras")
    (out / "v824_feature_schema.json").write_text(json.dumps({"features": names}, indent=2), encoding="utf-8")
    (out / "v824_scaler.json").write_text(json.dumps({"mean": dict(zip(names, mean.tolist())), "std": dict(zip(names, std.tolist()))}, indent=2), encoding="utf-8")
    print(f"saved model to {out}")
    print(f"features={len(names)} examples={n}")


if __name__ == "__main__":
    main()
