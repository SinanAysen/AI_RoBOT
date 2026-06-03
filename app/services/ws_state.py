from dataclasses import dataclass
from datetime import datetime, timezone

@dataclass
class WSState:
    status: str = 'ws_offline'
    blocker: str = 'ws_not_connected'
    source: str = 'none'
    last_connected_at: datetime | None = None
    last_message_at: datetime | None = None
    reconnects: int = 0
    ready: bool = False

    def to_dict(self) -> dict:
        return {
            'status': self.status,
            'ws_status': 'live' if self.ready else 'ws_offline',
            'blocker': self.blocker,
            'source': self.source,
            'ready': self.ready,
            'reconnects': self.reconnects,
            'last_connected_at': self.last_connected_at.isoformat() if self.last_connected_at else None,
            'last_message_at': self.last_message_at.isoformat() if self.last_message_at else None,
        }

ws_state = WSState()

def mark_ws_online(source: str = 'binance_ws_live') -> None:
    ws_state.status = 'ws_online'
    ws_state.blocker = 'none'
    ws_state.source = source
    ws_state.ready = True
    now = datetime.now(timezone.utc)
    ws_state.last_connected_at = ws_state.last_connected_at or now
    ws_state.last_message_at = now

def mark_ws_message(source: str = 'binance_ws_live') -> None:
    ws_state.status = 'ws_online'
    ws_state.blocker = 'none'
    ws_state.source = source
    ws_state.ready = True
    ws_state.last_message_at = datetime.now(timezone.utc)
    ws_state.last_connected_at = ws_state.last_connected_at or ws_state.last_message_at

def mark_ws_offline(blocker: str = 'ws_not_connected', source: str = 'none') -> None:
    ws_state.status = 'ws_offline'
    ws_state.blocker = blocker
    ws_state.source = source
    ws_state.ready = False
