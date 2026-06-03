# crypto_bot/backtest/engine.py
import pandas as pd
import numpy as np
from typing import Dict, List, Tuple

try:
    from config import COMMISSION, SLIPPAGE, TP_PERCENT_1, SL_PERCENT
except ImportError:
    from ..config import COMMISSION, SLIPPAGE, TP_PERCENT_1, SL_PERCENT

def backtest_ohlc(df: pd.DataFrame, strategy_func) -> Dict:
    """
    OHLC bazlı backtest. Her bar için high/low kontrolü ile limit/stop emirlerini simüle eder.
    strategy_func: (df, idx) -> {"side": "long"/"short"/"none", "score": float}
    """
    cash = 1000.0
    position = None
    trades = []
    equity_curve = [cash]

    for i in range(200, len(df)-1):
        bar = df.iloc[i]
        open_p, high, low, close = bar["open"], bar["high"], bar["low"], bar["close"]

        if position is None:
            sig = strategy_func(df, i)
            if sig["side"] != "none":
                # giriş emri: limit fiyat = open (veya daha iyisi)
                entry_price = open_p
                sl = entry_price * (1 - SL_PERCENT/100) if sig["side"] == "long" else entry_price * (1 + SL_PERCENT/100)
                tp = entry_price * (1 + TP_PERCENT_1/100) if sig["side"] == "long" else entry_price * (1 - TP_PERCENT_1/100)
                position = {
                    "side": sig["side"],
                    "entry": entry_price,
                    "sl": sl,
                    "tp": tp,
                    "size": 100 / entry_price  # sabit 100 USDT büyüklük
                }
        else:
            # pozisyonu yönet: high/low içinde SL/TP kontrolü
            exit_reason = None
            if position["side"] == "long":
                if low <= position["sl"]:
                    exit_price = position["sl"]
                    exit_reason = "sl"
                elif high >= position["tp"]:
                    exit_price = position["tp"]
                    exit_reason = "tp"
            else:
                if high >= position["sl"]:
                    exit_price = position["sl"]
                    exit_reason = "sl"
                elif low <= position["tp"]:
                    exit_price = position["tp"]
                    exit_reason = "tp"

            if exit_reason:
                pnl = position["size"] * (exit_price - position["entry"]) if position["side"] == "long" else position["size"] * (position["entry"] - exit_price)
                pnl -= position["size"] * exit_price * (COMMISSION + SLIPPAGE)
                cash += pnl
                trades.append({"entry": position["entry"], "exit": exit_price, "pnl": pnl, "reason": exit_reason})
                position = None
            else:
                # bar sonunda kapanış fiyatı ile unrealized hesapla (opsiyonel)
                pass
        equity_curve.append(cash)

    # performans metrikleri
    rets = pd.Series(equity_curve).pct_change().dropna()
    sharpe = rets.mean() / rets.std() * np.sqrt(252) if rets.std() > 0 else 0
    wins = sum(1 for t in trades if t["pnl"] > 0)
    losses = sum(1 for t in trades if t["pnl"] < 0)
    return {
        "total_return": (cash - 1000) / 1000 * 100,
        "sharpe": sharpe,
        "wins": wins,
        "losses": losses,
        "winrate": wins / len(trades) if trades else 0,
        "trades": len(trades),
        "equity_curve": equity_curve
    }
