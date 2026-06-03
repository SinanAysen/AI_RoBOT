from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

@dataclass
class APP_STATE:
    # ---- Versiyon ve mod ----
    version: str = "v9.0.0-ultimate"
    paper_only_lock: bool = True   # False → canlı trading
    use_live: bool = False         # True → mainnet API

    # ---- Market verisi ----
    symbol: str = "BTCUSDT"
    selected_symbol: str = "BTCUSDT"
    price: float = 0.0
    price_source: str = "none"
    funding_rate: float = 0.0
    open_interest_delta: float = 0.0

    # ---- WebSocket durumu ----
    ws_online: bool = False
    ws_blocker: str = ""
    ws_reconnect_required: bool = False
    ws_manual_stop: bool = False
    ws_symbol_generation: int = 0
    ws_active_generation: int = 0
    ws_connected_at: float = 0.0
    ws_last_reconnect_at: float = 0.0
    ws_reconnect_count: int = 0
    ws_keepalive_count: int = 0
    listen_key: str = ""
    ws_status: Dict[str, Any] = field(default_factory=dict)
    last_ws_error: str = ""

    # ---- Pozisyon ve ledger ----
    open_positions: Dict[str, Any] = field(default_factory=dict)
    closed_trades: List[Dict[str, Any]] = field(default_factory=list)
    ledger: Any = None          # Ledger instance
    stats: Dict[str, int] = field(default_factory=lambda: {
        "opens": 0, "closes": 0, "wins": 0, "losses": 0, "realized_pnl": 0.0
    })

    # ---- Trading durumu ----
    trading_enabled: bool = False
    bot_paused: bool = True
    pause_reason: str = ""
    last_action: str = "idle"
    last_blocker: str = ""

    # ---- Strateji / risk cache ----
    config: Dict[str, Any] = field(default_factory=dict)      # mevcut eşikler
    score_analysis: Dict[str, Any] = field(default_factory=dict)  # son skor + groups
    router: Dict[str, Any] = field(default_factory=dict)          # karar özeti
    risk_manager: Dict[str, Any] = field(default_factory=dict)    # son risk kontrolü
    market_structure: Dict[str, Any] = field(default_factory=dict)

    # ---- ML ve özellikler ----
    ml_model: Any = None
    ml_scaler: Any = None
    tf_ready: bool = False
    tf_last_infer_at: float = 0.0
    tf_last_error: str = ""

    # ---- Radar ve yardımcı ----
    radar_symbols: List[Dict[str, Any]] = field(default_factory=list)
    radar_last_refresh_at: float = 0.0

    def ws_offline_guard_needed(self) -> bool:
        return (self.ws_status.get("status") != "live") and (self.price > 0)

APP_STATE = APP_STATE()
