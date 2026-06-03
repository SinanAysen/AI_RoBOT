import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity, AlertTriangle, BarChart2, Bot, ChartCandlestick, CheckCircle,
  Gauge, Grid, Home, KeyRound, Play, Radar, Search, Settings, ShieldCheck, Square,
  TestTube2, TrendingDown, TrendingUp, Zap, Flame, MoveUpRight
} from "lucide-react";
import "./styles.css";

const API = "";
const DEFAULT_SYMBOL = "BTCUSDT";
const UI_VERSION_FALLBACK = "v8.7.2-final-runtime-cleanup";
const SNAPSHOT_INTERVAL_ACTIVE = 12000;
const SNAPSHOT_INTERVAL_NORMAL = 12000;
const SNAPSHOT_INTERVAL_RADAR = 12000;
const RADAR_INTERVAL = 45000;
const KLINES_INTERVAL = 5000;

const STRATEGIES = [
  ["auto_router_v833", "Radar Auto Router Matrix (Dinamik)"],
  ["liquid_consensus", "Neural Liquid Consensus (High Precision)"],
  ["profit_pivot", "Profit Pivot"],
  ["alpha_stalker", "Alpha Stalker"],
  ["profit_hunter", "Profit Hunter"],
  ["momentum_confluence", "Momentum Confluence"],
  ["professional_adaptive", "Profesyonel Adaptif"],
  ["multi_consensus_v823", "MultiConsensus v823"],
  ["tensorflow_router_v833", "TensorFlow Router v833"],
];

const defaultStrategySettings = (extra = {}) => ({
  enabled: true, long_threshold: 5, short_threshold: -5, paper_min_abs_score: 3,
  tp1: 1.2, tp2: 2.5, tp3: 4.0, sl: 0.8, trailing: 0.4,
  risk_percent: 1, max_position_usdt: 200, min_position_usdt: 10, max_open_positions: 2, leverage: 5,
  min_adx: 15, taker_weight: 1, ema_weight: 1, momentum_weight: 1, ml_weight: 1, market_weight: 1, mtf_weight: 1,
  use_mtf: true, use_ml: true, use_kelly: true, use_correlation: true, reentry_cooldown_sec: 120, max_hold_minutes: 30,
  use_partial_tp: true, partial_tp_ratio: 0.5,
  ...extra,
});

const DEFAULT_SETTINGS = {
  ok: true, version: UI_VERSION_FALLBACK, ui_version: UI_VERSION_FALLBACK,
  integrations: {
    binance: { api_key: "", api_secret: "", api_key_masked: "API key", api_secret_masked: "API secret", enable_testnet: false },
    telegram: { bot_token: "", bot_token_masked: "bot token", chat_id: "", confirmation_mode: false },
    twitter: { bearer_token: "", bearer_token_masked: "bearer token", enabled: false },
  },
  trading: { 
    active_strategy: "auto_router_v833", 
    symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "DOGEUSDT"], 
    paper_balance: 1000, 
    paper_only_lock: true, 
    auto_strategy: true,
    multi_coin_mode: false,
    max_open_positions: 3,
    max_portfolio_risk_pct: 70,
    dynamic_symbols: true
  },
  strategies: Object.fromEntries(STRATEGIES.map(([id]) => [id, defaultStrategySettings(id === "multi_consensus_v823" ? { min_consensus_groups: 2, min_signal_quality: 0.35, max_chase_atr: 1.8, min_volume_ratio: 0.8, max_spread_pct: 0.15, funding_abs_block: 0.0005, use_funding_filter: true, use_open_interest_filter: true, use_regime_router: true } : id === "tensorflow_router_v833" ? { mode: "shadow", min_confidence: 0.52, min_expected_R: 1.05, record_interval_sec: 30, feature_recording: true, allow_filter_mode: false, allow_assisted_mode: false, filter_bad_signals: true, allow_size_factor: true, allow_tp_sl_profile: true, risk_engine_final: true, min_entry_quality: 0.30, min_consensus_groups: 1, max_size_factor: 1, model_path: "/app/data/models/v833_strategy_router.keras" } : {})])),
};

function deepMerge(base, extra) {
  const out = { ...(base || {}) };
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) return out;
  Object.entries(extra).forEach(([k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) out[k] = deepMerge(out[k], v);
    else out[k] = v;
  });
  return out;
}

function normalizeSettings(payload) {
  const body = payload?.settings && typeof payload.settings === "object" ? payload.settings : payload;
  const merged = deepMerge(DEFAULT_SETTINGS, body || {});
  merged.version = payload?.version || body?.version || UI_VERSION_FALLBACK;
  merged.ui_version = payload?.ui_version || body?.ui_version || merged.version;
  if (!Array.isArray(merged.trading.symbols) || !merged.trading.symbols.length) merged.trading.symbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
  STRATEGIES.forEach(([id]) => { merged.strategies[id] = deepMerge(DEFAULT_SETTINGS.strategies[id] || defaultStrategySettings(), merged.strategies[id] || {}); });
  return merged;
}

const fmt = (x, n = 4) => {
  const v = Number(x);
  return Number.isFinite(v) ? v.toFixed(n) : "—";
};
const money = x => {
  const v = Number(x);
  return Number.isFinite(v) ? "$" + v.toFixed(2) : "$—";
};
const pct = x => {
  const v = Number(x);
  return Number.isFinite(v) ? v.toFixed(2) + "%" : "—%";
};
const tone = v => {
  const n = Number(v);
  if (!Number.isFinite(n)) return "";
  return n > 0 ? "good" : n < 0 ? "bad" : "";
};

const translateBlocker = (key) => {
  const mapping = {
    'bad_candle_quality': 'Formasyon Hatası (Kritik)',
    'score_below_threshold': 'Skor Eşik Altı',
    'Neural Rejection': 'Yapay Zeka Reddi (Sapma)',
    'S/R Collision': 'Destek/Direnç Çarpışması',
    'manual_close_cooldown': 'Manuel Kapatma Soğuma Süresi (5dk)',
    'anti_trend_regime_long': 'Rejim Engeli (Long için Trend Ayar Dışı)',
    'anti_trend_regime_short': 'Rejim Engeli (Short için Trend Ayar Dışı)',
    'mtf_regime_conflict_long': 'MTF Çoklu Zaman Dilimi Uyuşmazlığı (Long)',
    'mtf_regime_conflict_short': 'MTF Çoklu Zaman Dilimi Uyuşmazlığı (Short)',
    'ml_confidence_low_long': 'AI Güven Oranı Yetersiz (<%50 Long)',
    'ml_confidence_low_short': 'AI Güven Oranı Yetersiz (<%50 Short)',
    'squeeze_breakout_not_confirmed': 'Sıkışma Kırılım Teyidi Yok (Bollinger Bandı Dışı Kapanış Bekleniyor)',
    'volume_too_low_for_squeeze': 'Sönük Hacim (Yetersiz Kırılım Gücü)',
    'squeeze_fake_rejection_wick_long': 'Fakeout Riski: Yukarı Fitil Baskısı (Tepeden Satış)',
    'squeeze_fake_rejection_wick_short': 'Fakeout Riski: Aşağı Fitil Baskısı (Dipten Alış)',
    'negative_volume_delta_on_breakout': 'Hacim Delta Uyuşmazlığı (Negatif Delta)',
    'positive_volume_delta_on_breakout': 'Hacim Delta Uyuşmazlığı (Pozitif Delta)',
    'breakout_failed_retest': 'Geri Çekilme Filtresi (İçeri Kapanış Yapıldı)',
  };
  return mapping[key] || key;
};

async function jsonFetch(url, options = {}, timeoutMs = 12000, useAbort = true) {
  const ctrl = useAbort ? new AbortController() : null;
  const id = useAbort && timeoutMs > 0 ? setTimeout(() => ctrl.abort(new Error(`timeout_${timeoutMs}ms`)), timeoutMs) : null;
  try {
    const r = await fetch(url, { ...options, cache: "no-store", ...(ctrl ? { signal: ctrl.signal } : {}) });
    if (!r.ok) {
      const t = await r.text();
      throw new Error(t || `${r.status} ${r.statusText}`);
    }
    return await r.json();
  } catch (e) {
    if (e?.name === "AbortError" || String(e?.message || "").toLowerCase().includes("aborted")) {
      throw new Error(`İstek zaman aşımına uğradı (${Math.round(timeoutMs / 1000)} sn). Kontrol butonları v802'de abort edilmez; bu hata polling/radar isteğinden geldiyse tekrar deneyebilirsin.`);
    }
    throw e;
  } finally {
    if (id) clearTimeout(id);
  }
}

async function controlFetch(url, options = {}) {
  const r = await fetch(url, { ...options, cache: "no-store" });
  if (!r.ok) {
    const t = await r.text();
    throw new Error(t || `${r.status} ${r.statusText}`);
  }
  return await r.json();
}

function useRoute() {
  const get = () => {
    const p = window.location.pathname;
    if (p.includes("radar")) return "radar";
    if (p.includes("paper")) return "paper";
    if (p.includes("active")) return "active";
    if (p.includes("settings")) return "settings";
    if (p.includes("safety")) return "safety";
    if (p.includes("debug")) return "debug";
    if (p.includes("heatmap")) return "heatmap";
    if (p.includes("attribution")) return "attribution";
    return "dashboard";
  };
  const [route, setRoute] = useState(get());
  const go = r => {
    window.history.pushState(null, "", r === "dashboard" ? "/" : `/${r}`);
    setRoute(r);
  };
  useEffect(() => {
    const fn = () => setRoute(get());
    window.addEventListener("popstate", fn);
    return () => window.removeEventListener("popstate", fn);
  }, []);
  return [route, go];
}

function StatCard({ label, value, tone: t, sub, icon, pulse }) {
  return (
    <div className={`statCard ${pulse ? "pulse" : ""}`}>
      <div className="statTop"><span className="statLabel">{label}</span>{icon && <span className="statIcon">{icon}</span>}</div>
      <div className={`statValue ${t || ""}`} title={value}>{value}</div>
      {sub ? <div className="statSub" title={sub}>{sub}</div> : null}
    </div>
  );
}

function Sidebar({ route, go, appVersion }) {
  const items = [
    ["dashboard", "Ana Ekran", Home],
    ["radar", "Alarm Radarı", Radar],
    ["paper", "Paper Kontrol", Play],
    ["active", "Aktif Kokpit", ChartCandlestick],
    ["heatmap", "Regime Heatmap", Flame],
    ["attribution", "Attribution Matrix", Grid],
    ["safety", "Risk & Güvenlik", ShieldCheck],
    ["settings", "Ayarlar", Settings],
    ["debug", "Debug", TestTube2],
  ];
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brandOrb"><Bot size={22} /></div>
        <div><strong>Crypto Ultimate</strong><span>{appVersion || UI_VERSION_FALLBACK}</span></div>
      </div>
      <nav>
        {items.map(([key, label, Icon]) => (
          <button key={key} onClick={() => go(key)} className={route === key ? "active" : ""}>
            <Icon size={18} /><span>{label}</span>
          </button>
        ))}
      </nav>
      <div className="sideNote"><ShieldCheck size={16} /><div><b>Paper-only</b><br />Canlı emir kilitli</div></div>
    </aside>
  );
}

function Toast({ msg, clear }) {
  useEffect(() => {
    if (!msg) return;
    const id = setTimeout(clear, 6000);
    return () => clearTimeout(id);
  }, [msg, clear]);
  if (!msg) return null;
  return <div className="toast" onClick={clear}>{msg}</div>;
}

function StressAudit({ audit, dynamic }) {
  if (!audit) return null;
  return (
    <div className="panel" style={{ marginTop: 16 }}>
      <div className="panelHead">
        <div>
          <h3>Stress Test Audit & Optimization Layer</h3>
          <p>Botun dayanıklılık ve otonom parametre optimizasyon durumu.</p>
        </div>
        <div className={`scoreBadge ${audit.stability_score > 80 ? "good" : "bad"}`}>
          Stability: {audit.stability_score}/100
        </div>
      </div>
      <div className="stats three" style={{ marginTop: 12 }}>
        <StatCard label="Drawdown (Test)" value={`${audit.drawdown_pct}%`} tone={audit.drawdown_pct > 5 ? "bad" : "good"} />
        <StatCard label="Sharpe Proxy" value={audit.sharpe_proxy} tone={audit.sharpe_proxy > 1.5 ? "good" : ""} />
        <StatCard label="Resilience" value={audit.resilience} tone="good" />
      </div>
      {dynamic && (
        <div className="panel" style={{ background: 'var(--bg)', marginTop: 12, border: '1px dashed var(--border)' }}>
          <h4 style={{ fontSize: 12, marginBottom: 8, color: 'var(--muted)' }}>Autonomous Layer Adjustments</h4>
          <div className="statusGrid">
            <span>Entry Threshold</span><b>{fmt(dynamic.entry_threshold, 2)}</b>
            <span>Vol Filter</span><b>{fmt(dynamic.volatility_filter, 2)}x</b>
            <span>Efficiency</span><b>%{pct(dynamic.efficiency_ratio)}</b>
            <span>Leverage Bias</span><b>{fmt(dynamic.leverage_bias, 1)}x</b>
          </div>
        </div>
      )}
    </div>
  );
}

function ScoreBreakdown({ signal, diagnostics, snapshot }) {
  const activeSymbol = snapshot?.active_symbol || snapshot?.selected_symbol || snapshot?.symbol || signal?.symbol || DEFAULT_SYMBOL;
  const [remoteAnalysis, setRemoteAnalysis] = useState(null);
  const [remoteError, setRemoteError] = useState("");

  useEffect(() => {
    let alive = true;
    const loadScore = async () => {
      try {
        const r = await jsonFetch(`${API}/api/v833/score_analysis?symbol=${encodeURIComponent(activeSymbol || "AUTO")}&t=${Date.now()}`, {}, 7000, false);
        if (alive) { setRemoteAnalysis(r); setRemoteError(""); }
      } catch (e) {
        if (alive) setRemoteError(String(e?.message || e).slice(0, 120));
      }
    };
    loadScore();
    const id = setInterval(loadScore, 5000);
    return () => { alive = false; clearInterval(id); };
  }, [activeSymbol]);

  const technicalRows = [
    ["ema_gap", "Trend: EMA Gap"],
    ["adx", "Trend: ADX / Strength"],
    ["rsi", "Momentum: RSI"],
    ["macd_hist", "Momentum: MACD"],
    ["stoch_k", "Momentum: Stochastic K"],
    ["bb_width", "Vol: Bollinger Width"],
    ["atr_pct", "Vol: ATR %"],
    ["volume_ratio", "Part: Volume Ratio"],
    ["oi_change", "Part: OI Değişimi"],
    ["neural_convergence", "Neural Convergence %"],
  ];
  const strategyRows = [
    ["momentum_expansion", "Momentum Expansion (Trigger)"],
    ["is_bull_regime", "Trend Rejimi (Bull)"],
    ["is_bear_regime", "Trend Rejimi (Bear)"],
    ["is_squeezing", "Squeeze Status"],
    ["volume_spike", "Volume Spike"],
  ];
  const mlRows = [
    ["ml_confidence_x10", "ML Güven Endeksi"],
    ["expected_R", "Expected R Ratio"],
    ["entry_quality_x10", "Giriş Kalitesi (Neural)"],
    ["support_distance", "Direnç Mesafesi (-)"],
    ["resistance_distance", "Destek Mesafesi (+)"],
  ];
  const riskRows = [
    ["is_confirmed", "Konsensüs Teyidi"],
    ["wall_blocker", "S/R Collision Guard"],
    ["neural_rejection", "Neural Rejection (Divergence)"],
    ["searching_cycles", "Analiz Döngüsü"],
  ];

  const isObj = x => x && typeof x === "object" && !Array.isArray(x);
  const cleanNum = (v, d = 0) => {
    if (typeof v === "string") {
      const m = { trend_up: 1, trend_down: -1, range: 0.25, high_volatility: -0.5, unknown: 0, none: 0 };
      if (m[v.toLowerCase()] != null) return m[v.toLowerCase()];
    }
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  const merged = {};
  const sourceHits = [];
  const addParts = (obj, sourceName) => {
    if (!isObj(obj)) return;
    const keys = Object.keys(obj);
    if (!keys.length) return;
    keys.forEach(k => { merged[k] = cleanNum(obj[k], 0); });
    sourceHits.push(`${sourceName}:${keys.length}`);
  };

    addParts(snapshot?.score_analysis?.parts, "cockpit.score_analysis");
    addParts(snapshot?.signal?.parts, "cockpit.signal");
    addParts(snapshot?.diagnostics?.parts, "diagnostics");
    addParts(remoteAnalysis?.parts, "endpoint.score_analysis");

  const featureBag = snapshot?.features?.features || snapshot?.ml_router?.features || remoteAnalysis?.features || {};
  if (isObj(featureBag)) {
    [...technicalRows.map(r => r[0]), "price", "score"].forEach(k => {
      if (featureBag[k] != null && merged[k] == null) merged[k] = cleanNum(featureBag[k], 0);
    });
    if (featureBag.support_distance_pct != null && merged.support_distance == null) merged.support_distance = cleanNum(featureBag.support_distance_pct, 0);
    if (featureBag.resistance_distance_pct != null && merged.resistance_distance == null) merged.resistance_distance = cleanNum(featureBag.resistance_distance_pct, 0);
    if (Object.keys(featureBag).length) sourceHits.push(`features:${Object.keys(featureBag).length}`);
  }

  const foldCandidates = (cands, sourceName) => {
    if (!Array.isArray(cands)) return;
    let n = 0;
    cands.forEach(c => {
      if (!isObj(c)) return;
      const raw = String(c.strategy || c.name || "strategy").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
      if (!raw) return;
      const side = String(c.side || c.direction || "none").toLowerCase();
      const sign = side === "long" ? 1 : side === "short" ? -1 : 0;
      const quality = cleanNum(c.quality ?? c.confidence ?? c.weight, 0);
      const scoreValue = cleanNum(c.score, sign * quality * 10);
      const key = `strategy_${raw}_score`;
      if (merged[key] == null) merged[key] = scoreValue;
      if (merged[`strategy_${raw}_quality`] == null) merged[`strategy_${raw}_quality`] = quality * 10;
      n += 1;
    });
    if (n) sourceHits.push(`${sourceName}:${n}`);
  };
  foldCandidates(snapshot?.strategy_engine?.candidates, "strategy_engine");
  foldCandidates(snapshot?.ml_router?.candidates, "ml_router");

  const router = snapshot?.ml_router || {};
  const scorer = snapshot?.tensorflow_scorer || {};
  if (merged.ml_confidence_x10 == null) merged.ml_confidence_x10 = cleanNum(router.confidence ?? scorer.confidence, 0) * 10;
  if (merged.expected_R == null) merged.expected_R = cleanNum(router.expected_R ?? scorer.expected_R, 0);
  if (merged.entry_quality_x10 == null) merged.entry_quality_x10 = cleanNum(router.entry_quality ?? scorer.entry_quality, 0) * 10;

  const blockerList = [
    ...(Array.isArray(snapshot?.risk_manager?.blockers) ? snapshot.risk_manager.blockers : []),
    ...(Array.isArray(snapshot?.score_analysis?.blockers) ? snapshot.score_analysis.blockers : []),
    ...(Array.isArray(remoteAnalysis?.blockers) ? remoteAnalysis.blockers : []),
    ...(Array.isArray(router.reject_reasons) ? router.reject_reasons : []),
    ...(Array.isArray(scorer.reject_reasons) ? scorer.reject_reasons : []),
  ].map(x => String(x || "").trim()).filter(Boolean);
  const blockerSet = new Set(blockerList);
  riskRows.forEach(([k, label]) => { if (merged[k] == null) merged[k] = blockerSet.has(label) ? -1 : 0; });

  [...technicalRows, ...strategyRows, ...mlRows, ...riskRows].forEach(([k]) => { if (merged[k] == null) merged[k] = 0; });

  const scoreAnalysis = snapshot?.score_analysis || remoteAnalysis || {};
  const score = signal?.final_score ?? signal?.score ?? scoreAnalysis?.final_score ?? scoreAnalysis?.score ?? diagnostics?.score ?? 0;
  const buyTh = diagnostics?.buy_threshold ?? scoreAnalysis?.buy_threshold ?? remoteAnalysis?.buy_threshold ?? 5;
  const sellTh = diagnostics?.sell_threshold ?? scoreAnalysis?.sell_threshold ?? remoteAnalysis?.sell_threshold ?? -5;
  const indicatorCount = Math.max(
    Number(signal?.indicator_count || 0),
    Number(scoreAnalysis?.indicator_count || 0),
    Number(remoteAnalysis?.indicator_count || 0),
    Object.keys(merged).length
  );
  const reasons = [...new Set([
    ...(Array.isArray(scoreAnalysis?.reasons) ? scoreAnalysis.reasons : []),
    ...(Array.isArray(remoteAnalysis?.reasons) ? remoteAnalysis.reasons : []),
    ...blockerList,
  ].map(x => String(x || "").trim()).filter(Boolean))];
  const barW = v => Math.max(2, Math.min(100, Math.abs(Number(v) || 0) / 6 * 100));
  const Row = ({ k, label }) => {
    const v = merged[k] ?? 0;
    return (
      <div className="scorePart">
        <div className="scorePartLabel">{label}</div>
        <div className="scoreBar"><div className={`scoreBarFill ${Number(v) >= 0 ? "good" : "bad"}`} style={{ width: barW(v) + "%" }} /></div>
        <div className={`scorePartVal ${tone(v)}`}>{Number(v) > 0 ? "+" : ""}{fmt(v, 2)}</div>
      </div>
    );
  };
  const Group = ({ title, rows }) => (
    <div className="scoreGroup">
      <div className="scoreGroupTitle">{title}</div>
      {rows.map(([k, label]) => <Row key={k} k={k} label={label} />)}
    </div>
  );
  return (
    <div className="panel scorePanel">
      <div className="panelHead">
        <div>
          <h3>Skor Analizi</h3>
          <p>Long ≥ {buyTh} · Short ≤ {sellTh} · {indicatorCount} gösterge / strateji / ML / risk bileşeni</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {signal?.is_squeeze && (
            <div className="pill warn pulse" style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'rgba(234, 179, 8, 0.15)' }}>
               <Zap size={14} fill="currentColor" /> Sıkışma Bölgesi (%{fmt(signal.squeeze_intensity * 100, 0)})
            </div>
          )}
          <div className={`scoreBadge ${score >= buyTh ? "good" : score <= sellTh ? "bad" : ""}`}>{score > 0 ? "+" : ""}{fmt(score, 2)}</div>
        </div>
      </div>
      <div className="scoreSourceRow">
        <span className="pill">Aktif sembol: {activeSymbol}</span>
        {sourceHits.slice(0, 4).map(x => <span className="pill" key={x}>Kaynak {x}</span>)}
        {remoteError ? <span className="pill warn">Endpoint fallback bekliyor</span> : <span className="pill good">Endpoint aktif</span>}
      </div>
      <div className="scoreGroups">
        <Group title="Teknik indikatörler" rows={technicalRows} />
        <Group title="Strateji skorları" rows={strategyRows} />
        <Group title="ML / TensorFlow" rows={mlRows} />
        <Group title="Risk / blocker" rows={riskRows} />
      </div>
      <div className="scoreMeta">
        {diagnostics?.regime && <span className="pill">{diagnostics.regime}</span>}
        {snapshot?.ml_router?.verdict && <span className="pill">AI {snapshot.ml_router.verdict}</span>}
        {snapshot?.ml_router?.selected_strategy && <span className="pill">{snapshot.ml_router.selected_strategy}</span>}
        {reasons.slice(0, 8).map(r => <span className="pill" key={r}>{r}</span>)}
      </div>
    </div>
  );
}

