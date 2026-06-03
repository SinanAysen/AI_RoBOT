from dataclasses import dataclass, field
from typing import Any


@dataclass
class AppState:
    version: str = "v8.4.11-consolidated-core-services-fix"
    price: float = 0.0
    price_source: str = ""
    symbol: str = "AUTO"
    selected_symbol: str = "AUTO"
    strategy_candidates: list = None
    trade_rules: dict = None
    radar_symbols: list = None
    radar_sources: dict = None
    radar_task_started: bool = False
    trading_enabled: bool = False
    ws_online: bool = False
    ws_reconnect_required: bool = False
    ws_status: dict = field(default_factory=dict)
    router: dict = field(default_factory=dict)
    verify: dict = field(default_factory=dict)
    score_analysis: dict = field(default_factory=lambda: {
        "technical": {},
        "strategies": {},
        "ml": {},
        "risk": {},
    })
    ledger: Any = None
    open_positions: dict = field(default_factory=dict)
    closed_trades: list = field(default_factory=list)
    stats: dict = field(default_factory=lambda: {
        "opens": 0,
        "closes": 0,
        "wins": 0,
        "losses": 0,
        "realized_pnl": 0.0,
    })
    last_ws_error: str = ""
    tf_ready: bool = False
    tf_model_dir: str = "output/tf_models"
    tf_last_infer_at: float = 0.0
    tf_last_error: str = ""
    ws_blocker: str = ""
    last_heartbeat_age: int = 0
    router_id: str = "v8411_consolidated_core_services_router"
    listen_key: str = ""
    ws_connected_at: float = 0.0
    ws_last_reconnect_at: float = 0.0
    ws_min_schema: dict = field(default_factory=lambda: {
        "version": "",
        "symbol": "",
        "active": "",
        "price": 0.0,
        "price_source": "",
        "status": "ws_offline",
        "arch": "split_public_market_decoupled_queue",
    })
    tf_outputs: dict = field(default_factory=dict)

    ws_last_health_check: float = 0.0
    ws_reconnect_count: int = 0
    ws_keepalive_count: int = 0
    ws_symbol_generation: int = 0
    ws_active_generation: int = 0
    ws_manual_stop: bool = False
    ws_symbol_change_at: float = 0.0


    score_snapshot: dict = None
    last_symbol_price: float = 0.0
    last_symbol_volume: float = 0.0
    last_symbol_volatility: float = 0.0
    radar_last_refresh_at: float = 0.0
    radar_refresh_count: int = 0
    radar_universe: list = None
    radar_live_scores: dict = None
    radar_live_errors: list = None
    radar_live_last_symbol: str = ""

    def ws_offline_guard_needed(self) -> bool:
        try:
            return self.ws_status.get("status") != "live" and float(self.price or 0) > 0
        except Exception:
            return False


APP_STATE = AppState()
