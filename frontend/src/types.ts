/**
 * v8.4.16 Unified Type Definitions
 */
export type WSStatus = 'ws_online' | 'ws_offline' | 'live';

export interface ScoreAnalysis {
  technical: number;
  strategies: number;
  ml: number;
  risk: number;
}

export interface CockpitSignal {
  symbol: string;
  side: 'long' | 'short' | 'neutral';
  score: number;
  decision: string;
  price: number;
  source: string;
  timestamp: string;
  router_active?: string;
}

export interface AppState {
  version: string;
  ws_status: WSStatus;
  price: number;
  symbol: string;
  active_strategy: string;
}

export interface RadarToken {
  symbol: string;
  price: number;
  change_24h: number;
  score: number;
  is_pump: boolean;
  is_high_vol: boolean;
}