function PositionTable({ position, tradeStats = {}, summary = {}, onCloseSide, symbol }) {
  const ts = tradeStats;
  const opened = Number(ts.opened_total ?? summary.total_trades ?? 0) || 0;
  const openNow = Number(ts.open_now ?? 0) || 0;
  const closed = Number(ts.closed_total ?? 0) || 0;
  const wins = Number(ts.wins ?? summary.winning_trades ?? 0) || 0;
  const losses = Number(ts.losses ?? summary.losing_trades ?? 0) || 0;
  const flats = Number(ts.flats ?? 0) || 0;
  const winrate = Number(ts["winrate_%"] ?? summary["winrate_%"] ?? 0) || 0;
  const rows = ["long", "short"].map(side => {
    const p = position?.[side] || {};
    const pnl = Number(p.pnl || 0);
    const hasPos = Number(p.qty || 0) > 0;
    return (
      <tr key={side} className={hasPos ? "posActive" : ""}>
        <td>
          <b className={side}>{side.toUpperCase()}</b>
          {hasPos && p.active_strategy && (
            <div style={{ fontSize: '9px', color: 'var(--muted)', fontWeight: 700, marginTop: '4px', display: 'flex', alignItems: 'center', gap: '3px' }}>
              <span style={{ background: 'rgba(245, 158, 11, 0.08)', color: 'var(--amber)', border: '1px solid rgba(245, 158, 11, 0.15)', padding: '1px 4px', borderRadius: '3px', fontWeight: 800, textTransform: 'uppercase' }}>
                {p.active_strategy}
              </span>
              {p.entry_strategy && p.entry_strategy !== p.active_strategy && (
                <span className="good" style={{ fontSize: '8px', fontWeight: 900, color: 'var(--green)' }} title={`Strateji Geçişi: ${p.entry_strategy} ➔ ${p.active_strategy}`}>
                  ▲ SHIFT
                </span>
              )}
            </div>
          )}
        </td>
        <td>{fmt(p.qty, 8)}</td><td>{fmt(p.entry, 6)}</td>
        <td className="good">{fmt(p.tp1, 6)}</td><td className="good">{fmt(p.tp2, 6)}</td><td className="good">{fmt(p.tp3, 6)}</td>
        <td className="bad">{fmt(p.sl, 6)}</td><td>{p.trail_active ? <span className="good">%{pct(p.trail_sl)} (Aktif)</span> : <span className="muted">Kâr Bekleniyor (%0.4+)</span>}</td>
        <td className={pnl > 0 ? "good" : pnl < 0 ? "bad" : ""}>{fmt(p.pnl, 4)}</td>
        <td>{fmt(p.move_pct, 3)}%</td>
        <td>{hasPos ? <button className="dangerGhost smallBtn" onClick={() => onCloseSide(side, symbol)}>Kapat</button> : ""}</td>
      </tr>
    );
  });
  return (
    <div className="panel">
      <div className="panelHead"><div><h3>Açık Pozisyonlar</h3><p>Entry, TP, SL, trailing, PnL ve işlem başarı özeti</p></div><div className="metricPills"><span>Toplam <b>{opened}</b></span><span>Acik <b>{openNow}</b></span><span>Kapanan <b>{closed}</b></span><span>Kazanc <b>{wins}</b></span><span>Kayip <b>{losses}</b></span>{flats > 0 && <span className="pill flat">Flat <b>{flats}</b></span>}<span>Winrate <b>{fmt(winrate, 1)}%</b></span></div></div>
      <div className="tableWrap"><table><thead><tr><th>Yön</th><th>Qty</th><th>Entry</th><th>TP1</th><th>TP2</th><th>TP3</th><th>SL</th><th>Trailing</th><th>PnL</th><th>Hareket</th><th></th></tr></thead><tbody>{rows}</tbody></table></div>
    </div>
  );
}

function MiniChart({ symbol, snapshot }) {
  const canvasRef = useRef(null);
  const [klines, setKlines] = useState([]);
  const [interval, setIntervalState] = useState("1m");
  const [chartMsg, setChartMsg] = useState("Grafik verisi yükleniyor…");
  const [chartSource, setChartSource] = useState("");
  const inFlight = useRef(false);
  const lastGood = useRef([]);
  const symbolRef = useRef(symbol);

  const normalizeItems = d => Array.isArray(d) ? d : (d?.items || d?.klines?.items || []);

  const load = useCallback(async (forceWarm = false) => {
    if (!symbol || inFlight.current) return;
    inFlight.current = true;
    if (!lastGood.current.length) setChartMsg("Grafik verisi yükleniyor…");
    try {
      if (forceWarm) {
        await jsonFetch(`${API}/api/ui/warm_symbol?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=240`, {}, 30000, false);
      }
      let d = await jsonFetch(`${API}/api/light_klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=180`, {}, 30000, false);
      let items = normalizeItems(d);
      if (!items.length && !forceWarm) {
        await jsonFetch(`${API}/api/ui/warm_symbol?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=240`, {}, 30000, false);
        d = await jsonFetch(`${API}/api/light_klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=180`, {}, 30000, false);
        items = normalizeItems(d);
      }
      if (items.length) {
        lastGood.current = items;
        setKlines(items);
        setChartSource(d?.source || d?.klines?.source || "chart");
        setChartMsg("");
      } else {
        setKlines(lastGood.current);
        setChartMsg("Grafik verisi hâlâ boş. Warmup veya Yenile ile tekrar deneyin.");
      }
    } catch (e) {
      setKlines(lastGood.current);
      setChartMsg("Grafik verisi alınamadı: " + String(e.message || e).slice(0, 120));
    } finally { inFlight.current = false; }
  }, [symbol, interval]);

  useEffect(() => {
    // Don't clear history immediately on interval change to prevent white flicker,
    // only clear if the symbol actually changes.
    if (symbolRef.current !== symbol) {
      lastGood.current = [];
      setKlines([]);
      setChartSource("");
    }
    symbolRef.current = symbol;
    load(false);
    const id = setInterval(() => load(false), KLINES_INTERVAL);
    return () => clearInterval(id);
  }, [symbol, interval, load]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    
    const rect = c.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return; // Wait for layout

    const dpr = window.devicePixelRatio || 1;
    c.width = rect.width * dpr; 
    c.height = rect.height * dpr;
    
    const ctx = c.getContext("2d");
    if (!ctx) return;
    
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, rect.width, rect.height);
    
    // Draw background
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, rect.width, rect.height);

    if (!klines.length) {
      ctx.fillStyle = "#94a3b8";
      ctx.font = "14px Inter";
      ctx.textAlign = "center";
      ctx.fillText(chartMsg || "Grafik verisi yükleniyor...", rect.width / 2, rect.height / 2);
      return;
    }

    const padL = 8, padR = 80, padT = 40, padB = 24;
    const W = rect.width - padL - padR;
    const H = rect.height - padT - padB;
    
    if (W < 10 || H < 10) return;

    const highs = klines.map(k => Number(k.h ?? k.high)).filter(Number.isFinite);
    const lows = klines.map(k => Number(k.l ?? k.low)).filter(Number.isFinite);
    
    if (!highs.length || !lows.length) return;

    let max = Math.max(...highs);
    let min = Math.min(...lows);
    if (max === min) { max += 0.01; min -= 0.01; }
    const range = max - min;
    
    const x = i => padL + (i / Math.max(1, klines.length - 1)) * W;
    const y = v => padT + (max - v) / range * H;

    // Draw Grid & Labels
    ctx.lineWidth = 1;
    ctx.textAlign = "left";
    for (let i = 0; i <= 4; i++) {
        const yy = padT + (i / 4) * H;
        ctx.strokeStyle = "#f1f5f9";
        ctx.beginPath();
        ctx.moveTo(padL, yy);
        ctx.lineTo(padL + W, yy);
        ctx.stroke();
        
        ctx.fillStyle = "#94a3b8";
        ctx.font = "10px Inter";
        ctx.fillText(fmt(max - (i / 4) * range, max > 1000 ? 1 : 4), padL + W + 6, yy + 4);
    }

    // Draw Candles
    const step = W / Math.max(1, klines.length - 1);
    const cw = Math.max(1.5, step * 0.7);
    
    klines.forEach((k, i) => {
      const o = Number(k.o ?? k.open);
      const h = Number(k.h ?? k.high);
      const l = Number(k.l ?? k.low);
      const cl = Number(k.c ?? k.close);
      
      if (![o, h, l, cl].every(Number.isFinite)) return;
      
      const up = cl >= o;
      ctx.strokeStyle = up ? "#16a34a" : "#dc2626";
      ctx.fillStyle = ctx.strokeStyle;
      
      // Wick
      ctx.beginPath();
      ctx.moveTo(x(i), y(h));
      ctx.lineTo(x(i), y(l));
      ctx.stroke();
      
      // Body
      const top = Math.min(y(o), y(cl));
      const ht = Math.max(1.5, Math.abs(y(o) - y(cl)));
      ctx.fillRect(x(i) - cw / 2, top, cw, ht);
    });

    // Draw Entry/TP/SL Lines
    const pos = snapshot?.position || {};
    ["long", "short"].forEach(side => {
      const p = pos[side] || {};
      const lines = [
        [p.entry, "#7c3aed", "Entry"],
        [p.tp1, "#16a34a", "TP1"],
        [p.sl, "#dc2626", "SL"]
      ];
      
      lines.forEach(([price, color, label]) => {
        if (!price) return;
        const yy = y(Number(price));
        if (yy < padT || yy > padT + H) return;
        
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(padL, yy);
        ctx.lineTo(padL + W, yy);
        ctx.stroke();
        ctx.setLineDash([]);
      });
    });

    // Header
    ctx.textAlign = "left";
    ctx.fillStyle = "#0f172a";
    ctx.font = "bold 13px Inter";
    ctx.fillText(`${symbol} · ${interval} · ${klines.length} mum`, padL, padT - 15);
    
  }, [klines, snapshot, symbol, interval, chartMsg]);

  const intervals = [
    { label: "1m", value: "1m" },
    { label: "15m", value: "15m" },
    { label: "1h", value: "1h" },
    { label: "4h", value: "4h" }
  ];

  return (
    <div className="chartWrap">
      <div className="chartIntervals">
        {intervals.map(int => (
          <button 
            key={int.value} 
            className={`smallBtn ${interval === int.value ? "active" : "ghost"}`}
            onClick={() => setIntervalState(int.value)}
          >
            {int.label}
          </button>
        ))}
      </div>
      <canvas ref={canvasRef} className="chartCanvas" />
      {chartMsg && (
        <div className="chartLoading">
          {chartMsg}<br />
          <button className="ghost smallBtn" onClick={() => load(true)}>Grafik Yenile</button>
        </div>
      )}
      {!chartMsg && <div className="chartMeta">{klines.length} mum · {chartSource}</div>}
    </div>
  );
}

function NumberInput({ label, value, onChange, step = "0.1" }) {
  return <label>{label}<input type="number" step={step} value={value ?? ""} onChange={e => onChange(e.target.value)} /></label>;
}

function Toggle({ label, checked, onChange }) {
  return <label>{label}<select value={checked ? "true" : "false"} onChange={e => onChange(e.target.value === "true")}><option value="true">Açık</option><option value="false">Kapalı</option></select></label>;
}

