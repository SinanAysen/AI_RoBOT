export interface VerifyStatus {
  ok: boolean;
  version: string;
  router_id: string;
  checks: {
    price: boolean;
    ws: boolean;
    router: boolean;
  };
  blockers: string[];
}

/**
 * Core types for the v833 architecture
 */

export type WSStatus = 'ws_online' | 'ws_offline' | 'ws_connecting';

export interface ScoreAnalysis {
  technical: number;
  strategies: number;
  ml: number;
  risk: number;
  total: number;
}

export interface CockpitSignal {
  symbol: string;
  side: 'long' | 'short' | 'neutral';
  score: number;
  decision: string;
  price: number;
  source: string;
  timestamp: string;
}

export interface AppState {
  version: string;
  status: string;
  ws_status: WSStatus;
  price: number;
  price_source: string;
  symbol: string;
  equity: number;
  ledger_count: number;
  active_strategy: string;
}

export interface RadarToken {
  symbol: string;
  price: number;
  change_24h: number;
  score: number;
  decision: string;
  is_pump: boolean;
  is_high_vol: boolean;
}

export interface RadarData {
  timestamp: string;
  tokens: RadarToken[];
  count: number;
}
