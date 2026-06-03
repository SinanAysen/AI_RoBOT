#!/usr/bin/env python3
"""
Offline trainer for Crypto Ultimate v8.2.8 TensorFlow 5-strategy router.
Input: JSONL feature snapshots with outcome labels added later.
This script is intentionally conservative: it trains only when labels exist.
"""
import argparse, json
from pathlib import Path

def load_rows(path: Path):
    rows=[]
    if not path.exists():
        return rows
    for line in path.read_text(encoding='utf-8', errors='ignore').splitlines():
        if not line.strip():
            continue
        try:
            obj=json.loads(line)
            # Expected label fields can be attached by a future label builder.
            label=obj.get('label') or obj.get('outcome') or {}
            if isinstance(label, dict) and ('p_success' in label or 'success' in label):
                rows.append(obj)
        except Exception:
            pass
    return rows

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--features', default='/app/data/ml_feature_snapshots_v828.jsonl')
    ap.add_argument('--out', default='/app/data/models/v828_strategy_router.keras')
    args=ap.parse_args()
    rows=load_rows(Path(args.features))
    if len(rows) < 200:
        print(json.dumps({'ok': False, 'error': 'not_enough_labeled_rows', 'rows': len(rows), 'need': 200}, indent=2))
        return 2
    import numpy as np
    import tensorflow as tf
    # Build schema from numeric fields.
    numeric=[]
    for r in rows:
        f=r.get('features') or {}
        for k,v in f.items():
            if isinstance(v,(int,float,bool)) and k not in numeric:
                numeric.append(k)
    numeric=sorted(numeric)[:96]
    X=[]; y=[]
    for r in rows:
        f=r.get('features') or {}
        label=r.get('label') or r.get('outcome') or {}
        X.append([float(f.get(k,0) or 0) for k in numeric])
        if 'p_success' in label:
            y.append(float(label['p_success']))
        else:
            y.append(1.0 if label.get('success') else 0.0)
    X=np.asarray(X,dtype='float32'); y=np.asarray(y,dtype='float32')
    model=tf.keras.Sequential([
        tf.keras.layers.Input(shape=(X.shape[1],)),
        tf.keras.layers.Normalization(),
        tf.keras.layers.Dense(64, activation='relu'),
        tf.keras.layers.Dropout(0.15),
        tf.keras.layers.Dense(32, activation='relu'),
        tf.keras.layers.Dense(1, activation='sigmoid'),
    ])
    model.layers[0].adapt(X)
    model.compile(optimizer='adam', loss='binary_crossentropy', metrics=['accuracy'])
    hist=model.fit(X,y,epochs=20,batch_size=64,validation_split=0.2,verbose=1)
    out=Path(args.out); out.parent.mkdir(parents=True, exist_ok=True)
    model.save(out)
    schema=out.with_suffix('.schema.json')
    schema.write_text(json.dumps({'features': numeric}, indent=2), encoding='utf-8')
    print(json.dumps({'ok': True, 'rows': len(rows), 'features': len(numeric), 'out': str(out), 'last': {k: float(v[-1]) for k,v in hist.history.items()}}, indent=2))
    return 0
if __name__=='__main__':
    raise SystemExit(main())
