import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity, AlertTriangle, BarChart2, Bot, ChartCandlestick, CheckCircle,
  Flame, Gauge, Grid, Home, KeyRound, Play, Radar, Settings, ShieldCheck,
  Square, TestTube2, TrendingDown, TrendingUp, Zap,
} from "lucide-react";
import "./styles.css";

const API = "";
const DEFAULT_SYMBOL = "BTCUSDT";
const UI_VERSION_FALLBACK = "v8.3.3-signal-decision-fix";
const SNAPSHOT_INTERVAL_ACTIVE = 12000;
const SNAPSHOT_INTERVAL_NORMAL = 12000;
const SNAPSHOT_INTERVAL_RADAR = 12000;
const RADAR_INTERVAL = 45000;
const KLINES_INTERVAL = 5000;

const STRATEGIES = [
  ["liquid_consensus", "Neural Liquid Consensus (High Precision)"],
  ["profit_pivot", "Profit Pivot"],
  ["alpha_stalker", "Alpha Stalker"],
  ["profit_hunter", "Profit Hunter"],
  ["momentum_confluence", "Momentum Confluence"],
  ["professional_adaptive", "Profesyonel Adaptif"],
  ["multi_consensus_v823", "MultiConsensus v823"],
  ["tensorflow_router_v833", "TensorFlow Router v833"],
  ["scalp", "Scalp (High-Frequency Micropip)"],
];

const defaultStrategySettings = (extra = {}) => ({
  enabled: true, long_threshold: 5, short_threshold: -5, paper_min_abs_score: 3,
  tp1: 1.2, tp2: 2.5, tp3: 4.0, sl: 0.8, trailing: 0.4,
  risk_percent: 1, max_position_usdt: 200, min_position_usdt: 10, max_open_positions: 2, leverage: 5,
  min_adx: 15, taker_weight: 1, ema_weight: 1, momentum_weight: 1, ml_weight: 1, market_weight: 1, mtf_weight: 1,
  use_mtf: true, use_ml: true, use_kelly: true, use_correlation: true, reentry_cooldown_sec: 120, max_hold_minutes: 30,
  ...extra,
});