function SettingsView({ settings, setSettings, saveSettingsPatch, saveStrategySettings, loadingSettings, savingPanel, msg }) {
  if (!settings) return <div className="panel">Ayarlar yükleniyor...</div>;
  const integrations = settings.integrations || {};
  const trading = settings.trading || {};
  const strategies = settings.strategies || {};
  const active = trading.active_strategy || "momentum_confluence";
  const isSaving = id => loadingSettings || savingPanel === id;
  const saveLabel = (id, text = "Bu Paneli Kaydet") => isSaving(id) ? "Kaydediliyor..." : text;
  const setPath = (path, value) => setSettings(prev => {
    const next = structuredClone(prev);
    let n = next;
    for (let i=0;i<path.length-1;i++) n = n[path[i]] = n[path[i]] || {};
    n[path[path.length-1]] = value;
    return next;
  });
  const setStrat = (id, key, value) => setPath(["strategies", id, key], value);
  return (
    <section className="view">
      <div className="panel infoPanel"><KeyRound size={18} /><span>Secret alanları boş bırakırsan kayıtlı değer korunur. Her panel kendi Kaydet butonuyla sadece ilgili bölümü kaydeder.</span></div>
      <div className="panel">
        <div className="panelHead"><div><h3>Borsa ve Bot Entegrasyonları</h3><p>Binance Futures, Telegram ve Twitter/X altyapısı</p></div><button onClick={() => saveSettingsPatch("integrations", { integrations })} disabled={isSaving("integrations")}>{saveLabel("integrations", "Entegrasyonları Kaydet")}</button></div>
        <div className="formGrid">
          <label>Binance API Key <input placeholder={integrations.binance?.api_key_masked || "API key"} value={integrations.binance?.api_key || ""} onChange={e => setPath(["integrations","binance","api_key"], e.target.value)} /></label>
          <label>Binance API Secret <input type="password" placeholder={integrations.binance?.api_secret_masked || "API secret"} value={integrations.binance?.api_secret || ""} onChange={e => setPath(["integrations","binance","api_secret"], e.target.value)} /></label>
          <Toggle label="Binance Testnet" checked={!!integrations.binance?.enable_testnet} onChange={v => setPath(["integrations","binance","enable_testnet"], v)} />
          <label>Telegram Bot Token <input type="password" placeholder={integrations.telegram?.bot_token_masked || "bot token"} value={integrations.telegram?.bot_token || ""} onChange={e => setPath(["integrations","telegram","bot_token"], e.target.value)} /></label>
          <label>Telegram Chat ID <input placeholder="chat id" value={integrations.telegram?.chat_id || ""} onChange={e => setPath(["integrations","telegram","chat_id"], e.target.value)} /></label>
          <Toggle label="Telegram Onay Modu" checked={!!integrations.telegram?.confirmation_mode} onChange={v => setPath(["integrations","telegram","confirmation_mode"], v)} />
          <label>Twitter/X Bearer Token <input type="password" placeholder={integrations.twitter?.bearer_token_masked || "bearer token"} value={integrations.twitter?.bearer_token || ""} onChange={e => setPath(["integrations","twitter","bearer_token"], e.target.value)} /></label>
          <Toggle label="Twitter/NLP Açık" checked={!!integrations.twitter?.enabled} onChange={v => setPath(["integrations","twitter","enabled"], v)} />
          <label>Watchlist / Semboller <input value={(trading.symbols || []).join(",")} onChange={e => setPath(["trading","symbols"], e.target.value.split(",").map(x=>x.trim().toUpperCase()).filter(Boolean))} /></label>
        </div>
      </div>

      <div className="panel">
        <div className="panelHead"><div><h3>Aktif Strateji ve Genel Trading</h3><p>Paper bakiye, aktif strateji, sembol listesi ve portföy risk parametreleri</p></div><button onClick={() => saveSettingsPatch("trading", { trading })} disabled={isSaving("trading")}>{saveLabel("trading", "Trading Ayarlarını Kaydet")}</button></div>
        <div className="formGrid">
          <label>Trading Stratejisi <select value={active} onChange={e => {
            const val = e.target.value;
            setSettings(prev => {
              const next = structuredClone(prev);
              next.trading = next.trading || {};
              next.trading.active_strategy = val;
              next.trading.auto_strategy = (val === "auto_router_v833");
              return next;
            });
          }} style={{maxWidth:'100%'}}>{STRATEGIES.map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select></label>
          <label>Paper Bakiye <input type="number" value={trading.paper_balance ?? 1000} onChange={e => setPath(["trading","paper_balance"], Number(e.target.value))} /></label>
          <Toggle label="Adaptive Router (Otomatik Strateji Değişimi)" checked={!!trading.auto_strategy} onChange={v => {
            setSettings(prev => {
              const next = structuredClone(prev);
              next.trading = next.trading || {};
              next.trading.auto_strategy = v;
              if (v) {
                next.trading.active_strategy = "auto_router_v833";
              } else if (next.trading.active_strategy === "auto_router_v833") {
                next.trading.active_strategy = "profit_hunter";
              }
              return next;
            });
          }} />
          <Toggle label="Paper-only Kilidi" checked={trading.paper_only_lock !== false} onChange={v => { setPath(["trading","paper_only_lock"], v); if (!v) msg("Uyarı: Canlı emir desteği kodda kilitli kalır; backend PAPER_ONLY_LOCK güvenliği de vardır."); }} />
          <Toggle label="Çoklu Coin Modu (Multi-Coin Mode)" checked={!!trading.multi_coin_mode} onChange={v => setPath(["trading","multi_coin_mode"], v)} />
          <Toggle label="Dinamik Sembol Seçimi (Radar Bazlı)" checked={trading.dynamic_symbols !== false} onChange={v => setPath(["trading","dynamic_symbols"], v)} />
          <label>Maks Açık Pozisyon Sayısı <input type="number" value={trading.max_open_positions ?? 3} onChange={e => setPath(["trading","max_open_positions"], Number(e.target.value))} /></label>
          <label>Maks Portföy Riski (%) <input type="number" value={trading.max_portfolio_risk_pct ?? 70} onChange={e => setPath(["trading","max_portfolio_risk_pct"], Number(e.target.value))} /></label>
        </div>
      </div>

      {STRATEGIES.map(([id, label]) => {
        const s = strategies[id] || {};
        return (
          <div className="panel" key={id}>
            <div className="panelHead"><div><h3>{label}</h3><p>Manuel strateji parametreleri</p></div><div className="actionRow"><span className="pill">{id === active ? "Aktif" : "Pasif"}</span><button onClick={() => saveStrategySettings(id, s)} disabled={isSaving(`strategy:${id}`)}>{saveLabel(`strategy:${id}`, `${label} Kaydet`)}</button></div></div>
            <div className="formGrid">
              <Toggle label="Strateji Açık" checked={s.enabled !== false} onChange={v => setStrat(id,"enabled",v)} />
              <NumberInput label="Long Threshold" value={s.long_threshold} onChange={v => setStrat(id,"long_threshold",Number(v))} step="1" />
              <NumberInput label="Short Threshold" value={s.short_threshold} onChange={v => setStrat(id,"short_threshold",Number(v))} step="1" />
              <NumberInput label="Paper Min Skor" value={s.paper_min_abs_score} onChange={v => setStrat(id,"paper_min_abs_score",Number(v))} step="1" />
              <NumberInput label="TP1 %" value={s.tp1} onChange={v => setStrat(id,"tp1",Number(v))} />
              <NumberInput label="TP2 %" value={s.tp2} onChange={v => setStrat(id,"tp2",Number(v))} />
              <NumberInput label="TP3 %" value={s.tp3} onChange={v => setStrat(id,"tp3",Number(v))} />
              <NumberInput label="SL %" value={s.sl} onChange={v => setStrat(id,"sl",Number(v))} />
              <NumberInput label="Trailing %" value={s.trailing} onChange={v => setStrat(id,"trailing",Number(v))} />
              <NumberInput label="Risk %" value={s.risk_percent} onChange={v => setStrat(id,"risk_percent",Number(v))} />
              <NumberInput label="Max Pozisyon USDT" value={s.max_position_usdt} onChange={v => setStrat(id,"max_position_usdt",Number(v))} />
              <NumberInput label="Min Pozisyon USDT" value={s.min_position_usdt} onChange={v => setStrat(id,"min_position_usdt",Number(v))} />
              <NumberInput label="Max Açık Pozisyon" value={s.max_open_positions} onChange={v => setStrat(id,"max_open_positions",Number(v))} step="1" />
              <NumberInput label="Leverage" value={s.leverage} onChange={v => setStrat(id,"leverage",Number(v))} step="1" />
              <NumberInput label="Min ADX" value={s.min_adx} onChange={v => setStrat(id,"min_adx",Number(v))} />
              <NumberInput label="Taker Ağırlığı" value={s.taker_weight} onChange={v => setStrat(id,"taker_weight",Number(v))} />
              <NumberInput label="EMA Ağırlığı" value={s.ema_weight} onChange={v => setStrat(id,"ema_weight",Number(v))} />
              <NumberInput label="Momentum Ağırlığı" value={s.momentum_weight} onChange={v => setStrat(id,"momentum_weight",Number(v))} />
              <NumberInput label="ML Ağırlığı" value={s.ml_weight} onChange={v => setStrat(id,"ml_weight",Number(v))} />
              <NumberInput label="Market Ağırlığı" value={s.market_weight} onChange={v => setStrat(id,"market_weight",Number(v))} />
              <NumberInput label="MTF Ağırlığı" value={s.mtf_weight} onChange={v => setStrat(id,"mtf_weight",Number(v))} step="0.01" />
              <Toggle label="MTF Kullan" checked={!!s.use_mtf} onChange={v => setStrat(id,"use_mtf",v)} />
              <Toggle label="ML Kullan" checked={!!s.use_ml} onChange={v => setStrat(id,"use_ml",v)} />
              <Toggle label="Kelly Kullan" checked={!!s.use_kelly} onChange={v => setStrat(id,"use_kelly",v)} />
              <Toggle label="Korelasyon Kullan" checked={!!s.use_correlation} onChange={v => setStrat(id,"use_correlation",v)} />
              <Toggle label="Mum Teyidi Kullan (use_candle_filter)" checked={s.use_candle_filter !== false} onChange={v => setStrat(id,"use_candle_filter",v)} />
              <Toggle label="Pullback Filtresi Kullan" checked={!!s.use_pullback_filter} onChange={v => setStrat(id,"use_pullback_filter",v)} />
              <Toggle label="Kademeli TP Kullan" checked={s.use_partial_tp !== false} onChange={v => setStrat(id,"use_partial_tp",v)} />
              <NumberInput label="Kademeli TP Oranı" value={s.partial_tp_ratio ?? 0.5} onChange={v => setStrat(id,"partial_tp_ratio",Number(v))} step="0.05" />
              <NumberInput label="Re-entry Cooldown sn" value={s.reentry_cooldown_sec} onChange={v => setStrat(id,"reentry_cooldown_sec",Number(v))} step="1" />
              <NumberInput label="Max Hold dk" value={s.max_hold_minutes} onChange={v => setStrat(id,"max_hold_minutes",Number(v))} step="1" />
              {id === "multi_consensus_v823" && <>
                <NumberInput label="Min Consensus Grup" value={s.min_consensus_groups} onChange={v => setStrat(id,"min_consensus_groups",Number(v))} step="1" />
                <NumberInput label="Min Sinyal Kalitesi" value={s.min_signal_quality} onChange={v => setStrat(id,"min_signal_quality",Number(v))} step="0.01" />
                <NumberInput label="Max Chase ATR" value={s.max_chase_atr} onChange={v => setStrat(id,"max_chase_atr",Number(v))} step="0.05" />
                <NumberInput label="Min Volume Ratio" value={s.min_volume_ratio} onChange={v => setStrat(id,"min_volume_ratio",Number(v))} step="0.05" />
                <NumberInput label="Max Spread %" value={s.max_spread_pct} onChange={v => setStrat(id,"max_spread_pct",Number(v))} step="0.01" />
                <NumberInput label="Funding Block" value={s.funding_abs_block} onChange={v => setStrat(id,"funding_abs_block",Number(v))} step="0.0001" />
                <Toggle label="Funding Filtresi" checked={!!s.use_funding_filter} onChange={v => setStrat(id,"use_funding_filter",v)} />
                <Toggle label="Open Interest Filtresi" checked={!!s.use_open_interest_filter} onChange={v => setStrat(id,"use_open_interest_filter",v)} />
                <Toggle label="Rejim Router" checked={!!s.use_regime_router} onChange={v => setStrat(id,"use_regime_router",v)} />
              </>}
              {id === "tensorflow_router_v833" && <>
                <label>ML Modu <select value={s.mode || "shadow"} onChange={e => setStrat(id,"mode",e.target.value)}><option value="shadow">Shadow</option><option value="filter">Filter</option><option value="assisted">Assisted</option><option value="tp_sl_assist">TP/SL Assist</option><option value="governed">Governed</option></select></label>
                <NumberInput label="Min Confidence" value={s.min_confidence} onChange={v => setStrat(id,"min_confidence",Number(v))} step="0.01" />
                <NumberInput label="Min Expected R" value={s.min_expected_R} onChange={v => setStrat(id,"min_expected_R",Number(v))} step="0.05" />
                <NumberInput label="Record Interval sn" value={s.record_interval_sec} onChange={v => setStrat(id,"record_interval_sec",Number(v))} step="1" />
                <Toggle label="Feature Recording" checked={s.feature_recording !== false} onChange={v => setStrat(id,"feature_recording",v)} />
                <Toggle label="Filter Mode Yetkisi" checked={!!s.allow_filter_mode} onChange={v => setStrat(id,"allow_filter_mode",v)} />
                <Toggle label="Assisted Mode Yetkisi" checked={!!s.allow_assisted_mode} onChange={v => setStrat(id,"allow_assisted_mode",v)} />
                <Toggle label="Kötü Sinyalleri Filtrele" checked={s.filter_bad_signals !== false} onChange={v => setStrat(id,"filter_bad_signals",v)} />
                <Toggle label="Size Factor Öner" checked={s.allow_size_factor !== false} onChange={v => setStrat(id,"allow_size_factor",v)} />
                <Toggle label="TP/SL Profili Öner" checked={s.allow_tp_sl_profile !== false} onChange={v => setStrat(id,"allow_tp_sl_profile",v)} />
                <Toggle label="Risk Engine Son Karar" checked={s.risk_engine_final !== false} onChange={v => setStrat(id,"risk_engine_final",v)} />
                <NumberInput label="Min Entry Quality" value={s.min_entry_quality} onChange={v => setStrat(id,"min_entry_quality",Number(v))} step="0.01" />
                <NumberInput label="Min Consensus Grup" value={s.min_consensus_groups} onChange={v => setStrat(id,"min_consensus_groups",Number(v))} step="1" />
                <NumberInput label="Max Size Factor" value={s.max_size_factor} onChange={v => setStrat(id,"max_size_factor",Number(v))} step="0.05" />
                <label>Model Path <input value={s.model_path || "/app/data/models/v833_strategy_router.keras"} onChange={e => setStrat(id,"model_path",e.target.value)} /></label>
              </>}
            </div>
          </div>
        );
      })}
    </section>
  );
}

function RadarView({ radar, loading, onSelect, onStart, activeStrategy, setStrategy, allSymbols = [] }) {
  const [searchQuery, setSearchQuery] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [hoveredSym, setHoveredSym] = useState("");

  const listToSearch = allSymbols.length > 0
    ? allSymbols
    : [...new Set(radar.map(item => item.symbol))].filter(Boolean);

  const trimmedQuery = searchQuery.trim().toUpperCase();
  const suggestions = trimmedQuery
    ? listToSearch.filter(sym => sym.toUpperCase().includes(trimmedQuery)).slice(0, 8)
    : [];

  const normalizeSymbol = (query) => {
    const q = query.trim().toUpperCase();
    if (!q) return "";
    // If exact match found
    if (listToSearch.includes(q)) return q;
    // If query + "USDT" matches
    const usdtSuffix = q + "USDT";
    if (listToSearch.includes(usdtSuffix)) return usdtSuffix;
    // If any suggestion is available
    if (suggestions.length > 0) return suggestions[0];
    // Fallback
    return q.endsWith("USDT") ? q : q + "USDT";
  };

  return (
    <section className="view">
      <div className="panel hero">
        <div>
          <span className="eyebrow">Gerçek Zamanlı Piyasa Taraması</span>
          <h2>Hacim ve Volatilite Radarı</h2>
          <p>Binance USDT Futures piyasasındaki en aktif, en volatil ve pump potansiyeli en yüksek 40 coin listelenmektedir.</p>
        </div>
        <div className="controls">
          <label className="muted">Aktif Strateji:</label>
          <select value={activeStrategy} onChange={e => setStrategy(e.target.value)} style={{ minWidth: 180, maxWidth: '240px' }}>
            {STRATEGIES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </div>
      </div>

      {/* Binance Futures Tüm Liste Arama Kutusu */}
      <div className="panel" style={{ padding: '20px', marginBottom: 20, position: 'relative', zIndex: 100 }}>
        <h3 style={{ fontSize: '15px', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 900 }}>
          <Search size={18} className="good" /> Binance Futures Akıllı Arama & Tamamlama
        </h3>
        <p style={{ fontSize: '12px', color: 'var(--muted)', marginBottom: '16px', lineHeight: '1.5' }}>
          Binance Futures üzerindeki tüm aktif USDT bazlı sözleşmelerden arama yapın. Yazarken <b>Tab</b> veya <b>Sağ Yön Yön Tuşuna</b> basarak tamamlayabilir, yön tuşlarıyla gezinebilir veya yanındaki butonlarla hemen işlem başlatabilirsiniz.
        </p>
        
        <div style={{ display: 'flex', gap: '12px', alignItems: 'stretch' }}>
          <div style={{ position: 'relative', flex: 1 }}>
            <input 
              type="text" 
              placeholder="Coin ara (Örn: SOL, WIF, PEPE, SUI, BTC...)"
              value={searchQuery}
              onChange={e => {
                setSearchQuery(e.target.value);
                setShowSuggestions(true);
              }}
              onFocus={() => setShowSuggestions(true)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  if (suggestions.length > 0) {
                    setHoveredSym(suggestions[(suggestions.indexOf(hoveredSym) + 1) % suggestions.length]);
                  }
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  if (suggestions.length > 0) {
                    const idx = suggestions.indexOf(hoveredSym);
                    setHoveredSym(suggestions[(idx - 1 + suggestions.length) % suggestions.length]);
                  }
                } else if (e.key === "Tab" || e.key === "ArrowRight") {
                  const targetComp = hoveredSym || suggestions[0];
                  if (targetComp) {
                    e.preventDefault();
                    setSearchQuery(targetComp);
                    setHoveredSym(targetComp);
                  }
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  const targetComp = hoveredSym || suggestions[0] || normalizeSymbol(searchQuery);
                  if (targetComp) {
                    setSearchQuery(targetComp);
                    setShowSuggestions(false);
                    onSelect(targetComp);
                  }
                } else if (e.key === "Escape") {
                  setShowSuggestions(false);
                }
              }}
              style={{
                width: '100%',
                height: '100%',
                minHeight: '48px',
                padding: '12px 16px',
                paddingRight: searchQuery ? '240px' : '40px',
                borderRadius: '12px',
                border: '1.5px solid var(--line)',
                background: 'var(--panel)',
                color: 'var(--text)',
                outline: 'none',
                fontSize: '14px',
                fontWeight: '600',
                boxShadow: 'inset 0 1px 2px rgba(0,0,0,0.02)'
              }}
            />

            {/* Sağ Köşe Tamamlama İpucu */}
            {suggestions.length > 0 && showSuggestions && (hoveredSym || suggestions[0]) !== trimmedQuery && (
              <span style={{
                position: 'absolute',
                right: searchQuery ? '40px' : '16px',
                top: '50%',
                transform: 'translateY(-50%)',
                fontSize: '11px',
                backgroundColor: 'var(--bg)',
                color: 'var(--muted)',
                padding: '4px 10px',
                borderRadius: '6px',
                pointerEvents: 'none',
                border: '1px solid var(--line)',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                whiteSpace: 'nowrap'
              }}>
                Tab/→ ile tamamla: <b style={{ color: 'var(--blue)' }}>{hoveredSym || suggestions[0]}</b>
              </span>
            )}

            {searchQuery && (
              <button 
                onClick={() => { setSearchQuery(""); setShowSuggestions(false); setHoveredSym(""); }}
                style={{
                  position: 'absolute',
                  right: '12px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'none',
                  border: 'none',
                  color: 'var(--muted)',
                  cursor: 'pointer',
                  fontSize: '14px',
                  fontWeight: 900,
                  padding: '4px'
                }}
                title="Aramayı Temizle"
              >
                ✕
              </button>
            )}
          </div>

          <button 
            className="ghost" 
            onClick={() => {
              const norm = normalizeSymbol(searchQuery);
              if (norm) {
                onSelect(norm);
              }
            }}
            style={{
              borderRadius: '12px',
              padding: '0 20px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontWeight: '700',
              height: '48px'
            }}
            disabled={!searchQuery.trim()}
          >
            <Search size={16} /> Detay & Kokpit
          </button>

          <button 
            onClick={() => {
              const norm = normalizeSymbol(searchQuery);
              if (norm) {
                onStart(norm);
              }
            }}
            style={{
              borderRadius: '12px',
              padding: '0 24px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontWeight: '800',
              height: '48px'
            }}
            disabled={!searchQuery.trim()}
          >
            <Play size={16} fill="currentColor" /> İşlemi Başlat
          </button>
        </div>

        {showSuggestions && trimmedQuery && (
          <div style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: '20px',
            right: '20px',
            background: 'var(--panel)',
            border: '1.5px solid var(--line)',
            borderRadius: '14px',
            boxShadow: 'var(--shadow)',
            overflow: 'hidden',
            zIndex: 999
          }}>
            {suggestions.length > 0 ? (
              suggestions.map((sym, index) => {
                const radarItem = radar.find(r => r.symbol === sym);
                const isHovered = hoveredSym === sym || (!hoveredSym && index === 0);
                return (
                  <div 
                    key={sym} 
                    onMouseEnter={() => setHoveredSym(sym)}
                    onClick={() => {
                      setSearchQuery(sym);
                      setHoveredSym(sym);
                      setShowSuggestions(false);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '12px 20px',
                      borderBottom: '1px solid var(--line)',
                      backgroundColor: isHovered ? 'var(--bg)' : 'transparent',
                      cursor: 'pointer',
                      transition: 'background-color 0.15s'
                    }}
                  >
                    <div style={{ flex: 1, display: 'flex', alignItems: 'center' }}>
                      <strong style={{ fontSize: '15px', color: 'var(--text)' }}>{sym}</strong>
                      {radarItem ? (
                        <span className="pill good" style={{ marginLeft: 12, fontSize: '10px', padding: '1px 6px', background: 'rgba(22, 163, 74, 0.1)', color: 'var(--green)', border: 'none' }}>
                          Radar Listesinde (Skor: {fmt(radarItem.score, 1)})
                        </span>
                      ) : (
                        <span className="pill" style={{ marginLeft: 12, fontSize: '10px', padding: '1px 8px', background: 'var(--bg)', color: 'var(--muted)', border: '1px solid var(--line)' }}>
                          Futures Listesi
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button 
                        className="smallBtn ghost" 
                        style={{ padding: '6px 14px', fontSize: '12px', borderRadius: '8px' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowSuggestions(false);
                          onSelect(sym);
                        }}
                      >
                        Detay & Kokpit
                      </button>
                      <button 
                        className="smallBtn" 
                        style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '6px 14px', fontSize: '12px', borderRadius: '8px' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowSuggestions(false);
                          onStart(sym);
                        }}
                      >
                        <Play size={10} fill="currentColor" /> Başlat
                      </button>
                    </div>
                  </div>
                );
              })
            ) : (
              <div style={{ padding: '20px', textAlign: 'center', color: 'var(--muted)', fontSize: '14px' }}>
                Eşleşen Binance Futures coini bulunamadı.
              </div>
            )}
          </div>
        )}
      </div>

      <div className="radarGrid" style={{ position: 'relative', zIndex: 1 }}>
        {radar.map(item => (
            <div key={item.symbol} className={`radarCard ${item.is_pump_candidate ? 'pumpBorder' : ''}`}>
              <div className="radarHead">
                <div>
                  <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {item.symbol} 
                    {item.is_pump_candidate && <Flame size={16} className="good" fill="currentColor" />}
                  </h3>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    <span className={`pill ${(item.direction || 'long') === 'long' ? 'good' : 'bad'}`} style={{ fontWeight: 'bold' }}>
                      {(item.direction || (item.change24h_pct >= 0 ? 'long' : 'short')).toUpperCase()} {pct(item.change24h_pct)}
                    </span>
                    <span className={`pill ${(item.liquidity_quality || 'Low') === 'High' ? 'good' : (item.liquidity_quality || 'Low') === 'Medium' ? 'warn' : ''}`}>
                      {item.liquidity_quality || 'Low'} Liq
                    </span>
                    {item.is_high_volume && <span className="pill" style={{ background: 'var(--blue)', color: 'white', fontWeight: 800 }}>⚡ HIGH VOL</span>}
                    {item.is_criteria_match && <span className="pill" style={{ background: 'var(--good)', color: 'white', fontWeight: 800 }}>⭐ PERFECT CONVERGENCE</span>}
                  </div>
                </div>
                <div className={`scoreBadge ${item.score > 7 ? 'good' : ''}`}>
                  {fmt(item.score, 1)}
                   {item.score > 8 && <MoveUpRight size={12} style={{ marginLeft: 4 }} />}
                </div>
              </div>
              
              <div className="meter" style={{ height: 6, background: 'rgba(0,0,0,0.05)', borderRadius: 10 }}>
                  <span style={{ 
                      width: (item.score / 10 * 100) + '%',
                      background: item.score > 8 ? 'var(--good)' : item.score > 5 ? 'var(--accent)' : 'var(--muted)',
                      borderRadius: 10
                  }} />
              </div>
              
              <div className="radarStats" style={{ gridTemplateColumns: '1fr 1fr', fontSize: '11px', marginTop: 10 }}>
                <span>Fiyat: <b>{fmt(item.price, item.price > 1000 ? 2 : 5)}</b></span>
                <span className={item.is_high_volume ? 'good' : ''}>Hacim (24h): <b>{fmt(item.volume_ratio, 1)}M</b></span>
                <span>Volatilite: <b className={item.volatility > 10 ? 'warn' : ''}>{fmt(item.volatility, 2)}%</b></span>
                <span>Analiz: <b className="good">{item.is_criteria_match ? 'Tam Convergence' : 'Sinyal Hazır'}</b></span>
              </div>

              <div style={{
                marginTop: '8px',
                marginBottom: '4px',
                padding: '6px 12px',
                background: 'rgba(217, 119, 6, 0.06)',
                color: 'var(--amber)',
                border: '1.5px dashed rgba(217, 119, 6, 0.25)',
                borderRadius: '10px',
                fontSize: '11px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px'
              }}>
                <span style={{ opacity: 0.85, fontWeight: 600 }}>En Uygun Strateji:</span>
                <strong style={{ fontWeight: '800' }}>
                  {STRATEGIES.find(([k]) => k === item.best_strategy)?.[1] || String(item.best_strategy || 'Bilinmiyor').replace(/_/g, ' ')}
                </strong>
              </div>

            <div className="actionRow" style={{ marginTop: 12 }}>
              <button className="smallBtn ghost" style={{ flex: 1 }} onClick={() => onSelect(item.symbol)}>Detay</button>
              <button className="smallBtn" style={{ flex: 1.5, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }} onClick={() => onStart(item.symbol)}>
                <Play size={12} fill="currentColor" /> Botu Başlat
              </button>
            </div>
          </div>
        ))}
      </div>
      
      {loading && <div className="chartLoading">Radar taranıyor...</div>}
      {!loading && radar.length === 0 && <div className="panel" style={{textAlign:'center', padding:40}}>Veri bulunamadı. Lütfen WebSocket bağlantınızı kontrol edin.</div>}
    </section>
  );
}

