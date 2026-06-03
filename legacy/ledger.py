from app_state import APP_STATE

class Ledger:
    def __init__(self, state=APP_STATE):
        self.state = state
        self.state.ledger = self
        self.entries = []
        self._ids = set()
        self._open_ids = set()

    def _entry_id(self, payload):
        symbol = str(payload.get("symbol", ""))
        side = str(payload.get("side", ""))
        typ = str(payload.get("type", payload.get("event", "")))
        t = str(payload.get("t", payload.get("ts", payload.get("time", ""))))
        qty = str(payload.get("qty", ""))
        price = str(payload.get("entry", payload.get("entry_price", payload.get("exit", payload.get("exit_price", "")))))
        return "|".join([typ, symbol, side, t, qty, price])

    def _add_entry(self, payload):
        eid = self._entry_id(payload)
        if eid in self._ids:
            return False
        self._ids.add(eid)
        self.entries.append(payload)
        return True

    def record_open(self, symbol, side, qty, entry_price, ts=None, **extra):
        symbol = str(symbol).upper()
        side = str(side).lower()
        payload = {
            "type": "open",
            "symbol": symbol,
            "side": side,
            "qty": float(qty or 0),
            "entry": float(entry_price or 0),
            "entry_price": float(entry_price or 0),
            "ts": ts,
            "t": ts,
            "status": "open",
            **extra,
        }
        payload.update(extra)
        open_key = f"{symbol}|{side}|{payload['qty']}|{payload['entry']}|{ts}"
        if open_key not in self._open_ids:
            self._open_ids.add(open_key)
            self.state.stats["opens"] += 1
        self.state.open_positions[symbol] = {
            "symbol": symbol,
            "side": side,
            "qty": payload["qty"],
            "entry_price": payload["entry"],
            "entry": payload["entry"],
            "ts": ts,
        }
        self._add_entry(payload)
        return payload

    def record_close(self, symbol, exit_price, pnl, reason="", ts=None, side="", qty=0, entry_price=0, **extra):
        symbol = str(symbol).upper()
        payload = {
            "type": "close",
            "symbol": symbol,
            "side": str(side).lower(),
            "qty": float(qty or 0),
            "entry": float(entry_price or 0),
            "entry_price": float(entry_price or 0),
            "exit": float(exit_price or 0),
            "exit_price": float(exit_price or 0),
            "pnl": float(pnl or 0),
            "reason": reason,
            "ts": ts,
            "t": ts,
            "status": "closed",
            **extra,
        }
        payload.update(extra)
        added = self._add_entry(payload)
        if added:
            self.state.closed_trades.append(payload)
            self.state.stats["closes"] += 1
            self.state.stats["realized_pnl"] += float(pnl or 0)
            if float(pnl or 0) >= 0:
                self.state.stats["wins"] += 1
            else:
                self.state.stats["losses"] += 1
        self.state.open_positions.pop(symbol, None)
        return payload

    def absorb_entry(self, item):
        if not isinstance(item, dict):
            return
        typ = str(item.get("type") or item.get("event") or "").lower()
        symbol = item.get("symbol") or item.get("sym") or item.get("s") or ""
        if not symbol:
            return
        side = item.get("side") or item.get("direction") or ""
        ts = item.get("t") or item.get("ts") or item.get("time")
        qty = item.get("qty") or item.get("quantity") or item.get("q") or 0
        entry = item.get("entry") or item.get("entry_price") or item.get("price") or 0
        if typ == "open" or (typ == "" and not item.get("pnl") and float(qty or 0) > 0):
            self.record_open(symbol, side, qty, entry, ts=ts, **{k: v for k, v in item.items() if k not in {"symbol","side","qty","entry","entry_price","price","t","ts"}})
        elif typ == "close" or item.get("pnl") is not None:
            exit_price = item.get("exit") or item.get("exit_price") or item.get("price") or 0
            pnl = item.get("pnl") or item.get("realized_pnl") or 0
            self.record_close(symbol, exit_price, pnl, reason=item.get("reason", ""), ts=ts, side=side, qty=qty, entry_price=entry, **{k: v for k, v in item.items() if k not in {"symbol","side","qty","entry","entry_price","exit","exit_price","price","pnl","realized_pnl","reason","t","ts"}})

    def snapshot(self):
        closes = [e for e in self.entries if str(e.get("type", "")).lower() == "close"]
        opens = [e for e in self.entries if str(e.get("type", "")).lower() == "open"]
        wins = [e for e in closes if float(e.get("pnl") or 0) > 0]
        losses = [e for e in closes if float(e.get("pnl") or 0) < 0]
        flats = [e for e in closes if float(e.get("pnl") or 0) == 0]
        realized = sum(float(e.get("pnl") or 0) for e in closes)
        return {
            "opens": self.state.stats["opens"],
            "closes": self.state.stats["closes"],
            "wins": len(wins),
            "losses": len(losses),
            "flats": len(flats),
            "realized_pnl": round(realized, 6),
            "total_pnl": round(realized, 6),
            "open_now": len(self.state.open_positions),
            "closed_now": len(self.state.closed_trades),
            "opened_total": len(opens),
            "closed_total": len(closes),
            "total_trades": len(closes),
            "executed_total": len(self.entries),
            "winning_trades": len(wins),
            "losing_trades": len(losses),
            "winrate_%": round((len(wins) / max(1, len(closes))) * 100, 1),
            "total_entries": len(self.entries),
        }