const DEFAULT_SETTINGS = {
  ok: true, version: UI_VERSION_FALLBACK, ui_version: UI_VERSION_FALLBACK,
  integrations: {
    binance: { api_key: "", api_secret: "", api_key_masked: "API key", api_secret_masked: "API secret", enable_testnet: false },
    telegram: { bot_token: "", bot_token_masked: "bot token", chat_id: "", confirmation_mode: false },
    twitter: { bearer_token: "", bearer_token_masked: "bearer token", enabled: false },
  },
  trading: { active_strategy: "momentum_confluence", symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT"], paper_balance: 1000, paper_only_lock: true },
  strategies: Object.fromEntries(STRATEGIES.map(([id]) => [id, defaultStrategySettings(
    id === "multi_consensus_v823" ? { min_consensus_groups: 2, min_signal_quality: 0.35, max_chase_atr: 1.8, min_volume_ratio: 0.8, max_spread_pct: 0.15, funding_abs_block: 0.0005, use_funding_filter: true, use_open_interest_filter: true, use_regime_router: true }
    : id === "tensorflow_router_v833" ? { mode: "shadow", min_confidence: 0.52, min_expected_R: 1.05, record_interval_sec: 30, feature_recording: true, allow_filter_mode: false, allow_assisted_mode: false, filter_bad_signals: true, allow_size_factor: true, allow_tp_sl_profile: true, risk_engine_final: true, min_entry_quality: 0.30, min_consensus_groups: 1, max_size_factor: 1, model_path: "/app/data/models/v833_strategy_router.keras" }
    : id === "scalp" ? { scalpmode: true, scalp_mode: true, scalpmaxholdminutes: 5, scalp_max_hold_minutes: 5, scalpreentrycooldownsec: 45, scalp_reentry_cooldown_sec: 45, scalplongthreshold: 2.35, scalp_long_threshold: 2.35, scalpshortthreshold: -2.35, scalp_short_threshold: -2.35, scalpminadx: 12, scalp_min_adx: 12, scalpminvolumeratio: 0.85, scalp_min_volume_ratio: 0.85, scalpminatrpct: 0.04, scalp_min_atr_pct: 0.04, scalptp1: 0.25, scalp_tp1: 0.25, scalptp2: 0.45, scalp_tp2: 0.45, scalptp3: 0.75, scalp_tp3: 0.75, scalpsl: 0.22, scalp_sl: 0.22, scalptrailing: 0.12, scalp_trailing: 0.12, scalppartialtpratio: 0.5, scalp_partial_tp_ratio: 0.5, scalpmaxspreadpct: 0.08, scalp_max_spread_pct: 0.08, use_partial_tp: true, reentry_cooldown_sec: 45, max_hold_minutes: 5, long_threshold: 2.35, short_threshold: -2.35, tp1: 0.25, tp2: 0.45, tp3: 0.75, sl: 0.22, trailing: 0.12, min_adx: 12 }
    : {}
  )])),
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
  // Kritik butonlar: AbortController yok. Böylece "signal is aborted without reason" kesilir.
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
    if (p.includes("debug")) return "debug";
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
      <div className={`statValue ${t || ""}`}>{value}</div>
      {sub ? <div className="statSub">{sub}</div> : null}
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
    ["rsi", "RSI"],
    ["ema_gap", "EMA gap / EMA structure"],
    ["macd_hist", "MACD hist"],
    ["adx", "ADX"],
    ["atr_pct", "ATR %"],
    ["bb_width", "Bollinger width"],
    ["volume_ratio", "Volume ratio"],
    ["vwap_distance", "VWAP distance"],
    ["support_distance", "Support distance"],
    ["resistance_distance", "Resistance distance"],
    ["spread_pct", "Spread %"],
    ["funding_rate", "Funding rate"],
    ["open_interest_delta", "Open interest delta"],
    ["chase_distance_atr", "Chase ATR"],
  ];
  const strategyRows = [
    ["strategy_profit_hunter_score", "Profit Hunter"],
    ["strategy_momentum_confluence_score", "Momentum Confluence"],
    ["strategy_breakout_score", "Breakout"],
    ["strategy_mean_reversion_score", "Mean Reversion"],
    ["strategy_scalper_grid_score", "Scalper/Grid"],
  ];
  const mlRows = [
    ["ml_confidence_x10", "ML confidence"],
    ["expected_R", "Expected R"],
    ["entry_quality_x10", "Entry quality"],
  ];
  const riskRows = [
    ["blocker_no_direction", "no_direction"],
    ["blocker_ml_low_confidence", "ml_low_confidence"],
    ["blocker_score_below_threshold", "score_below_threshold"],
    ["blocker_insufficient_strategy_groups", "insufficient_strategy_groups"],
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
  addParts(signal?.parts || snapshot?.signal?.parts, "cockpit.signal");
  addParts(remoteAnalysis?.parts, "endpoint.score_analysis");
  addParts(diagnostics?.parts, "diagnostics");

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

  // Hard fallback: v833 UI never displays an empty score panel. Missing live values stay neutral.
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
        <div className={`scoreBadge ${score >= buyTh ? "good" : score <= sellTh ? "bad" : ""}`}>{score > 0 ? "+" : ""}{fmt(score, 2)}</div>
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

function PositionTable({ position, tradeStats = {}, summary = {}, onCloseSide }) {
  // FIX 3+4+5+6: trade_stats kullan, summary fallback
  const ts = tradeStats;
  const opened = Number(ts.opened_total ?? summary.total_trades ?? 0) || 0;
  const openNow = Number(ts.open_now ?? 0) || 0;
  const closed = Number(ts.closed_total ?? 0) || 0;
  const wins = Number(ts.wins ?? summary.winning_trades ?? 0) || 0;
  const losses = Number(ts.losses ?? summary.losing_trades ?? 0) || 0;
  const flats = Number(ts.flats ?? 0) || 0;
  const winrate = Number(ts["winrate_%"] ?? summary["winrate_%"] ?? 0) || 0;
  const totalTrades = opened;
  const failed = 0;
  const rows = ["long", "short"].map(side => {
    const p = position?.[side] || {};
    const pnl = Number(p.pnl || 0);
    const hasPos = Number(p.qty || 0) > 0;
    return (
      <tr key={side} className={hasPos ? "posActive" : ""}>
        <td><b className={side}>{side.toUpperCase()}</b></td>
        <td>{fmt(p.qty, 8)}</td><td>{fmt(p.entry, 6)}</td>
        <td className="good">{fmt(p.tp1, 6)}</td><td className="good">{fmt(p.tp2, 6)}</td><td className="good">{fmt(p.tp3, 6)}</td>
        <td className="bad">{fmt(p.sl, 6)}</td><td>{fmt(p.trail_sl, 6)}</td>
        <td className={pnl > 0 ? "good" : pnl < 0 ? "bad" : ""}>{fmt(p.pnl, 4)}</td>
        <td>{fmt(p.move_pct, 3)}%</td>
        <td>{hasPos ? <button className="dangerGhost smallBtn" onClick={() => onCloseSide(side)}>Kapat</button> : ""}</td>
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
  const [chartMsg, setChartMsg] = useState("Grafik verisi yükleniyor…");
  const [chartSource, setChartSource] = useState("");
  const inFlight = useRef(false);
  const lastGood = useRef([]);

  const normalizeItems = d => Array.isArray(d) ? d : (d?.items || d?.klines?.items || []);

  const load = useCallback(async (forceWarm = false) => {
    if (!symbol || inFlight.current) return;
    inFlight.current = true;
    if (!lastGood.current.length) setChartMsg("Grafik verisi yükleniyor…");
    try {
      if (forceWarm) {
        await jsonFetch(`${API}/api/ui/warm_symbol?symbol=${encodeURIComponent(symbol)}&interval=1m&limit=240`, {}, 30000, false);
      }
      let d = await jsonFetch(`${API}/api/light_klines?symbol=${encodeURIComponent(symbol)}&interval=1m&limit=180`, {}, 30000, false);
      let items = normalizeItems(d);
      if (!items.length && !forceWarm) {
        await jsonFetch(`${API}/api/ui/warm_symbol?symbol=${encodeURIComponent(symbol)}&interval=1m&limit=240`, {}, 30000, false);
        d = await jsonFetch(`${API}/api/light_klines?symbol=${encodeURIComponent(symbol)}&interval=1m&limit=180`, {}, 30000, false);
        items = normalizeItems(d);
      }
      if (items.length) {
        lastGood.current = items;
        setKlines(items);
        setChartSource(d?.source || d?.klines?.source || "chart");
        setChartMsg("");
      } else {
        setKlines(lastGood.current);
        setChartMsg("Grafik verisi hâlâ boş. Warmup veya Yenile ile tekrar dene.");
      }
    } catch (e) {
      setKlines(lastGood.current);
      setChartMsg("Grafik verisi alınamadı: " + String(e.message || e).slice(0, 120));
    } finally { inFlight.current = false; }
  }, [symbol]);

  useEffect(() => {
    lastGood.current = [];
    setKlines([]);
    setChartSource("");
    load(false);
    const id = setInterval(() => load(false), KLINES_INTERVAL);
    return () => clearInterval(id);
  }, [symbol, load]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !klines.length) return;
    const rect = c.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    c.width = rect.width * dpr; c.height = rect.height * dpr;
    const ctx = c.getContext("2d"); ctx.scale(dpr, dpr); ctx.clearRect(0,0,rect.width,rect.height);
    const padL=8,padR=84,padT=30,padB=24,W=rect.width-padL-padR,H=rect.height-padT-padB;
    const highs=klines.map(k=>Number(k.h??k.high)).filter(Number.isFinite), lows=klines.map(k=>Number(k.l??k.low)).filter(Number.isFinite);
    if (!highs.length || !lows.length) return;
    const max=Math.max(...highs), min=Math.min(...lows), range=max-min||1;
    const y=v=>padT+(max-v)/range*H, x=i=>padL+(i/Math.max(1,klines.length-1))*W;
    ctx.fillStyle="#fff";ctx.fillRect(0,0,rect.width,rect.height);
    for(let i=0;i<=4;i++){const yy=padT+(i/4)*H;ctx.strokeStyle="#f1f5f9";ctx.beginPath();ctx.moveTo(padL,yy);ctx.lineTo(padL+W,yy);ctx.stroke();ctx.fillStyle="#94a3b8";ctx.font="10px Inter";ctx.fillText(fmt(max-(i/4)*range, max>1000?1:4), padL+W+6, yy+4)}
    const step=W/Math.max(1,klines.length-1), cw=Math.max(1.5,step*.5);
    klines.forEach((k,i)=>{const o=Number(k.o??k.open),h=Number(k.h??k.high),l=Number(k.l??k.low),cl=Number(k.c??k.close); if(![o,h,l,cl].every(Number.isFinite)) return; const up=cl>=o;ctx.strokeStyle=up?"#16a34a":"#dc2626";ctx.fillStyle=ctx.strokeStyle;ctx.beginPath();ctx.moveTo(x(i),y(h));ctx.lineTo(x(i),y(l));ctx.stroke();const top=Math.min(y(o),y(cl)),ht=Math.max(1.5,Math.abs(y(o)-y(cl)));ctx.fillRect(x(i)-cw/2,top,cw,ht)});
    const pos=snapshot?.position||{};["long","short"].forEach(side=>{const p=pos[side]||{};[[p.entry,"#7c3aed"],[p.tp1,"#16a34a"],[p.sl,"#dc2626"]].forEach(([price,color])=>{if(!price)return;const yy=y(Number(price));ctx.setLineDash([5,4]);ctx.strokeStyle=color;ctx.beginPath();ctx.moveTo(padL,yy);ctx.lineTo(padL+W,yy);ctx.stroke();ctx.setLineDash([])})});
    ctx.fillStyle="#0f172a";ctx.font="700 12px Inter";ctx.fillText(`${symbol} · 1m · ${klines.length} mum`, padL, padT-10);
  }, [klines, snapshot, symbol]);

  return <div className="chartWrap"><canvas ref={canvasRef} className="chartCanvas" />{chartMsg && <div className="chartLoading">{chartMsg}<br /><button className="ghost smallBtn" onClick={() => load(true)}>Grafik Warmup</button></div>}{!chartMsg && <div className="chartMeta">{klines.length} mum · {chartSource}</div>}</div>;
}

function NumberInput({ label, value, onChange, step = "0.1" }) {
  return <label>{label}<input type="number" step={step} value={value ?? ""} onChange={e => onChange(e.target.value)} /></label>;
}

function Toggle({ label, checked, onChange }) {
  return <label>{label}<select value={checked ? "true" : "false"} onChange={e => onChange(e.target.value === "true")}><option value="true">Açık</option><option value="false">Kapalı</option></select></label>;
}

function SettingsView({ settings, setSettings, saveSettingsPatch, saveStrategySettings, loadingSettings, savingPanel, msg }) {
  if (!settings) return <div className="panel">Ayarlar yukleniyor...</div>;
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
      <div className="panel infoPanel"><KeyRound size={18} /><span>Secret alanlari bos birakirsan kayitli deger korunur. Her panel kendi Kaydet butonuyla sadece ilgili bolumu kaydeder.</span></div>
      <div className="panel">
        <div className="panelHead"><div><h3>Borsa ve Bot Entegrasyonlari</h3><p>Binance Futures, Telegram ve Twitter/X altyapisi</p></div><button onClick={() => saveSettingsPatch("integrations", { integrations })} disabled={isSaving("integrations")}>{saveLabel("integrations", "Entegrasyonlari Kaydet")}</button></div>
        <div className="formGrid">
          <label>Binance API Key <input placeholder={integrations.binance?.api_key_masked || "API key"} value={integrations.binance?.api_key || ""} onChange={e => setPath(["integrations","binance","api_key"], e.target.value)} /></label>
          <label>Binance API Secret <input type="password" placeholder={integrations.binance?.api_secret_masked || "API secret"} value={integrations.binance?.api_secret || ""} onChange={e => setPath(["integrations","binance","api_secret"], e.target.value)} /></label>
          <Toggle label="Binance Testnet" checked={!!integrations.binance?.enable_testnet} onChange={v => setPath(["integrations","binance","enable_testnet"], v)} />
          <label>Telegram Bot Token <input type="password" placeholder={integrations.telegram?.bot_token_masked || "bot token"} value={integrations.telegram?.bot_token || ""} onChange={e => setPath(["integrations","telegram","bot_token"], e.target.value)} /></label>
          <label>Telegram Chat ID <input placeholder="chat id" value={integrations.telegram?.chat_id || ""} onChange={e => setPath(["integrations","telegram","chat_id"], e.target.value)} /></label>
          <Toggle label="Telegram Onay Modu" checked={!!integrations.telegram?.confirmation_mode} onChange={v => setPath(["integrations","telegram","confirmation_mode"], v)} />
          <label>Twitter/X Bearer Token <input type="password" placeholder={integrations.twitter?.bearer_token_masked || "bearer token"} value={integrations.twitter?.bearer_token || ""} onChange={e => setPath(["integrations","twitter","bearer_token"], e.target.value)} /></label>
          <Toggle label="Twitter/NLP Acik" checked={!!integrations.twitter?.enabled} onChange={v => setPath(["integrations","twitter","enabled"], v)} />
          <label>Watchlist / Semboller <input value={(trading.symbols || []).join(",")} onChange={e => setPath(["trading","symbols"], e.target.value.split(",").map(x=>x.trim().toUpperCase()).filter(Boolean))} /></label>
        </div>
      </div>

      <div className="panel">
        <div className="panelHead"><div><h3>Aktif Strateji ve Genel Trading</h3><p>Paper bakiye, aktif strateji ve sembol listesi</p></div><button onClick={() => saveSettingsPatch("trading", { trading })} disabled={isSaving("trading")}>{saveLabel("trading", "Trading Ayarlarini Kaydet")}</button></div>
        <div className="formGrid">
          <label>Trading Stratejisi <select value={active} onChange={e => setPath(["trading","active_strategy"], e.target.value)}>{STRATEGIES.map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select></label>
          <label>Paper Bakiye <input type="number" value={trading.paper_balance ?? 1000} onChange={e => setPath(["trading","paper_balance"], Number(e.target.value))} /></label>
          <Toggle label="Paper-only Kilidi" checked={trading.paper_only_lock !== false} onChange={v => { setPath(["trading","paper_only_lock"], v); if (!v) msg("Uyari: Canli emir destegi kodda kilitli kalir; backend PAPER_ONLY_LOCK guvenligi de vardir."); }} />
        </div>
      </div>

      {STRATEGIES.map(([id, label]) => {
        const s = strategies[id] || {};
        return (
          <div className="panel" key={id}>
            <div className="panelHead"><div><h3>{label}</h3><p>Manuel strateji parametreleri</p></div><div className="actionRow"><span className="pill">{id === active ? "Aktif" : "Pasif"}</span><button onClick={() => saveStrategySettings(id, s)} disabled={isSaving(`strategy:${id}`)}>{saveLabel(`strategy:${id}`, `${label} Kaydet`)}</button></div></div>
            <div className="formGrid">
              <Toggle label="Strateji Acik" checked={s.enabled !== false} onChange={v => setStrat(id,"enabled",v)} />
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
              <NumberInput label="Max Acik Pozisyon" value={s.max_open_positions} onChange={v => setStrat(id,"max_open_positions",Number(v))} step="1" />
              <NumberInput label="Leverage" value={s.leverage} onChange={v => setStrat(id,"leverage",Number(v))} step="1" />
              <NumberInput label="Min ADX" value={s.min_adx} onChange={v => setStrat(id,"min_adx",Number(v))} />
              <NumberInput label="Taker Agirligi" value={s.taker_weight} onChange={v => setStrat(id,"taker_weight",Number(v))} />
              <NumberInput label="EMA Agirligi" value={s.ema_weight} onChange={v => setStrat(id,"ema_weight",Number(v))} />
              <NumberInput label="Momentum Agirligi" value={s.momentum_weight} onChange={v => setStrat(id,"momentum_weight",Number(v))} />
              <NumberInput label="ML Agirligi" value={s.ml_weight} onChange={v => setStrat(id,"ml_weight",Number(v))} />
              <NumberInput label="Market Agirligi" value={s.market_weight} onChange={v => setStrat(id,"market_weight",Number(v))} />
              <NumberInput label="MTF Agirligi" value={s.mtf_weight} onChange={v => setStrat(id,"mtf_weight",Number(v))} step="0.01" />
              <Toggle label="MTF Kullan" checked={!!s.use_mtf} onChange={v => setStrat(id,"use_mtf",v)} />
              <Toggle label="ML Kullan" checked={!!s.use_ml} onChange={v => setStrat(id,"use_ml",v)} />
              <Toggle label="Kelly Kullan" checked={!!s.use_kelly} onChange={v => setStrat(id,"use_kelly",v)} />
              <Toggle label="Korelasyon Kullan" checked={!!s.use_correlation} onChange={v => setStrat(id,"use_correlation",v)} />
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
                <Toggle label="Kotu Sinyalleri Filtrele" checked={s.filter_bad_signals !== false} onChange={v => setStrat(id,"filter_bad_signals",v)} />
                <Toggle label="Size Factor Oner" checked={s.allow_size_factor !== false} onChange={v => setStrat(id,"allow_size_factor",v)} />
                <Toggle label="TP/SL Profili Oner" checked={s.allow_tp_sl_profile !== false} onChange={v => setStrat(id,"allow_tp_sl_profile",v)} />
                <Toggle label="Risk Engine Son Karar" checked={s.risk_engine_final !== false} onChange={v => setStrat(id,"risk_engine_final",v)} />
                <NumberInput label="Min Entry Quality" value={s.min_entry_quality} onChange={v => setStrat(id,"min_entry_quality",Number(v))} step="0.01" />
                <NumberInput label="Min Consensus Grup" value={s.min_consensus_groups} onChange={v => setStrat(id,"min_consensus_groups",Number(v))} step="1" />
                <NumberInput label="Max Size Factor" value={s.max_size_factor} onChange={v => setStrat(id,"max_size_factor",Number(v))} step="0.05" />
                <label>Model Path <input value={s.model_path || "/app/data/models/v833_strategy_router.keras"} onChange={e => setStrat(id,"model_path",e.target.value)} /></label>
              </>}
              {id === "scalp" && <>
                <Toggle label="Scalp Mode Aktif" checked={s.scalp_mode !== false} onChange={v => { setStrat(id, "scalp_mode", v); setStrat(id, "scalpmode", v); }} />
                <NumberInput label="Scalp Max Hold dk" value={s.scalp_max_hold_minutes || 5} onChange={v => { setStrat(id, "scalp_max_hold_minutes", Number(v)); setStrat(id, "scalpmaxholdminutes", Number(v)); }} step="1" />
                <NumberInput label="Scalp Re-entry Cooldown sn" value={s.scalp_reentry_cooldown_sec || 45} onChange={v => { setStrat(id, "scalp_reentry_cooldown_sec", Number(v)); setStrat(id, "scalpreentrycooldownsec", Number(v)); }} step="1" />
                <NumberInput label="Scalp Min ADX" value={s.scalp_min_adx || 12} onChange={v => { setStrat(id, "scalp_min_adx", Number(v)); setStrat(id, "scalpminadx", Number(v)); }} step="1" />
                <NumberInput label="Scalp Min Volume Ratio" value={s.scalp_min_volume_ratio || 0.85} onChange={v => { setStrat(id, "scalp_min_volume_ratio", Number(v)); setStrat(id, "scalpminvolumeratio", Number(v)); }} step="0.05" />
                <NumberInput label="Scalp Min ATR %" value={s.scalp_min_atr_pct || 0.04} onChange={v => { setStrat(id, "scalp_min_atr_pct", Number(v)); setStrat(id, "scalpminatrpct", Number(v)); }} step="0.01" />
                <NumberInput label="Scalp Max Spread %" value={s.scalp_max_spread_pct || 0.08} onChange={v => { setStrat(id, "scalp_max_spread_pct", Number(v)); setStrat(id, "scalpmaxspreadpct", Number(v)); }} step="0.01" />
              </>}
            </div>
          </div>
        );
      })}
    </section>
  );
}

function App() {
  const [route, go] = useRoute();
  const [symbol, setSymbol] = useState(DEFAULT_SYMBOL);
  const [strategy, setStrategy] = useState("momentum_confluence");
  const [balance, setBalance] = useState("1000");
  const [snapshot, setSnapshot] = useState(null);
  const [structure, setStructure] = useState(null);
  const [radar, setRadar] = useState([]);
  const [radarLoading, setRadarLoading] = useState(false);
  const [radarInfo, setRadarInfo] = useState(null);
  const [settings, setSettings] = useState(null);
  const [toast, setToast] = useState("");
  const [loading, setLoading] = useState(false);
  const [appVersion, setAppVersion] = useState(UI_VERSION_FALLBACK);
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [savingPanel, setSavingPanel] = useState(null);
  
  // Heatmap and Attribution state variables
  const [heatmap, setHeatmap] = useState([]);
  const [attribution, setAttribution] = useState(null);
  const [heatmapLoading, setHeatmapLoading] = useState(false);
  const [attributionLoading, setAttributionLoading] = useState(false);

  const symbolRef = useRef(symbol);
  const snapInFlight = useRef(false);
  const radarInFlight = useRef(false);
  symbolRef.current = symbol;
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
      if (active) setStrategy(active);
      // v802: Ayarlar yüklenirken sembolü BTCUSDT watchlist ilk elemanına geri çekme.
    } catch (e) {
      console.warn(e);
      setSettings(prev => prev || normalizeSettings(null));
      msg("Ayar endpointi gecikti; güvenli varsayılan ayarlar gösteriliyor.");
    }
  }, []);

  const loadState = useCallback(async () => {
    try {
      const d = await jsonFetch(`${API}/api/v833/state`, {}, 5000);
      const active = d.active_symbol || d.selected_symbol;
      if (active) setSymbol(active);
      if (d.active_strategy) setStrategy(d.active_strategy);
    } catch (e) { console.warn(e); }
  }, []);

  const loadSnapshot = useCallback(async () => {
    if (snapInFlight.current) return;
    snapInFlight.current = true;
    try {
      const s = await jsonFetch(`${API}/api/v833/cockpit?symbol=${encodeURIComponent(symbolRef.current)}`, {}, 7000);
      setSnapshot(s);
      if (s.symbol && s.symbol !== symbolRef.current) setSymbol(s.symbol);
      if (s.strategy) setStrategy(s.strategy);
    } catch (e) { console.warn("snapshot", e.message); }
    finally { snapInFlight.current = false; }
  }, []);

  const warmSymbol = async () => {
    try {
      await jsonFetch(`${API}/api/ui/warm_symbol?symbol=${encodeURIComponent(symbolRef.current)}&interval=1m&limit=180`, {}, 25000);
      setTimeout(loadSnapshot, 250);
      msg(`${symbolRef.current} verisi hazırlandı`);
    } catch (e) { msg("Warmup hatası: " + e.message.slice(0, 120)); }
  };

  const loadStructure = useCallback(async () => {
    try {
      const side = snapshot?.signal?.side || "none";
      const s = await jsonFetch(`${API}/api/ui/structure?symbol=${encodeURIComponent(symbolRef.current)}&side=${encodeURIComponent(side)}`, {}, 12000);
      setStructure(s);
    } catch { /* optional */ }
  }, [snapshot?.signal?.side]);

  const radarForceTsRef = useRef(0);
  const loadRadar = useCallback(async (force = false) => {
    if (radarInFlight.current) return;
    // v807: force isteği endpoint'i bloklamaz; sadece arka plan yenileme tetikler.
    if (force) {
      const now = Date.now();
      if (now - radarForceTsRef.current < 8000) force = false;
      else radarForceTsRef.current = now;
    }
    radarInFlight.current = true;
    setRadarLoading(true);
    try {
      const r = await jsonFetch(`${API}/api/ui/radar_lite?limit=36&min_score=0&force=${force ? "true" : "false"}&t=${Date.now()}`, {}, 8000, false);
      const items = Array.isArray(r.items) ? r.items : [];
      // Cache boş ve arka plan yenileniyorsa eski listeyi silme.
      if (items.length || !r.refreshing) setRadar(items);
      setRadarInfo(r);
      // v807: yenileme arka plandaysa tek bir gecikmeli cache okuması yap.
      if (r.refreshing) {
        setTimeout(() => {
          if (!radarInFlight.current) loadRadar(false);
        }, 3000);
      }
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

  useEffect(() => { if (route === "heatmap") { loadHeatmap(); const id = setInterval(loadHeatmap, 10000); return () => clearInterval(id); } }, [route, loadHeatmap]);
  useEffect(() => { if (route === "attribution") { loadAttribution(); const id = setInterval(loadAttribution, 10000); return () => clearInterval(id); } }, [route, loadAttribution]);

  // FIX 9: stale localStorage cache temizle
  useEffect(() => {
    try {
      const staleKeys = ['snapshot','summary','position','signal','diag','openPos'];
      staleKeys.forEach(k => { try { localStorage.removeItem(k); } catch {} });
    } catch {}
    loadVersion(); loadSettings(); loadState();
  }, [loadVersion, loadSettings, loadState]);
  useEffect(() => {
    loadSnapshot();
    const interval = route === "radar" ? SNAPSHOT_INTERVAL_RADAR : route === "active" ? SNAPSHOT_INTERVAL_ACTIVE : SNAPSHOT_INTERVAL_NORMAL;
    const id = setInterval(loadSnapshot, interval);
    return () => clearInterval(id);
  }, [loadSnapshot, route]);
  useEffect(() => { loadSnapshot(); }, [symbol]);
  useEffect(() => { if (route === "active") { loadStructure(); const id = setInterval(loadStructure, 12000); return () => clearInterval(id); } }, [route, loadStructure]);
  useEffect(() => { if (route === "radar") { loadRadar(true); const id = setInterval(() => loadRadar(false), RADAR_INTERVAL); return () => clearInterval(id); } }, [route, loadRadar]);

  const saveSettingsPatch = async (panel, patch) => {
    setSavingPanel(panel);
    try {
      const key = Object.keys(patch || {})[0] || panel;
      const payload = patch[key] ?? patch;
      const r = await jsonFetch(`${API}/api/v833/settings/section/${encodeURIComponent(key)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: payload }) }, 15000);
      const normalized = normalizeSettings(r.settings || r);
      setSettings(normalized);
      const active = normalized?.trading?.active_strategy;
      if (active) setStrategy(active);
      msg(`✅ ${panel} paneli kaydedildi`);
      setTimeout(() => { loadState(); loadSnapshot(); }, 250);
    } catch (e) { msg(`${panel} kaydetme hatasi: ` + e.message.slice(0, 140)); }
    finally { setSavingPanel(null); }
  };

  const saveStrategySettings = async (id, data) => {
    setSavingPanel(`strategy:${id}`);
    try {
      const r = await jsonFetch(`${API}/api/v833/settings/strategy/${encodeURIComponent(id)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data }) }, 15000);
      const normalized = normalizeSettings(r.settings || r);
      setSettings(normalized);
      const active = normalized?.trading?.active_strategy;
      if (active) setStrategy(active);
      msg(`✅ ${id} strateji ayarlari kaydedildi`);
      setTimeout(() => { loadState(); loadSnapshot(); }, 250);
    } catch (e) { msg(`${id} kaydetme hatasi: ` + e.message.slice(0, 140)); }
    finally { setSavingPanel(null); }
  };

  const startBot = async (sym = symbol) => {
    const chosen = String(sym || symbol || "BTCUSDT").toUpperCase().trim();
    setSymbol(chosen);
    symbolRef.current = chosen;
    setLoading(true);
    try {
      const r = await controlFetch(`${API}/api/v833/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol: chosen, selected_symbol: chosen, mode: "single_symbol", symbol_scope: "selected_only", multi_symbol: false, strategy, balance: Number(balance) || 1000, warm: true }) });
      const rsym = String(r.symbol || r.active_symbol || r.snapshot?.active_symbol || chosen).toUpperCase();
      setSymbol(rsym);
      symbolRef.current = rsym;
      if (r.ok === false || r.blocked) {
        const snap = r.snapshot || snapshot || {};
        setSnapshot({ ...snap, symbol: rsym, active_symbol: rsym, selected_symbol: rsym, trading_enabled: false, bot_paused: true, last_action: r.blocker || r.error || "ws_not_live" });
        msg(`⛔ Başlatma engellendi: ${r.message || r.error || r.blocker || "WebSocket live değil"}`);
        setTimeout(() => { loadState(); loadSnapshot(); }, 250);
        return;
      }
      const nextSnap = r.snapshot || {};
      const trading = Boolean(r.trading_enabled ?? nextSnap.trading_enabled);
      setSnapshot({ ...nextSnap, symbol: rsym, active_symbol: rsym, selected_symbol: rsym, trading_enabled: trading, bot_paused: !trading && Boolean(nextSnap.bot_paused) });
      msg(`✅ ${rsym} · ${strategy} başlatıldı`);
      go("active");
      setTimeout(() => { loadState(); loadSnapshot(); }, 250);
    } catch (e) { msg("Başlatma hatası: " + e.message.slice(0, 150)); }
    finally { setLoading(false); }
  };

  const stopBot = async (closePos = false) => {
    setLoading(true);
    try {
      const r = await controlFetch(`${API}/api/v833/stop`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ close_positions: closePos, symbol }) });
      const snap = r.snapshot || snapshot || {};
      setSnapshot({ ...snap, trading_enabled: false, bot_paused: true, pause_reason: closePos ? "user_stop_close_positions" : "user_stop" });
      msg(closePos ? "⏹ Bot durduruldu ve pozisyon kapatma/flatten istendi" : "⏹ Bot durduruldu");
      setTimeout(() => { loadState(); loadSnapshot(); }, 150);
    } catch (e) {
      setSnapshot(prev => ({ ...(prev || {}), trading_enabled: false, bot_paused: true, pause_reason: "local_stop_after_error" }));
      msg("Durdurma isteği gönderilemedi; UI güvenli pasife alındı: " + e.message.slice(0, 140));
    }
    finally { setLoading(false); }
  };

  const manualOpen = async (sym, side) => {
    setLoading(true);
    try {
      const r = await controlFetch(`${API}/api/ui/manual_open`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol: sym || symbol, side, strategy }) });
      setSymbol(r.symbol || sym || symbol);
      if (r.snapshot) setSnapshot(r.snapshot);
      msg(`${side.toUpperCase()} pozisyon: ${r.action || "ok"}`);
      go("active");
      setTimeout(loadSnapshot, 250);
    } catch (e) { msg("Manuel işlem hatası: " + e.message.slice(0, 140)); }
    finally { setLoading(false); }
  };

  const manualClose = async (side = "all") => {
    setLoading(true);
    try {
      const r = await controlFetch(`${API}/api/ui/manual_close`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol, side }) });
      if (r.snapshot) setSnapshot(r.snapshot);
      msg("Pozisyon kapatma sonucu: " + JSON.stringify(r.results || {}).slice(0, 160));
      setTimeout(loadSnapshot, 250);
    } catch (e) { msg("Kapatma hatası: " + e.message.slice(0, 140)); }
    finally { setLoading(false); }
  };

  const sig = snapshot?.signal || {};
  const signalScore = sig.final_score ?? sig.score ?? "—";
  const signalSide = sig.setup_side || sig.side || "none";
  const signalSub = sig.trade_allowed ? `Trade: ${sig.trade_side || sig.execution_side || signalSide}` : (sig.decision || "watch/no-trade");
  const sum = snapshot?.summary || {};
  const position = snapshot?.position || {};
  const diag = snapshot?.diagnostics || {};
  const res = structure?.nearest_resistance || {};
  const sup = structure?.nearest_support || {};
  const rawTrading = !!snapshot?.trading_enabled;
  const wsStatusObj = snapshot?.ws_status && typeof snapshot.ws_status === "object" ? snapshot.ws_status : {};
  const wsStatusText = String(wsStatusObj?.ws_status || snapshot?.ws_status_text || "").toLowerCase();
  const wsPriceSource = String(wsStatusObj?.price_source || snapshot?.price_feed || snapshot?.price_source || "ws_offline");
  const wsOk = wsStatusText === "live" && wsPriceSource.startsWith("websocket");
  const livePriceOk = wsOk && !!(wsStatusObj?.ok || snapshot?.live_price_ok || snapshot?.market_data_connected);
  const feedOk = wsOk && livePriceOk;
  const openPos = Number(sum.open_positions || 0);
  const totalPnl = Number(sum.total_pnl || 0);
  const equity = Number(sum.equity || 0);
  const drawdown = Number(sum["drawdown_%"] || 0);
  const activeSymbol = snapshot?.active_symbol || snapshot?.symbol || symbol;
  const isTrading = rawTrading && feedOk;
  const canStart = !loading && !rawTrading && feedOk;
  const canStop = !loading && rawTrading;
  const lastAct = (snapshot && snapshot.last_action) || "";
  const actionLabel = lastAct === "already_long_open"  ? "Long acik" :
                      lastAct === "already_short_open" ? "Short acik" :
                      lastAct === "trading_disabled"   ? "Baslatilmadi" :
                      lastAct === "idle"               ? "Sinyal bekleniyor" :
                      "";
  const statusText = rawTrading && !feedOk
    ? ("Trading kilitli: WS live değil - " + activeSymbol)
    : isTrading
      ? ("Trading aktif: " + activeSymbol + (actionLabel ? " - " + actionLabel : ""))
      : (loading ? "Islem gonderiliyor..." : "Trading pasif");
  const priceFeed = wsPriceSource;
  const feedLabel = feedOk ? `WebSocket live fiyat bağlı: ${priceFeed}` : `KRİTİK: WebSocket live değil: ${priceFeed} · ${wsStatusObj?.blocker || wsStatusText || "ws_offline"}`;
  const wsLabel = wsOk ? "WS LIVE" : "WS LIVE DEĞİL - karar kalitesi riskli";
  const blockerReason = snapshot?.blocker_reason || snapshot?.diagnostics?.blocker || "";
  const pageTitle = { dashboard: "Ana Ekran", radar: "Alarm Radarı", paper: "Paper Kontrol", active: "Aktif Kokpit", heatmap: "Regime Heatmap", attribution: "Attribution Matrix", settings: "Ayarlar", debug: "Debug Merkezi" }[route] || "Ana Ekran";
  const StrategySelect = <select value={strategy} onChange={e => setStrategy(e.target.value)}>{STRATEGIES.map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select>;

  return (
    <div className="app">
      <Sidebar route={route} go={go} appVersion={appVersion} />
      <main className="main">
        <header className="topbar">
          <div><h1>{pageTitle}</h1><p><span className={`statusDot ${feedOk ? "green" : "red"}`} />{feedLabel} · <span className={wsOk ? "good" : "bad"}>{wsLabel}</span> · <span className={isTrading ? "good" : "muted"}>{statusText}</span> · {appVersion || snapshot?.version || UI_VERSION_FALLBACK}</p></div>
          <div className="controls"><input value={symbol} onChange={e => setSymbol(e.target.value.toUpperCase().trim())} placeholder="BCHUSDT" style={{ width: 130 }} />{StrategySelect}<button onClick={() => startBot()} disabled={!canStart}><Play size={15} /> {rawTrading ? (feedOk ? "Çalışıyor" : "WS Bekleniyor") : (feedOk ? "Başlat" : "WS Bekleniyor")}</button><button className="danger" onClick={() => stopBot(false)} disabled={!canStop}><Square size={15} /> Durdur</button><button className="dangerGhost" onClick={() => manualClose("all")} disabled={!canStop && openPos <= 0}>Pozisyon Kapat</button><button className="ghost" onClick={warmSymbol}>Warmup</button></div>
        </header>
        <Toast msg={toast} clear={() => setToast("")} />

        {route === "dashboard" && <section className="view">
          <div className="hero"><div><span className="eyebrow">v8.3.3-signal-decision-fix · Strict WS + Sinyal Gate</span><h2>WebSocket live zorunlu · Canlı indikatör skoru · Görünür sinyal gate</h2><p>HTTP ticker başarılı mod sayılmaz; emir açmak için görünür v833 sinyali ve canlı WebSocket şarttır.</p></div><button onClick={() => startBot()} disabled={!canStart}><Play size={17} /> {rawTrading ? (feedOk ? "Çalışıyor" : "WS Bekleniyor") : (feedOk ? "Paper Başlat" : "WS Bekleniyor")}</button></div>
          <div className="stats"><StatCard icon={<Gauge />} label="Equity" value={money(equity)} tone={tone(equity - 1000)} /><StatCard icon={<Activity />} label="Aktif Sembol" value={activeSymbol} /><StatCard icon={<Zap />} label="Sinyal / Skor" value={`${signalSide} / ${signalScore}`} sub={signalSub} /><StatCard label="ML Router" value={`${snapshot?.ml_router?.verdict || snapshot?.ml_shadow?.prediction?.verdict || "—"} ${fmt(snapshot?.ml_router?.confidence ?? snapshot?.ml_shadow?.prediction?.p_success, 2)}`} sub={snapshot?.ml_router?.selected_strategy || snapshot?.ml_shadow?.prediction?.source || "v833"} /><StatCard icon={<BarChart2 />} label="Toplam PnL" value={money(totalPnl)} tone={tone(totalPnl)} pulse={openPos > 0} /><StatCard label="Toplam İşlem" value={sum.total_trades ?? 0} /><StatCard label="Başarılı" value={sum.winning_trades ?? sum.success_count ?? 0} tone="good" /><StatCard label="Başarısız" value={(Number(sum.losing_trades || 0) + Number(sum.failed_actions || 0)) || 0} tone="bad" /><StatCard label="Winrate" value={`${fmt(sum["winrate_%"] ?? sum["success_rate_%"] ?? 0, 1)}%`} /></div>
          <div className="twoCol"><div className="panel"><h3>Hızlı Başlat</h3><p>Seçili: <b>{symbol}</b> · Strateji: <b>{strategy}</b></p><div className="actionRow"><input value={balance} onChange={e => setBalance(e.target.value)} style={{ width: 110 }} />{StrategySelect}<button onClick={() => startBot()} disabled={!canStart}><Play size={16} /> {rawTrading ? (feedOk ? "Çalışıyor" : "WS Bekleniyor") : (feedOk ? "Başlat" : "WS Bekleniyor")}</button><button className="danger" onClick={() => stopBot(false)} disabled={!canStop}><Square size={16} /> Durdur</button></div></div><div className="panel"><h3>Sistem Durumu</h3><div className="statusGrid"><span>Trading</span><b className={isTrading ? "good" : ""}>{isTrading ? "Aktif" : "Pasif"}</b><span>Aktif Sembol</span><b>{activeSymbol}</b><span>Açık Pozisyon</span><b>{openPos}</b><span>Strateji</span><b>{strategy}</b><span>Threshold</span><b>Long≥{diag.buy_threshold ?? 5} · Short≤{diag.sell_threshold ?? -5}</b></div></div></div>
          <ScoreBreakdown signal={sig} diagnostics={diag} snapshot={snapshot} />
        </section>}

        {route === "paper" && <section className="view">
          <div className="stats"><StatCard label="Trading" value={isTrading ? "Aktif" : "Pasif"} tone={isTrading ? "good" : ""} /><StatCard label="Aktif Sembol" value={activeSymbol} /><StatCard label="Equity" value={money(equity)} tone={tone(equity - 1000)} /><StatCard label="Strateji" value={strategy} /></div>
          <div className="panel"><h3>Paper Trading Kontrol</h3><div className="formGrid"><label>Coin/Token<input value={symbol} onChange={e => setSymbol(e.target.value.toUpperCase().trim())} placeholder="BCHUSDT" /></label><label>Sanal Bakiye<input value={balance} onChange={e => setBalance(e.target.value)} /></label><label>Strateji{StrategySelect}</label></div><div className="actionRow" style={{ marginTop: 14 }}><button onClick={() => startBot()} disabled={!canStart}><Play size={16} /> {rawTrading ? (feedOk ? "Çalışıyor" : "WS Bekleniyor") : (feedOk ? "Paper Trading Başlat" : "WS Bekleniyor")}</button><button className="danger" onClick={() => stopBot(false)} disabled={!canStop}><Square size={16} /> Durdur</button><button className="dangerGhost" onClick={() => stopBot(true)} disabled={!canStop}>Durdur + Pozisyon Kapat</button><button className="ghost" onClick={loadSnapshot}>Durumu Yenile</button></div></div>
          <PositionTable position={position} tradeStats={snapshot?.trade_stats || {}} summary={sum} onCloseSide={manualClose} />
        </section>}

        {route === "active" && <section className="view">
          <div className="stats"><StatCard label="Anlık Fiyat" value={fmt(snapshot?.price, 6)} sub={priceFeed} icon={<Activity />} /><StatCard label="Equity" value={money(equity)} tone={tone(equity - 1000)} /><StatCard label="Sinyal / Skor" value={`${signalSide} / ${signalScore}`} sub={signalSub} tone={signalSide === "long" ? "good" : signalSide === "short" ? "bad" : ""} /><StatCard label="Son Aksiyon" value={snapshot?.last_action || sig.action || "hold"} sub={blockerReason} /><StatCard label="ML Router" value={`${snapshot?.ml_router?.verdict || snapshot?.ml_shadow?.prediction?.verdict || "—"} ${fmt(snapshot?.ml_router?.confidence ?? snapshot?.ml_shadow?.prediction?.p_success, 2)}`} sub={`R ${fmt(snapshot?.ml_router?.expected_R ?? snapshot?.ml_shadow?.prediction?.expected_R, 2)} · ${snapshot?.ml_router?.selected_strategy || snapshot?.ml_shadow?.mode || "shadow"}`} /></div>
          <div className="stats three"><StatCard label="Strateji" value={strategy} /><StatCard label="Destek" value={fmt(sup.price, 6)} sub={`${fmt(sup.distance_pct, 3)}%`} tone="good" /><StatCard label="Direnç" value={fmt(res.price, 6)} sub={`${fmt(res.distance_pct, 3)}%`} tone="bad" /></div>
          <div className="panel controlPanel"><div className="actionRow"><button onClick={() => startBot()} disabled={!canStart}><Play size={16} /> {rawTrading ? (feedOk ? "Çalışıyor" : "WS Bekleniyor") : (feedOk ? "Başlat" : "WS Bekleniyor")}</button><button className="ghost" onClick={() => manualOpen(symbol, "long")} disabled={loading}><TrendingUp size={16} /> Manuel LONG</button><button className="ghost" onClick={() => manualOpen(symbol, "short")} disabled={loading}><TrendingDown size={16} /> Manuel SHORT</button><button className="dangerGhost" onClick={() => manualClose("all")} disabled={loading || (!isTrading && openPos <= 0)}>Pozisyon Kapat</button><button className="danger" onClick={() => stopBot(false)} disabled={!canStop}><Square size={16} /> Durdur</button><button onClick={loadSnapshot}>⟳ Yenile</button></div></div>
          <PositionTable position={position} tradeStats={snapshot?.trade_stats || {}} summary={sum} onCloseSide={manualClose} /><ScoreBreakdown signal={sig} diagnostics={diag} snapshot={snapshot} /><div className="panel chartPanel"><div className="panelHead"><div><h3>Canlı Grafik — {symbol}</h3><p>Tek-uçuşlu polling · Mum + Entry/TP/SL</p></div></div><MiniChart symbol={symbol} snapshot={snapshot} /></div>
        </section>}

        {route === "radar" && <section className="view"><div className="panel compactHead"><div><h3>Alarm Radarı</h3><p>Geniş Binance Futures radar taraması · v808 async cache + arka plan yenileme. {radarInfo?.refreshing ? "Yenileme arka planda sürüyor…" : radarInfo?.cache_age_sec != null ? `Cache yaşı: ${radarInfo.cache_age_sec} sn` : ""} {radarInfo?.count != null ? `· Aday: ${radarInfo.count}` : ""} {radarInfo?.source ? `· ${radarInfo.source}` : ""}</p></div><button onClick={() => loadRadar(true)} disabled={radarLoading}>{radarLoading ? "Yenileniyor…" : "Radar Yenile"}</button></div><div className="radarGrid">{radarLoading && <div className="panel"><Activity size={18} /> Radar hazırlanıyor…</div>}{radar.map(x => <div className="radarCard" key={x.symbol}><div className="radarHead"><h3>{x.symbol}</h3><span className={`badge ${x.direction === "long" ? "longBg" : x.direction === "short" ? "shortBg" : ""}`}>{x.direction || "watch"}</span></div><div className="meter"><span style={{ width: Math.min(100, Math.abs(Number(x.score)||0)) + "%" }} /></div><div className="radarStats"><span>Skor <b>{fmt(x.score, 1)}</b></span><span>Fiyat <b>{fmt(x.price, 4)}</b></span><span>24h <b className={tone(x.change24h_pct)}>{fmt(x.change24h_pct ?? x.ret3m_pct, 2)}%</b></span><span>Vol <b>{fmt(x.volume_ratio, 2)}x</b></span><span>Ind <b>{x.indicator_count ?? 0}</b></span></div><div className="actionRow"><button onClick={() => startBot(x.symbol)}>Başlat</button><button className="ghost" onClick={() => manualOpen(x.symbol, "long")}>LONG</button><button className="ghost" onClick={() => manualOpen(x.symbol, "short")}>SHORT</button></div></div>)}{!radar.length && <div className="panel"><AlertTriangle size={18} /> Radar adayı yok.</div>}</div></section>}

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
                      <td colSpan={7} style={{ textStyle: 'center', padding: '24px 8px', color: 'var(--muted)' }}>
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

        {route === "settings" && <SettingsView settings={settings} setSettings={setSettings} saveSettingsPatch={saveSettingsPatch} saveStrategySettings={saveStrategySettings} loadingSettings={loadingSettings} savingPanel={savingPanel} msg={msg} />}

        {route === "debug" && <section className="view"><div className="panel"><h3>Debug Merkezi</h3><p className="muted">Kontrol ve ayar endpointleri.</p><div className="actionRow"><a className="button ghost" href="/api/v833/health" target="_blank">Official Health</a><a className="button ghost" href={`/api/v833/score_analysis?symbol=${symbol}`} target="_blank">Score Analysis</a><a className="button ghost" href={`/api/v833/ws/status?symbol=${symbol}`} target="_blank">WS Status</a><a className="button ghost" href="/api/v833/state" target="_blank">v800 State</a><a className="button ghost" href="/api/v833/settings" target="_blank">Settings</a><a className="button ghost" href="/api/v800/positions" target="_blank">Positions</a><a className="button ghost" href="/api/v800/debug/state" target="_blank">Debug State</a><a className="button ghost" href={`/api/profit_debug?symbol=${symbol}`} target="_blank">Profit Debug</a><a className="button ghost" href="/api/v833/ml/shadow_report" target="_blank">ML Shadow</a><a className="button ghost" href={`/api/v833/ml/predict?symbol=${symbol}`} target="_blank">ML Predict</a></div></div><div className="panel"><h3>Anlık Snapshot</h3><pre className="mono">{JSON.stringify({ symbol, activeSymbol, strategy, price: snapshot?.price, trading_enabled: isTrading, raw_trading_enabled: rawTrading, bot_paused: snapshot?.bot_paused, signal: sig, diagnostics: diag, position, summary: sum, version: appVersion || snapshot?.version }, null, 2)}</pre></div></section>}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