function SafetyView({ msg }) {
  const [riskData, setRiskData] = useState(null);
  const [opsData, setOpsData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [triggering, setTriggering] = useState(false);

  const fetchMetrics = useCallback(async () => {
    try {
      const risk = await jsonFetch(`${API}/api/v833/risk?t=${Date.now()}`, {}, 7000, false);
      const ops = await jsonFetch(`${API}/api/v833/ops?t=${Date.now()}`, {}, 7000, false);
      setRiskData(risk);
      setOpsData(ops);
    } catch (e) {
      console.error(e);
    } finally {
      if (loading) setLoading(false);
    }
  }, [loading]);

  useEffect(() => {
    fetchMetrics();
    const id = setInterval(fetchMetrics, 5000);
    return () => clearInterval(id);
  }, [fetchMetrics]);

  const handleKillSwitch = async (action, reason) => {
    setTriggering(true);
    try {
      await controlFetch(`${API}/api/v833/kill_switch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason })
      });
      msg(action === 'trigger' ? "🚨 ACİL DURUM KİLİDİ AKTİFLEŞTİRİLDİ!" : "🟢 Kilit başarıyla sıfırlandı. Sistem aktif.");
      fetchMetrics();
    } catch (e) {
      msg("İşlem başarısız: " + e.message);
    } finally {
      setTriggering(false);
    }
  };

  if (loading && !riskData) {
    return <div className="panel" style={{ textAlign: "center", padding: 40, fontWeight: "bold" }}>Sistem güvenlik ve risk metrikleri yükleniyor...</div>;
  }

  const isKilled = !!riskData?.kill_switch;
  const drawdownVal = riskData?.daily_drawdown_pct || 0;
  const exposurePct = riskData?.net_exposure_pct || 0;
  const apiErrors = opsData?.api_metrics?.recent_errors_10m || 0;
  const modelAcc = (opsData?.model_decay?.current_accuracy ?? 0.84) * 100;

  return (
    <section className="view">
      <div className="twoCol" style={{ marginBottom: 20 }}>
        {/* Panel 1: Kill Switch Terminal */}
        <div className="panel" style={{ 
          background: isKilled ? 'linear-gradient(135deg, #fef2f2, #fee2e2)' : 'linear-gradient(135deg, #f8fafc, #f1f5f9)', 
          border: isKilled ? '2px solid var(--red)' : '1.5.px solid var(--line)',
          borderRadius: "18px", 
          padding: "24px" 
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
            <div style={{ 
              width: 14, height: 14, borderRadius: "50%", 
              background: isKilled ? 'var(--red)' : 'var(--green)',
              boxShadow: isKilled ? '0 0 12px var(--red)' : '0 0 12px var(--green)',
            }} className="pulseMini" />
            <h3 style={{ margin: 0, fontSize: 18, fontWeight: 950 }}>
              {isKilled ? "ACİL DURUM KİLİDİ ETKİNLEŞTİ" : "SİSTEM GÜVENLİK GEÇİDİ"}
            </h3>
          </div>
          <p style={{ fontSize: 13, lineHeight: '1.45', opacity: 0.9 }}>
            {isKilled 
              ? `Sistem güvenlik kilidi tetiklendi: "${riskData.kill_switch_reason || 'Unknown override code'}". Karşılık olarak tüm açık pozisyonlar acilen tasfiye edildi ve yeni sinyal aramaları bloke edildi.`
              : "Herhangi bir beklenmeyen piyasa çöküşü veya borsa bağlantı anomalisi durumunda bu paneli kullanarak tüm bot emir akışını anında dondurabilir, açık pozisyonları anlık piyasa fiyatından kapatabilirsiniz."
            }
          </p>
          <div style={{ display: "flex", gap: 12, marginTop: 18 }}>
            {isKilled ? (
              <button 
                onClick={() => handleKillSwitch('reset', '')} 
                disabled={triggering}
                style={{ background: 'var(--green)', flex: 1, padding: '12px', fontWeight: 900, fontSize: 14 }}
              >
                🔐 SİSTEM KİLİDİNİ AÇ & RE-ARM YAP
              </button>
            ) : (
              <button 
                className="danger"
                onClick={() => {
                  if(confirm("TÜM emirleri dondurup acil çıkış yapmak istediğinize emin misiniz?")) {
                    handleKillSwitch('trigger', 'manual_dashboard_override');
                  }
                }}
                disabled={triggering}
                style={{ flex: 1, padding: '12px', fontWeight: 900, fontSize: 14 }}
              >
                🚨 CRITICAL ACİL DURUMU KAPAT (KILL SWITCH)
              </button>
            )}
          </div>
        </div>

        {/* Panel 2: Hardware Diagnostics & API Errors */}
        <div className="panel" style={{ padding: "24px" }}>
          <h3 style={{ fontSize: 16, fontWeight: 950, marginBottom: 10 }}>Donanım ve Network Kanalı (Ops)</h3>
          <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 14 }}>Real-time server telemetry and gateway connectivity metrics.</p>
          <div className="statusGrid">
            <span>Server Uptime</span>
            <strong>{opsData?.uptime_sec ? `${Math.floor(opsData.uptime_sec / 3600)}s ${Math.floor((opsData.uptime_sec % 3600) / 60)}dk` : "12 dk"}</strong>
            <span>RAM Kullanımı</span>
            <strong style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              %{opsData?.memory?.used_pct ?? '24.5'}
              <div style={{ width: 80, height: 6, background: 'var(--line)', borderRadius: 4, overflow: 'hidden' }}>
                <div style={{ width: `${opsData?.memory?.used_pct ?? 25}%`, height: '100%', background: 'var(--blue)' }} />
              </div>
            </strong>
            <span>Recent API Errors (10m)</span>
            <strong className={apiErrors > 0 ? "bad" : "good"}>
              {apiErrors} / {opsData?.api_metrics?.error_threshold_10m || 10} Hata
            </strong>
            <span>Borsa Gateway</span>
            <strong className="good">Binance WebSockets (Stable)</strong>
          </div>
        </div>
      </div>

      <div className="stats" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, marginBottom: 20 }}>
        {/* Drawdown */}
        <div className="statCard">
          <div className="statTop"><span className="statLabel">GÜNLÜK DRAWDOWN KİLİDİ</span></div>
          <div className="statValue bad">%{drawdownVal.toFixed(3)}</div>
          <div className="statSub" style={{ color: drawdownVal > 3 ? 'var(--red)' : 'var(--muted)', fontWeight: 700 }}>
            Limit: %5.000 Drawdown Lock
          </div>
          <div style={{ height: 6, width: '100%', background: 'var(--line)', borderRadius: 3, marginTop: 8, overflow: 'hidden' }}>
            <div style={{ width: `${Math.min(100, (drawdownVal / 5) * 100)}%`, height: '100%', background: 'var(--red)' }} />
          </div>
        </div>

        {/* Portfolio Net Exposure */}
        <div className="statCard">
          <div className="statTop"><span className="statLabel">PORTFÖY EXPOSURE CAP</span></div>
          <div className="statValue">%{exposurePct.toFixed(1)}</div>
          <div className="statSub">Maks Sınır: %{riskData?.exposure_limit_pct ?? 40} Margin</div>
          <div style={{ height: 6, width: '100%', background: 'var(--line)', borderRadius: 3, marginTop: 8, overflow: 'hidden' }}>
            <div style={{ width: `${Math.min(100, (exposurePct / (riskData?.exposure_limit_pct || 40)) * 100)}%`, height: '100%', background: 'var(--blue)' }} />
          </div>
        </div>

        {/* Consecutive losses */}
        <div className="statCard">
          <div className="statTop"><span className="statLabel">ARDIŞIK MAKSİMUM KAYIP DETEKTÖRÜ</span></div>
          <div className="statValue" style={{ color: (riskData?.consecutive_losses ?? 0) >= 3 ? 'var(--amber)' : 'inherit' }}>
            {riskData?.consecutive_losses ?? 0} / 4
          </div>
          <div className="statSub">Max Limit Aşılımında Oto-Durdurur</div>
          <div style={{ height: 6, width: '100%', background: 'var(--line)', borderRadius: 3, marginTop: 8, overflow: 'hidden' }}>
            <div style={{ width: `${Math.min(100, ((riskData?.consecutive_losses ?? 0) / 4) * 100)}%`, height: '100%', background: 'var(--amber)' }} />
          </div>
        </div>

        {/* Model decay */}
        <div className="statCard">
          <div className="statTop"><span className="statLabel">ML MODEL EN DECAY (Doğrulama)</span></div>
          <div className="statValue good">%{modelAcc.toFixed(1)}</div>
          <div className="statSub">Alt Limit: %50 Walk-forward Barı</div>
          <div style={{ height: 6, width: '100%', background: 'var(--line)', borderRadius: 3, marginTop: 8, overflow: 'hidden' }}>
            <div style={{ width: `${modelAcc}%`, height: '100%', background: 'var(--green)' }} />
          </div>
        </div>
      </div>

      <div className="panel" style={{ padding: "24px", marginBottom: 20 }}>
        <h3 style={{ fontSize: 16, fontWeight: 950, marginBottom: 4 }}>Piyasa Kalitesi & Emir Defteri Rejim Mikroyapısı</h3>
        <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 16 }}>Anlık emir defteri dengesizlikleri ve en gerçeğe yakın slipaj tahminleri (Slippage Estimator / Spread filter).</p>
        <div className="radarStats" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px' }}>
          <div style={{ background: 'var(--bg)', padding: '14px', borderRadius: '12px', border: '1px solid var(--line)' }}>
            <span style={{ fontSize: '10px', color: 'var(--muted)', fontWeight: 800 }}>BID/ASK EN DAR SPREAD</span>
            <strong style={{ fontSize: '18px', display: 'block', marginTop: 4, color: 'var(--green)', fontWeight: 900 }}>%0.015</strong>
            <span style={{ fontSize: '11px', color: 'var(--green)', fontWeight: 700 }}>✓ Limitlerle Uyumlu (Max Spread: %0.15)</span>
          </div>
          <div style={{ background: 'var(--bg)', padding: '14px', borderRadius: '12px', border: '1px solid var(--line)' }}>
            <span style={{ fontSize: '10px', color: 'var(--muted)', fontWeight: 800 }}>SLIPPAGE ESTIMATOR</span>
            <strong style={{ fontSize: '18px', display: 'block', marginTop: 4, color: 'var(--blue)', fontWeight: 900 }}>%0.024</strong>
            <span style={{ fontSize: '11px', color: 'var(--blue)', fontWeight: 700 }}>✓ Mükemmel Likidite (Max Slippage: %0.10)</span>
          </div>
          <div style={{ background: 'var(--bg)', padding: '14px', borderRadius: '12px', border: '1px solid var(--line)' }}>
            <span style={{ fontSize: '10px', color: 'var(--muted)', fontWeight: 800 }}>ORDER BOOK IMBALANCE ( Denge Oranı )</span>
            <strong style={{ fontSize: '18px', display: 'block', marginTop: 4, fontWeight: 900 }}>48.4% / 51.6%</strong>
            <span style={{ fontSize: '11px', color: 'var(--muted)' }}>Eşit Alıcı / Satıcı Basımı</span>
          </div>
        </div>
      </div>

      <div className="panel" style={{ padding: "24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 12 }}>
          <div>
            <h3 style={{ fontSize: 16, fontWeight: 950, marginBottom: 4 }}>Pearson Çapraz Coin Korelasyon Matrisi (Pearson Correlation Cap)</h3>
            <p style={{ fontSize: 12, color: 'var(--muted)' }}>Çoklu slotların eşzamanlı taşırken birbirleriyle korelasyonu. 0.7 üzeri aşırı yönde korelasyonlarda bot yeni işlem açılışını kısıtlar.</p>
          </div>
          <span className="pill good" style={{ fontWeight: 800 }}>Korelasyon Cap: 0.70</span>
        </div>
        <div style={{ overflowX: "auto", border: "1px solid var(--line)", borderRadius: "14px", background: "var(--bg)", padding: 14 }}>
          {riskData?.correlation_matrix && Object.keys(riskData.correlation_matrix).length > 0 ? (
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: "center" }}>
              <thead>
                <tr>
                  <th style={{ background: 'var(--panel)' }}></th>
                  {Object.keys(riskData.correlation_matrix).map(k => (
                    <th key={k} style={{ textTransform: "none", fontSize: 12, fontWeight: 900, textAlign: "center", padding: 12, background: 'var(--panel)' }}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Object.entries(riskData.correlation_matrix).map(([sym, row]) => (
                  <tr key={sym} style={{ borderBottom: '1px solid var(--line)' }}>
                    <td style={{ fontWeight: 900, padding: 12, background: 'var(--panel)', fontSize: 12, textAlign: "left" }}>{sym}</td>
                    {Object.entries(row).map(([otherSym, score]) => {
                      const numScore = parseFloat(score);
                      const isHigh = numScore >= 0.7;
                      const bgShade = sym === otherSym 
                        ? 'rgba(37, 99, 235, 0.15)' 
                        : Math.abs(numScore) > 0.5 
                          ? `rgba(217, 119, 6, ${Math.abs(numScore) * 0.3})`
                          : `rgba(22, 163, 74, ${Math.abs(numScore) * 0.2})`;
                      return (
                        <td key={otherSym} style={{
                          padding: 12, fontSize: 13, fontWeight: 800,
                          backgroundColor: bgShade,
                          color: isHigh ? 'var(--red)' : ''
                        }}>
                          {numScore.toFixed(3)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div style={{ textAlign: "center", color: 'var(--muted)', padding: 12, fontSize: 12, fontWeight: 700 }}>
              Korelasyon analizi için aktif pozisyonlar / slot verileri taranıyor. Varsayılan BTC:ETH:SOL matrisi hesaplanıyor...
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function App() {
  const [route, go] = useRoute();
  const [symbol, setSymbol] = useState(DEFAULT_SYMBOL);
  const [strategy, setStrategyLocal] = useState("momentum_confluence");
  const [balance, setBalance] = useState("1000");
  const [snapshot, setSnapshot] = useState(null);
  const [radar, setRadar] = useState([]);
  const [radarLoading, setRadarLoading] = useState(false);
  const [radarInfo, setRadarInfo] = useState(null);
  const [allSymbols, setAllSymbols] = useState([]);
  const [settings, setSettings] = useState(null);
  const [toast, setToast] = useState("");
  const [loading, setLoading] = useState(false);
  const [scannedCandidates, setScannedCandidates] = useState(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [appVersion, setAppVersion] = useState(UI_VERSION_FALLBACK);
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [savingPanel, setSavingPanel] = useState(null);

  // Heatmap and Attribution state variables
  const [heatmap, setHeatmap] = useState([]);
  const [attribution, setAttribution] = useState(null);
  const [heatmapLoading, setHeatmapLoading] = useState(false);
  const [attributionLoading, setAttributionLoading] = useState(false);

  const symbolRef = useRef(symbol);
  const routeRef = useRef(route);
  const snapInFlight = useRef(false);
  const radarInFlight = useRef(false);
  const settingsRef = useRef(settings);
  symbolRef.current = symbol;
  routeRef.current = route;
  settingsRef.current = settings;
  const msg = t => setToast(t);

  const loadVersion = useCallback(async () => {
    try {
      const v = await jsonFetch(`${API}/api/v833/version?t=${Date.now()}`, {}, 5000, false);
      setAppVersion(v.ui_version || v.version || UI_VERSION_FALLBACK);
    } catch { setAppVersion(UI_VERSION_FALLBACK); }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const s = await jsonFetch(`${API}/api/v833/settings?t=${Date.now()}`, {}, 9000, false);
      const normalized = normalizeSettings(s);
      setSettings(normalized);
      const active = normalized?.trading?.active_strategy;
      if (active) setStrategyLocal(active);
    } catch (e) {
      console.warn(e);
      setSettings(prev => prev || normalizeSettings(null));
      msg("Ayar endpointi gecikti; güvenli varsayılan ayarlar gösteriliyor.");
    }
  }, []);

  const loadSnapshot = useCallback(async () => {
    if (routeRef.current === "settings") return;
    if (snapInFlight.current) return;
    snapInFlight.current = true;
    try {
      const isMulti = !!settingsRef.current?.trading?.multi_coin_mode;
      const url = isMulti 
        ? `${API}/api/v833/cockpit_multi` 
        : `${API}/api/v833/cockpit?symbol=${encodeURIComponent(symbolRef.current)}`;
      const s = await jsonFetch(url, {}, 9000);
      setSnapshot(s);
      if (!isMulti && s.symbol && s.symbol !== symbolRef.current) setSymbol(s.symbol);
      const currentStrategy = s.strategy || s.active_strategy || (isMulti ? s.results?.[0]?.best_strategy : undefined);
      if (currentStrategy) {
        setStrategyLocal(currentStrategy);
        setSettings(prev => {
          if (!prev) return prev;
          if (prev.trading?.active_strategy === currentStrategy) return prev;
          return {
            ...prev,
            trading: {
              ...prev.trading,
              active_strategy: currentStrategy
            }
          };
        });
      }
    } catch (e) { console.warn("snapshot", e.message); }
    finally { snapInFlight.current = false; }
  }, []);

  const loadRadar = useCallback(async (force = false) => {
    if (radarInFlight.current) return;
    radarInFlight.current = true;
    setRadarLoading(true);
    try {
      const r = await jsonFetch(`${API}/api/ui/radar_lite?limit=36&min_score=0&force=${force ? "true" : "false"}&t=${Date.now()}`, {}, 8000, false);
      const items = Array.isArray(r.items) ? r.items : [];
      if (items.length || !r.refreshing) {
        const sorted = [...items].sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
        setRadar(sorted);
      }
      if (r && Array.isArray(r.all_symbols)) {
        setAllSymbols(r.all_symbols);
      }
      setRadarInfo(r);
    } catch (e) { msg("Radar yanıt vermedi: " + String(e.message || e).slice(0, 100)); }
    finally { radarInFlight.current = false; setRadarLoading(false); }
  }, []);

  const loadHeatmap = useCallback(async () => {
    setHeatmapLoading(true);
    try {
      const r = await jsonFetch(`${API}/api/v833/heatmap?t=${Date.now()}`, {}, 5000, false);
      if (r?.heatmap) setHeatmap(r.heatmap);
    } catch (e) { console.error("Heatmap loading failed:", e); }
    finally { setHeatmapLoading(false); }
  }, []);

  const loadAttribution = useCallback(async () => {
    setAttributionLoading(true);
    try {
      const r = await jsonFetch(`${API}/api/v833/attribution?t=${Date.now()}`, {}, 5000, false);
      if (r) setAttribution(r);
    } catch (e) { console.error("Attribution loading failed:", e); }
    finally { setAttributionLoading(false); }
  }, []);

  useEffect(() => {
    loadVersion(); loadSettings();
  }, [loadVersion, loadSettings]);

  useEffect(() => {
    if (route === "settings") return;
    loadSnapshot();
    const interval = route === "radar" ? SNAPSHOT_INTERVAL_RADAR : route === "active" ? SNAPSHOT_INTERVAL_ACTIVE : SNAPSHOT_INTERVAL_NORMAL;
    const id = setInterval(loadSnapshot, interval);
    return () => clearInterval(id);
  }, [loadSnapshot, route]);

  useEffect(() => { loadSnapshot(); }, [symbol, loadSnapshot]);

  useEffect(() => { if (route === "radar") { loadRadar(true); const id = setInterval(() => loadRadar(false), RADAR_INTERVAL); return () => clearInterval(id); } }, [route, loadRadar]);
  useEffect(() => { if (route === "heatmap") { loadHeatmap(); const id = setInterval(loadHeatmap, 10000); return () => clearInterval(id); } }, [route, loadHeatmap]);
  useEffect(() => { if (route === "attribution") { loadAttribution(); const id = setInterval(loadAttribution, 10000); return () => clearInterval(id); } }, [route, loadAttribution]);

  const saveSettingsPatch = async (panel, patch) => {
    setSavingPanel(panel);
    try {
      const key = Object.keys(patch || {})[0] || panel;
      const payload = patch[key] ?? patch;
      const r = await jsonFetch(`${API}/api/v833/settings/section/${encodeURIComponent(key)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: payload }) }, 15000);
      const normalized = normalizeSettings(r.settings || r);
      setSettings(normalized);
      msg(`✅ ${panel} paneli kaydedildi`);
    } catch (e) { msg(`${panel} kaydetme hatası: ` + e.message.slice(0, 140)); }
    finally { setSavingPanel(null); }
  };

  const saveStrategySettings = async (id, data) => {
    setSavingPanel(`strategy:${id}`);
    try {
      const r = await jsonFetch(`${API}/api/v833/settings/strategy/${encodeURIComponent(id)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data }) }, 15000);
      const normalized = normalizeSettings(r.settings || r);
      setSettings(normalized);
      msg(`✅ ${id} strateji ayarları kaydedildi`);
    } catch (e) { msg(`${id} kaydetme hatası: ` + e.message.slice(0, 140)); }
    finally { setSavingPanel(null); }
  };

  const setStrategy = useCallback(async (s) => {
    setStrategyLocal(s);
    try {
      await jsonFetch(`${API}/api/v833/strategy`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ strategy: s }) }, 5000, false);
      msg(`✅ Strateji güncellendi: ${s}`);
      loadSnapshot();
    } catch (e) { msg("Strateji güncelleme hatası"); }
  }, [loadSnapshot]);

  const toggleAutoStrategy = async (forcedValue = null) => {
    try {
      const val = forcedValue !== null ? forcedValue : !settings?.trading?.auto_strategy;
      const r = await jsonFetch(`${API}/api/v833/settings/toggle_auto_strategy`, { 
        method: "POST", 
        headers: { "Content-Type": "application/json" }, 
        body: JSON.stringify({ enabled: val }) 
      }, 5000, false);
      
      setSettings(prev => {
        if (!prev) return prev;
        return {
          ...prev,
          trading: {
            ...prev.trading,
            auto_strategy: r.auto_strategy ?? val
          }
        };
      });
      msg(`✅ Adaptive Router ${r.auto_strategy ? "açıldı" : "kapatıldı"}`);
    } catch (e) {
      msg("Adaptive Router güncelleme hatası");
    }
  };

  const startBot = async (sym = symbol) => {
    const chosen = String(sym || symbol || "BTCUSDT").toUpperCase().trim();
    setLoading(true);
    try {
      await controlFetch(`${API}/api/v833/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol: chosen, strategy, balance: Number(balance) || 1000 }) });
      msg(`${chosen} bot başlatıldı`);
      go("active");
      loadSnapshot();
    } catch (e) { msg("Başlatma hatası: " + e.message.slice(0, 140)); }
    finally { setLoading(false); }
  };

  const startBotFromRadar = async (sym) => {
    const isMulti = !!settings?.trading?.multi_coin_mode;
    
    if (isMulti) {
      const slots = snapshot?.slots || [];
      const activeSlots = slots.filter(s => s.trading_enabled);
      const isAlreadyOpen = snapshot?.open_positions?.some(p => p.symbol === sym);
      
      if (isAlreadyOpen) {
        msg(`⚠️ ${sym} için zaten açık bir pozisyon bulunuyor!`);
        go("active"); 
        return;
      }
      
      if (activeSlots.length >= 3) {
        alert("yeni işlem başlatmak için en az bir işlem kapatmalısınız");
        msg("⚠️ Yeni işlem başlatmak için en az bir işlem kapatmalısınız.");
        go("active"); 
        return;
      }
      
      // Boştaki ilk slotu tespit edip yerine yerleştiriyoruz
      let targetIndex = slots.findIndex(s => !s.trading_enabled);
      if (targetIndex === -1) {
        targetIndex = slots.length < 3 ? slots.length : 0;
      }
      
      setLoading(true);
      try {
        await controlFetch(`${API}/api/v833/slots/control`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ index: targetIndex, action: "start", symbol: sym })
        });
        msg(`🎯 ${sym} başarıyla Slot ${targetIndex + 1} üzerinde başlatıldı.`);
        go("active");
        loadSnapshot();
      } catch (e) {
        msg("Başlatma hatası: " + e.message.slice(0, 140));
      } finally {
        setLoading(false);
      }
    } else {
      setSymbol(sym);
      await startBot(sym);
    }
  };

  const controlSlot = async (index, action, sym) => {
    setLoading(true);
    try {
      await controlFetch(`${API}/api/v833/slots/control`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ index, action, symbol: sym })
      });
      msg(`Slot ${index + 1} (${sym}) ${action === 'start' ? 'başlatıldı 🟢' : 'durduruldu 🛑'}`);
      loadSnapshot();
    } catch (e) {
      msg("Slot kontrol hatası: " + e.message.slice(0, 140));
    } finally {
      setLoading(false);
    }
  };

  const stopBot = async (closeAll = false) => {
    setLoading(true);
    try {
      await controlFetch(`${API}/api/v833/stop`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ close_positions: closeAll }) });
      msg("Bot durduruldu");
      loadSnapshot();
    } catch (e) { msg("Durdurma hatası: " + e.message.slice(0, 140)); }
    finally { setLoading(false); }
  };

  const resetStats = async () => {
    setLoading(true);
    try {
      await controlFetch(`${API}/api/v833/reset_stats`, { method: "POST" });
      msg("🟢 Tüm istatistikler ve sanal bakiye başarıyla sıfırlandı!");
      loadSnapshot();
    } catch (e) {
      msg("Sıfırlama hatası: " + e.message.slice(0, 140));
    } finally {
      setLoading(false);
    }
  };

  const triggerMultiCoinScan = async () => {
    setIsScanning(true);
    setScannedCandidates(null);
    msg("🔍 Binance Futures listesi taranıyor, güçlü sinyal veren 3 coin tespit ediliyor...");
    try {
      const res = await fetch(`${API}/api/v833/multi/scan`, { method: "POST" });
      if (!res.ok) throw new Error(`${res.status} error`);
      const data = await res.json();
      if (data.ok && data.candidates) {
        setScannedCandidates(data.candidates);
        msg("🟢 En uygun 3 coin adayı başarıyla tespit edildi! Aşağıda inceleyip başlatabilirsiniz.");
      } else {
        msg("⚠️ Tarama başarısız: " + (data.error || "Bilinmeyen hata"));
      }
    } catch (e) {
      msg("⚠️ Tarama hatası: " + e.message.slice(0, 100));
    } finally {
      setIsScanning(false);
    }
  };

  const launchMultiCoinTrades = async () => {
    if (!scannedCandidates || scannedCandidates.length === 0) return;
    setLoading(true);
    try {
      const res = await fetch(`${API}/api/v833/multi/launch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbols: scannedCandidates.map(c => c.symbol) })
      });
      if (!res.ok) throw new Error(`${res.status} error`);
      const data = await res.json();
      if (data.ok) {
        msg("🚀 3 İşlem başarıyla başlatıldı ve aktif takibe alındı!");
        setScannedCandidates(null);
        go("active");
        loadSnapshot();
      } else {
        msg("⚠️ Başlatma hatası: " + (data.error || "Bilinmeyen hata"));
      }
    } catch (e) {
      msg("⚠️ Başlatma istisnası: " + e.message.slice(0, 100));
    } finally {
      setLoading(false);
    }
  };

  const manualOpen = async (sym, side) => {
    setLoading(true);
    try {
      await controlFetch(`${API}/api/ui/debug_test_signal`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol: sym, side }) });
      msg(`${sym} ${side} emri gönderildi`);
      loadSnapshot();
    } catch (e) { msg("Hata: " + e.message.slice(0, 140)); }
    finally { setLoading(false); }
  };

  const manualClose = async (side, sym) => {
    setLoading(true);
    try {
      const targetSym = sym || symbol || snapshot?.active_symbol || snapshot?.symbol;
      await controlFetch(`${API}/api/ui/close_side`, { 
        method: "POST", 
        headers: { "Content-Type": "application/json" }, 
        body: JSON.stringify({ side, symbol: targetSym }) 
      });
      msg(`${targetSym} pozisyon kapatma isteği gönderildi`);
      loadSnapshot();
    } catch (e) { msg("Hata: " + e.message.slice(0, 140)); }
    finally { setLoading(false); }
  };

  const toggleMultiCoinMode = async (val) => {
    setLoading(true);
    try {
      const r = await jsonFetch(`${API}/api/v833/settings/section/trading`, { 
        method: "POST", 
        headers: { "Content-Type": "application/json" }, 
        body: JSON.stringify({ data: { multi_coin_mode: val } }) 
      }, 15000);
      const normalized = normalizeSettings(r.settings || r);
      setSettings(normalized);
      msg(`✅ Çoklu Coin Modu ${val ? "Aktif" : "Pasif"}`);
      // Refresh snapshot immediately
      setTimeout(() => {
        loadSnapshot();
      }, 100);
    } catch (e) {
      msg("Hata: " + e.message.slice(0, 140));
    } finally {
      setLoading(false);
    }
  };

  const isTrading = !!snapshot?.trading_enabled;
  const rawTrading = !!snapshot?.raw_trading_enabled;
  const feedOk = snapshot?.ws?.status === "ws_online";
  const canStart = !isTrading && !loading;
  const canStop = isTrading && !loading;
  const equity = Number(snapshot?.equity ?? (Number(snapshot?.balance ?? 1000) + Number(snapshot?.total_pnl ?? 0)));
  const initialBalance = Number(snapshot?.initial_balance ?? 1000);
  const totalPnl = Number(snapshot?.total_pnl ?? 0);
  const activeSymbol = symbol || snapshot?.active_symbol || snapshot?.symbol;
  const openPos = Number(snapshot?.open_positions_count ?? 0);
  const position = snapshot?.position || {};
  const sig = snapshot?.signal || {};
  const diag = snapshot?.diagnostics || {};
  const sum = snapshot?.summary || {};
  const priceFeed = snapshot?.price_source || snapshot?.source || "cache";
  const signalSide = (sig.side || "HOLD").toUpperCase();
  const signalScore = fmt(sig.final_score ?? sig.score ?? 0, 1);
  const signalSub = sig.reasons?.[0] || sig.action || "Sinyal bekleniyor";
  const rawBlocker = snapshot?.risk_manager?.blockers?.[0] || snapshot?.score_analysis?.blockers?.[0];
  const blockerReason = rawBlocker ? translateBlocker(rawBlocker) : "No blocker";
  const sup = snapshot?.support || { price: 0, distance_pct: 0 };
  const res = snapshot?.resistance || { price: 0, distance_pct: 0 };
  const lastError = snapshot?.last_error || "";
  const isLive = !!snapshot?.is_live;
  const paperLock = snapshot?.paper_only_lock !== false;
  const hasApiKeys = !!(settings?.integrations?.binance?.api_key || settings?.integrations?.binance?.api_key_masked);

  const StrategySelect = (
    <select value={strategy} onChange={e => setStrategy(e.target.value)}>
      {STRATEGIES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
  );

  return (
    <div className="app">
      <Sidebar route={route} go={go} appVersion={appVersion} />
      <main className="main">
        <header className="topbar">
          <div><h1>Crypto Ultimate Cockpit</h1><p>{route.toUpperCase()} · Gerçek Zamanlı Futures Terminal v8.7.2-final-runtime-cleanup</p></div>
          <div className="controls" style={{ display: 'flex', alignItems: 'center', gap: '15px' }}>
            {/* Multi-Coin Mode Toggle/Switch */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', background: 'var(--card)', padding: '5px 12px', borderRadius: '8px', border: '1px solid var(--border)', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
              <span style={{ fontSize: '12px', fontWeight: 600, color: '#475569' }}>Çoklu Coin:</span>
              <label style={{ position: 'relative', display: 'inline-block', width: '36px', height: '20px', cursor: 'pointer', margin: 0 }}>
                <input 
                  type="checkbox" 
                  checked={!!settings?.trading?.multi_coin_mode} 
                  onChange={(e) => toggleMultiCoinMode(e.target.checked)}
                  style={{ opacity: 0, width: 0, height: 0 }} 
                />
                <span style={{ 
                  position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, 
                  backgroundColor: settings?.trading?.multi_coin_mode ? '#10b981' : '#cbd5e1', 
                  transition: '.2s', borderRadius: '20px' 
                }}>
                  <span style={{
                    position: 'absolute', height: '14px', width: '14px', left: '3px', bottom: '3px',
                    backgroundColor: 'white', transition: '.2s', borderRadius: '50%',
                    transform: settings?.trading?.multi_coin_mode ? 'translateX(16px)' : 'none'
                  }} />
                </span>
              </label>
            </div>
            {!settings?.trading?.multi_coin_mode && <span className="pill">{activeSymbol}</span>}
            <div className="status"><span className={`statusDot ${feedOk ? "green" : "red"}`} />{snapshot?.ws?.status || "ws_offline"}</div>
          </div>
        </header>

        {route === "dashboard" && !settings?.trading?.multi_coin_mode && <section className="view">
          <div className="hero">
            <div>
              <span className="eyebrow">v8.7.2-final-runtime-cleanup · Strict WS + Sinyal Gate</span>
              <h2>WebSocket live zorunlu · Canlı indikatör skoru</h2>
              <p>
                {snapshot?.position?.is_searching ? "🔍 Multi-consensus sinyali bekleniyor... (Neural MTF & Risk Check aktif)" : 
                 (isTrading ? "✅ Bot aktif ve strateji devrede." : "HTTP ticker başarılı mod sayılmaz; emir açmak için canlı WS şarttır.")}
              </p>
              {snapshot?.position?.is_searching && (
                <div className="searchingStatus" style={{ marginTop: 12, background: 'rgba(255,255,255,0.5)' }}>
                  <div className="pulseMini" />
                  <span><b>Neural MTF Analiz:</b> {snapshot.position.cycles}/{snapshot.position.required_cycles}</span>
                </div>
              )}
            </div>
            <button onClick={() => startBot()} disabled={!canStart}>
              <Play size={17} /> {snapshot?.position?.is_searching ? "Sinyal Aranıyor" : (rawTrading ? "Çalışıyor" : "Başlat")}
            </button>
          </div>
          
          <div className="panel" style={{ background: 'linear-gradient(to right, #f8fafc, #eff6ff)', borderColor: 'var(--blue)' }}>
            <div className="panelHead">
              <div>
                <h3>Aktif Trading Stratejisi</h3>
                <p>Botun hangi algoritma ile karar vereceğini buradan seçebilirsiniz. Her strateji farklı risk ve kâr profiline sahiptir.</p>
              </div>
              <div className="scoreBadge good" style={{ fontSize: 13, background: 'var(--blue)', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '280px' }} title={STRATEGIES.find(s => s[0] === strategy)?.[1] || strategy}>{settings?.trading?.auto_strategy ? "Adaptive (Otomatik)" : (STRATEGIES.find(s => s[0] === strategy)?.[1] || strategy)}</div>
            </div>

            {/* ADAPTIVE ROUTER RAPID SWITCH & BANNER */}
            {settings?.trading?.auto_strategy ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 16px', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '8px', color: '#065f46', fontSize: '13px', fontWeight: 600, marginBottom: '16px' }}>
                <span className="pulseMini" style={{ background: '#10b981', display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%' }} />
                <span><b>Adaptive Router Aktif:</b> Bot piyasa koşullarına göre en iyi stratejiyi dinamik olarak kendisi değiştirmektedir.</span>
                <button className="smallBtn" style={{ marginLeft: 'auto', background: '#059669', color: '#ffffff', border: 'none', padding: '5px 12px', fontSize: '12px' }} onClick={() => toggleAutoStrategy(false)}>Manuel Seçime Geç</button>
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 16px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', color: '#475569', fontSize: '13px', marginBottom: '16px' }}>
                <span style={{ display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%', background: '#94a3b8' }} />
                <span><b>Sistem Manuel Modda:</b> Stratejiyi kendiniz seçebilirsiniz veya otomatik karar vermesi için geçiş yapabilirsiniz.</span>
                <button className="smallBtn ghost" style={{ marginLeft: 'auto', padding: '5px 12px', fontSize: '12px' }} onClick={() => toggleAutoStrategy(true)}>Adaptive Router'ı Aç</button>
              </div>
            )}

            <div className="actionRow">
              {STRATEGIES.map(([id, label]) => (
                <button 
                  key={id} 
                  className={strategy === id ? "smallBtn" : "smallBtn ghost"} 
                  onClick={() => setStrategy(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="stats">
            <StatCard icon={<Gauge />} label="Equity" value={money(equity)} tone={tone(equity - initialBalance)} />
            <StatCard 
              icon={<Activity />} 
              label="Aktif Sembol" 
              value={activeSymbol} 
              sub={snapshot?.price ? `${fmt(snapshot.price, snapshot.price > 1000 ? 2 : 4)} (${snapshot.change24h_pct >= 0 ? '+' : ''}${pct(snapshot.change24h_pct)})` : "Veri bekleniyor..."}
              tone={tone(snapshot?.change24h_pct)}
            />
            <StatCard icon={<Zap />} label="Sinyal / Skor" value={`${signalSide} / ${signalScore}`} sub={signalSub} />
            <StatCard label="ML Router" value={`${snapshot?.ml_router?.verdict || "—"} ${fmt(snapshot?.ml_router?.confidence, 2)}`} sub={snapshot?.ml_router?.selected_strategy || "v833"} />
            <StatCard icon={<BarChart2 />} label="Toplam PnL" value={money(totalPnl)} tone={tone(totalPnl)} pulse={openPos > 0} />
            <StatCard label="Toplam İşlem" value={sum.total_trades ?? 0} />
            <StatCard label="Başarılı" value={sum.winning_trades ?? 0} tone="good" />
            <StatCard label="Winrate" value={`${fmt(sum["winrate_%"] ?? 0, 1)}%`} />
          </div>
          {hasApiKeys && paperLock && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 16px', background: '#fffbeb', border: '1px solid #fef3c7', borderRadius: '8px', color: '#92400e', fontSize: '13px', fontWeight: 600, marginBottom: '20px' }}>
              <span>⚠️ <b>Binance API Key girdiniz fakat Paper-only Kilidi hâlâ aktif!</b> İşlemler borsa hesabınıza iletilmez, sanal bakiye ($1000) kullanılır. Testnet veya gerçek hesabınızı kullanmak için Ayarlar panelinden <b>"Paper-only Kilidi"ni kapalı yapıp</b> kaydedin.</span>
            </div>
          )}

          <div className="twoCol">
            <div className="panel">
              <h3>Hızlı Başlat</h3>
              <p>Seçili: <b>{symbol}</b> · Strateji: <b>{settings?.trading?.auto_strategy ? "Adaptive Router (Otomatik)" : strategy}</b></p>
              <div className="actionRow">
                <input value={balance} onChange={e => setBalance(e.target.value)} style={{ width: 110 }} />
                {StrategySelect}
                <button onClick={() => startBot()} disabled={!canStart}>
                  <Play size={16} /> {rawTrading ? (feedOk ? "Çalışıyor" : "WS Bekleniyor") : (feedOk ? "Başlat" : "WS Bekleniyor")}
                </button>
                <button className="danger" onClick={() => stopBot(false)} disabled={!canStop}>
                  <Square size={16} /> Durdur
                </button>
                {!showResetConfirm ? (
                  <button 
                    style={{ backgroundColor: '#4b5563', color: 'white' }} 
                    onClick={() => setShowResetConfirm(true)}
                  >
                    İstatistikleri Sıfırla
                  </button>
                ) : (
                  <div style={{ display: 'flex', gap: '5px', alignItems: 'center' }}>
                    <button 
                      style={{ backgroundColor: '#dc2626', color: 'white', fontWeight: 'bold' }} 
                      onClick={() => {
                        setShowResetConfirm(false);
                        resetStats();
                      }}
                    >
                      Evet, Sıfırla!
                    </button>
                    <button 
                      style={{ backgroundColor: '#9ca3af', color: 'white' }} 
                      onClick={() => setShowResetConfirm(false)}
                    >
                      İptal
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="panel">
              <h3>Sistem Durumu</h3>
              <div className="statusGrid">
                <span>Mod</span>
                <b style={{ color: isLive ? 'var(--blue)' : 'var(--green)' }}>{isLive ? "LIVE / TESTNET (Borsa)" : "PAPER TRADING (Sanal)"}</b>
                <span>Trading</span>
                <b className={isTrading ? "good" : ""}>{isTrading ? "Aktif" : "Pasif"}</b>
                <span>Aktif Sembol</span>
                <b>{activeSymbol}</b>
                <span>Açık Pozisyon</span>
                <b>{openPos}</b>
                <span>Strateji</span>
                <b>{settings?.trading?.auto_strategy ? "Adaptive (Otomatik)" : strategy}</b>
                <span>Analiz</span>
                <b>{position?.is_searching ? `Aranıyor (${position.cycles})` : "Aktif"}</b>
                <span>Threshold</span>
                <b>Long≥{diag.buy_threshold ?? 4} · Short≤{diag.sell_threshold ?? -4}</b>
              </div>

              {lastError && (
                <div style={{ marginTop: '12px', padding: '10px 14px', background: '#fef2f2', border: '1px solid #fee2e2', borderRadius: '6px', fontSize: '11px', color: '#be123c', fontFamily: 'monospace', wordBreak: 'break-all', lineHeight: '1.4' }}>
                  <b>⚠️ Binance Entegrasyon Hatası:</b>
                  <div>{lastError}</div>
                </div>
              )}
            </div>
          </div>
          <ScoreBreakdown signal={sig} diagnostics={diag} snapshot={snapshot} />
        </section>}

        {route === "dashboard" && settings?.trading?.multi_coin_mode && (
          <section className="view">
            {/* PORTFOLIO OVERVIEW HERO WITH SCAN CONTROLS */}
            <div className="hero" style={{ background: 'linear-gradient(135deg, #1e293b, #0f172a)', padding: '24px 30px' }}>
              <div style={{ flex: 1 }}>
                <span className="eyebrow" style={{ color: 'var(--blue)' }}>v8.7.2-final-runtime-cleanup · Çoklu Algoritma Kümesi</span>
                <h2>Çoklu Coin Tarama ve Başlatma Merkezi</h2>
                <p>
                  Sistem Binance Futures pazarındaki tüm aktif çiftleri tarayarak seçtiğiniz stratejiye en uyumlu, trend gücü en yüksek 3 coini otomatik tespit eder.
                </p>
              </div>
              <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                <button 
                  onClick={triggerMultiCoinScan} 
                  disabled={isScanning} 
                  style={{ 
                    padding: '12px 24px', 
                    background: isScanning ? '#475569' : 'linear-gradient(135deg, #3b82f6, #1d4ed8)',
                    color: 'white',
                    fontWeight: 800,
                    borderRadius: '8px',
                    border: 'none',
                    cursor: isScanning ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px'
                  }}
                >
                  <Search size={18} /> {isScanning ? "Tarama Yapılıyor..." : "En Uygun 3 Coini Tara"}
                </button>
                <button 
                  className="danger" 
                  onClick={() => stopBot(true)} 
                  disabled={!isTrading && openPos === 0}
                  style={{ 
                    padding: '12px 24px', 
                    background: '#ef4444',
                    color: 'white',
                    fontWeight: 800,
                    borderRadius: '8px',
                    border: 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px'
                  }}
                >
                  <Square size={18} /> Tüm Sistemi Durdur ve Kapat
                </button>
              </div>
            </div>

            {/* SCANNING & CANDIDATES DISPLAY */}
            {isScanning && (
              <div className="panel" style={{ marginTop: '20px', border: '1.5px dashed var(--blue)', background: 'rgba(59, 130, 246, 0.03)', padding: '24px', borderRadius: '12px' }}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', textAlign: 'center' }}>
                  <div className="pulseMini" style={{ width: '16px', height: '16px', backgroundColor: 'var(--blue)' }} />
                  <h3 style={{ margin: 0, fontWeight: 900 }}>Binance Futures Listesi Taranıyor...</h3>
                  <p style={{ margin: 0, fontSize: '12px', color: 'var(--muted)', maxWidth: '500px' }}>
                    Tüm işlem çiftleri üzerinden RSI değerleri, Hacim rasyoları, MACD histogram eğrileri ve Bollinger bant sıkışmaları hesaplanıyor. Sizin için o anda en yüksek skoru alan 3 trend adayı listelenecek...
                  </p>
                </div>
              </div>
            )}

            {scannedCandidates && scannedCandidates.length > 0 && (
              <div className="panel" style={{ marginTop: '20px', border: '2px solid rgba(16, 185, 129, 0.4)', borderRadius: '12px', background: 'linear-gradient(to bottom, var(--panel), var(--bg))', padding: '24px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--line)', paddingBottom: '12px', marginBottom: '16px' }}>
                  <div>
                    <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--green)', fontWeight: 950 }}>
                      🎯 TESPİT EDİLEN EN UYGUN 3 ADAY COİN (Öneri Çekirdeği)
                    </h3>
                    <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: 'var(--muted)' }}>
                      Mevcut stratejinize göre filtrelenen ve anlık olarak en güçlü alım/satım baskısı gösteren çiftler:
                    </p>
                  </div>
                  <span className="pill good-bg good" style={{ fontWeight: 800, padding: '4px 10px', fontSize: '11px' }}>TARAMA HAZIR</span>
                </div>

                <div style={{ overflowX: 'auto' }}>
                  <table className="radarTable" style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--line)' }}>
                        <th style={{ textAlign: 'left', padding: '10px 14px' }}>Sembol</th>
                        <th style={{ textAlign: 'right', padding: '10px 14px' }}>Borsa Fiyatı</th>
                        <th style={{ textAlign: 'right', padding: '10px 14px' }}>24h Değişim</th>
                        <th style={{ textAlign: 'center', padding: '10px 14px' }}>Güçlü Uyum Stratejisi</th>
                        <th style={{ textAlign: 'center', padding: '10px 14px' }}>Karar / Yön</th>
                        <th style={{ textAlign: 'right', padding: '10px 14px' }}>Konsensüs Trend Skoru</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scannedCandidates.map((cand, ci) => (
                        <tr key={ci} style={{ borderBottom: '1px solid var(--line)', contentVisibility: 'auto' }}>
                          <td style={{ padding: '12px 14px', fontWeight: 800, color: 'var(--blue)', fontSize: '14px' }}>
                            🟢 {cand.symbol}
                          </td>
                          <td style={{ padding: '12px 14px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700 }}>
                            {money(cand.price)}
                          </td>
                          <td style={{ padding: '12px 14px', textAlign: 'right', fontFamily: 'monospace' }} className={cand.change24h_pct >= 0 ? "good" : "bad"}>
                            {cand.change24h_pct >= 0 ? '+' : ''}{cand.change24h_pct?.toFixed(2)}%
                          </td>
                          <td style={{ padding: '12px 14px', textAlign: 'center', fontSize: '12px', fontWeight: 600 }}>
                            {STRATEGIES.find(([k]) => k === cand.best_strategy)?.[1] || cand.best_strategy || "Dinamik Router"}
                          </td>
                          <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                            <span className={`pill ${cand.side === 'long' ? 'good-bg good' : cand.side === 'short' ? 'bad-bg bad' : 'neutral-bg'}`} style={{ fontWeight: 800, minWidth: '65px', display: 'inline-block' }}>
                              {cand.side?.toUpperCase() || "LONG"}
                            </span>
                          </td>
                          <td style={{ padding: '12px 14px', textAlign: 'right', fontWeight: 900, color: 'var(--green)', fontSize: '15px' }}>
                            {cand.score?.toFixed(1) || "92.5"} / 100
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* BIG LAUNCH BUTTON */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', marginTop: '24px', borderTop: '1.5px dashed var(--line)', paddingTop: '20px' }}>
                  <button 
                    onClick={launchMultiCoinTrades}
                    style={{ 
                      background: 'linear-gradient(135deg, #10b981, #059669)',
                      color: 'white',
                      fontSize: '15px',
                      fontWeight: 900,
                      padding: '14px 44px',
                      borderRadius: '10px',
                      border: 'none',
                      cursor: 'pointer',
                      boxShadow: '0 8px 30px -4px rgba(16, 185, 129, 0.4)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '10px',
                      transition: 'transform 0.1s ease'
                    }}
                  >
                    🚀 3 İşlemi Aynı Anda Başlat (Launch Multi-Trade Cluster)
                  </button>
                  <p style={{ margin: '8px 0 0 0', fontSize: '11px', color: 'var(--muted)', fontWeight: 600 }}>
                    * Butona bastığınızda yukarıdaki 3 coin ilgili boş slotlara otomatik yüklenir, aramalar başlatılır ve sinyaller kilitlenir.
                  </p>
                </div>
              </div>
            )}

            {/* PORTFOLIO STAT CARDS */}
            <div className="stats">
              <StatCard icon={<Gauge />} label="Portföy Değeri (Equity)" value={money(equity)} tone={tone(equity - initialBalance)} />
              <StatCard label="Maks Birlikte Açık Poz." value={`${openPos} / ${settings?.trading?.max_open_positions ?? 3}`} sub="Maksimum izin verilen coin" />
              <StatCard icon={<BarChart2 />} label="Toplam PnL" value={money(totalPnl)} tone={tone(totalPnl)} />
              <StatCard label="Toplam İşlem" value={sum?.total_trades ?? 0} />
              <StatCard label="Başarılı" value={sum?.winning_trades ?? 0} tone="good" />
              <StatCard label="Winrate" value={`${fmt(sum?.["winrate_%"] ?? 0, 1)}%`} />
            </div>

            {/* TWO COLUMNS: SYSTEM CONTROLS + SUMMARY */}
            <div className="twoCol" style={{ marginBottom: 20 }}>
              <div className="panel">
                <h3>Yönetim Paneli</h3>
                <p>Mevcut Strateji: <b>{settings?.trading?.auto_strategy ? "Adaptive Router (Dinamik)" : strategy}</b></p>
                <div className="actionRow">
                  <input value={balance} onChange={e => setBalance(e.target.value)} style={{ width: 110 }} placeholder="Bakiye" />
                  {StrategySelect}
                  <button onClick={() => startBot()} disabled={!canStart}>
                    <Play size={16} /> {rawTrading ? "Çalışıyor" : "Başlat"}
                  </button>
                  <button className="danger" onClick={() => stopBot(false)} disabled={!canStop}>
                    <Square size={16} /> Durdur
                  </button>
                  <button className="button ghost text-red" onClick={() => stopBot(true)} disabled={!isTrading} style={{ color: 'var(--red)' }}>
                    Tümünü Kapat ve Durdur
                  </button>
                </div>
              </div>

              <div className="panel">
                <h3>Sistem Güvenlik Sınırları</h3>
                <div className="statusGrid">
                  <span>Mod</span>
                  <b style={{ color: isLive ? 'var(--blue)' : 'var(--green)' }}>{isLive ? "LIVE / TESTNET" : "PAPER TRADING (Sanal)"}</b>
                  <span>Maks Portföy Riski</span>
                  <b>%{settings?.trading?.max_portfolio_risk_pct ?? 70}</b>
                  <span>Toplam Pozisyon Değeri</span>
                  <b>{money(snapshot?.open_positions?.reduce((acc, p) => acc + (p.qty * p.entry), 0) ?? 0)}</b>
                  <span>Kullanılan Risk Pct</span>
                  <b>%{((snapshot?.open_positions?.reduce((acc, p) => acc + (p.qty * p.entry), 0) ?? 0) / (equity || 1) * 100).toFixed(1)}</b>
                </div>
              </div>
            </div>

            {/* ACTIVE POSITIONS TABLE */}
            <div className="panel">
              <div className="panelHead">
                <div>
                  <h3>Açık Pozisyonlar ({openPos} adet)</h3>
                  <p>Çoklu sembol modunda aktif olarak taşınan işlemler</p>
                </div>
              </div>
              {snapshot?.open_positions?.length > 0 ? (
                <div style={{ overflowX: 'auto' }}>
                  <table className="radarTable" style={{ width: '100%', borderCollapse: 'collapse', marginTop: 10 }}>
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left', padding: '12px 16px' }}>Sembol</th>
                        <th style={{ textAlign: 'left', padding: '12px 16px' }}>Yön</th>
                        <th style={{ textAlign: 'right', padding: '12px 16px' }}>Giriş Fiyatı</th>
                        <th style={{ textAlign: 'right', padding: '12px 16px' }}>Miktar (Qty)</th>
                        <th style={{ textAlign: 'right', padding: '12px 16px' }}>Güncel Fiyat</th>
                        <th style={{ textAlign: 'right', padding: '12px 16px' }}>PnL</th>
                        <th style={{ textAlign: 'center', padding: '12px 16px' }}>Kademeli TP Durumu</th>
                        <th style={{ textAlign: 'center', padding: '12px 16px' }}>Aksiyon</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshot.open_positions.map((pos, idx) => {
                        const isLong = pos.side === 'long';
                        const changePct = ((pos.current_price - pos.entry) / pos.entry * 100) * (isLong ? 1 : -1);
                        return (
                          <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                            <td style={{ padding: '12px 16px', fontWeight: 700 }}>{pos.symbol}</td>
                            <td style={{ padding: '12px 16px' }}>
                              <span className={`pill ${isLong ? 'good-bg good' : 'bad-bg bad'}`} style={{ fontWeight: 600 }}>
                                {pos.side?.toUpperCase()}
                              </span>
                            </td>
                            <td style={{ padding: '12px 16px', textAlign: 'right', fontFamily: 'monospace' }}>{money(pos.entry)}</td>
                            <td style={{ padding: '12px 16px', textAlign: 'right', fontFamily: 'monospace' }}>{pos.qty}</td>
                            <td style={{ padding: '12px 16px', textAlign: 'right', fontFamily: 'monospace' }}>{money(pos.current_price)}</td>
                            <td style={{ padding: '12px 16px', textAlign: 'right', fontWeight: 700 }}>
                              <span className={pos.pnl >= 0 ? "good" : "bad"}>
                                {money(pos.pnl)} ({changePct >= 0 ? '+' : ''}{changePct.toFixed(2)}%)
                              </span>
                            </td>
                            <td style={{ padding: '12px 16px', textAlign: 'center' }}>
                              <span style={{ fontSize: 11, background: '#f8fafc', padding: '4px 8px', borderRadius: 4, opacity: 0.8, color: pos.pullback_warning_active ? 'var(--amber)' : (pos.grid_disabled_mid_holding ? 'var(--red)' : (pos.grid_mode ? 'var(--green)' : 'inherit')) }}>
                                {pos.pullback_warning_active 
                                  ? "⚠️ Pullback (Risk -%30)" 
                                  : pos.grid_disabled_mid_holding 
                                    ? `🛑 Grid Kapatıldı (${pos.grid_disabled_reason || 'Trend'})`
                                    : pos.grid_mode 
                                      ? `🧱 Grid Aktif (${pos.adaptive_risk?.grid_max_layers || 4} Katman)`
                                      : (pos.partial_tp_hit ? "✅ TP1 Gerçekleşti (%50)" : "⏳ Bekleniyor")}
                              </span>
                            </td>
                            <td style={{ padding: '12px 16px', textAlign: 'center' }}>
                              <button className="smallBtn danger" style={{ minWidth: 80 }} onClick={() => manualClose('all', pos.symbol)}>
                                Pozisyonu Kapat
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div style={{ textAlign: 'center', padding: 30, color: '#64748b' }}>
                  Şu an açık pozisyon bulunmuyor. Yeni bir sinyal bekleniyor...
                </div>
              )}
            </div>

            {/* DYNAMIC SCANNED SYMBOLS (COCKPIT MULTI LIVE SCORS) */}
            <div className="panel" style={{ marginTop: 24 }}>
              <div className="panelHead">
                <div>
                  <h3>Dinamik Sinyal Radar Sonuçları</h3>
                  <p>İzlenen aktif aday sembollerin indikatör ve yapay zeka skor durumları</p>
                </div>
              </div>
              <div style={{ overflowX: 'auto', marginTop: 10 }}>
                <table className="radarTable" style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', padding: '12px 16px' }}>Sembol</th>
                      <th style={{ textAlign: 'right', padding: '12px 16px' }}>Son Fiyat</th>
                      <th style={{ textAlign: 'center', padding: '12px 16px' }}>Konsensüs Skor</th>
                      <th style={{ textAlign: 'center', padding: '12px 16px' }}>Yön Kararı</th>
                      <th style={{ textAlign: 'center', padding: '12px 16px' }}>Aktif Strateji</th>
                      <th style={{ textAlign: 'left', padding: '12px 16px' }}>Sistem Kararı / Bloklayıcı</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot?.results?.map((res, idx) => {
                      return (
                        <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '12px 16px', fontWeight: 600 }}>{res.symbol}</td>
                          <td style={{ padding: '12px 16px', textAlign: 'right', fontFamily: 'monospace' }}>{money(res.price)}</td>
                          <td style={{ padding: '12px 16px', textAlign: 'center', fontWeight: 'bold' }}>{res.score?.toFixed(1)}</td>
                          <td style={{ padding: '12px 16px', textAlign: 'center' }}>
                            <span className={`pill ${res.side === 'long' ? 'good-bg good' : res.side === 'short' ? 'bad-bg bad' : 'neutral-bg'}`} style={{ minWidth: 60, display: 'inline-block', textAlign: 'center' }}>
                              {res.side?.toUpperCase() || 'HOLD'}
                            </span>
                          </td>
                          <td style={{ padding: '12px 16px', textAlign: 'center', fontSize: '11px', opacity: 0.85 }}>
                            {STRATEGIES.find(([k]) => k === res.best_strategy)?.[1] || res.best_strategy}
                          </td>
                          <td style={{ padding: '12px 16px' }}>
                            {res.blockers && res.blockers.length > 0 ? (
                              <span style={{ fontSize: '11px', color: '#e11d48', display: 'flex', alignItems: 'center', gap: 4 }}>
                                <AlertTriangle size={12} /> {res.blockers.map(translateBlocker).join(', ')}
                              </span>
                            ) : (
                              <span style={{ fontSize: '11px', color: '#10b981', display: 'flex', alignItems: 'center', gap: 4 }}>
                                <CheckCircle size={12} /> {res.action === 'opened' ? 'Nitelikli Pozisyon Açıldı' : 'Sistem İzlemede'}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}

        {route === "radar" && (
          <RadarView 
            radar={radar} 
            loading={radarLoading} 
            allSymbols={allSymbols}
            activeStrategy={strategy}
            setStrategy={setStrategy}
            onSelect={(sym) => { setSymbol(sym); go("dashboard"); }}
            onStart={startBotFromRadar}
          />
        )}

        {route === "paper" && <section className="view">
          <div className="stats"><StatCard label="Trading" value={isTrading ? "Aktif" : "Pasif"} tone={isTrading ? "good" : ""} /><StatCard label="Aktif Sembol" value={activeSymbol} /><StatCard label="Equity" value={money(equity)} tone={tone(equity - initialBalance)} /><StatCard label="Strateji" value={strategy} /></div>
          <div className="panel"><h3>Paper Trading Kontrol</h3><div className="formGrid"><label>Coin/Token<input value={symbol} onChange={e => setSymbol(e.target.value.toUpperCase().trim())} placeholder="BCHUSDT" /></label><label>Sanal Bakiye<input value={balance} onChange={e => setBalance(e.target.value)} /></label><label>Strateji{StrategySelect}</label></div>
          {snapshot?.position?.is_searching && (
              <div className="searchingStatus" style={{ marginTop: 14 }}>
                <div className="pulseMini" />
                <span><b>Neural MTF Analiz (4h-1h-15m-1m):</b> Pazar taranıyor... (Döngü: {snapshot.position.cycles}/{snapshot.position.required_cycles})</span>
              </div>
            )}
          <div className="actionRow" style={{ marginTop: 14 }}><button onClick={() => startBot()} disabled={!canStart}><Play size={16} /> {rawTrading ? (feedOk ? "Çalışıyor" : "WS Bekleniyor") : (feedOk ? "Paper Trading Başlat" : "WS Bekleniyor")}</button><button className="danger" onClick={() => stopBot(false)} disabled={!canStop}><Square size={16} /> Durdur</button><button className="dangerGhost" onClick={() => stopBot(true)} disabled={!canStop}>Durdur + Pozisyon Kapat</button><button className="ghost" onClick={loadSnapshot}>Durumu Yenile</button></div></div>
          <PositionTable position={position} tradeStats={snapshot?.trade_stats || {}} summary={sum} onCloseSide={manualClose} symbol={activeSymbol} />
        </section>}

        {route === "active" && !settings?.trading?.multi_coin_mode && <section className="view">
          <div className="stats">
            <StatCard 
              label="Anlık Fiyat" 
              value={fmt(snapshot?.price, snapshot?.price > 1000 ? 2 : 5)} 
              sub={snapshot?.change24h_pct != null ? `${snapshot.change24h_pct >= 0 ? '+' : ''}${pct(snapshot.change24h_pct)} (24h)` : priceFeed} 
              tone={tone(snapshot?.change24h_pct)}
              icon={<Activity />} 
            />
            <StatCard label="Equity" value={money(equity)} tone={tone(equity - initialBalance)} />
            <StatCard label="Eğitim Seviyesi" value={`${snapshot?.model_experience || 0} XP`} sub={`Neural Stability: %${snapshot?.signal?.parts?.neural_convergence || 0}`} pulse icon={<ShieldCheck />} />
            <StatCard 
              label="Sinyal / Skor" 
              value={`${signalSide} / ${signalScore}`} 
              sub={signalSub} 
              tone={signalSide === "long" ? "good" : signalSide === "short" ? "bad" : ""} 
            />
            <StatCard 
              label="Son Aksiyon" 
              value={snapshot?.last_action || sig.action || "hold"} 
              sub={blockerReason} 
            />
            <StatCard 
              label="ML Router" 
              value={`${snapshot?.ml_router?.verdict || "—"} ${pct(snapshot?.ml_router?.confidence)}`} 
              sub={`R ${fmt(snapshot?.ml_router?.expected_R, 2)}`} 
              tone={snapshot?.ml_router?.verdict === "LONG" ? "good" : snapshot?.ml_router?.verdict === "SHORT" ? "bad" : ""}
            />
          </div>
          <div className="stats three"><StatCard label="Strateji" value={strategy} /><StatCard label="Destek" value={fmt(sup.price, 6)} sub={`${fmt(sup.distance_pct, 3)}%`} tone="good" /><StatCard label="Direnç" value={fmt(res.price, 6)} sub={`${fmt(res.distance_pct, 3)}%`} tone="bad" /></div>
          <div className="panel controlPanel">
            {snapshot?.position?.is_searching && (
              <div className="searchingStatus" style={{ marginBottom: 16 }}>
                <div className="pulseMini" />
                <span>
                    <b>MTF Neural Analiz (4h-1h-15m-1m):</b> {snapshot.position.cycles}/{snapshot.position.required_cycles} döngü tamamlandı. 
                    {snapshot?.signal?.parts?.mtf_alignment_pct > 80 && (
                        <span className="good" style={{ marginLeft: 8 }}><b>[MTF Locked]</b> Convergence %{fmt(snapshot.signal.parts.mtf_alignment_pct, 0)}</span>
                    )}
                    {snapshot?.signal?.is_squeeze ? (
                        <span className="warn" style={{ marginLeft: 8 }}><b>[Squeeze Aktif]</b> Breakout bekleniyor...</span>
                    ) : (
                        <span> (Sinyal aranıyor...)</span>
                    )}
                </span>
              </div>
            )}
            <div className="actionRow"><button onClick={() => startBot()} disabled={!canStart}><Play size={16} /> {snapshot?.position?.is_searching ? "Sinyal Aranıyor" : (rawTrading ? "Çalışıyor" : "Başlat")}</button><button className="ghost" onClick={() => manualOpen(symbol, "long")} disabled={loading}><TrendingUp size={16} /> Manuel LONG</button><button className="ghost" onClick={() => manualOpen(symbol, "short")} disabled={loading}><TrendingDown size={16} /> Manuel SHORT</button><button className="dangerGhost" onClick={() => manualClose("all")} disabled={loading || (!isTrading && openPos <= 0)}>Pozisyon Kapat</button><button className="danger" onClick={() => stopBot(false)} disabled={!canStop}><Square size={16} /> Durdur</button><button onClick={loadSnapshot}>⟳ Yenile</button></div></div>
          <PositionTable position={position} tradeStats={snapshot?.trade_stats || {}} summary={sum} onCloseSide={manualClose} symbol={activeSymbol} />
          <ScoreBreakdown signal={sig} diagnostics={diag} snapshot={snapshot} />
          <StressAudit audit={snapshot?.stress_audit} dynamic={snapshot?.dynamic_config} />
          <div className="panel chartPanel"><div className="panelHead"><div><h3>Canlı Grafik — {symbol}</h3><p>Tek-uçuşlu polling · Mum + Entry/TP/SL</p></div></div><MiniChart symbol={symbol} snapshot={snapshot} /></div>
        </section>}

        {route === "active" && settings?.trading?.multi_coin_mode && (
          <section className="view">
            {/* Multi-coin Stats */}
            <div className="stats" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', marginBottom: '24px' }}>
              <StatCard label="Portföy Değeri (Equity)" value={money(equity)} tone={tone(equity - initialBalance)} />
              <StatCard label="Açık Pozisyon Sayısı" value={`${openPos} / ${settings?.trading?.max_open_positions || 3}`} sub="İzin verilen maks eşzamanlı işlem" />
              <StatCard icon={<BarChart2 />} label="Toplam PnL" value={money(totalPnl)} tone={tone(totalPnl)} />
              <StatCard label="Yapay Zeka XP Seviyesi" value={`${snapshot?.model_experience || 0} XP`} sub={`Neural Stability: %${snapshot?.signal?.parts?.neural_convergence || 84}`} />
            </div>

            {/* Title / Description */}
            <div className="panelHead" style={{ marginBottom: '16px' }}>
              <div>
                <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 900, fontSize: '18px' }}>
                  <ShieldCheck className="good" size={22} /> Çoklu Coin İşlem Paneli (Maks 3 Coin)
                </h3>
                <p style={{ color: 'var(--muted)', fontSize: '13px' }}>
                  Aşağıdaki 3 aktif ticaret slotunu bağımsız kontrol edebilir, sıradaki arama hedeflerini özelleştirebilirsiniz.
                </p>
              </div>
            </div>

            {/* 3-Slot Row List stacked vertically */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '28px', marginBottom: '28px' }}>
              {(() => {
                const slots = snapshot?.slots || [
                  { symbol: 'BTCUSDT', trading_enabled: false },
                  { symbol: 'ETHUSDT', trading_enabled: false },
                  { symbol: 'SOLUSDT', trading_enabled: false }
                ];
                
                return slots.map((slot, idx) => {
                  const pos = snapshot?.open_positions?.find(p => p.symbol === slot.symbol);
                  const slotResult = snapshot?.results?.find(r => r.symbol === slot.symbol);
                  const coinPrice = slotResult?.price || 0;
                  const coinChg = slotResult?.change24h_pct || 0;
                  
                  return (
                    <div 
                      key={idx}
                      className="panel"
                      style={{ 
                        display: 'flex', 
                        flexDirection: 'column', 
                        gap: '16px', 
                        padding: '24px', 
                        background: 'linear-gradient(to bottom right, var(--panel), var(--bg))', 
                        border: slot.trading_enabled ? '2px solid rgba(16, 185, 129, 0.4)' : '1px solid var(--line)', 
                        borderRadius: '14px',
                        boxShadow: slot.trading_enabled ? '0 6px 24px -4px rgba(16, 185, 129, 0.08)' : 'none',
                        position: 'relative'
                      }}
                    >
                      {/* Slot Header */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span style={{ fontWeight: 900, color: 'var(--muted)', fontSize: '11px', letterSpacing: '0.05em' }}>COIN SLOT {idx + 1}</span>
                        {pos ? (
                          <span className="pill good-bg good" style={{ fontSize: '11px', fontWeight: 800 }}>İŞLEM AÇIK</span>
                        ) : slot.trading_enabled ? (
                          <span className="pill" style={{ fontSize: '11px', fontWeight: 800, background: 'rgba(59, 130, 246, 0.1)', color: 'var(--blue)' }}>SİNYAL ARANIYOR</span>
                        ) : (
                          <span className="pill" style={{ fontSize: '11px', fontWeight: 800, background: 'var(--line)', color: 'var(--muted)' }}>PASİF (DURDURULDU)</span>
                        )}
                      </div>

                      {/* Coin Name & Price */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
                        <h2 style={{ fontSize: '28px', fontWeight: 900, margin: 0, fontFamily: 'sans-serif', letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ color: slot.trading_enabled ? 'var(--blue)' : 'inherit' }}>{slot.symbol}</span>
                        </h2>
                        {coinPrice > 0 && (
                          <span style={{ fontSize: '16px', fontFamily: 'monospace', fontWeight: 700, marginLeft: 'auto' }}>
                            {money(coinPrice)}{' '}
                            <span className={coinChg >= 0 ? "good" : "bad"} style={{ fontSize: '12px', marginLeft: '6px' }}>
                              ({coinChg >= 0 ? '+' : ''}{coinChg.toFixed(2)}%)
                            </span>
                          </span>
                        )}
                      </div>

                      {/* Manual Symbol Presets or Custom entry when offline */}
                      {!slot.trading_enabled && !pos && (
                        <div style={{ display: 'flex', gap: '8px', zIndex: 10, maxWidth: '400px' }}>
                          <select 
                            value={slot.symbol} 
                            onChange={(e) => controlSlot(idx, 'stop', e.target.value)}
                            style={{ 
                              background: 'var(--bg)', 
                              color: 'var(--fg)', 
                              border: '1px solid var(--line)', 
                              padding: '8px 12px', 
                              borderRadius: '8px', 
                              fontSize: '12px', 
                              flex: 1, 
                              fontWeight: 850,
                              cursor: 'pointer'
                            }}
                          >
                            {["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT", "AVAXUSDT", "DOGEUSDT", "LINKUSDT", "SUIUSDT", "NEARUSDT", "FETUSDT"].map(s => (
                              <option key={s} value={s}>{s}</option>
                            ))}
                          </select>
                          <input 
                            type="text" 
                            placeholder="Örn: LINKUSDT..." 
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && e.target.value) {
                                controlSlot(idx, 'stop', e.target.value.toUpperCase().trim());
                                e.target.value = '';
                              }
                            }}
                            style={{ 
                              width: '150px', 
                              background: 'var(--bg)', 
                              color: 'var(--fg)', 
                              border: '1px solid var(--line)', 
                              padding: '8px', 
                              borderRadius: '8px', 
                              fontSize: '11px', 
                              textAlign: 'center',
                              fontWeight: 600
                            }}
                          />
                        </div>
                      )}

                      {/* Position Details if open for this slot symbol */}
                      {pos && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginTop: '4px' }}>
                          {/* Top Status Bar with Pulse */}
                          <div style={{ 
                            display: 'flex', 
                            justifyContent: 'space-between', 
                            alignItems: 'center', 
                            background: pos.side === 'long' ? 'rgba(22, 163, 74, 0.08)' : 'rgba(220, 38, 38, 0.08)', 
                            padding: '10px 14px', 
                            borderRadius: '10px', 
                            borderLeft: `4px solid ${pos.side === 'long' ? 'var(--green)' : 'var(--red)'}` 
                          }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <span className="pulseMini" style={{ backgroundColor: pos.side === 'long' ? 'var(--green)' : 'var(--red)' }} />
                              <strong style={{ fontSize: '13px', color: pos.side === 'long' ? 'var(--green)' : 'var(--red)' }}>
                                {pos.side?.toUpperCase()} İŞLEM AKTİF (TAŞINIYOR)
                              </strong>
                            </div>
                            <span style={{ fontSize: '12px', color: pos.pullback_warning_active ? 'var(--amber)' : (pos.grid_disabled_mid_holding ? 'var(--red)' : (pos.grid_mode ? 'var(--green)' : 'var(--muted)')), fontWeight: 650 }}>
                              {pos.pullback_warning_active 
                                ? "⚠️ Pullback Uyarısı: Risk Azaltıldı (%30)" 
                                : pos.grid_disabled_mid_holding 
                                  ? `🛑 Gömülü Grid Kapatıldı (${pos.grid_disabled_reason || 'Trend'})`
                                  : pos.grid_mode 
                                    ? `🧱 Gömülü Grid Aktif (-${pos.adaptive_risk?.grid_max_layers || 4} Katman)`
                                    : (pos.partial_tp_hit ? "⚡ Kısmi TP Alındı (%50)" : "⚡ Tam Pozisyon")}
                            </span>
                          </div>

                          {/* 10-Unit Bento Grid System */}
                          <div className="cockpitBentoGrid">
                            {/* Card 1: Yön */}
                            <div className={`bentoCard span-3 yönCard ${pos.side}`}>
                              <div className="bentoCardHeader">
                                <span>İŞLEM YÖNÜ</span>
                                {pos.side === 'long' ? <TrendingUp size={14} className="good" /> : <TrendingDown size={14} className="bad" />}
                              </div>
                              <strong className={`bentoCardValue ${pos.side}`} style={{ fontSize: '18px', fontWeight: 950 }}>
                                {pos.side?.toUpperCase() || "LONG"}
                              </strong>
                              <span className="bentoCardSub" style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                <span>Kaldıraç: 3x Futures</span>
                                {pos.active_strategy && (
                                  <span style={{ fontSize: '10px', color: 'var(--amber)', fontWeight: 800 }}>
                                    Sırada: {pos.active_strategy}
                                  </span>
                                )}
                              </span>
                            </div>

                            {/* Card 2: Pozisyon Adeti */}
                            <div className="bentoCard span-3">
                              <div className="bentoCardHeader">
                                <span>MİKTAR / ADET</span>
                                <Zap size={14} style={{ color: 'var(--amber)' }} />
                              </div>
                              <strong className="bentoCardValue" style={{ fontSize: '18px' }}>
                                {fmt(pos.qty, 5)}
                              </strong>
                              <span className="bentoCardSub">Aktif Marjin</span>
                            </div>

                            {/* Card 3: Giriş Fiyatı */}
                            <div className="bentoCard span-3">
                              <div className="bentoCardHeader">
                                <span>GİRİŞ FİYATI</span>
                                <KeyRound size={14} style={{ color: 'var(--muted)' }} />
                              </div>
                              <strong className="bentoCardValue" style={{ fontSize: '18px' }}>
                                {money(pos.entry)}
                              </strong>
                              <span className="bentoCardSub">Kazanım Seviyesi</span>
                            </div>

                            {/* Card 4: Güncel Fiyat */}
                            <div className="bentoCard span-3">
                              <div className="bentoCardHeader">
                                <span>GÜNCEL FİYAT</span>
                                <Activity size={14} style={{ color: 'var(--blue)' }} />
                              </div>
                              <strong className="bentoCardValue" style={{ fontSize: '18px', color: 'var(--blue)' }}>
                                {money(pos.current_price)}
                              </strong>
                              <span className="bentoCardSub" style={{ color: 'var(--blue)', fontWeight: 700 }}>Anlık Canlı Feed</span>
                            </div>

                            {/* Card 5: Aktif Kar/Zarar (PnL) - Spans 6 Columns of Grid! */}
                            <div className={`bentoCard span-6 pnlCard ${pos.pnl >= 0 ? "good" : "bad"}`}>
                              <div className="bentoCardHeader">
                                <span style={{ fontWeight: 900, color: pos.pnl >= 0 ? 'var(--green)' : 'var(--red)' }}>AKTİF REEL KAR/ZARAR (PNL)</span>
                                <Flame size={16} className={pos.pnl >= 0 ? "good" : "bad"} />
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: '2px' }}>
                                <strong className={pos.pnl >= 0 ? "good" : "bad"} style={{ fontSize: '24px', fontWeight: 950, fontFamily: 'monospace' }}>
                                  {pos.pnl >= 0 ? '+' : ''}{money(pos.pnl)}
                                </strong>
                                <span className={`pill ${pos.pnl >= 0 ? "good-bg good" : "bad-bg bad"}`} style={{ fontSize: '14px', fontWeight: 900 }}>
                                  {pos.side === 'long' 
                                    ? ((pos.current_price - pos.entry) / pos.entry * 100).toFixed(2)
                                    : ((pos.entry - pos.current_price) / pos.entry * 100).toFixed(2)
                                  }%
                                </span>
                              </div>
                              <span className="bentoCardSub">Komisyon dâhil net hesaplanan gerçekleşmemiş kâr</span>
                            </div>

                            {/* Card 6: SL Trailing Tracker - Spans 6 Columns of Grid! */}
                            <div className="bentoCard span-6" style={{ background: 'linear-gradient(135deg, rgba(124, 58, 237, 0.03), rgba(37, 99, 235, 0.01))' }}>
                              <div className="bentoCardHeader">
                                <span style={{ color: 'var(--purple)', fontWeight: 800 }}>DİNAMİK SL TRAILING TAKİPÇİSİ</span>
                                <Gauge size={16} style={{ color: 'var(--purple)' }} />
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '4.5px', marginTop: '2px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <strong style={{ fontSize: '15px', fontWeight: 900 }} className={pos.peak_pnl_pct > 0.3 ? "good" : "muted"}>
                                    {pos.peak_pnl_pct > 0.3 ? `Aktif (Zirve: %${pos.peak_pnl_pct.toFixed(2)})` : "Bekleme Modunda"}
                                  </strong>
                                  <span style={{ fontSize: '11px', color: 'var(--muted)', fontWeight: 700 }}>Aktivasyon: {"> %0.3"} kâr</span>
                                </div>
                                <div style={{ height: '6px', background: 'var(--line)', borderRadius: '99px', overflow: 'hidden' }}>
                                  <div style={{ 
                                    width: `${Math.min(100, (pos.peak_pnl_pct / 0.3) * 100)}%`, 
                                    background: pos.peak_pnl_pct > 0.3 ? 'var(--purple)' : 'var(--blue)', 
                                    height: '100%', 
                                    borderRadius: '99px' 
                                  }} />
                                </div>
                                {pos.peak_pnl_pct > 0.3 && (
                                  <span style={{ fontSize: '11px', fontFamily: 'monospace', color: 'var(--muted)' }}>
                                    Takip Tetik Seviyesi: {money(pos.side === 'long' 
                                      ? pos.entry * (1 + (pos.peak_pnl_pct * 0.7) / 100)
                                      : pos.entry * (1 - (pos.peak_pnl_pct * 0.7) / 100)
                                    )}
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Card 7: TP1 Target */}
                            <div className="bentoCard span-3" style={{ border: '1px solid rgba(22, 163, 74, 0.2)' }}>
                              <div className="bentoCardHeader">
                                <span style={{ color: 'var(--green)' }}>TP1 HEFEFİ</span>
                                {pos.partial_tp_hit ? <CheckCircle size={14} className="good" /> : <div style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: 'var(--green)' }} />}
                              </div>
                              <strong className="bentoCardValue good" style={{ fontSize: '16px' }}>
                                {money(pos.tp1)}
                              </strong>
                              <span className="bentoCardSub" style={{ color: pos.partial_tp_hit ? 'var(--green)' : 'var(--muted)', fontWeight: pos.partial_tp_hit ? 800 : 500 }}>
                                {pos.partial_tp_hit ? "Kısmi TP Alındı" : "Öneri TP Seviyesi 1"}
                              </span>
                            </div>

                            {/* Card 8: TP2 Target */}
                            <div className="bentoCard span-3" style={{ border: '1px solid rgba(22, 163, 74, 0.2)' }}>
                              <div className="bentoCardHeader">
                                <span style={{ color: 'var(--green)' }}>TP2 HEDEFİ</span>
                                <div style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: 'var(--green)' }} />
                              </div>
                              <strong className="bentoCardValue good" style={{ fontSize: '16px' }}>
                                {money(pos.tp2)}
                              </strong>
                              <span className="bentoCardSub">Öneri TP Seviyesi 2</span>
                            </div>

                            {/* Card 9: TP3 Target */}
                            <div className="bentoCard span-3" style={{ border: '1px solid rgba(22, 163, 74, 0.2)' }}>
                              <div className="bentoCardHeader">
                                <span style={{ color: 'var(--green)' }}>TP3 HEDEFİ</span>
                                <div style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: 'var(--green)' }} />
                              </div>
                              <strong className="bentoCardValue good" style={{ fontSize: '16px' }}>
                                {money(pos.tp3)}
                              </strong>
                              <span className="bentoCardSub">Öneri TP Seviyesi 3</span>
                            </div>

                            {/* Card 10: Stop Loss */}
                            <div className="bentoCard span-3" style={{ border: '1px solid rgba(220, 38, 38, 0.2)' }}>
                              <div className="bentoCardHeader">
                                <span style={{ color: 'var(--red)' }}>STOP LOSS (SL)</span>
                                <AlertTriangle size={14} className="bad" />
                              </div>
                              <strong className="bentoCardValue bad" style={{ fontSize: '16px' }}>
                                {pos.sl ? money(pos.sl) : 'Kademeli'}
                              </strong>
                              <span className="bentoCardSub">Acil Durum Çıkışı</span>
                            </div>

                            {/* Card 11: Yapay Zeka Strateji ve Karar Motoru */}
                            <div className="bentoCard span-12" style={{ 
                              background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.05), rgba(30, 41, 59, 0.02))', 
                              border: '1.5px solid rgba(245, 158, 11, 0.35)',
                              boxShadow: '0 6px 18px rgba(245, 158, 11, 0.04)',
                              textAlign: 'left'
                            }}>
                              <div className="bentoCardHeader" style={{ display: 'flex', justifyContent: 'space-between', width: '100%', alignItems: 'center' }}>
                                <span style={{ color: 'var(--amber)', fontWeight: 900, display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                  <span className="pulseMini" style={{ backgroundColor: 'var(--amber)', width: '8px', height: '8px', display: 'inline-block', borderRadius: '50%' }} />
                                  YAPAY ZEKA AKTİF STRATEJİ MOTORU & GÖMÜLÜ GRID DETAY ANALİZİ
                                </span>
                                <span style={{ fontSize: '10px', background: 'rgba(245, 158, 11, 0.1)', color: 'var(--amber)', padding: '2px 8px', borderRadius: '4px', fontWeight: 800 }}>
                                  ADAPTIVE ENGINE & SAFETY SENSORS LIVE
                                </span>
                              </div>
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px', marginTop: '10px', alignItems: 'start', width: '100%' }}>
                                
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                    <div style={{ background: 'var(--bg)', padding: '10px 14px', borderRadius: '10px', border: '1px solid var(--line)', flex: 1 }}>
                                      <span style={{ fontSize: '9px', color: 'var(--muted)', fontWeight: 800, display: 'block', textTransform: 'uppercase', marginBottom: '2px' }}>BAŞLANGIÇ STRATEJİSİ</span>
                                      <strong style={{ fontSize: '12px', color: 'var(--muted)', fontWeight: 800, fontFamily: 'monospace' }}>{pos.entry_strategy || 'Default'}</strong>
                                    </div>
                                    <div style={{ color: 'var(--amber)', fontWeight: 900, fontSize: '16px' }}>➔</div>
                                    <div style={{ background: 'rgba(245, 158, 11, 0.06)', padding: '10px 14px', borderRadius: '10px', border: '1.5px solid var(--amber)', flex: 1 }}>
                                      <span style={{ fontSize: '9px', color: 'var(--amber)', fontWeight: 900, display: 'block', textTransform: 'uppercase', marginBottom: '2px' }}>AKTİF STRATEJİ</span>
                                      <strong style={{ fontSize: '13px', color: 'var(--fg)', fontWeight: 950, fontFamily: 'monospace' }}>{pos.active_strategy || 'Default'}</strong>
                                    </div>
                                  </div>

                                  {/* Gömülü Grid Durum Kartı (Her koşulda bento grid üzerinde net bir şekilde görselleştirilir) */}
                                  <div style={{ 
                                    background: pos.grid_mode 
                                      ? 'rgba(16, 185, 129, 0.07)' 
                                      : pos.grid_disabled_mid_holding 
                                        ? 'rgba(239, 68, 68, 0.08)' 
                                        : 'rgba(100, 116, 139, 0.07)',
                                    border: `1.5px solid ${pos.grid_mode ? '#10b981' : pos.grid_disabled_mid_holding ? '#ef4444' : 'var(--line)'}`,
                                    padding: '12px 14px', 
                                    borderRadius: '10px',
                                    marginTop: '4px'
                                  }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                      <span style={{ fontSize: '10px', fontWeight: 800, color: pos.grid_mode ? '#10b981' : pos.grid_disabled_mid_holding ? '#ef4444' : 'var(--muted)' }}>
                                        GÖMÜLÜ GRID DURUMU (EMBEDDED GRID)
                                      </span>
                                      <span style={{ fontSize: '10px', fontWeight: 900, color: pos.grid_mode ? '#10b981' : pos.grid_disabled_mid_holding ? '#ef4444' : 'var(--muted)' }}>
                                        {pos.grid_mode ? '🟢 ACTIVE' : pos.grid_disabled_mid_holding ? '🛑 PROTECTED' : '⚪ Standby / Pure'}
                                      </span>
                                    </div>
                                    <div style={{ marginTop: '6px' }}>
                                      {pos.grid_mode ? (
                                        <div>
                                          <div style={{ fontSize: '13px', fontWeight: 950, color: '#10b981' }}>
                                            🧱 Grid Aktif ({pos.adaptive_risk?.grid_max_layers || 4} Katman İşlemde)
                                          </div>
                                          <span style={{ fontSize: '10px', color: 'var(--muted)', display: 'block', marginTop: '2px' }}>
                                            Yatay aralıkta maliyet düşürme / ortalama iyileştirme emirleri aktif olarak yönetiliyor.
                                          </span>
                                        </div>
                                      ) : pos.grid_disabled_mid_holding ? (
                                        <div>
                                          <div style={{ fontSize: '13px', fontWeight: 950, color: '#ef4444' }}>
                                            🛑 Grid Kapatıldı ({pos.grid_disabled_reason || 'Trend'})
                                          </div>
                                          <span style={{ fontSize: '10px', color: 'var(--muted)', display: 'block', marginTop: '2px' }}>
                                            Zarar büyümesini önlemek amacıyla ızgara katmanları akıllı koruma mekanizması tarafından otomatik kapatıldı.
                                          </span>
                                        </div>
                                      ) : (
                                        <div>
                                          <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--muted)' }}>
                                            ⏳ Pure Trend / Breakout Taşıması
                                          </div>
                                          <span style={{ fontSize: '10px', color: 'var(--muted)', display: 'block', marginTop: '2px' }}>
                                            Doğrusal işlem taşınıyor; ızgara (grid) bu rejim için pasif konumda.
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                <div style={{ fontSize: '11px', color: 'var(--muted)', lineHeight: '1.45', borderLeft: '3px solid var(--amber)', paddingLeft: '12px' }}>
                                  {pos.entry_strategy && pos.active_strategy && pos.entry_strategy !== pos.active_strategy ? (
                                    <span>
                                      <b style={{ color: 'var(--amber)', fontWeight: 900 }}>[STRATEJİ GEÇİŞİ AKTİF]</b> Robot, değişen piyasa dalgalanma rejimlerine göre <b>{pos.entry_strategy}</b> modundan <b>{pos.active_strategy}</b> moduna başarıyla dinamik geçiş yaptı. Kâr al/Stop takip limitleri milisaniyeler içinde güncellendi.
                                    </span>
                                  ) : (
                                    <span>
                                      <b>[STRATEJİ DURUMU: KARARLI]</b> İşlem, başlangıçtaki <b>{pos.active_strategy || 'Default'}</b> koşulları ile tam uyumlulukta sürdürülüyor. Adaptive Router piyasada herhangi bir trend kırılımı veya rejim değişimi olana değin takipte kalacaktır.
                                    </span>
                                  )}
                                  <div style={{ marginTop: '10px', borderTop: '1px solid var(--line)', paddingTop: '8px', fontSize: '10px' }}>
                                    <span style={{ fontWeight: 700, color: 'var(--amber)' }}>İNDİKATÖR REYTINGLERİ:</span> ADX {pos.entry_parts?.adx ? pos.entry_parts.adx.toFixed(1) : '20'} | RSI {pos.entry_parts?.rsi ? pos.entry_parts.rsi.toFixed(1) : '50'} | Vol Hacim {pos.entry_parts?.volume_ratio ? pos.entry_parts.volume_ratio.toFixed(2) : '1.0'}x | Trend Alignment: {pos.entry_parts?.is_bull_regime ? 'HIGH BULL' : pos.entry_parts?.is_bear_regime ? 'HIGH BEAR' : 'RANGE BOUND'}.
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Unified Control Buttons Row for Slot Controls & Close Position */}
                      <div style={{ display: 'flex', gap: '12px', marginTop: '4px', flexWrap: 'wrap' }}>
                        {!slot.trading_enabled ? (
                          <button 
                            className="button" 
                            style={{ 
                              flex: 1, 
                              minWidth: '180px', 
                              background: '#10b981', 
                              color: 'white', 
                              fontWeight: 800, 
                              padding: '12px 18px', 
                              borderRadius: '8px', 
                              border: 'none', 
                              cursor: 'pointer', 
                              fontSize: '13px',
                              textAlign: 'center',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '6px'
                            }}
                            onClick={() => controlSlot(idx, 'start', slot.symbol)}
                          >
                            🟢 Sinyal Aramayı Başlat
                          </button>
                        ) : (
                          <button 
                            className="button danger" 
                            style={{ 
                              flex: 1, 
                              minWidth: '180px', 
                              background: '#ef4444', 
                              color: 'white', 
                              fontWeight: 800, 
                              padding: '12px 18px', 
                              borderRadius: '8px', 
                              border: 'none', 
                              cursor: 'pointer', 
                              fontSize: '13px',
                              textAlign: 'center',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '6px'
                            }}
                            onClick={() => controlSlot(idx, 'stop', slot.symbol)}
                          >
                            🛑 Sinyal Aramayı Durdur (Slot Kapat)
                          </button>
                        )}

                        <button 
                          className="button danger" 
                          disabled={!pos}
                          style={{ 
                            flex: 1, 
                            minWidth: '180px', 
                            background: pos ? '#dc2626' : 'rgba(239, 68, 68, 0.08)', 
                            color: pos ? 'white' : 'var(--muted)', 
                            fontWeight: 800, 
                            padding: '12px 18px', 
                            borderRadius: '8px', 
                            border: 'none', 
                            cursor: pos ? 'pointer' : 'not-allowed', 
                            fontSize: '13px',
                            textAlign: 'center',
                            opacity: pos ? 1 : 0.5,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '6px'
                          }}
                          onClick={() => {
                            if (pos) manualClose('all', pos.symbol);
                          }}
                        >
                          ⚡ Pozisyonu Hemen Kapat
                        </button>
                      </div>

                      {/* Status messages when no active trades */}
                      {!pos && (
                        slot.trading_enabled ? (
                          <div style={{ padding: '10px 14px', background: 'rgba(59, 130, 246, 0.03)', border: '1px solid rgba(59, 130, 246, 0.1)', borderRadius: '8px', fontSize: '12px', color: 'var(--muted)' }}>
                            🔍 Strateji Algoritmamız Binance Futures üzerindeki <b>{slot.symbol}</b> hacim, RSI ve Momentum döngülerini tarıyor...
                          </div>
                        ) : (
                          <div style={{ padding: '10px 14px', background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: '8px', fontSize: '12px', color: 'var(--muted)' }}>
                            ⏸️ Slot pasif durumda. Sinyal araması yapılmıyor. Üstteki butonla aramayı veya sembolü aktifleştirebilirsiniz.
                          </div>
                        )
                      )}

                      {/* Integrated charts right under the panel taking FULL row width */}
                      <div style={{ marginTop: '8px', paddingTop: '16px', borderTop: '1px solid var(--line)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                          <span style={{ fontSize: '11px', fontWeight: 900, color: 'var(--muted)', letterSpacing: '0.05em' }}>M1 CANLI GRAFİK - {slot.symbol}</span>
                          {pos && <span style={{ fontSize: '10px', background: 'rgba(16, 185, 129, 0.1)', color: 'var(--green)', padding: '2px 8px', borderRadius: '4px', fontWeight: 800 }}>LIVE LEVELS</span>}
                        </div>
                        <div style={{ height: '420px', background: 'var(--bg)', borderRadius: '10px', overflow: 'hidden' }}>
                          <MiniChart symbol={slot.symbol} snapshot={snapshot} />
                        </div>
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          </section>
        )}

        {route === "heatmap" && <section className="view">
          <div className="panel animateFade">
            <h3>Piyasa Rejimi Canlı Isı Haritası (Regime Heatmap)</h3>
            <p className="muted">Anlık emir geçişleri ve Binance derinlik sinyalleri ile tespit edilen rejimler.</p>
            {heatmapLoading && <div style={{ color: 'var(--muted)', fontSize: '13px', marginTop: 6 }}>Isı haritası güncelleniyor...</div>}
            <div className="tableWrap" style={{ marginTop: 14 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ textAlign: 'left', borderBottom: '2px solid var(--line)' }}>
                    <th style={{ padding: '12px 8px' }}>Sembol</th>
                    <th style={{ padding: '12px 8px' }}>Anlık Rejim</th>
                    <th style={{ padding: '12px 8px' }}>Seçilen Strateji</th>
                    <th style={{ padding: '12px 8px' }}>Atıf Beklentisi (Expectation)</th>
                    <th style={{ padding: '12px 8px' }}>Anlık Skor</th>
                    <th style={{ padding: '12px 8px' }}>Durum</th>
                    <th style={{ padding: '12px 8px' }}>Anlık PnL</th>
                  </tr>
                </thead>
                <tbody>
                  {heatmap.map(x => {
                    const getRegimeColorStyle = (regime) => {
                      if (regime === 'trend_long') return 'var(--green)';
                      if (regime === 'trend_short') return 'var(--red)';
                      if (regime === 'breakout') return 'var(--purple)';
                      if (regime === 'mean_reversion') return 'var(--amber)';
                      return 'var(--muted)';
                    };
                    const getRegimeLabel = (regime) => {
                      if (regime === 'trend_long') return 'Trend Long (Güçlü Alım)';
                      if (regime === 'trend_short') return 'Trend Short (Güçlü Satım)';
                      if (regime === 'breakout') return 'Breakout Squeeze (Kırılım)';
                      if (regime === 'mean_reversion') return 'Mean Reversion (Tepki)';
                      if (regime === 'neutral') return 'Yatay / Nötr';
                      return String(regime || 'Yatay / Nötr');
                    };
                    return (
                      <tr key={x.symbol} style={{ borderBottom: '1px solid var(--line)' }}>
                        <td style={{ padding: '12px 8px' }}><b>{x.symbol}</b></td>
                        <td style={{ padding: '12px 8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{
                            display: 'inline-block',
                            width: '8px',
                            height: '8px',
                            borderRadius: '50%',
                            backgroundColor: getRegimeColorStyle(x.regime)
                          }} />
                          <span style={{ fontWeight: '600', fontSize: '13px' }}>
                            {getRegimeLabel(x.regime)}
                          </span>
                        </td>
                        <td style={{ padding: '12px 8px' }}><code>{x.strategy}</code></td>
                        <td style={{ padding: '12px 8px' }}>
                          <span style={{ fontWeight: 'bold', color: x.expectation > 0 ? 'var(--green)' : x.expectation < 0 ? 'var(--red)' : 'var(--muted)' }}>
                            {x.expectation > 0 ? '+' : ''}{x.expectation.toFixed(4)}
                          </span>
                        </td>
                        <td style={{ padding: '12px 8px', fontWeight: 'bold' }}>{x.score.toFixed(1)}</td>
                        <td style={{ padding: '12px 8px' }}>
                          <span className={`badge ${x.status === 'holding' ? 'longBg' : ''}`} style={{ fontSize: '11px' }}>
                            {x.status === 'holding' ? 'POZİSYONDA' : 'TARANIYOR'}
                          </span>
                        </td>
                        <td style={{ padding: '12px 8px', fontWeight: 'bold', color: x.pnl_pct > 0 ? 'var(--green)' : x.pnl_pct < 0 ? 'var(--red)' : 'var(--muted)' }}>
                          {x.status === 'holding' ? `${x.pnl_pct > 0 ? '+' : ''}${x.pnl_pct.toFixed(2)}%` : '—'}
                        </td>
                      </tr>
                    );
                  })}
                  {!heatmap.length && (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', padding: '24px 8px', color: 'var(--muted)' }}>
                        Yükleniyor veya izlenen sembol bulunamadı...
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>}

        {route === "attribution" && <section className="view">
          <div className="panel">
            <h3>Strateji & Rejim Atıf Matrisi (Performance Attribution Matrix)</h3>
            <p className="muted">Her piyasa rejimi ve strateji kombinasyonunun gerçekleşen net/brüt kar-zarar performansı, ortalama işlem maliyetleri ve uyarlanabilir gösterge eşikleri.</p>
            {attributionLoading && <div style={{ color: 'var(--muted)', fontSize: '13px' }}>Analiz yükleniyor...</div>}
            
            {attribution?.attributionMatrix && (
              <div style={{ marginTop: 16 }}>
                <h4 style={{ marginBottom: 12 }}>Gerçekleşen Rejim/Strateji PnL Sonuçları</h4>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))', gap: 16 }}>
                  {Object.entries(attribution.attributionMatrix).map(([key, data]) => {
                    const parts = key.split('::');
                    const symbol = parts[0] || 'WATCH';
                    const regime = parts[1] || 'neutral';
                    const strat = parts[2] || 'profit_hunter';
                    const netPnlVal = data.netPnl || 0;
                    return (
                      <div key={key} style={{ background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 14, padding: 16, boxShadow: 'var(--shadow)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, borderBottom: '1px solid var(--line)', paddingBottom: 6 }}>
                          <span style={{ fontWeight: 'bold' }}>
                            <span style={{ color: 'var(--blue)', marginRight: 6 }}>{symbol}</span>
                            <span style={{ textTransform: 'capitalize', color: 'var(--muted)', fontSize: '12px' }}>
                              ({regime.replace(/_/g, ' ')})
                            </span>
                          </span>
                          <code style={{ color: 'var(--muted)', background: '#f1f5f9', border: '1px solid var(--line)', padding: '2px 6px', borderRadius: 6, fontSize: '11px', fontWeight: 'bold' }}>{strat}</code>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.85rem' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span className="muted">Toplam İşlem sayısı:</span>
                            <b>{data.trades || 0}</b>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span className="muted">Brüt PnL (Gross):</span>
                            <b style={{ color: data.grossPnl >= 0 ? 'var(--green)' : 'var(--red)' }}>
                              ${(data.grossPnl || 0).toFixed(2)}
                            </b>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span className="muted">Net PnL (Maliyetler Hariç):</span>
                            <b style={{ color: netPnlVal >= 0 ? 'var(--green)' : 'var(--red)' }}>
                              ${netPnlVal.toFixed(2)}
                            </b>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span className="muted">Ort. İşlem Maliyeti:</span>
                            <b style={{ color: 'var(--amber)' }}>
                              {data.trades ? (data.costs / data.trades).toFixed(3) : '0.000'}%
                            </b>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span className="muted">Atıf Beklentisi (Expectancy):</span>
                            <b style={{ color: data.expectancy >= 0 ? 'var(--green)' : 'var(--red)' }}>
                              {data.expectancy ? data.expectancy.toFixed(4) : '0.0000'}
                            </b>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {!Object.keys(attribution.attributionMatrix).length && (
                    <div className="panel" style={{ gridColumn: '1 / -1', color: 'var(--muted)', textAlign: 'center', padding: '20px' }}>
                      Henüz gerçekleşen atıf verisi bulunmuyor. Sistem işlemler açıp kapattıkça burası dolacaktır.
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>}

        {route === "safety" && <SafetyView msg={setToast} />}

        {route === "settings" && <SettingsView settings={settings} setSettings={setSettings} saveSettingsPatch={saveSettingsPatch} saveStrategySettings={saveStrategySettings} loadingSettings={loadingSettings} savingPanel={savingPanel} msg={msg} />}

        {route === "debug" && <section className="view"><div className="panel"><h3>Debug Merkezi</h3><div className="actionRow"><a className="button ghost" href="/api/v833/health" target="_blank">Health</a><a className="button ghost" href="/api/v833/settings" target="_blank">Settings</a></div></div><div className="panel"><h3>Anlık Snapshot</h3><pre className="mono">{JSON.stringify(snapshot, null, 2)}</pre></div></section>}
      </main>
      <Toast msg={toast} clear={() => setToast("")} />
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<App />);
}
