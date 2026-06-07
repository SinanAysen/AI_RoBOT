// server.ts - v8.7.2-final-runtime-cleanup (Çoklu Coin Uyumluluğu Tam)
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import http from 'http';
import fs from 'fs';
import * as tf from '@tensorflow/tfjs';
import crypto from 'crypto';
import WebSocket from 'ws';
import os from 'os';

// Global uncaught exceptions and unhandled rejections handler to prevent process crashes.
process.on('unhandledRejection', (reason: any, promise: Promise<any>) => {
    console.error('⚠️ [CRITICAL] Unhandled Rejection at:', promise, 'reason:', reason);
    if (typeof state !== 'undefined' && state) {
        state.last_error = `Unhandled Rejection: ${reason?.message || reason}`;
    }
});

process.on('uncaughtException', (err: Error, origin: string) => {
    console.error(`⚠️ [CRITICAL] Uncaught Exception:`, err.message || err, `Origin:`, origin);
    if (typeof state !== 'undefined' && state) {
        state.last_error = `Uncaught Exception: ${err?.message || err}`;
    }
});

const app = express();
const PORT = 3000;

// ═══════════════════════════════════════════════════════════════════════════
// FIX 1: PositionGate — Race Condition Önleyici
// ───────────────────────────────────────────────────────────────────────────
// Sorun: canOpenNewPosition aynı anda iki sembol için true dönebiliyordu.
// İkisi paralel açılınca equity limiti aşılıyordu.
// Çözüm: Tüm açılış işlemi mutex (Set) üzerinden serialize edilir.
// ═══════════════════════════════════════════════════════════════════════════
class PositionGate {
    private _opening = new Set<string>();

    isOpening(symbol: string): boolean {
        return this._opening.has(symbol.toUpperCase());
    }

    async tryOpen(symbol: string, fn: () => Promise<void>): Promise<boolean> {
        const sym = symbol.toUpperCase();
        if (this._opening.has(sym)) {
            console.log(`[POSITION_GATE] ${sym} zaten açılıyor — duplicate engellendi`);
            return false;
        }
        this._opening.add(sym);
        try {
            await fn();
            return true;
        } finally {
            this._opening.delete(sym);
        }
    }
}
const positionGate = new PositionGate();

// ═══════════════════════════════════════════════════════════════════════════
// FIX 2: ScoreCache — calculateScore Sonuçlarını 5s Cache'ler
// ───────────────────────────────────────────────────────────────────────────
// Sorun: Her cockpit çağrısında 5+ HTTP + 2 TF inference seri çalışıyordu.
// Çözüm: 5 saniyelik TTL ile cache. open/close sonrasında invalidate edilir.
// ═══════════════════════════════════════════════════════════════════════════
interface ScoreResult {
    score: number;
    blockers: string[];
    mtf: any;
    mlProb: number;
    raw_blockers?: string[];
    tradeRegime?: TradeRegime;
    gateSizeMult?: number;
    gateSoftBlockers?: string[];
    gateSkippedBlockers?: string[];
    v4Policy?: any;
    killSwitchDetails?: KillSwitchDetails;
    scoreContributions?: any[];
    shortBlockerTrace?: any;
}

class ScoreCache {
    private _cache = new Map<string, { result: ScoreResult; ts: number }>();
    private readonly TTL_MS = 5000;

    get(symbol: string): ScoreResult | null {
        const entry = this._cache.get(symbol.toUpperCase());
        if (!entry) return null;
        if (Date.now() - entry.ts > this.TTL_MS) {
            this._cache.delete(symbol.toUpperCase());
            return null;
        }
        return entry.result;
    }

    set(symbol: string, result: ScoreResult): void {
        this._cache.set(symbol.toUpperCase(), { result, ts: Date.now() });
    }

    invalidate(symbol: string): void {
        this._cache.delete(symbol.toUpperCase());
    }
}
const scoreCache = new ScoreCache();

const marketCache = new Map<string, { ts: number; data: any }>();

function cacheGet(key: string, ttlMs: number) {
    const x = marketCache.get(key);
    if (!x) return null;
    if (Date.now() - x.ts > ttlMs) {
        marketCache.delete(key);
        return null;
    }
    return x.data;
}

function cacheSet(key: string, data: any) {
    marketCache.set(key, { ts: Date.now(), data });
}

function safePctChange(a: number, b: number) {
    if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return 0;
    return ((a - b) / Math.abs(b)) * 100;
}

function inferDirectionFromSpike(oiPct: number, pricePct: number): 'long' | 'short' | 'none' {
    if (oiPct >= 5 && pricePct > 0) return 'long';
    if (oiPct >= 5 && pricePct < 0) return 'short';
    return 'none';
}

function calcVWAP(candles: any[]): VWAPState | null {
    if (!Array.isArray(candles) || candles.length < 3) return null;
    let pv = 0, vv = 0;
    for (const c of candles) {
        const h = Number(c.high ?? c[2]);
        const l = Number(c.low ?? c[3]);
        const cl = Number(c.close ?? c[4]);
        const v = Number(c.volume ?? c[5]);
        if (![h, l, cl, v].every(Number.isFinite) || v <= 0) continue;
        const tp = (h + l + cl) / 3;
        pv += tp * v;
        vv += v;
    }
    if (vv <= 0) return null;
    const vwap = pv / vv;
    const last = candles[candles.length - 1];
    const close = Number(last.close ?? last[4]);
    const distancePct = safePctChange(close, vwap);
    return {
        vwap,
        upperDev: vwap * 1.0025,
        lowerDev: vwap * 0.9975,
        distancePct,
        aboveVwap: close > vwap,
        belowVwap: close < vwap
    };
}

function priceSpikePct(candles: any[]): number {
    if (!Array.isArray(candles) || candles.length < 2) return 0;
    const lastItem = candles[candles.length - 1];
    const prevItem = candles[candles.length - 2];
    const a = Number(prevItem.close ?? prevItem[4]);
    const b = Number(lastItem.close ?? lastItem[4]);
    return safePctChange(b, a);
}

async function fetchFundingRate(symbol: string): Promise<number> {
    const key = `funding:${symbol.toUpperCase()}`;
    const cached = cacheGet(key, 120000); // Cache for 2 minutes to respect rate limits
    if (cached !== null) return cached;
    try {
        const data = await fetchBinancePublic(`/fapi/v1/premiumIndex?symbol=${symbol.toUpperCase()}`);
        if (data && data.lastFundingRate !== undefined) {
            const fundingRate = parseFloat(data.lastFundingRate) || 0;
            cacheSet(key, fundingRate);
            return fundingRate;
        }
    } catch (e) {
        console.error(`[FUNDING RATE FETCH ERROR] Failed to fetch funding rate for ${symbol}:`, e);
    }
    return 0;
}

const oiTimestamps = new Map<string, number>();

async function fetchBinanceOpenInterestHist(symbol: string, period = '5m', limit = 30) {
    const key = `oi:${symbol}:${period}:${limit}`;
    const cached = cacheGet(key, 120000); // 2 minutes cache since 5m open interest interval is slowly updated
    if (cached) return cached;
    const data = await fetchBinancePublic(`/futures/data/openInterestHist?symbol=${symbol}&period=${period}&limit=${limit}`);
    cacheSet(key, data);
    oiTimestamps.set(symbol.toUpperCase(), Date.now());
    return data;
}

async function getOIStats(symbol: string, candles: any[], period = '5m'): Promise<OIStats | null> {
    try {
        const uSymbol = symbol.toUpperCase();
        const hist = await fetchBinanceOpenInterestHist(uSymbol, period, 30);
        if (!Array.isArray(hist) || hist.length < 2) return null;
        const current = Number(hist[hist.length - 1].sumOpenInterestValue ?? hist[hist.length - 1].sumOpenInterest ?? 0);
        const prev = Number(hist[hist.length - 2].sumOpenInterestValue ?? hist[hist.length - 2].sumOpenInterest ?? 0);
        const oiPct = safePctChange(current, prev);
        const pPct = priceSpikePct(candles);
        const direction = inferDirectionFromSpike(oiPct, pPct);
        const confirmedMomentum = oiPct >= 5 && Math.abs(pPct) >= 0.35 && ((oiPct > 0 && pPct > 0) || (oiPct > 0 && pPct < 0));
        
        const lastFetch = oiTimestamps.get(uSymbol) || 0;
        const isStale = lastFetch === 0 || (Date.now() - lastFetch > 15000);

        return { 
            symbol: uSymbol, 
            period, 
            current, 
            prev, 
            pctChange: oiPct, 
            pricePctChange: pPct, 
            confirmedMomentum, 
            direction, 
            score: Math.max(0, Math.min(3, (oiPct / 5) + (Math.abs(pPct) / 1.5))), 
            ts: Date.now(),
            isStale
        };
    } catch {
        return null;
    }
}

async function fetchCoinglassLiquidationHeatmap(symbol: string): Promise<LiquidationSignal> {
    const cached = cacheGet(`liq:${symbol}`, 30000);
    if (cached) return cached;
    const apiKey = process.env.COINGLASS_API_KEY || (settings as any)?.integrations?.coinglass?.api_key;
    if (!apiKey) return { bias: 0, source: 'none' };
    try {
        const url = `https://open-api.coinglass.com/public/v2/liquidation/heatmap?symbol=${encodeURIComponent(symbol)}`;
        const res = await fetch(url, { headers: { 'CG-API-KEY': apiKey } as any, signal: AbortSignal.timeout(8000) });
        const json: any = await res.json();
        const levels = Array.isArray(json?.data?.levels) ? json.data.levels : Array.isArray(json?.data) ? json.data : [];
        const mapped = levels.map((x: any) => ({
            price: Number(x.price ?? x.level ?? x[0]),
            notional: Number(x.notional ?? x.size ?? x.volume ?? x[1] ?? 0),
            side: String(x.side ?? x.type ?? 'mixed'),
            strength: Number(x.strength ?? x.weight ?? x.score ?? 1)
        })).filter((x: any) => Number.isFinite(x.price) && x.price > 0);
        if (!mapped.length) return { bias: 0, source: 'none' };
        const lastPrice = Number(state.prices?.get(symbol) || state.price || 0);
        const below = mapped.filter((x: any) => x.price <= lastPrice).sort((a: any, b: any) => Math.abs(lastPrice - a.price) - Math.abs(lastPrice - b.price));
        const above = mapped.filter((x: any) => x.price >= lastPrice).sort((a: any, b: any) => Math.abs(lastPrice - a.price) - Math.abs(lastPrice - b.price));
        const nearestLongLiq = below[0];
        const nearestShortLiq = above[0];
        const bias = (nearestLongLiq?.strength || 0) - (nearestShortLiq?.strength || 0);
        const out = {
            nearestLongLiq,
            nearestShortLiq,
            targetPrice: bias >= 0 ? nearestShortLiq?.price : nearestLongLiq?.price,
            stopPrice: bias >= 0 ? nearestLongLiq?.price : nearestShortLiq?.price,
            bias,
            source: 'coinglass' as const
        };
        cacheSet(`liq:${symbol}`, out);
        return out;
    } catch {
        return { bias: 0, source: 'none' };
    }
}

async function fetchBtcDominanceState(): Promise<BtcDominanceState | null> {
    const cached = cacheGet('btcd', 10 * 60 * 1000);
    if (cached) return cached;
    const apiKey = process.env.COINRANKING_API_KEY || (settings as any)?.integrations?.coinranking?.api_key;
    if (!apiKey) return null;
    try {
        const url = 'https://api.coinranking.com/v2/stats/bitcoin-dominance-history?timePeriod=7d';
        const res = await fetch(url, { headers: { 'x-access-token': apiKey }, signal: AbortSignal.timeout(8000) });
        const json: any = await res.json();
        const data = Array.isArray(json?.data?.data) ? json.data.data : Array.isArray(json?.data) ? json.data : [];
        if (data.length < 2) return null;
        const current = Number(data[data.length - 1].percentage);
        const prev = Number(data[data.length - 2].percentage);
        const pctChange = safePctChange(current, prev);
        const slope = current - Number(data[Math.max(0, data.length - 8)].percentage ?? prev);
        const out = { current, prev, pctChange, slope, altSeason: slope < 0 && current < prev, ts: Date.now() };
        cacheSet('btcd', out);
        return out;
    } catch {
        return null;
    }
}

function classifyMarketRegime(oi: OIStats | null, vwap: VWAPState | null, btcDom: BtcDominanceState | null, parts: any) {
    const blockers: string[] = [];
    let score = 0;
    if (oi?.confirmedMomentum && !oi.isStale) score += 1.2;
    if (oi?.direction === 'long') score += 0.4;
    if (oi?.direction === 'short') score += 0.4;
    if (vwap?.aboveVwap) score += 0.6;
    if (vwap?.belowVwap) score -= 0.6;
    if (btcDom?.altSeason) score += 0.5;
    if (oi && oi.pctChange < 0) blockers.push('oi_down');
    if (vwap && Math.abs(vwap.distancePct) > 2.5) blockers.push('far_from_vwap');
    if (oi?.confirmedMomentum && !oi.isStale && oi.direction === 'long' && (vwap?.aboveVwap || false)) return { regime: 'bull_momentum' as const, score, blockers };
    if (oi?.confirmedMomentum && !oi.isStale && oi.direction === 'short' && (vwap?.belowVwap || false)) return { regime: 'bear_momentum' as const, score, blockers };
    if (btcDom?.altSeason && (parts?.ema_gap > 0 || parts?.adx > 18)) return { regime: 'alt_season' as const, score, blockers };
    if ((parts?.bb_width ?? 0) < 0.01 && (parts?.adx ?? 0) < 18) return { regime: 'mean_reversion' as const, score, blockers };
    if ((parts?.adx ?? 0) < 14 && Math.abs(vwap?.distancePct ?? 0) < 0.4) return { regime: 'chop' as const, score, blockers };
    return { regime: 'neutral' as const, score, blockers };
}

function buildUnifiedTargetStop(side: Side, entry: number, liq: LiquidationSignal | null, vwap: VWAPState | null) {
    const pctPad = 0.12 / 100;
    if (side === 'long') {
        const target = liq?.targetPrice && liq.targetPrice > entry ? liq.targetPrice : entry * 1.012;
        const stop = liq?.stopPrice && liq.stopPrice < entry ? liq.stopPrice : (vwap?.lowerDev || entry * 0.995);
        return { target: target * (1 - pctPad), stop: stop * (1 + pctPad) };
    }
    const target = liq?.targetPrice && liq.targetPrice < entry ? liq.targetPrice : entry * 0.988;
    const stop = liq?.stopPrice && liq.stopPrice > entry ? liq.stopPrice : (vwap?.upperDev || entry * 1.005);
    return { target: target * (1 + pctPad), stop: stop * (1 - pctPad) };
}

async function getUnifiedMarketContext(symbol: string, candles: any[], parts: any): Promise<UnifiedMarketContext> {
    const [oi, vwap, liq, btcDom, fundingRate] = await Promise.all([
        getOIStats(symbol, candles, '5m'),
        Promise.resolve(calcVWAP(candles)),
        fetchCoinglassLiquidationHeatmap(symbol),
        fetchBtcDominanceState(),
        fetchFundingRate(symbol)
    ]);
    const cls = classifyMarketRegime(oi, vwap, btcDom, parts);
    const momentumConfirmed = !!oi?.confirmedMomentum && !oi.isStale && cls.regime !== 'chop';
    return {
        oi: oi || undefined,
        vwap: vwap || undefined,
        liq,
        btcDom: btcDom || undefined,
        regime: cls.regime,
        momentumConfirmed,
        score: cls.score,
        blockers: cls.blockers,
        fundingRate: fundingRate || 0,
        ...(oi && vwap ? buildUnifiedTargetStop(oi.direction === 'short' ? 'short' : 'long', Number(state.prices?.get(symbol) || state.price || 0), liq, vwap) : {})
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// FIX 3: SecureConfig — API Key AES-256-CBC Şifreleme
// ───────────────────────────────────────────────────────────────────────────
// Sorun: settings_saved.json'a API key plaintext yazılıyordu.
// Çözüm: STORAGE_ENCRYPTION_KEY env var mevcutsa şifreli saklar.
//   Yoksa uyarı verir, plaintext çalışmaya devam eder (geriye dönük uyumlu).
// ═══════════════════════════════════════════════════════════════════════════
class SecureConfig {
    private _key: Buffer;
    private _enabled: boolean;

    constructor() {
        const envKey = process.env.STORAGE_ENCRYPTION_KEY;
        if (envKey && envKey.length >= 32) {
            this._key = Buffer.from(envKey.slice(0, 32), 'utf-8');
            this._enabled = true;
        } else {
            this._key = Buffer.alloc(32);
            this._enabled = false;
            if (!envKey) {
                console.warn(
                    '[SECURITY] STORAGE_ENCRYPTION_KEY env var ayarlanmamış. '
                    + 'API key\'ler plaintext kaydediliyor. '
                    + 'Prod ortamında 32+ karakter key ayarlayın.'
                );
            }
        }
    }

    encrypt(text: string): string {
        if (!this._enabled || !text) return text;
        try {
            const iv = crypto.randomBytes(16);
            const cipher = crypto.createCipheriv('aes-256-cbc', this._key, iv);
            const enc = cipher.update(text, 'utf8', 'hex') + cipher.final('hex');
            return `enc:${iv.toString('hex')}:${enc}`;
        } catch {
            return text;
        }
    }

    decrypt(text: string): string {
        if (!this._enabled || !text || !text.startsWith('enc:')) return text;
        try {
            const parts = text.split(':');
            const iv = Buffer.from(parts[1], 'hex');
            const enc = parts[2];
            const decipher = crypto.createDecipheriv('aes-256-cbc', this._key, iv);
            return decipher.update(enc, 'hex', 'utf8') + decipher.final('utf8');
        } catch {
            return text;
        }
    }

    /** Settings kaydedilmeden önce API key'leri şifrele */
    sanitizeForDisk(s: any): any {
        if (!s?.integrations?.binance) return s;
        const clone = JSON.parse(JSON.stringify(s));
        if (clone.integrations.binance.api_key) {
            clone.integrations.binance.api_key =
                this.encrypt(clone.integrations.binance.api_key);
        }
        if (clone.integrations.binance.api_secret) {
            clone.integrations.binance.api_secret =
                this.encrypt(clone.integrations.binance.api_secret);
        }
        return clone;
    }

    /** Diskten yüklenen settings'teki API key'leri çöz */
    hydrateFromDisk(s: any): any {
        if (!s?.integrations?.binance) return s;
        const clone = JSON.parse(JSON.stringify(s));
        if (clone.integrations.binance.api_key) {
            clone.integrations.binance.api_key =
                this.decrypt(clone.integrations.binance.api_key);
        }
        if (clone.integrations.binance.api_secret) {
            clone.integrations.binance.api_secret =
                this.decrypt(clone.integrations.binance.api_secret);
        }
        return clone;
    }
}
const secureConfig = new SecureConfig();

type Side = 'long' | 'short';
type Method = 'GET' | 'POST' | 'DELETE';

type StrategyKind = 'trend' | 'mean_reversion' | 'scalp';

type MarketRegime = 'bull_momentum' | 'bear_momentum' | 'alt_season' | 'chop' | 'mean_reversion' | 'neutral';

// ═══════════════════════════════════════════════════════════════════════════
// REJIM-UYARLAMALI GATE KATMANI (DIRECT TESTNET MODE)
// ───────────────────────────────────────────────────────────────────────────
// Bu katman mevcut eşikleri değiştirmez. Ham blocker listesini piyasa rejimine
// göre hard/soft/skip olarak yorumlar. Testnet direkt modda hard olmayan
// blocker'lar işlem açılışını durdurmaz; soft blocker'lar pozisyon boyutunu
// küçültür. vwap_far, kill_switch_hard ve volume_too_low_for_squeeze her zaman
// hard kalır.
// ═══════════════════════════════════════════════════════════════════════════
type TradeRegime =
    | 'strong_trend'
    | 'weak_trend'
    | 'range'
    | 'squeeze'
    | 'high_vol';

type GateVerdict = 'hard' | 'soft' | 'skip';

const REGIME_GATE_SOFT_FLOOR = 0.25;
const KILL_SWITCH_SOFT_SIZE_MULT = 0.80;
const KILL_SWITCH_MEDIUM_SIZE_MULT = 0.50;

function classifyTradeRegime(parts: any, ctx: any = {}): TradeRegime {
    const adx = n(parts?.adx, 0);
    const atrPct = n(parts?.atr_pct, 0);
    const bbWidth = n(parts?.bb_width ?? parts?.bbwidth, 0.02);
    const emaGap = n(parts?.ema_gap, 0);
    const isSqueeze = !!(parts?.is_squeezing ?? parts?.issqueezing);
    const mtfScore = n(parts?.mtf_score ?? ctx?.score ?? parts?.contextScore, 0);

    const emaDir = emaGap > 0.001 ? 1 : emaGap < -0.001 ? -1 : 0;
    const mtfDir = mtfScore > 0.1 ? 1 : mtfScore < -0.1 ? -1 : 0;
    const dirAligned = emaDir !== 0 && emaDir === mtfDir;

    if (atrPct > 0.35) return 'high_vol';
    if (isSqueeze || bbWidth < 0.005) return 'squeeze';
    if (adx >= 25 && dirAligned) return 'strong_trend';
    if (adx >= 16) return 'weak_trend';
    return 'range';
}

function regimeGateVerdict(blocker: string, regime: TradeRegime): GateVerdict {
    const code = String(blocker || '').trim();
    if (!code) return 'skip';

    // Kullanıcı kısıtı: VWAP uzaklığı asla gevşetilmez.
    if (code === 'vwap_far') return 'hard';

    // Güvenlik kısıtı: squeeze volume blocker her zaman hard kalacaktır.
    if (code === 'volume_too_low_for_squeeze') return 'hard';

    // Side/score yoksa küçük boyutla bile işlem açtırma.
    if (code === 'score_below_threshold' || code === 'score_no_side') return 'hard';

    // Kademeli kill switch: soft/medium boyut küçültür; high/hard işlem açtırmaz.
    if (code === 'kill_switch_soft' || code === 'kill_switch_medium') return 'soft';

    // Sert güvenlik/veri kalitesi kapıları asla soft/skip olmaz.
    if (
        code === 'kill_switch_hard' ||
        code === 'kill_switch_high' ||
        code === 'bad_candle_quality' ||
        code === 'verified_price_missing' ||
        code === 'price_missing' ||
        code === 'ws_not_live' ||
        code === 'slot_disabled' ||
        code === 'position_exists' ||
        code === 'max_open_positions' ||
        code === 'portfolio_risk_limit' ||
        code === 'api_backoff_active' ||
        code === 'exchange_info_missing' ||
        code === 'manual_close_cooldown'
    ) return 'hard';

    // Mevcut sistemde soft olanlar varsayılan olarak soft kalır.
    const defaultVerdict: GateVerdict = SOFT_TRADE_WARNING_CODES.has(code) ? 'soft' : 'hard';

    const table: Record<TradeRegime, Record<string, GateVerdict>> = {
        strong_trend: {
            // Güçlü trendde squeeze kapanış teyidi gecikebilir; hacim blocker sert kalır.
            squeeze_breakout_not_confirmed: 'skip',
            breakout_failed_retest: 'soft',
            squeeze_fake_rejection_wick_long: 'soft',
            squeeze_fake_rejection_wick_short: 'soft',
            negative_volume_delta_on_breakout: 'soft',
            positive_volume_delta_on_breakout: 'soft',
            oi_not_confirmed: 'soft',
            mtf_regime_conflict_long: 'hard',
            mtf_regime_conflict_short: 'hard',
            anti_trend_regime_long: 'hard',
            anti_trend_regime_short: 'hard',
        },
        weak_trend: {
            squeeze_breakout_not_confirmed: 'soft',
            breakout_failed_retest: 'soft',
            squeeze_fake_rejection_wick_long: 'soft',
            squeeze_fake_rejection_wick_short: 'soft',
            negative_volume_delta_on_breakout: 'soft',
            positive_volume_delta_on_breakout: 'soft',
            oi_not_confirmed: 'soft',
            mtf_regime_conflict_long: 'soft',
            mtf_regime_conflict_short: 'soft',
            anti_trend_regime_long: 'soft',
            anti_trend_regime_short: 'soft',
        },
        range: {
            squeeze_breakout_not_confirmed: 'hard',
            breakout_failed_retest: 'hard',
            squeeze_fake_rejection_wick_long: 'hard',
            squeeze_fake_rejection_wick_short: 'hard',
            oi_not_confirmed: 'skip',
            mtf_regime_conflict_long: 'soft',
            mtf_regime_conflict_short: 'soft',
            anti_trend_regime_long: 'soft',
            anti_trend_regime_short: 'soft',
        },
        squeeze: {
            squeeze_breakout_not_confirmed: 'hard',
            breakout_failed_retest: 'hard',
            squeeze_fake_rejection_wick_long: 'hard',
            squeeze_fake_rejection_wick_short: 'hard',
            negative_volume_delta_on_breakout: 'hard',
            positive_volume_delta_on_breakout: 'hard',
        },
        high_vol: {
            squeeze_breakout_not_confirmed: 'soft',
            breakout_failed_retest: 'soft',
            squeeze_fake_rejection_wick_long: 'soft',
            squeeze_fake_rejection_wick_short: 'soft',
            negative_volume_delta_on_breakout: 'soft',
            positive_volume_delta_on_breakout: 'soft',
            mtf_regime_conflict_long: 'soft',
            mtf_regime_conflict_short: 'soft',
            anti_trend_regime_long: 'soft',
            anti_trend_regime_short: 'soft',
            oi_not_confirmed: 'soft',
        },
    };

    return table[regime]?.[code] ?? defaultVerdict;
}

function regimeSoftSizeMultiplier(code: string): number {
    if (code === 'kill_switch_soft') return KILL_SWITCH_SOFT_SIZE_MULT;
    if (code === 'kill_switch_medium') return KILL_SWITCH_MEDIUM_SIZE_MULT;
    return 0.80;
}

function applyRegimeGate(blockers: string[], regime: TradeRegime): {
    hardBlockers: string[];
    softBlockers: string[];
    skippedBlockers: string[];
    sizeMult: number;
} {
    const hardBlockers: string[] = [];
    const softBlockers: string[] = [];
    const skippedBlockers: string[] = [];

    for (const raw of blockers || []) {
        const code = String(raw || '').trim();
        if (!code) continue;
        const verdict = regimeGateVerdict(code, regime);
        if (verdict === 'hard') hardBlockers.push(code);
        else if (verdict === 'soft') softBlockers.push(code);
        else skippedBlockers.push(code);
    }

    const uniqueHard = [...new Set(hardBlockers)];
    const uniqueSoft = [...new Set(softBlockers)];
    const uniqueSkipped = [...new Set(skippedBlockers)];
    const sizeMult = uniqueSoft.length > 0
        ? Math.max(
            REGIME_GATE_SOFT_FLOOR,
            uniqueSoft.reduce((acc, code) => acc * regimeSoftSizeMultiplier(code), 1.0)
        )
        : 1.0;

    return {
        hardBlockers: uniqueHard,
        softBlockers: uniqueSoft,
        skippedBlockers: uniqueSkipped,
        sizeMult
    };
}

function getV4RegimeGateConfig() {
    const cfg = settings?.trading?.v4_regime_gate || {};
    return {
        enabled: cfg.enabled !== false,
        direct: cfg.direct !== false,
        onlineUpdaterEnabled: cfg.online_updater_enabled !== false,
        kellyEnabled: cfg.kelly_enabled !== false,
        riskCeilingMult: Math.min(1.0, Math.max(0.05, n(cfg.risk_ceiling_mult, 1.0))),
        riskFloorMult: Math.min(1.0, Math.max(0.05, n(cfg.risk_floor_mult, 0.25))),
        kellyMinMult: Math.min(1.0, Math.max(0.05, n(cfg.kelly_min_mult, 0.35))),
        kellyMaxMult: Math.min(1.0, Math.max(0.05, n(cfg.kelly_max_mult, 1.0))),
        confidenceRiskMult: Math.min(1.0, Math.max(0.05, n(cfg.confidence_risk_mult, 0.50))),
        volatilityRiskMult: Math.min(1.0, Math.max(0.05, n(cfg.volatility_risk_mult, 0.70))),
        liquidityRiskMult: Math.min(1.0, Math.max(0.05, n(cfg.liquidity_risk_mult, 0.75))),
        drawdownThrottleStartPct: Math.max(0, n(cfg.drawdown_throttle_start_pct, 3.0)),
        drawdownThrottleStep: Math.min(0.95, Math.max(0, n(cfg.drawdown_throttle_step, 0.15))),
        allowVwapRelax: cfg.allow_vwap_relax === true,
        allowVolumeRelax: cfg.allow_volume_relax === true,
        allowRiskIncrease: cfg.allow_risk_increase === true,
        logDecisions: cfg.log_decisions !== false
    };
}

function isV4RegimeGateEnabled(): boolean {
    return getV4RegimeGateConfig().enabled === true;
}

function calcV4KellyMultiplier(parts: any, mlProb: number, score: number): { mult: number; fraction: number; reason: string } {
    const cfg = getV4RegimeGateConfig();
    if (!cfg.enabled || !cfg.kellyEnabled) return { mult: 1.0, fraction: 0, reason: 'disabled' };
    const confidence = Math.max(0, Math.min(1, n(mlProb ?? parts?.tf_confidence ?? parts?.ml_prob, 0.5)));
    const expectedR = Math.max(0, n(parts?.expected_R ?? parts?.expected_RR ?? 0, 0));
    if (expectedR <= 0) return { mult: cfg.kellyMinMult, fraction: 0, reason: 'expected_R_missing_or_zero' };
    const pWin = Math.max(0.01, Math.min(0.99, confidence));
    const kellyFraction = pWin - ((1 - pWin) / expectedR);
    if (kellyFraction <= 0) return { mult: cfg.kellyMinMult, fraction: kellyFraction, reason: 'non_positive_edge' };
    const normalized = Math.max(cfg.kellyMinMult, Math.min(cfg.kellyMaxMult, kellyFraction / 0.25));
    return { mult: normalized, fraction: kellyFraction, reason: 'risk_reducing_kelly' };
}

function calcV4OnlineRiskReducer(parts: any, tradeRegime: TradeRegime): { mult: number; reasons: string[] } {
    const cfg = getV4RegimeGateConfig();
    if (!cfg.enabled || !cfg.onlineUpdaterEnabled) return { mult: 1.0, reasons: [] };
    const reasons: string[] = [];
    let mult = 1.0;

    const dd = getDailyDrawdownPct();
    if (dd >= cfg.drawdownThrottleStartPct) {
        const steps = Math.max(1, Math.ceil(dd - cfg.drawdownThrottleStartPct + 1e-9));
        const ddMult = Math.max(cfg.riskFloorMult, 1 - (steps * cfg.drawdownThrottleStep));
        mult = Math.min(mult, ddMult);
        reasons.push(`drawdown_throttle:${dd.toFixed(2)}pct`);
    }

    const modelAcc = getModelEvalScore();
    if (modelAcc !== null && modelAcc < CONFIG.MODEL_DECAY_MIN_ACCURACY) {
        mult = Math.min(mult, cfg.confidenceRiskMult);
        reasons.push(`model_accuracy_low:${modelAcc.toFixed(3)}`);
    }

    const confidence = n(parts?.tf_confidence ?? parts?.ml_prob, 0.5);
    if (confidence < 0.50) {
        mult = Math.min(mult, cfg.confidenceRiskMult);
        reasons.push(`confidence_low:${confidence.toFixed(3)}`);
    }

    const volumeRatio = n(parts?.volume_ratio, 1);
    if (volumeRatio < 1.0) {
        mult = Math.min(mult, Math.max(cfg.riskFloorMult, cfg.liquidityRiskMult * Math.max(0.25, volumeRatio)));
        reasons.push(`liquidity_throttle:${volumeRatio.toFixed(3)}`);
    }

    if (tradeRegime === 'high_vol') {
        mult = Math.min(mult, cfg.volatilityRiskMult);
        reasons.push('high_volatility_throttle');
    }

    if (state.consecutive_losses >= 1) {
        const lossMult = state.consecutive_losses >= 2 ? KILL_SWITCH_MEDIUM_SIZE_MULT : KILL_SWITCH_SOFT_SIZE_MULT;
        mult = Math.min(mult, lossMult);
        reasons.push(`loss_streak:${state.consecutive_losses}`);
    }

    return { mult: Math.max(cfg.riskFloorMult, Math.min(cfg.riskCeilingMult, mult)), reasons };
}

function applyV4PostRouterPolicy(input: {
    symbol?: string;
    parts: any;
    mlProb: number;
    score: number;
    tradeRegime: TradeRegime;
    gateResult: { hardBlockers: string[]; softBlockers: string[]; skippedBlockers: string[]; sizeMult: number };
}) {
    const cfg = getV4RegimeGateConfig();
    const kelly = calcV4KellyMultiplier(input.parts, input.mlProb, input.score);
    const online = calcV4OnlineRiskReducer(input.parts, input.tradeRegime);
    const baseGateMult = Math.max(REGIME_GATE_SOFT_FLOOR, Math.min(1, n(input.gateResult.sizeMult, 1)));
    const sizeMult = cfg.enabled
        ? Math.max(cfg.riskFloorMult, Math.min(cfg.riskCeilingMult, baseGateMult, kelly.mult, online.mult))
        : baseGateMult;

    return {
        enabled: cfg.enabled,
        mode: cfg.direct ? 'direct_testnet' : 'disabled',
        trade_regime: input.tradeRegime,
        size_mult: sizeMult,
        base_gate_size_mult: baseGateMult,
        kelly_mult: kelly.mult,
        kelly_fraction: kelly.fraction,
        kelly_reason: kelly.reason,
        online_risk_mult: online.mult,
        online_reasons: online.reasons,
        risk_ceiling_mult: cfg.riskCeilingMult,
        risk_floor_mult: cfg.riskFloorMult,
        constraints: {
            vwap_relax_enabled: cfg.allowVwapRelax === true,
            volume_relax_enabled: cfg.allowVolumeRelax === true,
            risk_increase_enabled: cfg.allowRiskIncrease === true,
            vwap_far_is_hard: true,
            volume_too_low_for_squeeze_is_hard: true,
            side_none_is_no_trade: true,
            score_below_threshold_is_no_trade: true
        },
        hard_blockers: input.gateResult.hardBlockers,
        soft_blockers: input.gateResult.softBlockers,
        skipped_blockers: input.gateResult.skippedBlockers
    };
}

interface OIStats {
    symbol: string;
    period: string;
    current: number;
    prev: number;
    pctChange: number;
    pricePctChange: number;
    confirmedMomentum: boolean;
    direction: 'long' | 'short' | 'none';
    score: number;
    ts: number;
    isStale?: boolean;
}

interface VWAPState {
    vwap: number;
    upperDev: number;
    lowerDev: number;
    distancePct: number;
    aboveVwap: boolean;
    belowVwap: boolean;
}

interface LiquidationSignal {
    nearestLongLiq?: { price: number; notional: number; side: 'long' | 'short' | 'mixed'; strength: number };
    nearestShortLiq?: { price: number; notional: number; side: 'long' | 'short' | 'mixed'; strength: number };
    targetPrice?: number;
    stopPrice?: number;
    bias: number;
    source: 'coinglass' | 'fallback' | 'none';
}

interface BtcDominanceState {
    current: number;
    prev: number;
    pctChange: number;
    slope: number;
    altSeason: boolean;
    ts: number;
}

interface UnifiedMarketContext {
    oi?: OIStats;
    vwap?: VWAPState;
    liq?: LiquidationSignal;
    btcDom?: BtcDominanceState;
    regime: MarketRegime;
    momentumConfirmed: boolean;
    score: number;
    blockers: string[];
    target?: number;
    stop?: number;
    fundingRate?: number;
}

interface SymbolStrategyState {
    mode: StrategyKind;
    armedAt: number;
    lastEntryAt: number;
    lastExitAt: number;
    reentryUntil: number;
    exitCooldownUntil: number;
    lastSide: Side | '';
    lastSignalScore: number;
    lastReason: string;
}

function n(v: any, fallback = 0): number {
    const x = Number(v);
    return Number.isFinite(x) ? x : fallback;
}

function s(v: any, fallback = ''): string {
    return typeof v === 'string' ? v : fallback;
}

function bool(v: any, fallback = false): boolean {
    if (typeof v === 'boolean') return v;
    if (v === 'true') return true;
    if (v === 'false') return false;
    return fallback;
}

function firstDefined(...values: any[]): any {
    for (const v of values) {
        if (v !== undefined && v !== null) return v;
    }
    return undefined;
}

function roundDiag(v: any, digits = 6): number | null {
    const x = Number(v);
    if (!Number.isFinite(x)) return null;
    const m = Math.pow(10, digits);
    return Math.round(x * m) / m;
}

function safePushDiag(arr: any[], item: any, maxLen = 80) {
    arr.push(item);
    if (arr.length > maxLen) arr.splice(0, arr.length - maxLen);
}

type ScoreDirection = Side | 'none';

function sideToSign(side: ScoreDirection): number {
    return side === 'long' ? 1 : side === 'short' ? -1 : 0;
}

function inferScoreDirection(parts: any): ScoreDirection {
    let vote = 0;
    const emaGap = n(parts?.ema_gap, 0);
    const macdHist = n(parts?.macd_hist, 0);

    if (emaGap >= 0.001) vote += 1;
    else if (emaGap <= -0.001) vote -= 1;

    if (macdHist > 0) vote += 1;
    else if (macdHist < 0) vote -= 1;

    const vwap = parts?.vwap;
    if (vwap?.aboveVwap) vote += 1;
    else if (vwap?.belowVwap) vote -= 1;

    if (parts?.is_bull_regime === true) vote += 1;
    if (parts?.is_bear_regime === true) vote -= 1;

    const oiDir = String(parts?.oi?.direction || '').toLowerCase();
    if (parts?.oi?.confirmedMomentum && !parts?.oi?.isStale && oiDir === 'long') vote += 1;
    if (parts?.oi?.confirmedMomentum && !parts?.oi?.isStale && oiDir === 'short') vote -= 1;

    if (vote > 0) return 'long';
    if (vote < 0) return 'short';
    return 'none';
}

function buildReversalFlipBlockerDecision(blockers: string[]) {
    const softForFlip = new Set([
        'score_below_threshold',
        'bad_candle_quality',
        // Normal entries still treat the 3-4 score band as hard. A confirmed reversal is a
        // different signal class, so this blocker is softened only for the flip attempt.
        'weak_score_dead_zone',
    ]);
    const raw = [...blockers];
    const softened = raw.filter(b => softForFlip.has(String(b)));
    const cleanBlockers = raw.filter(b => !softForFlip.has(String(b)));
    return {
        raw_blockers: raw,
        clean_blockers: cleanBlockers,
        softened_blockers: softened,
        weak_score_dead_zone_softened: softened.includes('weak_score_dead_zone'),
    };
}

function safeArr<T>(v: any): T[] {
    return Array.isArray(v) ? v : [];
}

function isBadCandle(c: any): boolean {
    if (!c) return true;
    const o = n(c.open), h = n(c.high), l = n(c.low), cl = n(c.close), v = n(c.volume);
    if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(cl)) return true;
    if (v <= 0) return true;
    if (o === h && h === l && l === cl) return true;
    return false;
}

function hasValidRecentCandles(candles: any[]): boolean {
    const xs = safeArr(candles).slice(-10);
    if (xs.length < 3) return false;
    const valid = xs.filter(c => !isBadCandle(c));
    return valid.length >= 3;
}

function candleHasMovement(c: any): boolean {
    if (!c) return false;
    return n(c.high) > n(c.low) && n(c.volume) > 0;
}

function isValidFuturesSymbol(symbol: string): boolean {
    const uSymbol = symbol.toUpperCase();
    if (symbolInfoCache.size === 0) {
        return ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'ZECUSDT', 'HYPEUSDT'].includes(uSymbol) || uSymbol.endsWith('USDT');
    }
    return symbolInfoCache.has(uSymbol);
}

function getActiveStrategy() {
    const key = settings?.trading?.active_strategy || settings?.trading?.activeStrategy || 'alpha_stalker';
    return settings?.strategies?.[key] || {};
}

function setActiveStrategy(strategyName: string) {
    const key = String(strategyName || '').trim();
    if (!key || !settings.strategies?.[key]) return false;
    settings.trading.active_strategy = key;
    settings.trading.activeStrategy = key;
    state.lastStrategySwitchAt = Date.now();
    state.strategyLockUntil = state.lastStrategySwitchAt + (CONFIG.STRATEGY_SWITCH_COOLDOWN_MS || 600000);
    saveSettingsToFile();
    return true;
}

function normalizeSymbolList(symbols: any[]): string[] {
    const out: string[] = [];
    for (const s of Array.isArray(symbols) ? symbols : []) {
        const sym = String(s || '').trim().toUpperCase();
        if (!sym || out.includes(sym) || !isValidFuturesSymbol(sym)) continue;
        out.push(sym);
    }
    return out;
}

function getMultiConsensusPass(parts: any, params: any): boolean {
    if (!params?.use_funding_filter && !params?.use_open_interest_filter) return true;
    const fundingRate = parts?.funding_rate ?? parts?.fundingRate ?? parts?.ctx?.fundingRate ?? 0;
    const fundingOk = !params.use_funding_filter || Math.abs(Number(fundingRate)) <= Number(params.funding_abs_block ?? 0.0004);
    const oiPctChange = parts?.open_interest_change_pct ?? parts?.oi?.pctChange ?? parts?.oi_change_pct ?? 0;
    const oiOk = !params.use_open_interest_filter || Number(oiPctChange) >= 0;
    const spread = parts?.spread_pct ?? parts?.ob_spread_pct ?? parts?.ob?.spread_pct ?? 0;
    const spreadOk = Number(spread) <= Number(params.max_spread_pct ?? 0.12);
    const chaseOk = Number(parts?.atr_pct ?? 0) <= Number(params.max_chase_atr ?? 1.5);
    return fundingOk && oiOk && spreadOk && chaseOk;
}

function getRiskEnvelopeDetails(strategyName: string, parts: any): any {
    const params = settings.strategies?.[strategyName];
    const activeStrategy = settings?.trading?.active_strategy;
    const now = Date.now();
    const strategyLocked = !!(state.strategyLockUntil && now < state.strategyLockUntil);
    const strategyLockOk = !strategyLocked || activeStrategy === strategyName;
    const strategyEnabledOk = !!params && (!!params.enabled || strategyName === activeStrategy);

    const values = {
        strategy_name: strategyName,
        active_strategy: activeStrategy,
        strategy_enabled: !!params?.enabled,
        strategy_locked: strategyLocked,
        strategy_lock_until: state.strategyLockUntil || 0,
        adx: parts?.adx ?? null,
        atr_pct: parts?.atr_pct ?? null,
        volume_ratio: parts?.volume_ratio ?? parts?.volumeratio ?? null,
        funding_rate: parts?.funding_rate ?? parts?.fundingRate ?? parts?.ctx?.fundingRate ?? null,
        oi_pct_change: parts?.open_interest_change_pct ?? parts?.oi?.pctChange ?? parts?.oi_change_pct ?? null,
        spread_pct: parts?.spread_pct ?? parts?.ob_spread_pct ?? parts?.ob?.spread_pct ?? null,
        max_chase_atr_value: parts?.atr_pct ?? null,
        trade_regime: parts?.trade_regime ?? null,
        gate_size_mult: parts?.gate_size_mult ?? null,
        risk_multiplier: parts?.risk_multiplier ?? null,
        v4_policy: parts?.v4_policy ?? null,
    };

    const limits = {
        min_adx: params ? Number(params.min_adx || 0) : null,
        min_atr_pct: params ? Number(params.min_atr_pct || 0) : null,
        min_volume_ratio: params ? Number(params.min_volume_ratio || 0) : null,
        funding_abs_block: params ? Number(params.funding_abs_block ?? 0.0004) : null,
        max_spread_pct: params ? Number(params.max_spread_pct ?? 0.12) : null,
        max_chase_atr: params ? Number(params.max_chase_atr ?? 1.5) : null,
    };

    const checks: any = {
        params_exists: !!params,
        strategy_enabled_ok: strategyEnabledOk,
        strategy_lock_ok: strategyLockOk,
        multi_consensus_ok: true,
        adx_ok: true,
        atr_pct_ok: true,
        volume_ratio_ok: true,
    };

    if (params && strategyName === 'multi_consensus_v823') {
        checks.multi_consensus_ok = getMultiConsensusPass(parts, params);
    }
    if (params && parts?.adx != null) {
        checks.adx_ok = Number(parts.adx) >= Number(params.min_adx || 0);
    }
    if (params && parts?.atr_pct != null) {
        checks.atr_pct_ok = Number(parts.atr_pct) >= Number(params.min_atr_pct || 0);
    }
    if (params && parts?.volume_ratio != null) {
        checks.volume_ratio_ok = Number(parts.volume_ratio) >= Number(params.min_volume_ratio || 0);
    }

    const failed = Object.entries(checks)
        .filter(([, ok]) => ok === false)
        .map(([key]) => key.replace(/_ok$/, ''));

    return {
        ok: failed.length === 0,
        reason: failed.length === 0 ? 'ok' : failed.join(';'),
        failed_checks: failed,
        checks,
        values,
        limits,
    };
}

function riskEnvelopeOk(strategyName: string, parts: any): boolean {
    return getRiskEnvelopeDetails(strategyName, parts).ok;
}

function calcPositionBudget(equity: number, params: any): number {
    const riskPct = Number(params?.risk_percent || 0.75) / 100;
    const maxPosition = Number(params?.max_position_usdt || CONFIG.MAX_POSITION_USDT);
    const portfolioPct = Number(params?.grid_portfolio_risk_pct || settings.trading?.max_portfolio_risk_pct || 70) / 100;
    const budget = Math.min(equity * riskPct * 3, maxPosition > 0 ? maxPosition : Infinity, equity * portfolioPct);
    return Math.max(0, budget);
}

function activeStrategyNames(): string[] {
    const strategies = settings.strategies || {};
    return Object.keys(strategies).filter(k => strategies[k]?.enabled);
}

function getRouterStrategyNames(): string[] {
    const strategies = settings.strategies || {};
    return Object.keys(strategies).filter(k => strategies[k]?.enabled && k !== 'tensorflow_router_v833');
}

function chooseStrategy(parts: any, mtf: any, mlProb: number, divergenceScore: number): string {
    const names = getRouterStrategyNames();
    const active = settings?.trading?.active_strategy || 'alpha_stalker';
    let best = active;
    let bestScore = -Infinity;
    for (const name of names) {
        const p = settings.strategies[name] || {};
        const score =
            (Number(p.long_threshold || 0) + Number(p.paper_min_abs_score || 0)) +
            (parts?.adx || 0) * 0.02 +
            (mtf?.score || 0) * 0.4 +
            (mlProb || 0) * 0.8 +
            Math.abs(divergenceScore || 0) * 0.2 -
            (Date.now() - Number(state.lastStrategySwitchAt || 0) < CONFIG.STRATEGY_SWITCH_COOLDOWN_MS ? 2 : 0);
        if (score > bestScore) {
            bestScore = score;
            best = name;
        }
    }
    return best;
}

function enableAllRouterStrategies(): void {
    const names = getRouterStrategyNames();
    for (const name of names) {
        if (settings.strategies[name]) settings.strategies[name].enabled = true;
    }
    saveSettingsToFile();
}

function initAutoRouter(): void {
    if (settings?.trading?.auto_strategy || settings?.trading?.active_strategy === 'auto_router_v833') {
        enableAllRouterStrategies();
    }
}

type Regime = 'trend_long' | 'trend_short' | 'breakout' | 'mean_reversion' | 'neutral';
type AttributionBucket = {
    trades: number;
    wins: number;
    losses: number;
    flats: number;
    grossPnl: number;
    netPnl: number;
    costs: number;
    expectancy: number;
};

const ATTRIBUTION_MATRIX_PATH = './attribution_matrix_saved.json';
const SYMBOL_BUCKET_STATE_PATH = './symbol_bucket_state_saved.json';

let attributionMatrix: Record<string, AttributionBucket> = {};
let symbolBucketState: Record<string, { scores: Record<string, number>; lastUpdated: number }> = {};

function safeNum(v: any, fallback = 0): number {
    const x = Number(v);
    return Number.isFinite(x) ? x : fallback;
}

function bucketKey(symbol: string, regime: Regime, strategy: string): string {
    return `${symbol.toUpperCase()}::${regime}::${strategy}`;
}

function regimeFromIndicators(parts: any, ob: any): Regime {
    const adx = safeNum(parts?.adx, 0);
    const emaGap = safeNum(parts?.ema_gap, 0);
    const atrPct = safeNum(parts?.atr_pct, 0);
    const vol = safeNum(parts?.volume_ratio ?? parts?.volumeratio, 1);
    const squeeze = !!(parts?.is_squeezing ?? parts?.issqueezing);
    if (adx >= 20 && emaGap > 0 && vol >= 0.8) return 'trend_long';
    if (adx >= 20 && emaGap < 0 && vol >= 0.8) return 'trend_short';
    if (squeeze && vol >= 1.3) return 'breakout';
    if (adx < 18 && atrPct >= 0.06) return 'mean_reversion';
    return 'neutral';
}

function strategyForRegime(regime: Regime, fallback: string): string {
    if (regime === 'breakout') return 'alpha_stalker';
    if (regime === 'mean_reversion') return 'profit_hunter';
    if (regime === 'trend_long' || regime === 'trend_short') return fallback || 'professional_adaptive';
    return fallback || 'profit_hunter';
}


function isPseudoRouterStrategyName(name: any): boolean {
    const key = String(name || '').trim();
    return !key || key === 'auto_router_v833' || key === 'tensorflow_router_v833' || key === 'auto' || key === 'router';
}

function hasStrategyConfig(name: any): boolean {
    const key = String(name || '').trim();
    return !!key && !!settings?.strategies?.[key];
}

function resolveExecutableStrategyName(meta: any, regime: Regime, activeStrat: string): string {
    const matrix = Array.isArray(meta?.strategy_matrix_top) ? meta.strategy_matrix_top : [];
    const candidates = [
        meta?.selected_strategy,
        meta?.best_strategy,
        meta?.strategy,
        meta?.parts?.selected_strategy,
        meta?.parts?.best_strategy,
        meta?.parts?.strategy,
        meta?.parts?.strategy_name,
        matrix.find((c: any) => c?.side && c.side !== 'none')?.strategy,
        matrix[0]?.strategy,
        strategyForRegime(regime, isPseudoRouterStrategyName(activeStrat) ? '' : activeStrat),
        activeStrat,
        'profit_hunter'
    ];

    for (const raw of candidates) {
        const name = String(raw || '').trim();
        if (!name || isPseudoRouterStrategyName(name)) continue;
        if (hasStrategyConfig(name)) return name;
    }

    const enabled = activeStrategyNames().find(name => !isPseudoRouterStrategyName(name));
    return enabled || 'profit_hunter';
}


type StrategyMatrixCandidate = {
    strategy: string;
    side: 'long' | 'short' | 'none';
    score: number;
    raw_score: number;
    threshold_gap: number;
    expected_R: number;
    net_expected_value: number;
    hard_blockers: string[];
    soft_warnings: string[];
    raw_blockers?: string[];
    gate_soft_blockers?: string[];
    gate_skipped_blockers?: string[];
    trade_regime?: TradeRegime;
    gate_size_mult?: number;
    v4_policy?: any;
    kill_switch_details?: any;
    risk_multiplier: number;
    expectancy: number;
    quality: number;
    params: any;
};

function getStrategyThresholds(params: any) {
    return {
        longTh: safeNum(params?.long_threshold ?? params?.longthreshold, CONFIG.BUY_THRESHOLD),
        shortTh: safeNum(params?.short_threshold ?? params?.shortthreshold, CONFIG.SELL_THRESHOLD)
    };
}

function expectedRFromContext(side: 'long' | 'short' | 'none', price: number, ctx: any, params: any): number {
    if (!price || price <= 0 || side === 'none') {
        return 0;
    }
    const target = Number(ctx?.target || ctx?.targetPrice || 0);
    const stop = Number(ctx?.stop || ctx?.stopPrice || 0);
    if (target > 0 && stop > 0) {
        const reward = side === 'long' ? Math.max(0, target - price) : Math.max(0, price - target);
        const risk = side === 'long' ? Math.max(0, price - stop) : Math.max(0, stop - price);
        if (risk > 0) return reward / risk;
    }
    const tp1 = safeNum(params?.tp1, CONFIG.TP_PERCENT[0]);
    const sl = safeNum(params?.sl, CONFIG.SL_PERCENT);
    return sl > 0 ? tp1 / sl : 0;
}

function evaluateStrategyMatrixCandidate(input: {
    symbol: string;
    price: number;
    parts: any;
    mtf: any;
    mlProb: number;
    score: number;
    blockers: string[];
    ctx: any;
    strategyName: string;
    mlShadowOnly: boolean;
}): StrategyMatrixCandidate | null {
    const params = settings.strategies?.[input.strategyName];
    if (!params || params.enabled === false || input.strategyName === 'tensorflow_router_v833') return null;

    const { longTh, shortTh } = getStrategyThresholds(params);
    const rawScore = safeNum(input.score, 0);
    const side: 'long' | 'short' | 'none' = rawScore >= longTh ? 'long' : rawScore <= shortTh ? 'short' : 'none';
    const thresholdGap = side === 'long'
        ? rawScore - longTh
        : side === 'short'
            ? shortTh - rawScore
            : Math.max(rawScore - longTh, shortTh - rawScore);

    const localBlockers = [...(input.blockers || [])];
    if (side === 'none' && !localBlockers.includes('score_below_threshold')) localBlockers.push('score_below_threshold');
    if (!riskEnvelopeOk(input.strategyName, input.parts) && !localBlockers.includes('risk_envelope_failed')) localBlockers.push('risk_envelope_failed');

    const tradeRegime = classifyTradeRegime(input.parts, input.ctx || input.mtf || {});
    const gateResult = applyRegimeGate(localBlockers, tradeRegime);
    const v4PolicyRaw = applyV4PostRouterPolicy({ symbol: input.symbol, parts: input.parts, mlProb: input.mlProb, score: rawScore, tradeRegime, gateResult });
    const candidateKillSwitchDetails = input.parts?.kill_switch_details || null;
    const v4Policy = { ...v4PolicyRaw, kill_switch_details: candidateKillSwitchDetails };
    const classified = classifyTradeBlockers(gateResult.hardBlockers, { explorationCandidate: false, mlShadowOnly: input.mlShadowOnly });
    const softWarnings = [...new Set([...(classified.soft_warnings || []), ...gateResult.softBlockers])];
    const hardBlockers = classified.hard_blockers;
    const riskMultiplier = Math.min(getTradeRiskMultiplier(softWarnings, false), v4Policy.size_mult);
    const regime = regimeFromIndicators(input.parts, input.parts?.ob || {});
    const expectancy = getBucketExpectation(input.symbol, regime, input.strategyName);
    const costs = executionCostEstimate(input.parts, input.ctx?.fundingRate || input.parts?.funding_rate || 0);
    const expectedR = expectedRFromContext(side, input.price, input.ctx, params);
    const netExpectedValue = (Math.abs(rawScore) * 0.18) + (expectedR * 0.35) + (expectancy * 2.0) - (costs.totalPct * 0.03) - (hardBlockers.length * 2.0);
    const quality = netExpectedValue + Math.max(0, thresholdGap) + (riskMultiplier * 0.5) - (softWarnings.length * 0.05);

    return {
        strategy: input.strategyName,
        side,
        score: rawScore,
        raw_score: rawScore,
        threshold_gap: parseFloat(thresholdGap.toFixed(4)),
        expected_R: parseFloat(expectedR.toFixed(4)),
        net_expected_value: parseFloat(netExpectedValue.toFixed(4)),
        hard_blockers: hardBlockers,
        soft_warnings: softWarnings,
        raw_blockers: [...new Set(localBlockers)],
        gate_soft_blockers: gateResult.softBlockers,
        gate_skipped_blockers: gateResult.skippedBlockers,
        trade_regime: tradeRegime,
        gate_size_mult: v4Policy.size_mult,
        v4_policy: v4Policy,
        kill_switch_details: candidateKillSwitchDetails,
        risk_multiplier: riskMultiplier,
        expectancy,
        quality,
        params
    };
}

function buildStrategyMatrixCandidates(input: {
    symbol: string;
    price: number;
    parts: any;
    mtf: any;
    mlProb: number;
    score: number;
    blockers: string[];
    ctx: any;
    mlShadowOnly: boolean;
}): StrategyMatrixCandidate[] {
    return getRouterStrategyNames()
        .map(strategyName => evaluateStrategyMatrixCandidate({ ...input, strategyName }))
        .filter(Boolean) as StrategyMatrixCandidate[];
}

function chooseBestStrategyCandidate(candidates: StrategyMatrixCandidate[]): StrategyMatrixCandidate | null {
    const viable = candidates
        .filter(c => c.side !== 'none' && c.hard_blockers.length === 0)
        .sort((a, b) => b.quality - a.quality);
    if (viable.length) return viable[0];
    return [...candidates].sort((a, b) => b.quality - a.quality)[0] || null;
}

function executionCostEstimate(parts: any, fundingRate = 0) {
    const spreadPct = Math.max(0, safeNum(parts?.ob_spread_pct ?? parts?.spread_pct ?? parts?.spreadpct, 0));
    const slippagePct = spreadPct * 0.55;
    const commissionPct = (CONFIG.COMMISSION_RATE || 0.0004) * 2 * 100;
    const fundingPct = Math.abs(fundingRate) * 100;
    const totalPct = commissionPct + spreadPct + slippagePct + fundingPct;
    return { commissionPct, spreadPct, slippagePct, fundingPct, totalPct };
}

function loadAttributionState() {
    try {
        if (fs.existsSync(ATTRIBUTION_MATRIX_PATH)) {
            attributionMatrix = JSON.parse(fs.readFileSync(ATTRIBUTION_MATRIX_PATH, 'utf-8'));
        }
    } catch {}
    try {
        if (fs.existsSync(SYMBOL_BUCKET_STATE_PATH)) {
            symbolBucketState = JSON.parse(fs.readFileSync(SYMBOL_BUCKET_STATE_PATH, 'utf-8'));
        }
    } catch {}
}

function saveAttributionState() {
    try {
        fs.writeFileSync(ATTRIBUTION_MATRIX_PATH, JSON.stringify(attributionMatrix, null, 2));
    } catch {}
    try {
        fs.writeFileSync(SYMBOL_BUCKET_STATE_PATH, JSON.stringify(symbolBucketState, null, 2));
    } catch {}
}

function updateAttributionMatrix(symbol: string, regime: Regime, strategy: string, grossPnl: number, netPnl: number, costs: any) {
    const key = bucketKey(symbol, regime, strategy);
    if (!attributionMatrix[key]) {
        attributionMatrix[key] = { trades: 0, wins: 0, losses: 0, flats: 0, grossPnl: 0, netPnl: 0, costs: 0, expectancy: 0 };
    }
    const b = attributionMatrix[key];
    b.trades += 1;
    if (netPnl > 0) b.wins += 1;
    else if (netPnl < 0) b.losses += 1;
    else b.flats += 1;
    b.grossPnl += grossPnl;
    b.netPnl += netPnl;
    b.costs += safeNum(costs?.totalPct, 0);
    b.expectancy = b.trades ? b.netPnl / b.trades : 0;
    saveAttributionState();
}

function updateSymbolBucketScore(symbol: string, regime: Regime, strategy: string, delta: number) {
    const s = symbol.toUpperCase();
    if (!symbolBucketState[s]) {
        symbolBucketState[s] = { scores: {}, lastUpdated: Date.now() };
    }
    const k = `${regime}:${strategy}`;
    symbolBucketState[s].scores[k] = (symbolBucketState[s].scores[k] || 0) + delta;
    symbolBucketState[s].lastUpdated = Date.now();
    saveAttributionState();
}

function getBucketExpectation(symbol: string, regime: Regime, strategy: string): number {
    return attributionMatrix[bucketKey(symbol, regime, strategy)]?.expectancy ?? 0;
}

function adaptiveThresholdFor(regime: Regime, strategy: any) {
    const baseLong = safeNum(strategy?.long_threshold ?? CONFIG.BUY_THRESHOLD, CONFIG.BUY_THRESHOLD);
    const baseAdx = safeNum(strategy?.min_adx, CONFIG.MIN_ADX);
    const baseVol = safeNum(strategy?.min_volume_ratio, 0.7);
    const baseAtr = safeNum(strategy?.min_atr_pct, 0.05);
    const adj = regime === 'trend_long' || regime === 'trend_short' ? 0.15 : regime === 'breakout' ? 0.25 : regime === 'mean_reversion' ? 0.10 : 0;
    return {
        BUY_THRESHOLD: baseLong - adj,
        min_adx: Math.max(8, baseAdx + (regime === 'mean_reversion' ? -2 : 0)),
        min_volume_ratio: Math.max(0.45, baseVol + (regime === 'breakout' ? -0.1 : 0)),
        min_atr_pct: Math.max(0.02, baseAtr)
    };
}

function getSymbolStrategyState(symbol: string): SymbolStrategyState {
    const sym = symbol.toUpperCase();
    if (!state.strategy_state_by_symbol) {
        state.strategy_state_by_symbol = new Map();
    }
    if (!state.strategy_state_by_symbol.has(sym)) {
        state.strategy_state_by_symbol.set(sym, {
            mode: 'trend',
            armedAt: 0,
            lastEntryAt: 0,
            lastExitAt: 0,
            reentryUntil: 0,
            exitCooldownUntil: 0,
            lastSide: '',
            lastSignalScore: 0,
            lastReason: ''
        });
    }
    return state.strategy_state_by_symbol.get(sym)!;
}

function inferStrategyKind(strategyName: string, parts: any, mtf: any, score: number): StrategyKind {
    const s = String(strategyName || '').toLowerCase();
    const useScalpModeSetting = bool(settings?.trading?.scalp_mode, bool(settings?.trading?.scalpmode, false));
    if (s.includes('scalp') || s.includes('hunter') || s.includes('pivot') || s.includes('momentum') || useScalpModeSetting) return 'scalp';
    const adx = n(parts?.adx, 0);
    const atr = n(parts?.atr_pct, 0);
    const vol = n(parts?.volume_ratio, 1);
    const regime = n(mtf?.score, 0);
    if (adx < 16 && atr < 0.12 && vol < 1.25 && Math.abs(score) >= 1.2) return 'scalp';
    if (Math.abs(regime) > 0.3 && adx >= 16) return 'trend';
    return 'mean_reversion';
}

function getScalpParams(strategyParams: any) {
    return {
        longthreshold: n(strategyParams?.long_threshold || strategyParams?.longthreshold || settings?.trading?.scalp_long_threshold || settings?.trading?.scalplongthreshold, CONFIG.SCALP_LONG_THRESHOLD),
        shortthreshold: n(strategyParams?.short_threshold || strategyParams?.shortthreshold || settings?.trading?.scalp_short_threshold || settings?.trading?.scalpshortthreshold, CONFIG.SCALP_SHORT_THRESHOLD),
        minadx: n(strategyParams?.min_adx || strategyParams?.minadx || settings?.trading?.scalp_min_adx || settings?.trading?.scalpminadx, CONFIG.SCALP_MIN_ADX),
        minvolumeratio: n(strategyParams?.min_volume_ratio || strategyParams?.minvolumeratio || settings?.trading?.scalp_min_volume_ratio || settings?.trading?.scalpminvolumeratio, CONFIG.SCALP_MIN_VOLUME_RATIO),
        minatrpct: n(strategyParams?.min_atr_pct || strategyParams?.minatrpct || settings?.trading?.scalp_min_atr_pct || settings?.trading?.scalpminatrpct, CONFIG.SCALP_MIN_ATR_PCT),
        maxholdminutes: n(strategyParams?.max_hold_minutes || strategyParams?.maxholdminutes || settings?.trading?.scalp_max_hold_minutes || settings?.trading?.scalpmaxholdminutes, CONFIG.SCALP_MAX_HOLD_MINUTES),
        reentrycooldownsec: n(strategyParams?.reentry_cooldown_sec || strategyParams?.reentrycooldownsec || settings?.trading?.scalp_reentry_cooldown_sec || settings?.trading?.scalpreentrycooldownsec, CONFIG.SCALP_REENTRY_COOLDOWN_SEC),
        tp1: n(strategyParams?.tp1 || settings?.trading?.scalp_tp1 || settings?.trading?.scalptp1, CONFIG.SCALP_TP1),
        tp2: n(strategyParams?.tp2 || settings?.trading?.scalp_tp2 || settings?.trading?.scalptp2, CONFIG.SCALP_TP2),
        tp3: n(strategyParams?.tp3 || settings?.trading?.scalp_tp3 || settings?.trading?.scalptp3, CONFIG.SCALP_TP3),
        sl: n(strategyParams?.sl || settings?.trading?.scalp_sl || settings?.trading?.scalpsl, CONFIG.SCALP_SL),
        trailing: n(strategyParams?.trailing || settings?.trading?.scalp_trailing || settings?.trading?.scalptrailing, CONFIG.SCALP_TRAILING),
        partialtpratio: n(strategyParams?.partial_tp_ratio || strategyParams?.partialtpratio || settings?.trading?.scalp_partial_tp_ratio || settings?.trading?.scalppartialtpratio, CONFIG.SCALP_PARTIAL_TP_RATIO),
        maxspreadpct: n(strategyParams?.max_spread_pct || strategyParams?.maxspreadpct || settings?.trading?.scalp_max_spread_pct || settings?.trading?.scalpmaxspreadpct, CONFIG.SCALP_MAX_SPREAD_PCT),
        // Use firstDefined instead of `a || true` so explicit false in config remains false.
        usepullbackfilter: bool(firstDefined(strategyParams?.use_pullback_filter, strategyParams?.usepullbackfilter, true), true),
        usecandlefilter: bool(firstDefined(strategyParams?.use_candle_filter, strategyParams?.usecandlefilter, true), true),
        usequalityfilter: bool(firstDefined(strategyParams?.use_quality_filter, strategyParams?.usequalityfilter, true), true),
        usemlfilter: bool(firstDefined(strategyParams?.use_ml_filter, strategyParams?.usemlfilter, true), true),
        useregimefilter: bool(firstDefined(strategyParams?.use_regime_filter, strategyParams?.useregimefilter, true), true),
        usedivergencefilter: bool(firstDefined(strategyParams?.use_divergence_filter, strategyParams?.usedivergencefilter, true), true),
        usepartialtp: bool(firstDefined(strategyParams?.use_partial_tp, strategyParams?.usepartialtp, true), true),
        usegridmode: false
    };
}

function shouldEnterScalp(parts: any, mtf: any, mlProb: number, strategyName: string, strategyParams: any, score: number) {
    const p = getScalpParams(strategyParams);
    const side: Side | '' = score >= p.longthreshold ? 'long' : score <= p.shortthreshold ? 'short' : '';
    const blockers: string[] = [];
    if (!side) blockers.push('score_no_side');
    if (n(parts?.adx, 0) < p.minadx) blockers.push('adx_low');
    if (n(parts?.volume_ratio, 1) < p.minvolumeratio) blockers.push('volume_low');
    if (n(parts?.atr_pct, 0) < p.minatrpct) blockers.push('atr_low');
    if (n(parts?.spread_pct, 0) > p.maxspreadpct) blockers.push('spread_high');
    if (p.useregimefilter) {
        const regime = n(mtf?.score, 0);
        if (side === 'long' && regime < -0.1) blockers.push('mtf_conflict_long');
        if (side === 'short' && regime > 0.1) blockers.push('mtf_conflict_short');
    }
    if (p.usemlfilter) {
        // Side-aware ML filter: low probability is bad for longs, but can be supportive for shorts.
        if (side === 'long' && mlProb < 0.52) blockers.push('ml_low');
        if (side === 'short' && mlProb > 0.48) blockers.push('ml_low_short');
    }
    if (p.usedivergencefilter) {
        if (side === 'long' && parts?.divergence_bearish) blockers.push('bearish_divergence');
        if (side === 'short' && parts?.divergence_bullish) blockers.push('bullish_divergence');
    }
    if (p.usequalityfilter && n(parts?.neural_rejection, 0) < 0) blockers.push('neural_rejection');

    const trace = {
        strategy: strategyName,
        kind: 'scalp',
        score: roundDiag(score, 4),
        inferred_side: side || 'none',
        thresholds: {
            long: roundDiag(p.longthreshold, 4),
            short: roundDiag(p.shortthreshold, 4),
        },
        ml_prob: roundDiag(mlProb, 6),
        ml_filter_enabled: !!p.usemlfilter,
        regime_filter_enabled: !!p.useregimefilter,
        checks: {
            adx: roundDiag(parts?.adx, 4),
            min_adx: roundDiag(p.minadx, 4),
            volume_ratio: roundDiag(parts?.volume_ratio, 4),
            min_volume_ratio: roundDiag(p.minvolumeratio, 4),
            atr_pct: roundDiag(parts?.atr_pct, 4),
            min_atr_pct: roundDiag(p.minatrpct, 4),
            spread_pct: roundDiag(parts?.spread_pct, 4),
            max_spread_pct: roundDiag(p.maxspreadpct, 4),
            mtf_score: roundDiag(mtf?.score, 4),
        },
        blockers: [...blockers],
        short_bias_note: side === 'short'
            ? 'short uses ml_low_short when mlProb is too high; low mlProb is not penalized for shorts'
            : undefined,
    };
    parts.scalp_gate_trace = trace;
    if (side === 'short' || blockers.includes('ml_low_short') || blockers.includes('score_no_side')) {
        parts.short_blocker_trace = trace;
    }
    return { ok: blockers.length === 0, side, blockers, trace };
}


const SOFT_TRADE_WARNING_CODES = new Set([
    'oi_not_confirmed',
    'adx_low',
    'volume_low',
    'atr_low',
    'ml_low',
    'ml_low_short',
    'score_below_threshold',
    'score_no_side',
    'kill_switch_soft',
    'kill_switch_medium',
    'risk_reward_skew_unfavorable',
    'expected_value_negative',
    'mtf_conflict_long',
    'mtf_conflict_short',
    'mtf_regime_conflict_long',
    'mtf_regime_conflict_short',
    'anti_trend_regime_long',
    'anti_trend_regime_short',
    'hidden_bullish_without_trend',
    'hidden_bearish_without_trend',
    'paper_exploration_mode'
]);

const HARD_TRADE_BLOCKER_CODES = new Set([
    'verified_price_missing',
    'price_missing',
    'ws_not_live',
    'slot_disabled',
    'position_exists',
    'max_open_positions',
    'portfolio_risk_limit',
    'spread_high',
    'bad_candle_quality',
    'kill_switch_hard',
    'kill_switch_high',
    'api_backoff_active',
    'exchange_info_missing',
    'manual_close_cooldown',
    'vwap_far',
    'Neural Rejection',
    'S/R Collision',
    'bearish_divergence_against_long',
    'bullish_divergence_against_short',
    'squeeze_breakout_not_confirmed',
    'volume_too_low_for_squeeze',
    'squeeze_fake_rejection_wick_long',
    'squeeze_fake_rejection_wick_short',
    'negative_volume_delta_on_breakout',
    'positive_volume_delta_on_breakout',
    'breakout_failed_retest'
]);

function getTradeExplorationConfig() {
    const t = settings?.trading || {};
    return {
        enabled: t.paper_exploration_mode !== false,
        minAbsScore: safeNum(t.exploration_min_abs_score, 1.5),
        maxPositions: Math.max(1, Math.floor(safeNum(t.max_exploration_positions, 1))),
        maxPositionUsdt: Math.max(5, safeNum(t.max_exploration_position_usdt, 25)),
        allowSoftKill: bool(t.soft_kill_switch_allows_exploration, true),
        mlShadowBlocksTrade: bool(t.ml_shadow_blocks_trade, false)
    };
}

function isMlShadowOnly(): boolean {
    const evals = Array.isArray(state.model_eval_log) ? state.model_eval_log.slice(-100) : [];
    const evalAcc = evals.length > 20
        ? evals.filter((x: any) => x.correct).length / Math.max(1, evals.length)
        : 0.50;
    return !(state.model_trainings >= 3 && (state.training_samples?.length || 0) >= 500 && evalAcc >= 0.56 && modelLoaded);
}

function classifyTradeBlockers(blockers: string[], opts: { explorationCandidate?: boolean; mlShadowOnly?: boolean } = {}) {
    const cfg = getTradeExplorationConfig();
    const hardBlockers: string[] = [];
    const softWarnings: string[] = [];
    for (const raw of blockers || []) {
        const code = String(raw || '').trim();
        if (!code) continue;

        if (code === 'ml_low' && opts.mlShadowOnly && !cfg.mlShadowBlocksTrade) {
            softWarnings.push(code);
            continue;
        }

        if (code === 'kill_switch_soft' && cfg.allowSoftKill) {
            softWarnings.push(code);
            continue;
        }

        if (code === 'score_below_threshold' || code === 'score_no_side') {
            if (isV4RegimeGateEnabled()) {
                hardBlockers.push(code);
                continue;
            }
            if (opts.explorationCandidate) {
                softWarnings.push(code);
                continue;
            }
        }

        if (HARD_TRADE_BLOCKER_CODES.has(code)) {
            hardBlockers.push(code);
            continue;
        }

        if (SOFT_TRADE_WARNING_CODES.has(code) || opts.explorationCandidate) {
            softWarnings.push(code);
            continue;
        }

        hardBlockers.push(code);
    }
    return {
        hard_blockers: [...new Set(hardBlockers)],
        soft_warnings: [...new Set(softWarnings)]
    };
}

function getTradeRiskMultiplier(softWarnings: string[], explorationMode: boolean): number {
    let mult = 1.0;
    if (explorationMode) mult = Math.min(mult, 0.25);
    if (softWarnings.includes('kill_switch_medium')) mult = Math.min(mult, KILL_SWITCH_MEDIUM_SIZE_MULT);
    if (softWarnings.includes('kill_switch_soft')) mult = Math.min(mult, KILL_SWITCH_SOFT_SIZE_MULT);
    if (softWarnings.includes('ml_low') || softWarnings.includes('ml_low_short')) mult = Math.min(mult, 0.50);
    if (softWarnings.includes('oi_not_confirmed')) mult = Math.min(mult, 0.75);
    if (softWarnings.includes('adx_low') || softWarnings.includes('volume_low') || softWarnings.includes('atr_low')) {
        mult = Math.min(mult, 0.65);
    }
    return Math.max(0, mult);
}

function shouldExitScalp(pos: any, price: number, now = Date.now()) {
    const p = getScalpParams(settings.strategies?.[pos.entry_strategy || pos.active_strategy || 'profit_hunter'] || {});
    const entry = n(pos.entry, 0);
    const side: Side = pos.side;
    const rr = side === 'long'
        ? (price - entry) / Math.max(1e-12, entry * (p.sl / 100))
        : (entry - price) / Math.max(1e-12, entry * (p.sl / 100));
    const ageMin = (now - n(pos.entry_time || pos.entrytime, now)) / 60000;
    const peakPnlPrice = n(pos.peak_pnl_price || pos.peakpnlprice || pos.entry, entry);
    const trailHit = side === 'long'
        ? price <= peakPnlPrice * (1 - p.trailing / 100)
        : price >= peakPnlPrice * (1 + p.trailing / 100);

    if (ageMin >= p.maxholdminutes) return { exit: true, reason: 'scalp_time_stop', ratio: 1.0 };
    if (rr >= p.tp3) return { exit: true, reason: 'scalp_tp3', ratio: 1.0 };
    if (rr >= p.tp2) return { exit: true, reason: 'scalp_tp2', ratio: 0.5 };
    if (rr >= p.tp1 && !(pos.partial_tp_hit || pos.partialtphit)) return { exit: true, reason: 'scalp_tp1', ratio: p.partialtpratio };
    if (trailHit && rr > 0.3) return { exit: true, reason: 'scalp_trailing', ratio: 1.0 };
    return { exit: false, reason: '', ratio: 0 };
}

function reconcileStrategyConflict(): void {
    const enabled = activeStrategyNames();
    if (enabled.length <= CONFIG.STRATEGY_MAX_ENABLED) return;
    return;
}

function getSymbolPrice(symbol: string): number {
    return n(state.prices?.get(symbol), n(state.price, 0));
}

// ---------- BINANCE HELPERS ----------
function binanceSign(params: Record<string, any>, secretKey: string): string {
    const keys = Object.keys(params).sort();
    const query = keys.map(k => `${k}=${params[k]}`).join('&');
    return `${query}&signature=${crypto.createHmac('sha256', secretKey).update(query).digest('hex')}`;
}

let binanceBackoffUntil = 0;
let binanceBackoffLevel = 0;
let binanceBackoffReason = '';
let wsOnlyModeUntil = 0;
let binanceRestBlockedUntil = 0;

function isBinanceRestHealthy(): boolean {
    return Date.now() >= binanceRestBlockedUntil && Date.now() >= binanceBackoffUntil && Date.now() >= wsOnlyModeUntil;
}

function blockBinanceRest(ms: number) {
    const until = Date.now() + ms;
    if (until > binanceRestBlockedUntil) binanceRestBlockedUntil = until;
}

function setBinanceBackoff(ms: number, reason: string) {
    binanceBackoffLevel = Math.min(6, binanceBackoffLevel + 1);
    const extra = Math.min(10 * 60 * 1000, binanceBackoffLevel * 60 * 1000);
    binanceBackoffUntil = Date.now() + Math.max(ms, extra);
    binanceBackoffReason = reason;
    wsOnlyModeUntil = Date.now() + 15 * 60 * 1000;
    blockBinanceRest(ms);
    console.warn(`[BACKOFF SET] Level ${binanceBackoffLevel}, backoff for ${Math.ceil(ms / 1000)}s due to: ${reason}`);
}

function canUseBinanceRest(): boolean {
    return isBinanceRestHealthy();
}

function markBinanceRestSuccess() {
    binanceBackoffLevel = Math.max(0, binanceBackoffLevel - 1);
    binanceBackoffReason = '';
}

function isExecutionHealthy(): boolean {
    return state.ws_online === true && isBinanceRestHealthy();
}

let queryQueueChain = Promise.resolve();

async function queryBinance(path: string, method: Method, params: Record<string, any> = {}): Promise<any> {
    if (!canUseBinanceRest()) {
        if (path.includes('/balance')) {
            console.log(`[BACKOFF FALLBACK] Returning local state balance of ${state.balance || 1000} USDT during rate limit.`);
            return [{
                asset: 'USDT',
                balance: String(state.balance || 1000),
                withdrawAvailable: String(state.balance || 1000)
            }];
        }
        if (path.includes('/positionRisk')) {
            const sym = (params.symbol || '').toUpperCase();
            if (sym) {
                const pos = state.open_positions.get(sym);
                console.log(`[BACKOFF FALLBACK] Returning local position info for ${sym} during rate limit.`);
                if (pos) {
                    return [{
                        symbol: sym,
                        positionAmt: String(pos.side === 'long' ? pos.qty : -pos.qty),
                        entryPrice: String(pos.entry),
                        unrealizedProfit: "0",
                        leverage: "20"
                    }];
                } else {
                    return [{
                        symbol: sym,
                        positionAmt: "0",
                        entryPrice: "0",
                        unrealizedProfit: "0",
                        leverage: "20"
                    }];
                }
            } else {
                console.log(`[BACKOFF FALLBACK] Returning all local open positions during rate limit.`);
                const list: any[] = [];
                state.open_positions.forEach((pos, s) => {
                    list.push({
                        symbol: s,
                        positionAmt: String(pos.side === 'long' ? pos.qty : -pos.qty),
                        entryPrice: String(pos.entry),
                        unrealizedProfit: "0",
                        leverage: "20"
                    });
                });
                return list;
            }
        }
        throw new Error(`Binance API under rate limit backoff. Remaining: ${Math.ceil((Math.max(binanceBackoffUntil, wsOnlyModeUntil) - Date.now()) / 1000)}s`);
    }

    return new Promise((resolve, reject) => {
        queryQueueChain = queryQueueChain
            .then(async () => {
                if (!canUseBinanceRest()) {
                    throw new Error(`Binance API under rate limit backoff.`);
                }

                const binanceSettings = settings.integrations?.binance || {};
                const apiKey = binanceSettings.api_key || process.env.BINANCE_API_KEY || process.env.BINANCEAPIKEY;
                const apiSecret = binanceSettings.api_secret || process.env.BINANCE_API_SECRET || process.env.BINANCEAPISECRET;
                if (!apiKey || !apiSecret) throw new Error("Binance API credentials not set.");
                const enableTestnet = !!binanceSettings.enable_testnet;
                
                const baseUrls = enableTestnet 
                    ? ['https://testnet.binancefuture.com'] 
                    : [
                        'https://fapi.binance.com',
                        'https://fapi1.binance.com',
                        'https://fapi2.binance.com',
                        'https://fapi3.binance.com'
                      ];
                      
                const fullParams = { ...params, timestamp: Date.now(), recvWindow: 15000 };
                const signedQuery = binanceSign(fullParams, apiSecret);
                
                let lastError: any = null;
                let lastErrorDetails: any = null;
                for (const baseUrl of baseUrls) {
                    try {
                        const url = `${baseUrl}${path}?${signedQuery}`;
                        const headers: Record<string, string> = { 'X-MBX-APIKEY': apiKey, 'Content-Type': 'application/json' };
                        const options: RequestInit = { method, headers, signal: AbortSignal.timeout(8000) };
                        const response = await fetch(url, options);
                        const responseData = await response.json();
                        if (!response.ok) {
                            const isRateLimit = response.status === 429 || 
                                                response.status === 418 || 
                                                responseData?.code === -1003 || 
                                                (responseData?.msg && responseData.msg.toLowerCase().includes("too many requests"));
                            if (isRateLimit) {
                                const backoffDuration = response.status === 418 ? 15 * 60 * 1000 : 5 * 60 * 1000;
                                setBinanceBackoff(backoffDuration, `rest_error_${response.status}`);
                            }
                            const err: any = new Error(responseData.msg || JSON.stringify(responseData));
                            err.binance_status = response.status;
                            err.binance_code = responseData?.code ?? null;
                            err.binance_response = responseData;
                            err.binance_base_url = baseUrl;
                            err.binance_rate_limit = isRateLimit;
                            throw err;
                        }
                        markBinanceRestSuccess();
                        // Sleep/Stagger 400ms inside the chain to prevent rate limit spikes
                        await new Promise(r => setTimeout(r, 400));
                        return responseData;
                    } catch (e: any) {
                        lastError = e;
                        const msg = String(e.message || e).toLowerCase();
                        const isRateLimit = !!e?.binance_rate_limit || msg.includes("too many requests") || msg.includes("banned") || msg.includes("418") || msg.includes("429");
                        if (isRateLimit) {
                            const backoffDuration = msg.includes("418") || msg.includes("banned") ? 15 * 60 * 1000 : 5 * 60 * 1000;
                            setBinanceBackoff(backoffDuration, 'rest_catch_error');
                        }
                        lastErrorDetails = {
                            stage: 'query_binance_attempt_failed',
                            path,
                            method,
                            status: e?.binance_status ?? null,
                            code: e?.binance_code ?? null,
                            base_url: e?.binance_base_url || baseUrl,
                            is_rate_limit: isRateLimit,
                            message: e?.message || String(e || ''),
                            backoff_reason: binanceBackoffReason || ''
                        };
                        if (e.message && (e.message.startsWith('{') || e.message.includes('code"'))) {
                            recordApiError({ ...lastErrorDetails, stage: 'query_binance_structured_error' });
                            throw e;
                        }
                    }
                }
                recordApiError({
                    ...(lastErrorDetails || {}),
                    stage: 'query_binance_all_base_urls_failed',
                    path,
                    method,
                    message: lastError?.message || 'Binance authenticated endpoints unreachable.'
                });
                throw lastError || new Error("Binance authenticated endpoints unreachable.");
            })
            .then(resolve)
            .catch(reject);
    });
}

// ---------- MUM FORMASYONU TANIMA ----------
const lastCandleDetection = new Map<string, string>();

function getCandleFormationScore(recentCandles: any[], trend: string, symbol = ''): number {
    recentCandles = safeArr<any>(recentCandles);
    if (!recentCandles || recentCandles.length < 3) return 0;
    const [c0, c1, c2] = recentCandles.slice(-3); // c2 en eski, c0 en yeni
    const body0 = Math.abs(c0.close - c0.open);
    const body1 = Math.abs(c1.close - c1.open);
    const body2 = Math.abs(c2.close - c2.open);
    const range0 = c0.high - c0.low;
    const range1 = c1.high - c1.low;
    const range2 = c2.high - c2.low;
    const isGreen0 = c0.close > c0.open;
    const isGreen1 = c1.close > c1.open;
    const isGreen2 = c2.close > c2.open;
    const isRed0 = c0.close < c0.open;
    const isRed1 = c1.close < c1.open;
    const isRed2 = c2.close < c2.open;
    const upperShadow0 = c0.high - Math.max(c0.close, c0.open);
    const lowerShadow0 = Math.min(c0.close, c0.open) - c0.low;
    const upperShadow1 = c1.high - Math.max(c1.close, c1.open);
    const lowerShadow1 = Math.min(c1.close, c1.open) - c1.low;

    let detected = 'None';
    let score = 0;

    // Bullish Engulfing
    if (isRed1 && isGreen0 && c0.open < c1.close && c0.close > c1.open && trend === 'up') {
        detected = 'Bullish Engulfing';
        score = 1.0;
    }
    // Bearish Engulfing
    else if (isGreen1 && isRed0 && c0.open > c1.close && c0.close < c1.open && trend === 'down') {
        detected = 'Bearish Engulfing';
        score = -1.0;
    }
    // Hammer (bullish reversal)
    else if (range0 > 0 && body0 > 0 && lowerShadow0 >= 2 * body0 && upperShadow0 <= 0.3 * body0 && trend === 'down') {
        detected = 'Hammer';
        score = 0.8;
    }
    // Shooting Star (bearish reversal)
    else if (range0 > 0 && body0 > 0 && upperShadow0 >= 2 * body0 && lowerShadow0 <= 0.3 * body0 && trend === 'up') {
        detected = 'Shooting Star';
        score = -0.8;
    }
    // Morning Star (3 candle bullish reversal)
    else if (isRed2 && body2 > 0.3 * range2 && body1 < 0.2 * range1 && isGreen0 && body0 > 0.3 * range0 && c0.close > c2.open + (c2.close - c2.open) * 0.5 && trend === 'down') {
        detected = 'Morning Star';
        score = 1.5;
    }
    // Evening Star (3 candle bearish reversal)
    else if (isGreen2 && body2 > 0.3 * range2 && body1 < 0.2 * range1 && isRed0 && body0 > 0.3 * range0 && c0.close < c2.open - (c2.open - c2.close) * 0.5 && trend === 'up') {
        detected = 'Evening Star';
        score = -1.5;
    }
    // Doji (indecision)
    else if (range0 > 0 && body0 < 0.1 * range0) {
        detected = 'Doji';
        score = -0.2;
    }

    const sKey = symbol || 'default';
    if (detected !== 'None') {
        const lastCheck = lastCandleDetection.get(sKey);
        if (lastCheck !== detected) {
            console.log(`[CANDLE] ${detected} detected for ${sKey}`);
            lastCandleDetection.set(sKey, detected);
        }
    } else {
        lastCandleDetection.delete(sKey);
    }

    return score;
}

type ExchangeSymbolInfo = {
    lotPrecision: number;
    pricePrecision: number;
    lotMinQty?: number;
    lotMaxQty?: number;
    lotStepSize?: number;
    marketMinQty?: number;
    marketMaxQty?: number;
    marketStepSize?: number;
    minNotional?: number;
    status?: string;
    contractType?: string;
    quantityPrecision?: number;
    pricePrecisionRaw?: number;
};

const symbolInfoCache = new Map<string, ExchangeSymbolInfo>();

function getPrecisionFromStepSize(stepSize: string): number {
    if (!stepSize) return 2;
    const val = parseFloat(stepSize);
    if (val >= 1) return 0;
    const str = stepSize.includes('.') ? stepSize.replace(/0+$/, '') : stepSize;
    const parts = str.split('.');
    return parts.length > 1 ? parts[1].length : 0;
}

async function preloadExchangeInfo() {
    try {
        console.log('[SYMBOL INFO] Preloading exchange info for all symbols...');
        const data = await fetchBinancePublic('/fapi/v1/exchangeInfo');
        if (data && data.symbols) {
            for (const symInfo of data.symbols) {
                if (!symInfo.symbol || symInfo.status !== 'TRADING') continue;
                const lotFilter = symInfo.filters?.find((f: any) => f.filterType === 'LOT_SIZE');
                const marketLotFilter = symInfo.filters?.find((f: any) => f.filterType === 'MARKET_LOT_SIZE');
                const minNotionalFilter = symInfo.filters?.find((f: any) => f.filterType === 'MIN_NOTIONAL');
                const priceFilter = symInfo.filters?.find((f: any) => f.filterType === 'PRICE_FILTER');
                
                const info: ExchangeSymbolInfo = {
                    lotPrecision: lotFilter ? getPrecisionFromStepSize(lotFilter.stepSize) : 0,
                    pricePrecision: priceFilter ? getPrecisionFromStepSize(priceFilter.tickSize) : 2,
                    lotMinQty: lotFilter ? n(lotFilter.minQty, 0) : undefined,
                    lotMaxQty: lotFilter ? n(lotFilter.maxQty, 0) : undefined,
                    lotStepSize: lotFilter ? n(lotFilter.stepSize, 0) : undefined,
                    marketMinQty: marketLotFilter ? n(marketLotFilter.minQty, 0) : undefined,
                    marketMaxQty: marketLotFilter ? n(marketLotFilter.maxQty, 0) : undefined,
                    marketStepSize: marketLotFilter ? n(marketLotFilter.stepSize, 0) : undefined,
                    minNotional: minNotionalFilter ? n(minNotionalFilter.notional ?? minNotionalFilter.minNotional, 0) : undefined,
                    status: symInfo.status,
                    contractType: symInfo.contractType,
                    quantityPrecision: n(symInfo.quantityPrecision, 0),
                    pricePrecisionRaw: n(symInfo.pricePrecision, 0)
                };
                symbolInfoCache.set(symInfo.symbol.toUpperCase(), info);
            }
            console.log(`[SYMBOL INFO] Success! Cached ${symbolInfoCache.size} symbols from Binance exchangeInfo.`);
        }
    } catch (e: any) {
        console.error('[SYMBOL INFO] Failed to preload exchangeInfo:', e.message);
    }
}

function roundQty(symbol: string, qty: number): number {
    qty = n(qty, 0);
    const sym = symbol.toUpperCase();
    const info = symbolInfoCache.get(sym);
    if (info) {
        const precision = Math.max(0, info.lotPrecision);
        const factor = Math.pow(10, precision);
        return Math.floor(qty * factor) / factor;
    }
    if (sym.startsWith("BTC")) return parseFloat(qty.toFixed(3));
    if (sym.startsWith("ETH")) return parseFloat(qty.toFixed(3));
    if (sym.startsWith("SOL")) return parseFloat(qty.toFixed(2));
    if (sym.startsWith("BNB")) return parseFloat(qty.toFixed(2));
    if (sym.includes("PEPE")) return Math.round(qty);
    if (sym.includes("SHIB")) return Math.round(qty);
    if (sym.includes("DOGE")) return Math.round(qty);
    if (sym.includes("XRP")) return parseFloat(qty.toFixed(1));
    if (sym.includes("ADA")) return parseFloat(qty.toFixed(1));
    if (sym.includes("NEAR")) return parseFloat(qty.toFixed(2));
    if (sym.includes("WLD")) return parseFloat(qty.toFixed(2));
    return parseFloat(qty.toFixed(2));
}

function roundPrice(symbol: string, val: number): number {
    const sym = symbol.toUpperCase();
    const info = symbolInfoCache.get(sym);
    if (info) {
        const precision = Math.max(0, info.pricePrecision);
        return parseFloat(val.toFixed(precision));
    }
    if (val < 0.01) return parseFloat(val.toFixed(6));
    if (val < 1.0) return parseFloat(val.toFixed(4));
    return parseFloat(val.toFixed(2));
}

function roundPriceStr(symbol: string, val: number): string {
    const sym = symbol.toUpperCase();
    const info = symbolInfoCache.get(sym);
    if (info) {
        const precision = Math.max(0, info.pricePrecision);
        return val.toFixed(precision);
    }
    if (val < 0.01) return val.toFixed(6);
    if (val < 1.0) return val.toFixed(4);
    return val.toFixed(2);
}

function floorToPrecision(value: number, precision: number): number {
    const p = Math.max(0, precision || 0);
    const f = Math.pow(10, p);
    return Math.floor(n(value, 0) * f) / f;
}

function normalizeOrderQty(symbol: string, qty: number): number {
    const sym = symbol.toUpperCase();
    const info = symbolInfoCache.get(sym);
    const rounded = info ? floorToPrecision(qty, info.lotPrecision) : roundQty(sym, qty);
    return Math.max(0, rounded);
}

function normalizeOrderPrice(symbol: string, price: number): number {
    const sym = symbol.toUpperCase();
    const info = symbolInfoCache.get(sym);
    const rounded = info ? floorToPrecision(price, info.pricePrecision) : roundPrice(sym, price);
    return Math.max(0, rounded);
}

function normalizePriceString(symbol: string, price: number): string {
    const sym = symbol.toUpperCase();
    const info = symbolInfoCache.get(sym);
    const precision = info?.pricePrecision ?? 2;
    return normalizeOrderPrice(symbol, price).toFixed(precision);
}

function normalizeQtyString(symbol: string, qty: number): string {
    const sym = symbol.toUpperCase();
    const info = symbolInfoCache.get(sym);
    const precision = info?.lotPrecision ?? 2;
    return normalizeOrderQty(symbol, qty).toFixed(precision);
}

// ---------- CONFIG ----------
const CONFIG = {
    STRATEGY_SWITCH_COOLDOWN_MS: 10 * 60 * 1000,
    STRATEGY_MAX_ENABLED: 8,
    DIVERGENCE_STATS_MIN_SAMPLES: 12,
    DIVERGENCE_STATS_MIN_HIT_RATE: 0.56,
    DIVERGENCE_STATS_MAX_WINDOW: 50,
    SCALP_MAX_HOLD_MINUTES: 5,
    SCALP_REENTRY_COOLDOWN_SEC: 45,
    SCALP_LONG_THRESHOLD: 2.35,
    SCALP_SHORT_THRESHOLD: -2.35,
    SCALP_MIN_ADX: 12,
    SCALP_MIN_VOLUME_RATIO: 0.85,
    SCALP_MIN_ATR_PCT: 0.04,
    SCALP_MAX_SPREAD_PCT: 0.08,
    SCALP_TP1: 0.25,
    SCALP_TP2: 0.45,
    SCALP_TP3: 0.75,
    SCALP_SL: 0.22,
    SCALP_TRAILING: 0.12,
    SCALP_PARTIAL_TP_RATIO: 0.5,
    BUY_THRESHOLD: 3.5,
    SELL_THRESHOLD: -3.5,
    RISK_PERCENT: 0.75,
    LEVERAGE: 3,
    SL_PERCENT: 0.75,
    TP_PERCENT: [1.2, 2.5, 4.0],
    TRAILING_PERCENT: 0.35,
    MTF_TFS: ['1m', '5m', '15m', '1h', '4h'],
    MTF_WEIGHTS: { '1m': 0.10, '5m': 0.15, '15m': 0.25, '1h': 0.25, '4h': 0.25 } as Record<string, number>,
    MTF_CONFLICT_PENALTY: 0.6,
    REVERSAL_THRESHOLD: 0.7,
    COMMISSION_RATE: 0.0004,
    TRAINING_SAMPLE_THRESHOLD: 20,
    MIN_POSITION_USDT: 10,
    MAX_POSITION_USDT: 150,
    MIN_ADX: 18,
    MAX_DRAWDOWN_DAILY: 6.0,
    MAX_DRAWDOWN_TOTAL: 18.0,
    MAX_SLIPPAGE_PCT: 0.18,
    MAX_SPREAD_PCT: 0.12,
    MAX_NET_EXPOSURE_PCT: 90,
    MAX_CORRELATION: 0.82,
    ORDERBOOK_STALE_MS: 2500,
    MODEL_DECAY_WINDOW: 200,
    MODEL_DECAY_MIN_ACCURACY: 0.48,
    // ML/model based HARD kill switch must not arm during warmup.
    // Strategy/router, VWAP, volume, side and score gates still work normally.
    ML_WARMUP_MIN_COMPLETED_TRADES: 50,
    ML_WARMUP_MIN_EVAL_SAMPLES: 20,
    // ML olgunlaşma rampası: skor katkısı bu aralıkta 0→tam ağırlığa çıkar
    ML_MATURITY_SHADOW_TRADES: 20,    // bu sayıya kadar saf shadow (0 katkı)
    ML_MATURITY_FULL_TRADES: 50,      // bu sayıdan sonra tam ağırlık adayı
    ML_SCORE_WEIGHT_FULL: 1.5,        // olgun + doğru modelde max skor katkısı
    ML_ACC_GOOD: 0.55,                // bu üstü tam ağırlık
    ML_ACC_MIN: 0.48,                 // bu altı katkı 0 + decay adayı
    MAX_CONSECUTIVE_LOSSES: 6,
    MAX_API_ERRORS_10M: 25,
    MEAN_REVERSION_STRATEGIES: ['profit_hunter', 'profit_pivot', 'liquid_consensus', 'professional_adaptive', 'multi_consensus_v823', 'tensorflow_router_v833']
};
const trailActivationRR = 0.3;

// ---------- STATE (Çoklu coin için genişletildi) ----------
let state: any = {
    version: 'v8.7.2-final-runtime-cleanup',
    lastStrategySwitchAt: 0,
    strategyLockUntil: 0,
    symbol: 'BTCUSDT',
    price: 0,                   // tekli coin modunda kullanılır
    prices: new Map<string, number>(), // çoklu coin modunda coin -> güncel fiyat
    price_timestamps: new Map<string, number>(),
    trading_enabled: false,
    balance: 1000,
    initial_balance: 1000,
    total_pnl: 0,
    open_positions: new Map<string, any>(),
    stats: { opens: 0, closes: 0, close_events: 0, wins: 0, losses: 0, flats: 0, realized_pnl: 0 },
    ws_online: true,
    last_error: '',
    training_samples: [] as { features: number[], label: number, strategy: string, meta?: any, ts?: number }[],
    model_trainings: 0,
    ml_trade_outcomes: [] as any[],
    // Coin bazlı geçmişler (çoklu coin uyumu için Map)
    atrHistory: new Map<string, number[]>(),
    volumeHistory: new Map<string, number[]>(),
    emaGapHistory: new Map<string, number[]>(),
    rsiHistory: new Map<string, number[]>(),
    macdHistHistory: new Map<string, number[]>(),
    last_close_time: 0,
    last_entry_side: '',
    kill_switch: false,
    kill_switch_reason: '',
    daily_start_equity: 1000,
    daily_start_day: new Date().toISOString().slice(0, 10),
    consecutive_losses: 0,
    api_errors: [] as number[],
    api_error_log: [] as any[],
    trade_log: [] as any[],
    completed_trades: [] as any[],
    completed_position_ids: [] as string[],
    duplicate_close_ignored_count: 0,
    model_eval_log: [] as any[],
    open_prices_by_symbol: new Map<string, number>(),
    multi_coin_slots: [
        { symbol: 'BTCUSDT', trading_enabled: false },
        { symbol: 'ETHUSDT', trading_enabled: false },
        { symbol: 'SOLUSDT', trading_enabled: false }
    ],
    divergenceStatsByStrategy: new Map<string, {
        hits: number;
        misses: number;
        total: number;
        lastToggleAt: number;
        enabled: boolean;
        rolling: { ts: number; result: number; side: string; score: number }[];
    }>(),
    lastBookTicker: {} as Record<string, { bid: number; ask: number; mid: number; ts: number }>,
    strategy_state_by_symbol: new Map<string, SymbolStrategyState>(),
};

function computeMlXpFromState(): number {
    const trainings = n(state.model_trainings, 0);
    const wins = n(state.stats?.wins, 0);
    const closes = n(state.stats?.closes, 0);
    const evals = Array.isArray(state.model_eval_log) ? state.model_eval_log.length : 0;
    return trainings * 50 + wins * 3 + Math.floor(closes * 0.5) + Math.floor(evals * 0.25);
}

const RUNTIME_STATE_FILE_PATH = './runtime_state_saved.json';

function saveRuntimeState() {
    try {
        const payload = {
            balance: state.balance,
            initial_balance: state.initial_balance,
            total_pnl: state.total_pnl,
            stats: state.stats,
            model_trainings: state.model_trainings,
            training_samples: state.training_samples,
            model_eval_log: state.model_eval_log,
            ml_trade_outcomes: state.ml_trade_outcomes,
            trade_log: state.trade_log,
            api_error_log: state.api_error_log,
            completed_trades: state.completed_trades,
            completed_position_ids: state.completed_position_ids,
            duplicate_close_ignored_count: state.duplicate_close_ignored_count,
            consecutive_losses: state.consecutive_losses,
            daily_start_equity: state.daily_start_equity,
            daily_start_day: state.daily_start_day,
            kill_switch: state.kill_switch,
            kill_switch_reason: state.kill_switch_reason,
            last_error: state.last_error,
            lastStrategySwitchAt: state.lastStrategySwitchAt,
            strategyLockUntil: state.strategyLockUntil,
            open_positions: state.open_positions ? Array.from(state.open_positions.entries()) : [],
            open_prices_by_symbol: state.open_prices_by_symbol ? Array.from(state.open_prices_by_symbol.entries()) : [],
            divergence_stats_by_strategy: state.divergenceStatsByStrategy ? Array.from(state.divergenceStatsByStrategy.entries()) : [],
            strategy_state_by_symbol: state.strategy_state_by_symbol ? Array.from(state.strategy_state_by_symbol.entries()) : []
        };
        fs.writeFileSync(RUNTIME_STATE_FILE_PATH, JSON.stringify(payload, null, 2), 'utf-8');
    } catch (e: any) {
        console.error('[STATE] Save error:', e.message);
    }
}

function loadRuntimeState() {
    try {
        if (!fs.existsSync(RUNTIME_STATE_FILE_PATH)) return;
        const raw = fs.readFileSync(RUNTIME_STATE_FILE_PATH, 'utf-8');
        const saved = JSON.parse(raw);
        state.balance = n(saved.balance, state.balance);
        state.initial_balance = n(saved.initial_balance, state.initial_balance);
        state.total_pnl = n(saved.total_pnl, state.total_pnl);
        
        if (saved.stats) {
            state.stats = { ...state.stats, ...saved.stats };
        }
        state.model_trainings = n(saved.model_trainings, state.model_trainings);
        state.training_samples = Array.isArray(saved.training_samples) ? saved.training_samples : state.training_samples;
        state.model_eval_log = Array.isArray(saved.model_eval_log) ? saved.model_eval_log : state.model_eval_log;
        state.ml_trade_outcomes = Array.isArray(saved.ml_trade_outcomes) ? saved.ml_trade_outcomes : state.ml_trade_outcomes;
        state.trade_log = Array.isArray(saved.trade_log) ? saved.trade_log : state.trade_log;
        state.api_error_log = Array.isArray(saved.api_error_log) ? saved.api_error_log : state.api_error_log;
        state.completed_trades = Array.isArray(saved.completed_trades) ? saved.completed_trades : state.completed_trades;
        state.completed_position_ids = Array.isArray(saved.completed_position_ids) ? saved.completed_position_ids : state.completed_position_ids;
        state.duplicate_close_ignored_count = n(saved.duplicate_close_ignored_count, state.duplicate_close_ignored_count);
        state.consecutive_losses = n(saved.consecutive_losses, state.consecutive_losses);
        state.daily_start_equity = n(saved.daily_start_equity, state.daily_start_equity);
        state.daily_start_day = s(saved.daily_start_day, state.daily_start_day);
        state.kill_switch = bool(saved.kill_switch, state.kill_switch);
        state.kill_switch_reason = s(saved.kill_switch_reason, state.kill_switch_reason);
        state.last_error = s(saved.last_error, state.last_error);
        state.lastStrategySwitchAt = Number(saved.lastStrategySwitchAt || 0);
        state.strategyLockUntil = Number(saved.strategyLockUntil || 0);

        // Clear transient error states or dynamic data-health triggers on startup
        if (state.kill_switch_reason === 'data_or_ws_unhealthy') {
            state.kill_switch = false;
            state.kill_switch_reason = '';
         }
        clearStaleModelDecayKillSwitchIfSafe('load_runtime_state');
        if (state.last_error && state.last_error.includes('sync failed')) {
            state.last_error = '';
        }

        if (Array.isArray(saved.open_positions)) {
            state.open_positions = new Map(saved.open_positions);
        }
        if (Array.isArray(saved.open_prices_by_symbol)) {
            state.open_prices_by_symbol = new Map(saved.open_prices_by_symbol);
        }
        if (Array.isArray(saved.strategy_state_by_symbol)) {
            state.strategy_state_by_symbol = new Map(saved.strategy_state_by_symbol);
        } else {
            state.strategy_state_by_symbol = new Map();
        }
        if (Array.isArray(saved.divergence_stats_by_strategy)) {
            const fixedEntries: [string, any][] =
                (saved.divergence_stats_by_strategy as [string, any][]).map(([k, v]) => [
                    k,
                    {
                        ...v,
                        rolling: Array.isArray(v.rolling)
                            ? v.rolling.map((r: any) => ({
                                ...r,
                                ts: Number(r.ts)   // string → number
                              }))
                            : []
                    }
                ]);
            state.divergenceStatsByStrategy = new Map(fixedEntries);
        }

        // FIX E: v8.7.2'den gelen eski eval logları skor-tahminiyle (gerçek
        // PnL değil) doldurulmuştu — accuracy'i bozuyor. Bir kez temizle.
        if (state.model_eval_log?.length > 0
            && !state.model_eval_log.some((x: any) => x.source === 'trade_outcome')) {
            console.log(`[ML MIGRATION] ${state.model_eval_log.length} eski (skor-temelli) eval kaydı temizlendi. Gerçek işlem sonuçlarıyla yeniden dolacak.`);
            state.model_eval_log = [];
        }
        // Eski model_decay kill switch'i de temizle (yeniden değerlendirilecek)
        if (state.kill_switch && String(state.kill_switch_reason).startsWith('model_decay')) {
            console.log('[ML MIGRATION] Eski model_decay kill switch temizlendi.');
            state.kill_switch = false;
            state.kill_switch_reason = '';
        }

        console.log(`[STATE] Loaded saved state! balance=${state.balance}, total_pnl=${state.total_pnl}, closes=${state.stats.closes}, ML trainings=${state.model_trainings}`);
    } catch (e: any) {
        console.error('[STATE] Load error:', e.message);
    }
}

const orderbookCache = new Map<string, { ts: number; data: any }>();
const symbolStatsCache = new Map<string, { ts: number; corr: number; beta: number }>();

function nowDay() {
    return new Date().toISOString().slice(0, 10);
}

function resetDailyIfNeeded() {
    const day = nowDay();
    if (state.daily_start_day !== day) {
        state.daily_start_day = day;
        state.daily_start_equity = getTradingEquity();
        state.consecutive_losses = 0;
        state.kill_switch = false;
        state.kill_switch_reason = '';
    }
}

function currentDrawdownPct() {
    const equity = getTradingEquity();
    const base = state.daily_start_equity || equity || 1;
    return ((base - equity) / base) * 100;
}

function setKillSwitch(reason: string) {
    if (state.kill_switch) {
        if (state.kill_switch_reason === reason) return;
        if (state.kill_switch_reason?.startsWith('model_decay') && reason.startsWith('model_decay')) return;
        if (state.kill_switch_reason?.startsWith('daily_drawdown') && reason.startsWith('daily_drawdown')) return;
        if (state.kill_switch_reason?.startsWith('total_drawdown') && reason.startsWith('total_drawdown')) return;
        
        state.kill_switch_reason = reason;
        return;
    }
    state.kill_switch = true;
    state.kill_switch_reason = reason;
    console.error(`[KILL_SWITCH] ${reason}`);
}

function compactApiErrorMessage(value: any): string {
    const msg = String(value || '').replace(/\s+/g, ' ').trim();
    return msg.length > 240 ? `${msg.slice(0, 240)}...` : msg;
}

function getApiErrorDetails() {
    const now = Date.now();
    const recentTs = (Array.isArray(state.api_errors) ? state.api_errors : [])
        .filter((x: number) => now - Number(x || 0) < 10 * 60 * 1000);
    const recentLog = (Array.isArray(state.api_error_log) ? state.api_error_log : [])
        .filter((e: any) => now - n(e?.ts, 0) < 10 * 60 * 1000)
        .slice(-20);
    const last = recentLog.length ? recentLog[recentLog.length - 1] : null;
    return {
        count_10m: recentTs.length,
        max_10m: CONFIG.MAX_API_ERRORS_10M,
        limit_triggered: recentTs.length >= CONFIG.MAX_API_ERRORS_10M,
        last_api_error_ts: last?.ts || 0,
        last_api_error_age_sec: last?.ts ? Math.max(0, Math.round((now - n(last.ts, now)) / 1000)) : null,
        last_error: state.last_error || last?.message || '',
        binance_backoff_reason: binanceBackoffReason || '',
        binance_backoff_level: binanceBackoffLevel || 0,
        binance_backoff_remaining_sec: Math.max(0, Math.ceil((binanceBackoffUntil - now) / 1000)),
        ws_only_mode_remaining_sec: Math.max(0, Math.ceil((wsOnlyModeUntil - now) / 1000)),
        recent_errors: recentLog
    };
}

function recordApiError(details: any = {}) {
    const t = Date.now();
    state.api_errors.push(t);
    state.api_errors = state.api_errors.filter((x: number) => t - x < 10 * 60 * 1000);

    if (!Array.isArray(state.api_error_log)) state.api_error_log = [];
    const item = {
        ts: t,
        time: new Date(t).toISOString(),
        stage: details.stage || '',
        path: details.path || '',
        method: details.method || '',
        status: details.status ?? null,
        code: details.code ?? null,
        base_url: details.base_url || '',
        is_rate_limit: !!details.is_rate_limit,
        message: compactApiErrorMessage(details.message || details.error || details.reason || state.last_error || ''),
        backoff_reason: details.backoff_reason || binanceBackoffReason || '',
        backoff_level: details.backoff_level || 0,
        backoff_until: binanceBackoffUntil || 0,
        ws_only_mode_until: wsOnlyModeUntil || 0
    };
    state.api_error_log.push(item);
    state.api_error_log = state.api_error_log
        .filter((e: any) => t - n(e?.ts, 0) < 10 * 60 * 1000)
        .slice(-100);

    if (state.api_errors.length >= CONFIG.MAX_API_ERRORS_10M) {
        setKillSwitch('too_many_api_errors');
    }
}

function logTrade(event: any) {
    state.trade_log.push({ ts: Date.now(), ...event });
    if (state.trade_log.length > 500) state.trade_log = state.trade_log.slice(-500);
}

function makePositionId(symbol: string, side: string, entryPrice: number, entryTime: number, strategyName: string): string {
    const cleanSymbol = String(symbol || '').toUpperCase();
    const cleanSide = String(side || '').toLowerCase();
    const cleanStrategy = String(strategyName || 'unknown');
    const t = Number(entryTime || Date.now());
    const px = Number(entryPrice || 0).toFixed(8);
    return `${cleanSymbol}:${cleanSide}:${cleanStrategy}:${t}:${px}`;
}

function hasCompletedPosition(positionId: any): boolean {
    const id = String(positionId || '').trim();
    return !!id && Array.isArray(state.completed_position_ids) && state.completed_position_ids.includes(id);
}

function markCompletedPosition(positionId: string) {
    if (!positionId) return;
    if (!Array.isArray(state.completed_position_ids)) state.completed_position_ids = [];
    if (!state.completed_position_ids.includes(positionId)) state.completed_position_ids.push(positionId);
    if (state.completed_position_ids.length > 1000) state.completed_position_ids = state.completed_position_ids.slice(-1000);
}

function logDuplicateCloseIgnored(symbol: string, side: string, price: number, reason: string, positionId: string, details: any = {}) {
    state.duplicate_close_ignored_count = n(state.duplicate_close_ignored_count, 0) + 1;
    logTrade({
        event: 'duplicate_close_ignored',
        symbol,
        side,
        price,
        reason,
        position_id: positionId,
        details,
        count_as_bot_trade: false,
        count_as_completed_trade: false
    });
    console.warn(`[CLOSE IDEMPOTENCY] Ignored duplicate close for ${symbol} position=${positionId} reason=${reason}`);
    saveRuntimeState();
}

function getCompletedTradeStats() {
    const trades = Array.isArray(state.completed_trades) ? state.completed_trades : [];
    const wins = trades.filter((t: any) => n(t.pnl, 0) > 0).length;
    const losses = trades.filter((t: any) => n(t.pnl, 0) < 0).length;
    const flats = trades.filter((t: any) => n(t.pnl, 0) === 0).length;
    const realized = trades.reduce((sum: number, t: any) => sum + n(t.pnl, 0), 0);
    const winrate = trades.length ? (wins / trades.length) * 100 : 0;
    return {
        completed: trades.length,
        wins,
        losses,
        flats,
        realized_pnl: realized,
        winrate_pct: parseFloat(winrate.toFixed(2)),
        consecutive_losses: state.consecutive_losses,
        duplicate_close_ignored_count: n(state.duplicate_close_ignored_count, 0),
        last_completed_trades: trades.slice(-20)
    };
}

function recordOpenTrade(symbol: string, side: string, price: number, qty: number, strategyName: string, score: number, regime: string, costs: any, source: string = "bot", positionId: string = '') {
    state.open_prices_by_symbol.set(symbol, price);
    if (source !== "exchange_sync") {
        state.stats.opens++;
        state.last_entry_side = side;
    }
    logTrade({
        event: 'open',
        symbol,
        side,
        price,
        score,
        qty,
        regime,
        strategy: strategyName,
        costs,
        source,
        count_as_bot_trade: source !== "exchange_sync",
        position_id: positionId || makePositionId(symbol, side, price, Date.now(), strategyName)
    });
    saveRuntimeState();
}

function recordCloseTrade(
    symbol: string,
    side: string,
    price: number,
    qty: number,
    grossPnl: number,
    netPnl: number,
    reason: string,
    strategyName: string,
    regime: string,
    costs: any,
    closeRatio: number = 1.0,
    source: string = "bot",
    positionId: string = '',
    isFinalClose: boolean = closeRatio >= 1.0,
    completedNetPnl: number = netPnl,
    completedGrossPnl: number = grossPnl
) {
    const countAsBotTrade = source !== "exchange_sync";

    if (countAsBotTrade) {
        state.total_pnl += netPnl;
        state.stats.close_events = n(state.stats.close_events, 0) + 1;
        state.stats.realized_pnl += netPnl;

        // Win/loss/flats and consecutive loss streak must be completed-position based,
        // not close-event based. Partial reductions and partial TP events still affect
        // realized PnL, but they do not count as standalone wins/losses.
        if (isFinalClose) {
            state.stats.closes++;
            if (completedNetPnl > 0) {
                state.stats.wins++;
            } else if (completedNetPnl < 0) {
                state.stats.losses++;
            } else {
                state.stats.flats++;
            }
            state.consecutive_losses = completedNetPnl < 0 ? state.consecutive_losses + 1 : 0;

            if (!Array.isArray(state.completed_trades)) state.completed_trades = [];
            state.completed_trades.push({
                ts: Date.now(),
                position_id: positionId,
                symbol,
                side,
                strategy: strategyName,
                regime,
                pnl: completedNetPnl,
                gross_pnl: completedGrossPnl,
                close_reason: reason
            });
            if (state.completed_trades.length > 500) state.completed_trades = state.completed_trades.slice(-500);
            markCompletedPosition(positionId);
        }
    }

    logTrade({
        event: 'close',
        symbol,
        side,
        price,
        reason,
        pnl: netPnl,
        gross_pnl: grossPnl,
        completed_position_pnl: isFinalClose ? completedNetPnl : null,
        completed_position_gross_pnl: isFinalClose ? completedGrossPnl : null,
        ratio: closeRatio,
        is_final_close: isFinalClose,
        position_id: positionId,
        regime,
        strategy: strategyName,
        costs,
        source,
        count_as_bot_trade: countAsBotTrade,
        count_as_completed_trade: countAsBotTrade && isFinalClose
    });
    saveRuntimeState();
}

function safeMean(xs: number[]) {
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

function pearson(a: number[], b: number[]) {
    const n = Math.min(a.length, b.length);
    if (n < 8) return 0;
    const x = a.slice(-n), y = b.slice(-n);
    const mx = safeMean(x), my = safeMean(y);
    let num = 0, dx = 0, dy = 0;
    for (let i = 0; i < n; i++) {
        const vx = x[i] - mx, vy = y[i] - my;
        num += vx * vy; dx += vx * vx; dy += vy * vy;
    }
    return dx && dy ? num / Math.sqrt(dx * dy) : 0;
}

function isSymbolActive(symbol: string): boolean {
    const sym = symbol.toUpperCase();
    if (state.symbol && state.symbol.toUpperCase() === sym) return true;
    if (state.open_positions && state.open_positions.has(sym)) return true;
    if (state.multi_coin_slots && state.multi_coin_slots.some((s: any) => s.symbol.toUpperCase() === sym)) return true;
    return false;
}

async function fetchOrderBook(symbol: string, limit = 100) {
    const key = `${symbol}_${limit}`;
    const cached = orderbookCache.get(key);
    const staleLimit = isSymbolActive(symbol) ? CONFIG.ORDERBOOK_STALE_MS : 45000;
    if (cached && Date.now() - cached.ts < staleLimit) return cached.data;
    try {
        const data = await fetchBinancePublic(`/fapi/v1/depth?symbol=${symbol}&limit=${limit}`);
        orderbookCache.set(key, { ts: Date.now(), data });
        return data;
    } catch (e) {
        return null;
    }
}

async function getOrderbookSignals(symbol: string) {
    const ob = await fetchOrderBook(symbol, 50);
    if (!ob?.bids?.length || !ob?.asks?.length) return { imbalance: 0, spread_pct: 0, wall_bias: 0 };
    const bidVol = ob.bids.slice(0, 10).reduce((s: number, [p, q]: any) => s + parseFloat(q), 0);
    const askVol = ob.asks.slice(0, 10).reduce((s: number, [p, q]: any) => s + parseFloat(q), 0);
    const bestBid = parseFloat(ob.bids[0][0]);
    const bestAsk = parseFloat(ob.asks[0][0]);
    const mid = (bestBid + bestAsk) / 2;
    return {
        imbalance: (bidVol - askVol) / Math.max(1, bidVol + askVol),
        spread_pct: ((bestAsk - bestBid) / mid) * 100,
        wall_bias: bidVol > askVol ? 1 : -1
    };
}

function regimeClassifier(parts: any, ob: any) {
    const trend = parts.ema_gap > 0.001 && parts.adx > 20;
    const meanRev = parts.bb_width < 0.01 && parts.adx < 18;
    const breakout = parts.is_squeezing && parts.volume_spike;
    if (trend && ob.imbalance > 0.08) return 'trend_long';
    if (trend && ob.imbalance < -0.08) return 'trend_short';
    if (breakout) return 'breakout';
    if (meanRev) return 'mean_reversion';
    return 'neutral';
}

function regimeRiskMultiplier(regime: string) {
    if (regime === 'breakout') return 1.15;
    if (regime === 'trend_long' || regime === 'trend_short') return 1.05;
    if (regime === 'mean_reversion') return 0.75;
    return 0.6;
}

function getModelEvalSampleCount(): number {
    return Array.isArray(state.model_eval_log)
        ? state.model_eval_log.filter((x: any) => x.source === 'trade_outcome').slice(-CONFIG.MODEL_DECAY_WINDOW).length
        : 0;
}

function getCompletedTradeCount(): number {
    if (Array.isArray(state.completed_trades)) return state.completed_trades.length;
    return n(state.stats?.closes, 0);
}

function isMlWarmupComplete(): boolean {
    return (
        getCompletedTradeCount() >= CONFIG.ML_WARMUP_MIN_COMPLETED_TRADES &&
        getModelEvalSampleCount() >= CONFIG.ML_WARMUP_MIN_EVAL_SAMPLES
    );
}

function getModelEvalScore() {
    const xs = state.model_eval_log
        .filter((x: any) => x.source === 'trade_outcome')
        .slice(-CONFIG.MODEL_DECAY_WINDOW);
    if (xs.length < CONFIG.ML_WARMUP_MIN_EVAL_SAMPLES) return null;
    const acc = safeMean(xs.map((x: any) => x.correct ? 1 : 0));
    return acc;
}

/**
 * ML skor katkı ağırlığını olgunluğa göre döndürür (0.0 - 1.5).
 * ML ASLA kapanmaz; sadece skora etkisi olgunlukla orantılıdır.
 *
 *   trades < SHADOW(20)        → 0.0  (saf shadow)
 *   SHADOW..FULL (20-50)       → 0.0→FULL doğrusal rampa
 *   trades >= FULL(50):
 *       acc >= GOOD(0.55)      → FULL (1.5)
 *       acc GOOD..MIN          → FULL * 0.5
 *       acc < MIN(0.48)        → 0.0 (olgun ama güvenilmez → decay devreye girer)
 *       acc null (yetersiz örnek) → rampa değeri korunur
 */
function getMlScoreWeight(): number {
    if (!modelLoaded || state.model_trainings <= 0) return 0;

    const trades = getCompletedTradeCount();
    const full   = CONFIG.ML_MATURITY_FULL_TRADES;
    const shadow = CONFIG.ML_MATURITY_SHADOW_TRADES;
    const W      = CONFIG.ML_SCORE_WEIGHT_FULL;

    // 1. Saf shadow dönemi — hiç katkı yok
    if (trades < shadow) return 0;

    // 2. Rampa dönemi (20-50 trade) — doğrusal artış
    if (trades < full) {
        const ramp = (trades - shadow) / Math.max(1, full - shadow); // 0..1
        return W * ramp;
    }

    // 3. Olgun dönem (50+ trade) — accuracy'ye göre
    const acc = getModelEvalScore();
    if (acc === null) return W * 0.5;            // örnek az ama olgun → temkinli
    if (acc >= CONFIG.ML_ACC_GOOD) return W;     // iyi → tam ağırlık
    if (acc >= CONFIG.ML_ACC_MIN)  return W * 0.5; // orta → yarı
    return 0;                                    // kötü → katkı yok (decay ayrı tetiklenir)
}

/** İnsan-okunur olgunluk fazı (loglama/cockpit için) */
function getMlMaturityPhase(): string {
    if (!modelLoaded || state.model_trainings <= 0) return 'no_model';
    const trades = getCompletedTradeCount();
    if (trades < CONFIG.ML_MATURITY_SHADOW_TRADES) return 'shadow';
    if (trades < CONFIG.ML_MATURITY_FULL_TRADES)   return 'ramping';
    const acc = getModelEvalScore();
    if (acc === null) return 'mature_low_samples';
    if (acc >= CONFIG.ML_ACC_GOOD) return 'mature_trusted';
    if (acc >= CONFIG.ML_ACC_MIN)  return 'mature_cautious';
    return 'mature_decayed';
}

enum KillSwitchState {
    OFF = "OFF",
    SOFT = "SOFT",
    MEDIUM = "MEDIUM",
    HARD = "HARD"
}

type KillSwitchDetails = {
    level: KillSwitchState;
    hard_block: boolean;
    size_mult: number;
    reasons: string[];
    diagnostics?: any;
};

function getCurrentEquity(): number {
    return getTradingEquity();
}

function getDailyDrawdownPct(): number {
    return currentDrawdownPct();
}

function isDataHealthy(): boolean {
    return state.ws_online === true;
}

function isModelCritical(): boolean {
    if (state.model_trainings <= 0) return false;
    if (!isMlWarmupComplete()) return false;
    const acc = getModelEvalScore();
    return acc !== null && acc < CONFIG.MODEL_DECAY_MIN_ACCURACY;
}

function isModelDecayCandidate(): boolean {
    if (state.model_trainings <= 0) return false;
    const acc = getModelEvalScore();
    return acc !== null && acc < CONFIG.MODEL_DECAY_MIN_ACCURACY;
}

function isMlWarmupSuppressingModelHardKill(parts: any = {}): boolean {
    return (
        !isMlWarmupComplete() &&
        (isModelDecayCandidate() || (parts?.tf_confidence !== undefined && parts.tf_confidence < 0.30))
    );
}

function clearStaleModelDecayKillSwitchIfSafe(context: string = 'runtime'): boolean {
    const reason = String(state.kill_switch_reason || '');
    if (state.kill_switch === true && reason.startsWith('model_decay') && !isModelCritical()) {
        console.log(`[SAFETY] Clearing stale model_decay kill switch (${context}). ml_warmup_complete=${isMlWarmupComplete()} model_accuracy=${getModelEvalScore() ?? 'null'} completed_trades=${getCompletedTradeCount()} eval_samples=${getModelEvalSampleCount()}`);
        state.kill_switch = false;
        state.kill_switch_reason = '';
        saveRuntimeState();
        return true;
    }
    return false;
}

type KillSwitchResetHealth = {
    ok: boolean;
    blockers: string[];
    resettable_reasons: string[];
    data_healthy: boolean;
    ws_online: boolean;
    model_critical: boolean;
    model_accuracy: number | null;
    min_required_accuracy: number;
    ml_warmup_complete: boolean;
    ml_completed_trades: number;
    ml_min_completed_trades: number;
    ml_eval_samples: number;
    ml_min_eval_samples: number;
    model_decay_candidate: boolean;
    consecutive_losses: number;
    kill_switch_reason: string;
    last_error: string;
};

function getKillSwitchResetHealth(): KillSwitchResetHealth {
    const modelAccuracy = getModelEvalScore();
    const dataHealthy = isDataHealthy();
    const modelCritical = isModelCritical();
    const blockers: string[] = [];
    const resettableReasons: string[] = [];

    // Reset must only be blocked by operational/data integrity failures.
    // Performance/model reasons are exactly what manual reset is meant to clear.
    if (!dataHealthy) blockers.push('data_or_ws_unhealthy');

    if (modelCritical) resettableReasons.push('model_decay');
    if (state.consecutive_losses > 0) resettableReasons.push('loss_streak');
    if (state.kill_switch_reason) resettableReasons.push(state.kill_switch_reason);

    return {
        ok: blockers.length === 0,
        blockers,
        resettable_reasons: [...new Set(resettableReasons)],
        data_healthy: dataHealthy,
        ws_online: state.ws_online === true,
        model_critical: modelCritical,
        model_accuracy: modelAccuracy,
        min_required_accuracy: CONFIG.MODEL_DECAY_MIN_ACCURACY,
        ml_warmup_complete: isMlWarmupComplete(),
        ml_completed_trades: getCompletedTradeCount(),
        ml_min_completed_trades: CONFIG.ML_WARMUP_MIN_COMPLETED_TRADES,
        ml_eval_samples: getModelEvalSampleCount(),
        ml_min_eval_samples: CONFIG.ML_WARMUP_MIN_EVAL_SAMPLES,
        model_decay_candidate: isModelDecayCandidate(),
        consecutive_losses: state.consecutive_losses,
        kill_switch_reason: state.kill_switch_reason || '',
        last_error: state.last_error || ''
    };
}

function buildKillSwitchDiagnostics(parts: any, level: KillSwitchState, reasons: string[], sizeMult: number) {
    const dd = getDailyDrawdownPct();
    const modelAccuracy = getModelEvalScore();
    return {
        level,
        hard_block: level === KillSwitchState.HARD,
        size_mult: sizeMult,
        reasons: [...new Set(reasons || [])],
        state_kill_switch: state.kill_switch === true,
        state_kill_switch_reason: state.kill_switch_reason || '',
        data_healthy: isDataHealthy(),
        ws_online: state.ws_online === true,
        model_critical: isModelCritical(),
        model_accuracy: modelAccuracy,
        min_required_accuracy: CONFIG.MODEL_DECAY_MIN_ACCURACY,
        ml_warmup_complete: isMlWarmupComplete(),
        ml_completed_trades: getCompletedTradeCount(),
        ml_min_completed_trades: CONFIG.ML_WARMUP_MIN_COMPLETED_TRADES,
        ml_eval_samples: getModelEvalSampleCount(),
        ml_min_eval_samples: CONFIG.ML_WARMUP_MIN_EVAL_SAMPLES,
        model_decay_candidate: isModelDecayCandidate(),
        model_decay_warmup_suppressed: !isMlWarmupComplete() && isModelDecayCandidate(),
        tf_confidence_warmup_suppressed: !isMlWarmupComplete() && parts?.tf_confidence !== undefined && parts.tf_confidence < 0.30,
        ml_warmup_suppressing_hard_kill: isMlWarmupSuppressingModelHardKill(parts),
        consecutive_losses: state.consecutive_losses,
        max_consecutive_losses: CONFIG.MAX_CONSECUTIVE_LOSSES,
        daily_drawdown_pct: parseFloat(dd.toFixed(6)),
        max_daily_drawdown_pct: CONFIG.MAX_DRAWDOWN_DAILY,
        max_total_drawdown_pct: CONFIG.MAX_DRAWDOWN_TOTAL,
        api_error_count: state.api_errors?.length || 0,
        max_api_errors_10m: CONFIG.MAX_API_ERRORS_10M,
        api_error_details: getApiErrorDetails(),
        last_error: state.last_error || '',
        tf_confidence: parts?.tf_confidence ?? null,
        mtf_score: parts?.mtf_score ?? null,
        is_squeezing: parts?.is_squeezing ?? null,
        volume_ratio: parts?.volume_ratio ?? null,
        triggered_checks: {
            data_or_ws_unhealthy: !isDataHealthy(),
            max_consecutive_losses: state.consecutive_losses >= CONFIG.MAX_CONSECUTIVE_LOSSES,
            daily_drawdown_limit: dd >= CONFIG.MAX_DRAWDOWN_DAILY,
            total_drawdown_limit: dd >= CONFIG.MAX_DRAWDOWN_TOTAL,
            api_error_limit: (state.api_errors?.length || 0) >= CONFIG.MAX_API_ERRORS_10M,
            model_decay_critical: isModelCritical(),
            model_decay_warmup_suppressed: !isMlWarmupComplete() && isModelDecayCandidate(),
            tf_confidence_critical: isMlWarmupComplete() && parts?.tf_confidence !== undefined && parts.tf_confidence < 0.30,
            tf_confidence_warmup_suppressed: !isMlWarmupComplete() && parts?.tf_confidence !== undefined && parts.tf_confidence < 0.30,
            mtf_score_critical: parts?.mtf_score !== undefined && parts.mtf_score < -0.5,
            loss_streak_medium: state.consecutive_losses >= 2,
            drawdown_medium: dd >= 1.5,
            tf_confidence_medium: parts?.tf_confidence !== undefined && parts.tf_confidence < 0.40,
            mtf_score_medium: parts?.mtf_score !== undefined && parts.mtf_score < -0.35,
            squeeze_volume_medium: !!parts?.is_squeezing && n(parts?.volume_ratio, 1) < 0.50,
            tf_confidence_soft: parts?.tf_confidence !== undefined && parts.tf_confidence < 0.50,
            adx_soft: parts?.adx !== undefined && parts.adx < 15,
            squeeze_volume_soft: !!parts?.is_squeezing && n(parts?.volume_ratio, 1) < 0.70
        }
    };
}

function withKillSwitchDiagnostics(level: KillSwitchState, hardBlock: boolean, sizeMult: number, reasons: string[], parts: any): KillSwitchDetails {
    const uniqueReasons = [...new Set(reasons || [])];
    return {
        level,
        hard_block: hardBlock,
        size_mult: sizeMult,
        reasons: uniqueReasons,
        diagnostics: buildKillSwitchDiagnostics(parts || {}, level, uniqueReasons, sizeMult)
    };
}

function getKillSwitchDetails(parts: any): KillSwitchDetails {
    const dd = getDailyDrawdownPct();
    const reasons: string[] = [];

    if (!isDataHealthy()) reasons.push('data_or_ws_unhealthy');
    if (state.consecutive_losses >= CONFIG.MAX_CONSECUTIVE_LOSSES) reasons.push('max_consecutive_losses');
    if (dd >= CONFIG.MAX_DRAWDOWN_DAILY) reasons.push('daily_drawdown_limit');
    if (dd >= CONFIG.MAX_DRAWDOWN_TOTAL) reasons.push('total_drawdown_limit');
    if ((state.api_errors?.length || 0) >= CONFIG.MAX_API_ERRORS_10M) reasons.push('api_error_limit');
    if (isModelCritical()) reasons.push('model_decay_critical');
    if (isMlWarmupComplete() && parts?.tf_confidence !== undefined && parts.tf_confidence < 0.30) reasons.push('tf_confidence_critical');
    if (parts?.mtf_score !== undefined && parts.mtf_score < -0.5) reasons.push('mtf_score_critical');

    if (reasons.length > 0) {
        return withKillSwitchDiagnostics(KillSwitchState.HARD, true, 0, reasons, parts);
    }

    const mediumReasons: string[] = [];
    if (state.consecutive_losses >= 2) mediumReasons.push('loss_streak_medium');
    if (dd >= 1.5) mediumReasons.push('drawdown_medium');
    if (!isMlWarmupComplete() && isModelDecayCandidate()) mediumReasons.push('model_decay_warmup_suppressed');
    if (!isMlWarmupComplete() && parts?.tf_confidence !== undefined && parts.tf_confidence < 0.30) mediumReasons.push('tf_confidence_warmup_suppressed');
    if (parts?.tf_confidence !== undefined && parts.tf_confidence < 0.40) mediumReasons.push('tf_confidence_medium');
    if (parts?.mtf_score !== undefined && parts.mtf_score < -0.35) mediumReasons.push('mtf_score_medium');
    if (parts?.is_squeezing && n(parts?.volume_ratio, 1) < 0.50) mediumReasons.push('squeeze_volume_medium');

    if (mediumReasons.length > 0) {
        return withKillSwitchDiagnostics(
            KillSwitchState.MEDIUM,
            false,
            KILL_SWITCH_MEDIUM_SIZE_MULT,
            mediumReasons,
            parts
        );
    }

    const softReasons: string[] = [];
    if (parts?.tf_confidence !== undefined && parts.tf_confidence < 0.50) softReasons.push('tf_confidence_soft');
    if (parts?.adx !== undefined && parts.adx < 15) softReasons.push('adx_soft');
    if (parts?.is_squeezing && n(parts?.volume_ratio, 1) < 0.70) softReasons.push('squeeze_volume_soft');

    if (softReasons.length > 0) {
        return withKillSwitchDiagnostics(
            KillSwitchState.SOFT,
            false,
            KILL_SWITCH_SOFT_SIZE_MULT,
            softReasons,
            parts
        );
    }

    return withKillSwitchDiagnostics(KillSwitchState.OFF, false, 1.0, [], parts);
}

function getKillSwitchState(parts: any): KillSwitchState {
    return getKillSwitchDetails(parts).level;
}

function getKillSwitchRiskMultiplier(parts: any): number {
    return getKillSwitchDetails(parts).size_mult;
}

let lastKillSwitchLogAt = 0;
let lastKillSwitchReasonLogged = '';

function checkSystemGuardrails(): boolean {
    resetDailyIfNeeded();
    clearStaleModelDecayKillSwitchIfSafe('guardrails');

    const dd = getDailyDrawdownPct();
    if (dd >= CONFIG.MAX_DRAWDOWN_DAILY) setKillSwitch(`daily_drawdown_${dd.toFixed(2)}pct`);
    if (dd >= CONFIG.MAX_DRAWDOWN_TOTAL) setKillSwitch(`total_drawdown_${dd.toFixed(2)}pct`);

    if (state.consecutive_losses >= CONFIG.MAX_CONSECUTIVE_LOSSES) {
        setKillSwitch("consecutive_losses_limit");
    }

    if ((state.api_errors?.length || 0) >= CONFIG.MAX_API_ERRORS_10M) {
        setKillSwitch("too_many_api_errors");
    }

    // Model-decay can only arm the global kill switch after ML warmup.
    // Before warmup it is exposed as a medium/soft sizing diagnostic, not a hard stop.
    if (state.model_trainings > 0 && isModelCritical()) {
        setKillSwitch("model_decay");
    }

    if (!isDataHealthy()) {
        const now = Date.now();
        if (now - lastKillSwitchLogAt > 60000) {
            console.log(`[SAFETY] Temporary block: data or ws is currently unhealthy (ws=${state.ws_online}, last_error=${state.last_error})`);
            lastKillSwitchLogAt = now;
        }
        return false;
    }

    if (state.kill_switch) {
        const now = Date.now();
        if (state.kill_switch_reason !== lastKillSwitchReasonLogged || now - lastKillSwitchLogAt > 30000) {
            console.log(`[SAFETY] Active Kill Switch: ${state.kill_switch_reason}`);
            lastKillSwitchReasonLogged = state.kill_switch_reason;
            lastKillSwitchLogAt = now;
        }
        return false;
    }
    return true;
}

// ---------- PORTFÖY & DİNAMİK SEMBOL ----------
/**
 * Radar veya en yüksek skorlu coin adaylarını döndürür.
 */
function getTopRadarSymbols(count: number): string[] {
    const symbols: string[] = [];
    if (cachedRadar && cachedRadar.length > 0) {
        for (const item of cachedRadar) {
            if (item.symbol && !symbols.includes(item.symbol)) {
                symbols.push(item.symbol);
                if (symbols.length >= count) break;
            }
        }
    }
    const defaults = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT"];
    for (const d of defaults) {
        if (symbols.length >= count) break;
        if (!symbols.includes(d)) {
            symbols.push(d);
        }
    }
    return symbols.slice(0, count);
}
/**
 * Dinamik sembol listesini döndürür.
 * Eğer settings.trading.symbols boş değilse onu kullanır,
 * aksi takdirde radar önbelleğinden en yüksek skorlu 'count' kadar coin seçer.
 */
function getDynamicSymbols(count: number): string[] {
    if (settings.trading?.symbols && settings.trading.symbols.length > 0) {
        return normalizeSymbolList(settings.trading.symbols);
    }
    if (!cachedRadar || cachedRadar.length === 0) {
        return ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
    }
    const mapped = cachedRadar.slice(0, count).map((item: any) => item.symbol);
    return normalizeSymbolList(mapped);
}

/**
 * Açık olan tüm pozisyonların toplam güncel piyasa değerini hesaplar.
 */
function getTotalOpenPositionValue(): number {
    let total = 0;
    for (const [symbol, pos] of state.open_positions) {
        const currentPrice = getSymbolPrice(symbol) || n(pos.entry, 0);
        total += pos.qty * currentPrice;
    }
    return total;
}

/**
 * Yardımcı: coin için geçmiş dizisini al, yoksa oluştur.
 */
function getCoinHistory(map: Map<string, number[]>, symbol: string): number[] {
    if (!map.has(symbol)) map.set(symbol, []);
    return map.get(symbol)!;
}

interface DivergenceResult {
    bullish: boolean;
    bearish: boolean;
    hiddenBullish: boolean;
    hiddenBearish: boolean;
    score: number;
    reason: string;
}

function detectPriceRsiMacdDivergence(
    recentCandles: any[],
    rsiSeries: number[],
    macdHistSeries: number[]
): DivergenceResult {
    const result: DivergenceResult = {
        bullish: false,
        bearish: false,
        hiddenBullish: false,
        hiddenBearish: false,
        score: 0.0,
        reason: 'Insufficient data'
    };

    if (!recentCandles || recentCandles.length < 15 || !rsiSeries || rsiSeries.length < 15) {
        return result;
    }

    const len = Math.min(recentCandles.length, rsiSeries.length, macdHistSeries ? macdHistSeries.length : Infinity);
    if (len < 10) return result;

    const closes = recentCandles.slice(-len).map(c => Number(c.close || c[4]));
    const rsi = rsiSeries.slice(-len);
    const macd = macdHistSeries && macdHistSeries.length >= len ? macdHistSeries.slice(-len) : [];

    const isLocalLow = (i: number) => {
        if (i <= 1 || i >= len - 2) return false;
        return closes[i] < closes[i-1] && closes[i] < closes[i-2] && closes[i] < closes[i+1] && closes[i] < closes[i+2];
    };

    const isLocalHigh = (i: number) => {
        if (i <= 1 || i >= len - 2) return false;
        return closes[i] > closes[i-1] && closes[i] > closes[i-2] && closes[i] > closes[i+1] && closes[i] > closes[i+2];
    };

    const lows: number[] = [];
    const highs: number[] = [];

    for (let i = 2; i < len - 2; i++) {
        if (isLocalLow(i)) lows.push(i);
        if (isLocalHigh(i)) highs.push(i);
    }

    if (lows.length >= 2) {
        const p1 = lows[lows.length - 2];
        const p2 = lows[lows.length - 1];

        const price1 = closes[p1];
        const price2 = closes[p2];

        const rsi1 = rsi[p1];
        const rsi2 = rsi[p2];

        const macd1 = macd[p1] || 0;
        const macd2 = macd[p2] || 0;

        if (price2 < price1) {
            if (rsi2 > rsi1 && rsi2 < 45) {
                result.bullish = true;
                result.score += 0.8;
                result.reason = `Bullish RSI divergence (Price LL [${price1.toFixed(2)}->${price2.toFixed(2)}], RSI HL [${rsi1.toFixed(1)}->${rsi2.toFixed(1)}])`;
            }
            if (macd.length > 0 && macd2 > macd1 && macd2 < 0) {
                result.bullish = true;
                result.score += 0.6;
                result.reason = result.reason !== 'Insufficient data' ? result.reason + ' & MACD' : `Bullish MACD divergence`;
            }
        }

        if (price2 > price1) {
            if (rsi2 < rsi1 && rsi2 < 55) {
                result.hiddenBullish = true;
                result.score += 0.5;
                result.reason = `Hidden Bullish RSI divergence`;
            }
        }
    }

    if (highs.length >= 2) {
        const p1 = highs[highs.length - 2];
        const p2 = highs[highs.length - 1];

        const price1 = closes[p1];
        const price2 = closes[p2];

        const rsi1 = rsi[p1];
        const rsi2 = rsi[p2];

        const macd1 = macd[p1] || 0;
        const macd2 = macd[p2] || 0;

        if (price2 > price1) {
            if (rsi2 < rsi1 && rsi2 > 55) {
                result.bearish = true;
                result.score -= 0.8;
                result.reason = `Bearish RSI divergence (Price HH [${price1.toFixed(2)}->${price2.toFixed(2)}], RSI LH [${rsi1.toFixed(1)}->${rsi2.toFixed(1)}])`;
            }
            if (macd.length > 0 && macd2 < macd1 && macd2 > 0) {
                result.bearish = true;
                result.score -= 0.6;
                result.reason = result.reason !== 'Insufficient data' ? result.reason + ' & MACD' : `Bearish MACD divergence`;
            }
        }

        if (price2 < price1) {
            if (rsi2 > rsi1 && rsi2 > 45) {
                result.hiddenBearish = true;
                result.score -= 0.5;
                result.reason = `Hidden Bearish RSI divergence`;
            }
        }
    }

    if (result.score > 1.5) result.score = 1.5;
    if (result.score < -1.5) result.score = -1.5;

    if (result.reason === 'Insufficient data') {
        result.reason = 'No active divergence detected across recent pivots';
    }

    return result;
}

function getDivergenceStrategyState(strategyName: string) {
    if (!state.divergenceStatsByStrategy.has(strategyName)) {
        state.divergenceStatsByStrategy.set(strategyName, {
            hits: 0,
            misses: 0,
            total: 0,
            lastToggleAt: 0,
            enabled: true,
            rolling: [],
        });
    }
    return state.divergenceStatsByStrategy.get(strategyName)!;
}

function updateAdaptiveDivergenceGate(
    strategyName: string,
    params: any,
    divergence: any,
    tradeOutcome?: { win?: boolean; pnl?: number }
) {
    const st = getDivergenceStrategyState(strategyName);
    const now = Date.now();

    if (tradeOutcome) {
        st.total += 1;
        if (tradeOutcome.win) st.hits += 1;
        else st.misses += 1;
    }

    st.rolling.push({
        ts: now,
        result: tradeOutcome?.win ? 1 : tradeOutcome?.win === false ? -1 : 0,
        side: divergence.bullish ? 'long' : 'short',
        score: divergence.score || 0,
    });

    const windowSize = n(params.adaptive_divergence_window, 40);
    st.rolling = st.rolling
        .filter((x: any) => now - x.ts <= 24 * 60 * 60 * 1000)
        .slice(-windowSize);

    const minSamples = n(params.adaptive_divergence_min_samples, 12);
    const minHitRate = n(params.adaptive_divergence_min_hit_rate, 0.56);
    const openScore = n(params.adaptive_divergence_open_score, 0.62);
    const closeScore = n(params.adaptive_divergence_close_score, 0.45);
    const cooldownSec = n(params.adaptive_divergence_cooldown_sec, 300);

    const samples = st.rolling.filter((x: any) => x.result !== 0);
    if (samples.length < minSamples) return st.enabled;

    const hitRate = samples.filter((x: any) => x.result > 0).length / Math.max(1, samples.length);
    const avgAbsScore = samples.reduce((a: number, b: any) => a + Math.abs(b.score), 0) / Math.max(1, samples.length);

    const shouldEnable = hitRate >= openScore;
    const shouldDisable = hitRate <= closeScore;

    if (now - st.lastToggleAt < cooldownSec * 1000) return st.enabled;

    if (!st.enabled && shouldEnable && avgAbsScore >= 0.6) {
        st.enabled = true;
        st.lastToggleAt = now;
        console.log(`[ADAPTIVE-DIV] ${strategyName} ENABLED hitRate=${hitRate.toFixed(2)} avgScore=${avgAbsScore.toFixed(2)}`);
    } else if (st.enabled && shouldDisable) {
        st.enabled = false;
        st.lastToggleAt = now;
        console.log(`[ADAPTIVE-DIV] ${strategyName} DISABLED hitRate=${hitRate.toFixed(2)} avgScore=${avgAbsScore.toFixed(2)}`);
    }

    return st.enabled;
}

function getAdaptiveDivergenceWeight(strategyName: string, params: any): number {
    const st = getDivergenceStrategyState(strategyName);
    const base = n(params.divergence_weight, 1.0);

    if (!bool(params.use_adaptive_divergence_gate, false)) return base;

    const samples = st.rolling.filter((x: any) => x.result !== 0);
    if (samples.length < n(params.adaptive_divergence_min_samples, 12)) return base;

    const hitRate = samples.filter((x: any) => x.result > 0).length / Math.max(1, samples.length);

    if (hitRate >= 0.65) return base * 1.2;
    if (hitRate >= 0.56) return base * 1.0;
    if (hitRate >= 0.48) return base * 0.75;
    return base * 0.45;
}

function isAdaptiveDivergenceEnabled(strategyName: string, params: any): boolean {
    if (!bool(params.use_adaptive_divergence_gate, false)) {
        return bool(params.use_divergence_filter, false);
    }
    const st = getDivergenceStrategyState(strategyName);
    return st.enabled;
}

function getSymbolStrategyParams(symbol: string): { name: string; params: any } {
    const pos = state.open_positions.get(symbol.toUpperCase());
    const lockedName = pos?.locked_strategy || pos?.entry_strategy;
    const activeName = settings.trading?.active_strategy || '';
    let name = (lockedName && settings.strategies?.[lockedName])
        ? lockedName
        : activeName;
    if (name === 'auto_router_v833' || !settings.strategies?.[name]) {
        name = 'profit_hunter';
    }
    const params = settings.strategies?.[name] || {};
    return { name, params };
}

/**
 * Portföy limitleri dahilinde yeni bir pozisyon açılıp açılamayacağını kontrol eder.
 */
function canOpenNewPosition(equity: number): boolean {
    if (!checkSystemGuardrails()) {
        return false;
    }
    const maxOpen = settings.trading?.max_open_positions ?? 3;
    const maxRiskPct = settings.trading?.max_portfolio_risk_pct ?? 70;
    
    if (state.open_positions.size >= maxOpen) {
        console.log(`[PORTFOLIO] Max open positions (${maxOpen}) reached`);
        return false;
    }
    
    const totalValue = getTotalOpenPositionValue();
    const limit = equity * (maxRiskPct / 100);
    if (totalValue > limit) {
        console.log(`[PORTFOLIO] Portfolio risk limit reached (${totalValue.toFixed(2)} > ${limit.toFixed(2)})`);
        return false;
    }
    
    return true;
}

function netExposurePct(equity: number) {
    const total = getTotalOpenPositionValue();
    return equity > 0 ? (total / equity) * 100 : 0;
}

function baseCorrelationGate(symbol: string, equity: number) {
    const target = state.open_prices_by_symbol.get(symbol);
    if (!target) return true;
    if (netExposurePct(equity) > CONFIG.MAX_NET_EXPOSURE_PCT) return false;
    for (const [sym, pos] of state.open_positions.entries()) {
        if (sym === symbol) continue;
        const a = state.open_prices_by_symbol.get(sym);
        if (!a) continue;
        const corrKey = `${symbol}:${sym}`;
        let corr = symbolStatsCache.get(corrKey)?.corr;
        if (corr === undefined) {
            corr = 0;
            symbolStatsCache.set(corrKey, { ts: Date.now(), corr, beta: 0 });
        }
        if (Math.abs(corr) >= CONFIG.MAX_CORRELATION) return false;
    }
    return true;
}

// ---------- SETTINGS ----------
const DEFAULT_SETTINGS: any = {
    ok: true,
    version: 'v8.7.2-final-runtime-cleanup',
    ui_version: 'v8.7.2-final-runtime-cleanup',
    integrations: {
        binance: { api_key: "", api_secret: "", enable_testnet: false },
        telegram: { bot_token: "", chat_id: "", confirmation_mode: false },
        twitter: { bearer_token: "", enabled: false },
    },
    trading: { 
        active_strategy: "liquid_consensus", 
        symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "DOGEUSDT"], 
        paper_balance: 1000, 
        paper_only_lock: true,
        auto_strategy: false,
        multi_coin_mode: false,        // true: çoklu coin, false: tek coin
        max_open_positions: 3,         // aynı anda en fazla pozisyon
        max_portfolio_risk_pct: 70,    // toplam pozisyon değeri / equity <= %70
        dynamic_symbols: true,          // symbols boşsa radar otomatik seçer
        paper_exploration_mode: true,
        exploration_min_abs_score: 1.5,
        max_exploration_position_usdt: 25,
        max_exploration_positions: 1,
        soft_kill_switch_allows_exploration: true,
        ml_shadow_blocks_trade: false,
        v4_regime_gate: {
            enabled: true,
            direct: true,
            online_updater_enabled: true,
            kelly_enabled: true,
            risk_ceiling_mult: 1.0,
            risk_floor_mult: 0.25,
            kelly_min_mult: 0.35,
            kelly_max_mult: 1.0,
            confidence_risk_mult: 0.50,
            volatility_risk_mult: 0.70,
            liquidity_risk_mult: 0.75,
            drawdown_throttle_start_pct: 3.0,
            drawdown_throttle_step: 0.15,
            allow_vwap_relax: false,
            allow_volume_relax: false,
            allow_risk_increase: false,
            log_decisions: true
        },
        scalpmode: true,
        scalp_mode: true,
        scalpmaxholdminutes: 5,
        scalp_max_hold_minutes: 5,
        scalpreentrycooldownsec: 45,
        scalp_reentry_cooldown_sec: 45,
        scalplongthreshold: 2.35,
        scalp_long_threshold: 2.35,
        scalpshortthreshold: -2.35,
        scalp_short_threshold: -2.35,
        scalpminadx: 12,
        scalp_min_adx: 12,
        scalpminvolumeratio: 0.85,
        scalp_min_volume_ratio: 0.85,
        scalpminatrpct: 0.04,
        scalp_min_atr_pct: 0.04,
        scalptp1: 0.25,
        scalp_tp1: 0.25,
        scalptp2: 0.45,
        scalp_tp2: 0.45,
        scalptp3: 0.75,
        scalp_tp3: 0.75,
        scalpsl: 0.22,
        scalp_sl: 0.22,
        scalptrailing: 0.12,
        scalp_trailing: 0.12,
        scalppartialtpratio: 0.5,
        scalp_partial_tp_ratio: 0.5,
        scalpmaxspreadpct: 0.08,
        scalp_max_spread_pct: 0.08
    },
    strategies: {
        liquid_consensus: {
            enabled: true, long_threshold: 4.0, short_threshold: -4.0,
            risk_percent: 0.75, max_position_usdt: 150, min_position_usdt: 10,
            leverage: 3, tp1: 1.2, tp2: 2.5, tp3: 4.0, sl: 0.75, trailing: 0.35,
            min_adx: 20, min_volume_ratio: 0.7, min_atr_pct: 0.05,
            ml_confidence_min: 0.55, mtf_consensus_required: true,
            use_regime_filter: true, use_ml_filter: true, use_quality_filter: true,
            use_pullback_filter: false, use_candle_filter: true,
            use_partial_tp: true,      // Kademeli TP aktif
            partial_tp_ratio: 0.5,     // TP1'de %50 kapat
            use_grid_mode: true,
            grid_min_score_abs: 1.0,
            grid_max_score_abs: 2.5,
            grid_max_layers: 4,
            grid_step_atr_mult: 0.35,
            grid_take_profit_pct: 0.2,
            grid_stop_loss_pct: 0.6,
            grid_disable_on_adx: 24,
            grid_disable_on_mtf_abs: 0.35,
            grid_risk_mult: 0.65,
            grid_max_position_mult: 0.5,
            grid_portfolio_risk_pct: 40
        },
        profit_hunter: {
            enabled: true, long_threshold: 2.0, short_threshold: -2.0,
            risk_percent: 0.5, max_position_usdt: 100, min_position_usdt: 10,
            leverage: 3, tp1: 0.2, tp2: 0.4, tp3: 0.6, sl: 0.4, trailing: 0.15,
            min_adx: 12, min_volume_ratio: 1.2, min_atr_pct: 0.08,
            max_hold_minutes: 3, reentry_cooldown_sec: 20,
            use_ml_filter: false, use_regime_filter: false, use_quality_filter: true,
            use_pullback_filter: true, use_candle_filter: true,
            use_partial_tp: true, partial_tp_ratio: 0.5,
            use_grid_mode: true,
            grid_min_score_abs: 1.0,
            grid_max_score_abs: 2.2,
            grid_max_layers: 4,
            grid_step_atr_mult: 0.35,
            grid_take_profit_pct: 0.18,
            grid_stop_loss_pct: 0.55,
            grid_disable_on_adx: 24,
            grid_disable_on_mtf_abs: 0.35,
            grid_risk_mult: 0.6,
            grid_max_position_mult: 0.5,
            grid_portfolio_risk_pct: 40
        },
        profit_pivot: {
            enabled: true, long_threshold: 3.0, short_threshold: -3.0,
            risk_percent: 0.6, max_position_usdt: 120, min_position_usdt: 10,
            leverage: 3, tp1: 1.0, sl: 0.8, trailing: 0.3,
            min_adx: 15, min_volume_ratio: 0.6, min_atr_pct: 0.06,
            use_quality_filter: true, use_pullback_filter: false, use_candle_filter: true,
            use_partial_tp: true, partial_tp_ratio: 0.5,
            use_grid_mode: true,
            grid_min_score_abs: 1.0,
            grid_max_score_abs: 2.5,
            grid_max_layers: 4,
            grid_step_atr_mult: 0.4,
            grid_take_profit_pct: 0.22,
            grid_stop_loss_pct: 0.6,
            grid_disable_on_adx: 24,
            grid_disable_on_mtf_abs: 0.35,
            grid_risk_mult: 0.65,
            grid_max_position_mult: 0.55,
            grid_portfolio_risk_pct: 40
        },
        alpha_stalker: {
            enabled: true, long_threshold: 3.5, short_threshold: -3.5,
            risk_percent: 0.7, max_position_usdt: 130, min_position_usdt: 10,
            leverage: 3, tp1: 1.5, sl: 1.0, trailing: 0.4,
            min_adx: 22, min_volume_ratio: 0.8, min_atr_pct: 0.10,
            use_quality_filter: true, use_pullback_filter: false, use_candle_filter: true,
            use_partial_tp: true, partial_tp_ratio: 0.5
        },
        momentum_confluence: {
            enabled: true, long_threshold: 3.0, short_threshold: -3.0,
            risk_percent: 0.7, max_position_usdt: 140, min_position_usdt: 10,
            leverage: 3, tp1: 1.3, sl: 0.8, trailing: 0.3,
            min_adx: 18, min_volume_ratio: 0.7, min_atr_pct: 0.07,
            use_quality_filter: true, use_pullback_filter: false, use_candle_filter: true,
            use_partial_tp: true, partial_tp_ratio: 0.5
        },
        professional_adaptive: {
            enabled: true, long_threshold: 3.5, short_threshold: -3.5,
            risk_percent: 0.65, max_position_usdt: 150, min_position_usdt: 10,
            leverage: 3, tp1: 1.4, sl: 0.9, trailing: 0.35,
            min_adx: 16, min_volume_ratio: 0.6, min_atr_pct: 0.06,
            use_regime_router: true, use_quality_filter: true, use_pullback_filter: false, use_candle_filter: true,
            use_partial_tp: true, partial_tp_ratio: 0.5,
            use_grid_mode: true,
            grid_min_score_abs: 1.0,
            grid_max_score_abs: 2.5,
            grid_max_layers: 4,
            grid_step_atr_mult: 0.35,
            grid_take_profit_pct: 0.2,
            grid_stop_loss_pct: 0.6,
            grid_disable_on_adx: 24,
            grid_disable_on_mtf_abs: 0.35,
            grid_risk_mult: 0.65,
            grid_max_position_mult: 0.5,
            grid_portfolio_risk_pct: 40
        },
        multi_consensus_v823: {
            enabled: true, long_threshold: 4.0, short_threshold: -4.0,
            risk_percent: 0.5, max_position_usdt: 100, min_position_usdt: 10,
            leverage: 3, tp1: 1.0, sl: 0.7, trailing: 0.3,
            min_adx: 18, min_volume_ratio: 0.7, min_atr_pct: 0.06,
            min_consensus_groups: 2, min_signal_quality: 0.35,
            use_quality_filter: true, use_pullback_filter: false, use_candle_filter: true,
            use_partial_tp: true, partial_tp_ratio: 0.5,
            use_grid_mode: true,
            grid_min_score_abs: 1.0,
            grid_max_score_abs: 2.8,
            grid_max_layers: 4,
            grid_step_atr_mult: 0.35,
            grid_take_profit_pct: 0.2,
            grid_stop_loss_pct: 0.6,
            grid_disable_on_adx: 24,
            grid_disable_on_mtf_abs: 0.35,
            grid_risk_mult: 0.65,
            grid_max_position_mult: 0.5,
            grid_portfolio_risk_pct: 40
        },
        tensorflow_router_v833: {
            enabled: false,
            long_threshold: 3.5, short_threshold: -3.5,
            risk_percent: 0.6, max_position_usdt: 120, min_position_usdt: 10,
            leverage: 3, tp1: 1.2, sl: 0.8, trailing: 0.3,
            min_adx: 18, min_volume_ratio: 0.7, min_atr_pct: 0.06,
            mode: "shadow", min_confidence: 0.52, min_expected_R: 1.05,
            use_quality_filter: true, use_pullback_filter: false, use_candle_filter: true,
            use_partial_tp: true, partial_tp_ratio: 0.5,
            use_grid_mode: true,
            grid_min_score_abs: 1.0,
            grid_max_score_abs: 2.5,
            grid_max_layers: 4,
            grid_step_atr_mult: 0.35,
            grid_take_profit_pct: 0.2,
            grid_stop_loss_pct: 0.6,
            grid_disable_on_adx: 24,
            grid_disable_on_mtf_abs: 0.35,
            grid_risk_mult: 0.65,
            grid_max_position_mult: 0.5,
            grid_portfolio_risk_pct: 40
        }
    }
};

let settings = { ...DEFAULT_SETTINGS };

function checkIsLive(): boolean {
    const paperOnlyLock = settings.trading?.paper_only_lock !== false;
    const b = settings.integrations?.binance || {};
    const hasKey = !!(b.api_key || process.env.BINANCE_API_KEY || process.env.BINANCEAPIKEY);
    const hasSecret = !!(b.api_secret || process.env.BINANCE_API_SECRET || process.env.BINANCEAPISECRET);
    const wsOnline = state.ws_online === true;
    const killSwitch = state.kill_switch === true;
    const isBackoff = Date.now() < binanceBackoffUntil;
    return !paperOnlyLock && hasKey && hasSecret && wsOnline && !killSwitch && !isBackoff;
}

function getTradingEquity(unrealizedPnl: number = 0): number {
    const isLive = checkIsLive();
    if (isLive) {
        return n(state?.balance, 0) + unrealizedPnl;
    } else {
        return n(state?.balance, 1000) + n(state?.total_pnl, 0) + unrealizedPnl;
    }
}

const SETTINGS_FILE_PATH = './settings_saved.json';

function saveSettingsToFile() {
    try {
        const sanitized = secureConfig.sanitizeForDisk(settings);
        fs.writeFileSync(SETTINGS_FILE_PATH, JSON.stringify(sanitized, null, 2), 'utf-8');
    } catch (e: any) {
        console.error("Settings save error:", e.message);
    }
}

function mergeDeep(base: any, patch: any): any {
    if (Array.isArray(base) || Array.isArray(patch)) return patch ?? base;
    if (typeof base !== 'object' || base === null) return patch ?? base;
    if (typeof patch !== 'object' || patch === null) return base;
    const out: any = { ...base };
    for (const k of Object.keys(patch)) {
        out[k] = mergeDeep(base[k], patch[k]);
    }
    return out;
}

function loadSettingsFromFile() {
    try {
        if (fs.existsSync(SETTINGS_FILE_PATH)) {
            const fileData = fs.readFileSync(SETTINGS_FILE_PATH, 'utf-8');
            const parsed = JSON.parse(fileData);
            const hydrated = secureConfig.hydrateFromDisk(parsed);
            settings = mergeDeep(DEFAULT_SETTINGS, hydrated);
        } else {
            saveSettingsToFile();
        }
    } catch (e: any) {
        console.error("Settings load error:", e.message);
    }
}

loadSettingsFromFile();
reconcileStrategyConflict();
initAutoRouter();

// ---------- TENSORFLOW MODEL ----------
let entryModel: tf.LayersModel | null = null;
let modelLoaded = false;

function nodeFileSystemHandler(modelDir: string) {
    return {
        save: async (modelArtifacts: any) => {
            if (!fs.existsSync(modelDir)) {
                fs.mkdirSync(modelDir, { recursive: true });
            }
            const weightsBuffer = modelArtifacts.weightData ? Buffer.from(modelArtifacts.weightData) : null;
            const modelJson: any = {
                modelTopology: modelArtifacts.modelTopology,
                format: modelArtifacts.format,
                generatedBy: modelArtifacts.generatedBy,
                convertedBy: modelArtifacts.convertedBy,
                trainingConfig: modelArtifacts.trainingConfig,
                weightsManifest: [{
                    paths: ['./weights.bin'],
                    weights: modelArtifacts.weightSpecs
                }]
            };
            fs.writeFileSync(path.join(modelDir, 'model.json'), JSON.stringify(modelJson, null, 2));
            if (weightsBuffer) {
                fs.writeFileSync(path.join(modelDir, 'weights.bin'), weightsBuffer);
            }
            return {
                modelArtifactsInfo: {
                    dateSaved: new Date(),
                    modelTopologyType: 'JSON' as const,
                    modelTopologyBytes: JSON.stringify(modelArtifacts.modelTopology).length,
                    weightSpecsBytes: JSON.stringify(modelArtifacts.weightSpecs).length,
                    weightDataBytes: weightsBuffer ? weightsBuffer.length : 0,
                }
            };
        },
        load: async () => {
            const modelJsonPath = path.join(modelDir, 'model.json');
            const weightsBinPath = path.join(modelDir, 'weights.bin');
            if (!fs.existsSync(modelJsonPath)) {
                throw new Error(`Model file not found: ${modelJsonPath}`);
            }
            const modelJson = JSON.parse(fs.readFileSync(modelJsonPath, 'utf8'));
            const weightsBuffer = fs.existsSync(weightsBinPath) ? fs.readFileSync(weightsBinPath) : null;
            const modelArtifacts: any = {
                modelTopology: modelJson.modelTopology,
                format: modelJson.format,
                generatedBy: modelJson.generatedBy,
                convertedBy: modelJson.convertedBy,
                trainingConfig: modelJson.trainingConfig,
            };
            if (weightsBuffer) {
                modelArtifacts.weightData = weightsBuffer.buffer.slice(
                    weightsBuffer.byteOffset,
                    weightsBuffer.byteOffset + weightsBuffer.byteLength
                );
                if (modelJson.weightsManifest && modelJson.weightsManifest[0]) {
                    modelArtifacts.weightSpecs = modelJson.weightsManifest[0].weights;
                }
            }
            return modelArtifacts;
        }
    };
}

const ENTRY_FEATURE_COUNT = 12;
const ENTRY_MODEL_DIR = './models/entry_model_v2';

function clamp(v: number, min = -1, max = 1): number {
    return Math.max(min, Math.min(max, v));
}

function normalizeEntryFeatures(parts: any, mtf: any): number[] {
    return [
        clamp(n(parts.rsi) / 100, 0, 1),
        clamp(n(parts.adx) / 50, 0, 1),
        clamp(n(parts.volume_ratio) / 5, 0, 1),
        clamp(n(parts.atr_pct) / 5, 0, 1),
        clamp(n(mtf?.score) / 2, -1, 1),
        clamp(n(parts.macd_hist), -1, 1),
        clamp(n(parts.ema_gap), -1, 1),
        clamp(n(parts.bb_width), 0, 1),
        clamp(n(parts.stoch_k) / 100, 0, 1),
        clamp(n(parts.divergence_score), -1, 1),
        clamp(n(parts.ob_imbalance), -1, 1),
        clamp(n(parts.cvd_delta) / 1000, -1, 1),
    ];
}

function ensureFeatureCount(features: number[]): number[] {
    const xs = Array.isArray(features) ? features.slice(0, ENTRY_FEATURE_COUNT) : [];
    while (xs.length < ENTRY_FEATURE_COUNT) xs.push(0);
    return xs;
}

async function provisionModelsIfMissing() {
    if (!fs.existsSync(path.join(ENTRY_MODEL_DIR, 'model.json'))) {
        fs.mkdirSync(ENTRY_MODEL_DIR, { recursive: true });
        const model = tf.sequential();
        model.add(tf.layers.dense({ units: 16, activation: 'relu', inputShape: [ENTRY_FEATURE_COUNT] }));
        model.add(tf.layers.dense({ units: 8, activation: 'relu' }));
        model.add(tf.layers.dense({ units: 1, activation: 'sigmoid' }));
        model.compile({ optimizer: 'adam', loss: 'binaryCrossentropy', metrics: ['accuracy'] });
        await model.save(nodeFileSystemHandler(ENTRY_MODEL_DIR));
    }
}

async function loadModel() {
    await provisionModelsIfMissing();
    try {
        entryModel = await tf.loadLayersModel(nodeFileSystemHandler(ENTRY_MODEL_DIR));
        entryModel.compile({ optimizer: 'adam', loss: 'binaryCrossentropy', metrics: ['accuracy'] });
        modelLoaded = true;
    } catch { /* ignore */ }
}

async function mlPredict(features: number[]): Promise<number> {
    if (!entryModel) return 0.5;
    try {
        const xs = ensureFeatureCount(features);
        const input = tf.tensor2d([xs], [1, ENTRY_FEATURE_COUNT]);
        const prob = (await (entryModel.predict(input) as tf.Tensor).data())[0];
        input.dispose();
        return prob;
    } catch { return 0.5; }
}

async function maybeEvaluateModel(features: number[], label: number) {
    const xs = ensureFeatureCount(features);
    const pred = await mlPredict(xs);
    appendModelEvaluation({
        source: 'shadow_window',
        predicted: pred,
        label,
        correct: (pred >= 0.5 ? 1 : 0) === label
    });
    saveRuntimeState();
}

function appendModelEvaluation(record: any) {
    state.model_eval_log.push({
        ts: Date.now(),
        ...record
    });
    if (state.model_eval_log.length > CONFIG.MODEL_DECAY_WINDOW * 3) {
        state.model_eval_log = state.model_eval_log.slice(-CONFIG.MODEL_DECAY_WINDOW * 3);
    }
}

function appendMlTradeOutcome(record: any) {
    state.ml_trade_outcomes.push({ ts: Date.now(), ...record });
    if (state.ml_trade_outcomes.length > 500) {
        state.ml_trade_outcomes = state.ml_trade_outcomes.slice(-500);
    }
}

async function trainModel() {
    if (!entryModel || state.training_samples.length === 0) return;
    const xsData = state.training_samples.map((s: any) => ensureFeatureCount(s.features));
    const ysData = state.training_samples.map((s: any) => [s.label]);
    
    const xs = tf.tensor2d(xsData, [xsData.length, ENTRY_FEATURE_COUNT]);
    const ys = tf.tensor2d(ysData, [ysData.length, 1]);
    
    if (!entryModel.optimizer) {
        entryModel.compile({ optimizer: 'adam', loss: 'binaryCrossentropy', metrics: ['accuracy'] });
    }
    await entryModel.fit(xs, ys, { epochs: 20, batchSize: 8, shuffle: true });
    await entryModel.save(nodeFileSystemHandler(ENTRY_MODEL_DIR));
    state.model_trainings++;
    saveRuntimeState();
    if (state.training_samples.length > 200) state.training_samples = state.training_samples.slice(-200);
    xs.dispose(); ys.dispose();
}

async function addTrainingSample(features: number[], label: number, strategy: string = '', meta: any = {}) {
    state.training_samples.push({
        ts: Date.now(),
        features: ensureFeatureCount(features),
        label,
        strategy,
        meta
    });
    if (state.training_samples.length > 1000) {
        state.training_samples = state.training_samples.slice(-1000);
    }
    if (state.training_samples.length >= CONFIG.TRAINING_SAMPLE_THRESHOLD) {
        await trainModel();
    } else {
        saveRuntimeState();
    }
}

async function recordMlTradeOutcome(pos: any, symbol: string, strategyName: string, regime: string, grossPnl: number, netPnl: number, reason: string) {
    try {
        const features = pos.entry_features
            ? ensureFeatureCount(pos.entry_features)
            : (pos.entry_parts && pos.entry_mtf ? normalizeEntryFeatures(pos.entry_parts, pos.entry_mtf) : null);
        if (!features) return;

        const label = netPnl > 0 ? 1 : 0;
        const predicted = Number.isFinite(pos.entry_ml_prediction)
            ? Number(pos.entry_ml_prediction)
            : Number(pos.entry_mlProb ?? 0.5);
        const meta = {
            symbol,
            strategy: strategyName,
            regime,
            side: pos.side,
            entry_price: pos.entry,
            exit_reason: reason,
            entry_score: pos.entry_score,
            gross_pnl: grossPnl,
            net_pnl: netPnl,
            hold_ms: Date.now() - n(pos.entry_time, Date.now()),
            predicted
        };

        await addTrainingSample(features, label, strategyName, meta);
        appendModelEvaluation({
            source: 'trade_outcome',
            symbol,
            strategy: strategyName,
            regime,
            predicted,
            label,
            correct: (predicted >= 0.5 ? 1 : 0) === label,
            pnl: netPnl,
            reason
        });
        appendMlTradeOutcome(meta);
        console.log(`[ML OUTCOME] ${symbol} ${strategyName}/${regime} label=${label} pred=${predicted.toFixed(3)} pnl=${netPnl.toFixed(6)} reason=${reason}`);
        saveRuntimeState();
    } catch (e: any) {
        console.warn(`[ML OUTCOME] Failed to record trade outcome for ${symbol}: ${e?.message || e}`);
    }
}

// ---------- MTF & KLINES ----------
const mtfCache = new Map<string, any>();

let publicQueueChain = Promise.resolve();

async function fetchBinancePublic(path: string): Promise<any> {
    if (!canUseBinanceRest()) {
        // Enforce websocket and cached local data priorities. Under backoff, avoid hitting REST endpoints entirely.
        const cleanedPath = String(path || '').toLowerCase();
        
        if (cleanedPath.includes('/ticker/24hr') || cleanedPath.includes('/ticker/price')) {
            // Extract symbol if possible
            const match = path.match(/[?&]symbol=([^&]+)/i);
            const symbol = match ? match[1].toUpperCase() : (state.symbol || 'BTCUSDT');
            const symPrice = state.prices.get(symbol) || (symbol === state.symbol ? state.price : 0) || 65000;
            console.log(`[BACKOFF PATH FALLBACK] Intercepted ${path} request. Returning local live price ticker for ${symbol}: ${symPrice}`);
            return {
                symbol: symbol,
                lastPrice: String(symPrice),
                price: String(symPrice),
                priceChangePercent: "0",
                highPrice: String(symPrice * 1.01),
                lowPrice: String(symPrice * 0.99),
                quoteVolume: "250000000"
            };
        }
        
        if (cleanedPath.includes('/klines')) {
            const symMatch = path.match(/[?&]symbol=([^&]+)/i);
            const symbol = symMatch ? symMatch[1].toUpperCase() : (state.symbol || 'BTCUSDT');
            const intMatch = path.match(/[?&]interval=([^&]+)/i);
            const interval = intMatch ? intMatch[1] : '1m';
            const limMatch = path.match(/[?&]limit=([^&]+)/i);
            const limit = limMatch ? parseInt(limMatch[1]) : 100;
            const cacheArr = klineCache.get(symbol)?.[interval] || [];
            console.log(`[BACKOFF PATH FALLBACK] Intercepted klines fetch for ${symbol} ${interval}. Returning cached ${cacheArr.length} elements.`);
            return cacheArr.slice(-limit).map(k => [
                k.time,
                String(k.open),
                String(k.high),
                String(k.low),
                String(k.close),
                String(k.volume),
                k.time + 59999,
                "0",
                1,
                "0",
                "0",
                "0"
            ]);
        }
        
        if (cleanedPath.includes('/depth')) {
            const symMatch = path.match(/[?&]symbol=([^&]+)/i);
            const symbol = symMatch ? symMatch[1].toUpperCase() : (state.symbol || 'BTCUSDT');
            const key = `${symbol}_50`;
            const cached = orderbookCache.get(key);
            console.log(`[BACKOFF PATH FALLBACK] Intercepted depth fetch for ${symbol}. Returning cached/local depth structure.`);
            if (cached) return cached.data;
            const price = state.prices.get(symbol) || (symbol === state.symbol ? state.price : 0) || 65000;
            return {
                bids: [[String(price * 0.999), "1.0"]],
                asks: [[String(price * 1.001), "1.0"]]
            };
        }

        if (cleanedPath.includes('/premiumindex')) {
            const symMatch = path.match(/[?&]symbol=([^&]+)/i);
            const symbol = symMatch ? symMatch[1].toUpperCase() : (state.symbol || 'BTCUSDT');
            console.log(`[BACKOFF PATH FALLBACK] Intercepted premiumIndex fetch for ${symbol}. Returning mock/default funding rate.`);
            return {
                symbol: symbol,
                markPrice: String(state.prices.get(symbol) || state.price || 65000),
                indexPrice: String(state.prices.get(symbol) || state.price || 65000),
                lastFundingRate: "0.00010000",
                interestRate: "0.00010000",
                nextFundingTime: Date.now() + 8 * 3600 * 1000,
                time: Date.now()
            };
        }

        throw new Error(`Binance Public API under rate limit backoff.`);
    }

    return new Promise((resolve, reject) => {
        publicQueueChain = publicQueueChain
            .then(async () => {
                if (!canUseBinanceRest()) {
                    throw new Error(`Binance Public API under rate limit backoff.`);
                }
                const domains = [
                    'https://fapi.binance.com',
                    'https://fapi1.binance.com',
                    'https://fapi2.binance.com',
                    'https://fapi3.binance.com'
                ];
                let lastError: any = null;
                for (const domain of domains) {
                    try {
                        const res = await fetch(`${domain}${path}`, { signal: AbortSignal.timeout(6000) });
                        if (!res.ok) {
                            if (res.status === 429 || res.status === 418) {
                                const backoffDuration = res.status === 418 ? 15 * 60 * 1000 : 5 * 60 * 1000;
                                setBinanceBackoff(backoffDuration, `public_error_${res.status}`);
                            }
                            throw new Error(`Status ${res.status}`);
                        }
                        const data = await res.json();
                        markBinanceRestSuccess();
                        // Space out requests inside the chain by 350ms to keep a healthy pace
                        await new Promise(r => setTimeout(r, 350));
                        return data;
                    } catch (e: any) {
                        lastError = e;
                        const msg = String(e.message || e).toLowerCase();
                        if (msg.includes("too many requests") || msg.includes("banned") || msg.includes("418") || msg.includes("429")) {
                            const backoffDuration = msg.includes("418") || msg.includes("banned") ? 15 * 60 * 1000 : 5 * 60 * 1000;
                            setBinanceBackoff(backoffDuration, 'public_catch_error');
                        }
                    }
                }
                throw lastError || new Error(`All public fallbacks failed for path: ${path}`);
            })
            .then(resolve)
            .catch(reject);
    });
}

// ---------- WS KLINE STREAMS ----------
const klineCache = new Map<string, { [interval: string]: any[] }>();
const activeSubscriptions = new Set<string>();
const activeFetches = new Set<string>();
const lastKlineFetchTime = new Map<string, number>();

let klineWs: WebSocket | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let isConnecting = false;

// Global rate limited send queue
const wsSendQueue: { method: string; params: string[]; id: number }[] = [];
let wsQueueTimer: NodeJS.Timeout | null = null;
const MAX_WS_MESSAGES_PER_SECOND = 3;
const WS_QUEUE_INTERVAL_MS = Math.floor(1000 / MAX_WS_MESSAGES_PER_SECOND); // 333 ms

function enqueueWsControlMessage(method: string, params: string[]) {
    if (params.length === 0) return;
    
    // Deduplicate same params to avoid duplicate subscription messages queued
    const paramsStr = JSON.stringify(params);
    const exists = wsSendQueue.some(q => q.method === method && JSON.stringify(q.params) === paramsStr);
    if (exists) {
        console.log(`[WS QUEUE] Duplicate or identical ${method} message for params already in queue. Skipping.`);
        return;
    }
    
    wsSendQueue.push({
        method,
        params,
        id: Date.now() + wsSendQueue.length
    });
    
    startWsQueueProcessor();
}

function startWsQueueProcessor() {
    if (wsQueueTimer) return;
    
    wsQueueTimer = setInterval(() => {
        if (!klineWs || klineWs.readyState !== WebSocket.OPEN) {
            return;
        }
        
        if (wsSendQueue.length === 0) {
            clearInterval(wsQueueTimer!);
            wsQueueTimer = null;
            return;
        }
        
        const msg = wsSendQueue.shift();
        if (msg) {
            try {
                console.log(`[WS QUEUE SEND] Sending ${msg.method} for ${msg.params.length} streams (id: ${msg.id})`);
                klineWs.send(JSON.stringify(msg));
            } catch (err: any) {
                console.error(`[WS QUEUE ERROR] Failed to send WS message:`, err.message);
                wsSendQueue.unshift(msg); // re-queue to retry
            }
        }
    }, WS_QUEUE_INTERVAL_MS);
}

function getWsUrl(): string {
    const binanceSettings = settings.integrations?.binance || {};
    const enableTestnet = !!binanceSettings.enable_testnet;
    return enableTestnet ? 'wss://fstream.binancefuture.com/ws' : 'wss://fstream.binance.com/ws';
}

function initKlinesWebSocket() {
    if (klineWs || isConnecting) return;
    isConnecting = true;
    
    const wsUrl = getWsUrl();
    console.log(`[WS] Connecting to Binance kline websocket: ${wsUrl}`);
    
    try {
        klineWs = new WebSocket(wsUrl);
    } catch (e: any) {
        console.error(`[WS ERROR] Creation failed:`, e.message);
        isConnecting = false;
        scheduleReconnect();
        return;
    }
    
    klineWs.on('open', () => {
        console.log(`[WS] Connection opened successfully`);
        isConnecting = false;
        state.ws_online = true;
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        
        // WS reconnect: Clear previously queued or pending subscribes to prevent spamming
        wsSendQueue.length = 0;
        pendingSubscriptions.clear();
        if (pendingSubTimeout) {
            clearTimeout(pendingSubTimeout);
            pendingSubTimeout = null;
        }
        
        if (activeSubscriptions.size > 0 && klineWs && klineWs.readyState === WebSocket.OPEN) {
            const streamsArray = Array.from(activeSubscriptions);
            console.log(`[WS RECONNECT] Enqueueing ${streamsArray.length} active streams to rate-limited global queue:`, streamsArray);
            const batchSize = 50;
            for (let i = 0; i < streamsArray.length; i += batchSize) {
                const batch = streamsArray.slice(i, i + batchSize);
                enqueueWsControlMessage("SUBSCRIBE", batch);
            }
        }
    });
    
    klineWs.on('message', (data: WebSocket.Data) => {
        try {
            const payload = JSON.parse(data.toString());
            if (!payload) return;

            // Ensure our price_timestamps exists
            if (!state.price_timestamps) {
                state.price_timestamps = new Map<string, number>();
            }

            // FIX 8: Real-time bookTicker stream processing
            if (payload.e === 'bookTicker') {
                const symbol = payload.s;
                const bid = parseFloat(payload.b) || 0;
                const ask = parseFloat(payload.a) || 0;
                const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : (bid || ask || 0);

                if (!state.lastBookTicker) {
                    state.lastBookTicker = {};
                }
                state.lastBookTicker[symbol] = {
                    bid,
                    ask,
                    mid,
                    ts: Date.now()
                };

                // Real-time pricing can utilize high-precision mid prices
                if (settings.trading?.multi_coin_mode) {
                    state.prices.set(symbol, mid);
                    state.price_timestamps.set(symbol, Date.now());
                } else if (symbol === state.symbol) {
                    state.price = mid;
                    state.price_timestamps.set(symbol, Date.now());
                }
            }
            else if (payload.e === 'kline') {
                const symbol = payload.s;
                const interval = payload.k.i;
                const k = payload.k;
                
                const klineObj = {
                    time: k.t,
                    open: parseFloat(k.o),
                    high: parseFloat(k.h),
                    low: parseFloat(k.l),
                    close: parseFloat(k.c),
                    volume: parseFloat(k.v)
                };
                
                if (!klineCache.has(symbol)) {
                    klineCache.set(symbol, {});
                }
                const symbolCache = klineCache.get(symbol)!;
                if (!symbolCache[interval]) {
                    symbolCache[interval] = [];
                }
                const cacheArr = symbolCache[interval];
                
                if (cacheArr.length === 0) {
                    cacheArr.push(klineObj);
                } else {
                    const lastItem = cacheArr[cacheArr.length - 1];
                    if (lastItem.time === k.t) {
                        cacheArr[cacheArr.length - 1] = klineObj;
                    } else if (k.t > lastItem.time) {
                        cacheArr.push(klineObj);
                        if (cacheArr.length > 500) {
                            cacheArr.shift();
                        }
                    }
                }
                
                // Çoklu coin fiyat takibi (bookTicker yoksa emniyet kemeri olarak kalır)
                if (!state.lastBookTicker?.[symbol]) {
                    if (settings.trading?.multi_coin_mode) {
                        state.prices.set(symbol, klineObj.close);
                        state.price_timestamps.set(symbol, Date.now());
                    } else if (symbol === state.symbol) {
                        state.price = klineObj.close;
                        state.price_timestamps.set(symbol, Date.now());
                    }
                }
            }
        } catch (e: any) {
            console.error(`[WS ERROR] Message handling failed:`, e.message);
        }
    });
    
    klineWs.on('close', () => {
        console.log(`[WS] Connection closed`);
        klineWs = null;
        isConnecting = false;
        state.ws_online = false;
        
        // Clean up queues & timers during reconnect to avoid memory leaks or spam triggers
        wsSendQueue.length = 0;
        pendingSubscriptions.clear();
        if (pendingSubTimeout) {
            clearTimeout(pendingSubTimeout);
            pendingSubTimeout = null;
        }
        if (wsQueueTimer) {
            clearInterval(wsQueueTimer);
            wsQueueTimer = null;
        }
        
        scheduleReconnect();
    });
    
    klineWs.on('error', (err: any) => {
        console.error(`[WS ERROR] Socket error:`, err.message || err);
        if (klineWs) {
            klineWs.close();
        }
    });
}

function scheduleReconnect() {
    if (reconnectTimer) return;
    console.log(`[WS] Scheduling reconnect in 8 seconds...`);
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        initKlinesWebSocket();
    }, 8000);
}

const pendingSubscriptions = new Set<string>();
let pendingSubTimeout: NodeJS.Timeout | null = null;

function subscribeToStream(symbol: string, interval: string) {
    const uSymbol = symbol.toUpperCase();
    if (!isValidFuturesSymbol(uSymbol)) {
        return;
    }
    const streamName1 = `${symbol.toLowerCase()}@kline_${interval}`;
    const streamName2 = `${symbol.toLowerCase()}@bookTicker`;
    
    let addedAny = false;
    [streamName1, streamName2].forEach(streamName => {
        if (!activeSubscriptions.has(streamName)) {
            activeSubscriptions.add(streamName);
            pendingSubscriptions.add(streamName);
            console.log(`[WS QUEUE] Queued stream for sub check: ${streamName}`);
            addedAny = true;
        }
    });

    if (addedAny && klineWs && klineWs.readyState === WebSocket.OPEN) {
        if (!pendingSubTimeout) {
            pendingSubTimeout = setTimeout(() => {
                const list = Array.from(pendingSubscriptions);
                pendingSubscriptions.clear();
                pendingSubTimeout = null;
                
                if (list.length > 0 && klineWs && klineWs.readyState === WebSocket.OPEN) {
                    console.log(`[WS] Batching subscription for ${list.length} pending streams:`, list);
                    const batchSize = 50;
                    for (let i = 0; i < list.length; i += batchSize) {
                        const batch = list.slice(i, i + batchSize);
                        enqueueWsControlMessage("SUBSCRIBE", batch);
                    }
                }
            }, 300);
        }
    }
}

async function fetchKlines(symbol: string, interval: string, limit = 100) {
    const uSymbol = symbol.toUpperCase();
    if (!isValidFuturesSymbol(uSymbol)) {
        console.warn(`[VALIDATION WARNING] Rejected Klines fetch for invalid futures symbol: ${uSymbol}`);
        return [];
    }
    
    initKlinesWebSocket();
    subscribeToStream(uSymbol, interval);
    
    if (!klineCache.has(uSymbol)) {
        klineCache.set(uSymbol, {});
    }
    const symbolCache = klineCache.get(uSymbol)!;
    if (!symbolCache[interval]) {
        symbolCache[interval] = [];
    }
    const cacheArr = symbolCache[interval];
    
    const getIntervalMs = (inv: string): number => {
        const val = parseInt(inv.slice(0, -1)) || 1;
        const unit = inv.slice(-1);
        if (unit === 'm') return val * 60 * 1000;
        if (unit === 'h') return val * 60 * 60 * 1000;
        if (unit === 'd') return val * 24 * 60 * 60 * 1000;
        return 60 * 1000;
    };
    
    const intervalMs = getIntervalMs(interval);
    const now = Date.now();
    const lockKey = `${uSymbol}_${interval}`;
    
    if (!canUseBinanceRest() || now < binanceBackoffUntil) {
        return cacheArr.slice(-limit);
    }
    
    const hasEnoughData = cacheArr.length >= limit;
    const isStale = cacheArr.length > 0 && (now - cacheArr[cacheArr.length - 1].time > 2.5 * intervalMs);
    
    // Check last fetch time to throttle REST fetches to minimum 5 minutes
    const lastFetch = lastKlineFetchTime.get(lockKey) || 0;
    const canFetch = (now - lastFetch > 300000);
    
    if ((!hasEnoughData || isStale) && canFetch) {
        if (!activeFetches.has(lockKey)) {
            lastKlineFetchTime.set(lockKey, now);
            activeFetches.add(lockKey);
            try {
                const finalLimit = Math.max(limit + 20, 100);
                const data = await fetchBinancePublic(`/fapi/v1/klines?symbol=${uSymbol}&interval=${interval}&limit=${finalLimit}`);
                const mapped = data.map((k: any) => ({
                    time: k[0], open: parseFloat(k[1]), high: parseFloat(k[2]),
                    low: parseFloat(k[3]), close: parseFloat(k[4]), volume: parseFloat(k[5])
                }));
                
                const incomingMap = new Map<number, any>();
                for (const item of mapped) {
                    incomingMap.set(item.time, item);
                }
                for (const item of cacheArr) {
                    incomingMap.set(item.time, item);
                }
                
                const sorted = Array.from(incomingMap.values()).sort((a, b) => a.time - b.time);
                const cleaned = sorted.filter(c => !isBadCandle(c));
                if (cleaned.length >= Math.min(limit, 20)) {
                    symbolCache[interval] = cleaned.slice(-500);
                    console.log(`[WS CACHE] Seeded ${cleaned.length} active candles via REST for ${uSymbol} ${interval}`);
                } else {
                    symbolCache[interval] = sorted.slice(-500);
                    console.log(`[WS CACHE WARNING] Low quality candles found for ${uSymbol} ${interval}, kept ${sorted.length} sorted unfiltered candles.`);
                }
            } catch (e: any) {
                console.error(`[WS CACHE ERROR] Seeding failed for ${uSymbol} ${interval}:`, e.message);
                if (cacheArr.length === 0) {
                    throw e;
                }
            } finally {
                activeFetches.delete(lockKey);
            }
        }
    }
    
    return symbolCache[interval].slice(-limit);
}

async function mtfScore(symbol: string) {
    const cached = mtfCache.get(symbol);
    if (cached && Date.now() - cached.ts < 60000) return cached;
    let scores: number[] = [], sides: string[] = [];
    for (const tfKey of CONFIG.MTF_TFS) {
        try {
            const klines = await fetchKlines(symbol, tfKey, 80);
            if (klines.length < 30) continue;
            const closes = klines.map((k: any) => k.close);
            const ma20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
            const last = closes[closes.length - 1];
            scores.push(last > ma20 ? 1 : last < ma20 ? -1 : 0);
            sides.push(last > ma20 ? 'long' : last < ma20 ? 'short' : 'neutral');
        } catch { }
    }
    if (scores.length === 0) return { score: 0, conflict: false, ts: Date.now() };
    let weighted = 0, totalW = 0;
    for (let i = 0; i < scores.length; i++) {
        const w = CONFIG.MTF_WEIGHTS[CONFIG.MTF_TFS[i]] || 0.25;
        weighted += scores[i] * w;
        totalW += w;
    }
    const avg = weighted / totalW;
    const conflict = (sides[sides.length - 1] === 'long' && sides[0] === 'short') || 
                    (sides[sides.length - 1] === 'short' && sides[0] === 'long');
    const result = { score: avg, conflict, ts: Date.now() };
    mtfCache.set(symbol, result);
    return result;
}

// ---------- ADAPTIVE ROUTER ----------
let _lastStrategyChange = 0;
const STRATEGY_CHANGE_COOLDOWN_MS = 5 * 60 * 1000; // 5 dakika

function _computeStrategyCandidate(parts: any, mtf: any, mlProb: number): string {
    const adx      = n(parts.adx,      0);
    const emaGap   = n(parts.ema_gap,  0);
    const atrPct   = n(parts.atr_pct,  0);
    const mtfScore = n(mtf?.score,     0);
    const volRatio = n(parts.volume_ratio, 1);
    const squeezing = !!parts.is_squeezing;

    // FIX B — Yön doğrulaması:
    // EMA gap ve MTF score'un işareti bize trendin yönünü verir.
    // ADX yalnızca trend gücünü ölçer — tek başına kullanmak yeterli değil.
    const emaDir  = emaGap > 0.001 ? 1 : emaGap < -0.001 ? -1 : 0;
    const mtfDir  = mtfScore > 0.1  ? 1 : mtfScore < -0.1  ? -1 : 0;
    // Yön skoru: EMA gap ve MTF aynı yöndeyse güçlü sinyal
    const dirScore = emaDir + mtfDir; // -2 güçlü aşağı, +2 güçlü yukarı, 0 belirsiz
    // ADX × yön = yönlü momentum gücü
    const adxDirectionBias = adx * (dirScore / 2); // -67 ile +67 arası

    // ── ML tabanlı seçim (SADECE model olgunsa) ───────────────────────────
    // FIX A: Olgunlaşmamış model rotasyona hükmetmesin. Shadow/ramp fazında
    // teknik göstergelere göre seç (aşağıdaki blok).
    if (state.model_trainings > 0 && getMlScoreWeight() >= CONFIG.ML_SCORE_WEIGHT_FULL * 0.66) {
        if (mlProb >= 0.70 && adxDirectionBias > 15 && volRatio > 0.8)
            return 'multi_consensus_v823';
        if (mlProb >= 0.70)
            return 'liquid_consensus';
        if (mlProb >= 0.60 && adx > 18 && Math.abs(adxDirectionBias) > 10)
            return 'professional_adaptive';
        if (mlProb >= 0.55)
            return 'momentum_confluence';
        if (mlProb <= 0.30 && adxDirectionBias < -10)
            // Güçlü aşağı trend — short pozisyon için alpha_stalker
            return 'alpha_stalker';
        if (mlProb <= 0.30)
            return 'alpha_stalker';
        return 'profit_hunter';
    }

    // ── ML yok — teknik göstergeler ────────────────────────────────────────

    // Güçlü trend: ADX > 22 VE yön netse
    if (adx > 22 && Math.abs(dirScore) >= 2 && volRatio > 0.8)
        return 'multi_consensus_v823';

    // FIX B: Yüksek ADX tek başına alpha_stalker seçmemeli
    // Önceki: if (adx > 25 && Math.abs(mtfScore) > 0.3) return 'alpha_stalker';
    // Yeni: ADX yüksek VE yön pozitifse alpha_stalker, değilse professional_adaptive
    if (adx > 25) {
        if (adxDirectionBias > 10) {
            // Güçlü yukarı trend — alpha_stalker uygun
            return 'alpha_stalker';
        } else if (adxDirectionBias < -10) {
            // Güçlü aşağı trend — short için alpha_stalker, long için uygun değil
            // Bot short da açabiliyorsa alpha_stalker, sadece long açıyorsa liquid_consensus
            console.log(`[ADAPTIVE] ADX=${adx.toFixed(1)} yüksek ama yön aşağı `
                + `(emaGap=${emaGap.toFixed(4)} mtf=${mtfScore.toFixed(2)}) `
                + `→ professional_adaptive (trend ters)`);
            return 'professional_adaptive';
        } else {
            // ADX yüksek ama yön belirsiz — temkinli strateji
            return 'momentum_confluence';
        }
    }

    // Orta trend + regime geçişi
    if (adx >= 18 && adx <= 25 && Math.abs(adxDirectionBias) > 8 && atrPct > 0.07)
        return 'professional_adaptive';

    // Pivot + orta ADX
    if (adx >= 14 && adx < 20 && atrPct > 0.05)
        return 'profit_pivot';

    // Squeeze
    if (squeezing && adx < 20)
        return 'profit_hunter';

    // Düşük ADX
    if (adx < 14)
        return 'profit_hunter';

    // Yüksek volatilite
    if (atrPct > 0.3)
        return 'liquid_consensus';

    return 'momentum_confluence';
}

function adaptiveRouter(parts: any, mtf: any, mlProb: number): string {
    const current = settings.trading?.active_strategy || '';

    // Pozisyon açıkken strateji değiştirme (önceki patch'ten)
    if (state.open_positions.size > 0) return current;

    // 5dk cooldown
    const now = Date.now();
    if (now - _lastStrategyChange < STRATEGY_CHANGE_COOLDOWN_MS) return current;

    const candidate = _computeStrategyCandidate(parts, mtf, mlProb);

    if (candidate !== current) {
        _lastStrategyChange = now;
        const adx     = n(parts.adx, 0);
        const emaGap  = n(parts.ema_gap, 0);
        const mtfScore = n(mtf?.score, 0);
        const emaDir  = emaGap > 0.001 ? 1 : emaGap < -0.001 ? -1 : 0;
        const mtfDir  = mtfScore > 0.1  ? 1 : mtfScore < -0.1  ? -1 : 0;
        const adxBias = adx * ((emaDir + mtfDir) / 2);
        console.log(
            `[ADAPTIVE] Strateji değişti: ${current} → ${candidate} `
            + `(adx=${adx.toFixed(1)} adxBias=${adxBias.toFixed(1)} `
            + `emaDir=${emaDir} mtfDir=${mtfDir} mtf=${mtfScore.toFixed(2)} ml=${mlProb.toFixed(2)})`
        );
    }
    return candidate;
}

// ---------- KALITE ÇARPANI & PULLBACK ----------
function atrPercentile(currentAtr: number, atrHistory: number[]): number {
    if (atrHistory.length === 0) return 0.5;
    const sorted = [...atrHistory].sort((a, b) => a - b);
    let rank = 0;
    for (let i = 0; i < sorted.length; i++) if (currentAtr >= sorted[i]) rank = i + 1;
    return rank / sorted.length;
}

function volumeTrend(volumeRatios: number[]): number {
    if (volumeRatios.length < 3) return 0;
    const recent = volumeRatios.slice(-3);
    return Math.tanh((recent[2] - recent[0]) / 3);
}

function mtfAlignmentStrength(mtfScore: number, mtfConflict: boolean): number {
    let strength = Math.abs(mtfScore);
    if (mtfConflict) strength *= 0.4;
    return Math.min(1, Math.max(0, strength));
}

function getPullbackBoost(parts: any, strategyParams: any, symbol?: string): number {
    if (strategyParams.use_pullback_filter !== true) return 0;
    const adx = n(parts.adx) || 0;
    const emaGap = n(parts.ema_gap) || 0;
    const rsi = n(parts.rsi) || 50;
    const macdHist = n(parts.macd_hist) || 0;
    // Coin bazlı geçmişler
    const currentSymbol = symbol || state.symbol || 'BTCUSDT';
    const emaHistory = getCoinHistory(state.emaGapHistory, currentSymbol);
    const rsiHistory = getCoinHistory(state.rsiHistory, currentSymbol);
    const macdHistory = getCoinHistory(state.macdHistHistory, currentSymbol);
    if (emaHistory.length < 4 || rsiHistory.length < 2 || macdHistory.length < 2) return 0;
    const prevEmaGap = emaHistory[emaHistory.length - 4];
    const prevRsi = rsiHistory[rsiHistory.length - 2];
    const prevMacdHist = macdHistory[macdHistory.length - 2];
    
    if (adx > 20 && emaGap > 0) {
        const isPullingBack = Math.abs(emaGap) < Math.abs(prevEmaGap) * 0.85;
        const rsiTurning = rsi > 30 && rsi < 55 && rsi > prevRsi;
        const macdTurning = macdHist > 0 && macdHist > prevMacdHist;
        if (isPullingBack && (rsiTurning || macdTurning)) return 1.5;
    }
    if (adx > 20 && emaGap < 0) {
        const isPullingBack = Math.abs(emaGap) < Math.abs(prevEmaGap) * 0.85;
        const rsiTurning = rsi > 45 && rsi < 70 && rsi < prevRsi;
        const macdTurning = macdHist < 0 && macdHist < prevMacdHist;
        if (isPullingBack && (rsiTurning || macdTurning)) return -1.5;
    }
    return 0;
}

function isMeanReversionStrategy(name: string): boolean {
    return CONFIG.MEAN_REVERSION_STRATEGIES.includes(name);
}

function getAdaptiveRiskProfile(strategyName: string, parts: any, mtf: any, score: number, strategyParams: any) {
    const baseRisk = strategyParams.risk_percent ?? CONFIG.RISK_PERCENT;
    const baseMaxPos = strategyParams.max_position_usdt ?? CONFIG.MAX_POSITION_USDT;
    const baseMaxOpen = settings.trading?.max_open_positions ?? 3;
    const basePortfolioRisk = settings.trading?.max_portfolio_risk_pct ?? 70;
    
    const useGridMode = strategyParams.use_grid_mode !== undefined ? strategyParams.use_grid_mode : true;
    const gridEnabled = isMeanReversionStrategy(strategyName) && useGridMode === true;
    
    // 1. Grid Enable Kuralları (allow_grid)
    let allowGrid = gridEnabled;
    let gridDisableReason = '';
    
    // Regime filter: Sideways (mean_reversion/neutral) or Controlled Trend only
    const regime = regimeClassifier(parts, { imbalance: 0 });
    const isSidewaysOrControlled = (regime === 'mean_reversion' || regime === 'neutral');
    if (!isSidewaysOrControlled) {
        allowGrid = false;
        gridDisableReason = 'unsuitable_regime_for_grid';
    }
    
    // ADX filter: ADX > 25 (or custom threshold)
    const adx = parts.adx || 0;
    const adxTh = strategyParams.grid_disable_on_adx || 25;
    if (adx > adxTh) {
        allowGrid = false;
        gridDisableReason = 'adx_trend_too_strong';
    }
    
    // TensorFlow Confidence: tf_confidence < 50%
    const mlProb = parts.ml_prob ?? 0.50;
    const tfConfidence = parts.is_bear_regime ? (1 - mlProb) : mlProb;
    if (tfConfidence < 0.50) {
        allowGrid = false;
        gridDisableReason = 'ml_confidence_too_low';
    }
    
    // Model Decay Check: If accuracy from getModelEvalScore is below 50%
    const modelAccuracy = getModelEvalScore();
    const isModelDecaying = modelAccuracy !== null && modelAccuracy < 0.50;
    if (isModelDecaying) {
        allowGrid = false;
        gridDisableReason = 'model_decay_active';
    }
    
    // Spread: spread_pct > 0.05
    if (parts.spread_pct && parts.spread_pct > 0.05) {
        allowGrid = false;
        gridDisableReason = 'wide_bid_ask_spread';
    }
    
    // Liquidity: volume_ratio < 0.5
    if (parts.volume_ratio !== undefined && parts.volume_ratio < 0.5) {
        allowGrid = false;
        gridDisableReason = 'unsatisfactory_liquidity';
    }
    
    // Breakout confirm conflict: volume spike + confirmed breakout close
    if (parts.volume_spike === 1 && parts.breakout_close_confirmed === true) {
        allowGrid = false;
        gridDisableReason = 'breakout_intensity_high';
    }
    
    // 2. Grid Yoğunluk Kuralları (get_grid_depth)
    let gridDepth = 1.0;
    if (regime === 'mean_reversion' || regime === 'neutral') {
        gridDepth = 1.0;
    } else {
        // Controlled minor trending
        gridDepth = 0.5;
    }
    
    if (parts.atr_pct && parts.atr_pct > 3.0) {
        gridDepth *= 0.7;
    }
    if (parts.volume_ratio !== undefined && parts.volume_ratio < 1.2) {
        gridDepth *= 0.8;
    }
    if (tfConfidence < 0.70) {
        gridDepth *= 0.6;
    }
    
    // Bound depth between 0 and 1
    gridDepth = Math.max(0.0, Math.min(gridDepth, 1.0));
    
    // If not allowed, grid mode is forced false and depth is 0
    const finalGridMode = allowGrid && gridDepth > 0;
    const finalLayers = finalGridMode ? Math.max(1, Math.round((strategyParams.grid_max_layers || 4) * gridDepth)) : 0;
    
    return {
        gridMode: finalGridMode,
        gridReason: !gridEnabled ? 'grid_configs_disabled' : (!allowGrid ? gridDisableReason : 'optimal_range_conditions'),
        gridDepth,
        risk_percent: finalGridMode ? baseRisk * (strategyParams.grid_risk_mult || 0.6) : baseRisk,
        max_position_usdt: finalGridMode ? baseMaxPos * (strategyParams.grid_max_position_mult || 0.5) : baseMaxPos,
        max_open_positions: finalGridMode ? Math.max(1, Math.min(baseMaxOpen, finalLayers)) : baseMaxOpen,
        max_portfolio_risk_pct: finalGridMode ? Math.min(basePortfolioRisk, strategyParams.grid_portfolio_risk_pct || 40) : basePortfolioRisk,
        grid_max_layers: finalLayers
    };
}

function shouldDisableGrid(parts: any, mtf: any): { shouldDisable: boolean; reason: string } {
    const regime = regimeClassifier(parts, { imbalance: 0 });
    // If regime becomes strong trending or breakout
    if (regime === 'trend_long' || regime === 'trend_short' || regime === 'breakout') {
        return { shouldDisable: true, reason: 'regime_transition_to_trend' };
    }
    // ADX filter: ADX > 30 (severe trending)
    if (parts.adx && parts.adx > 30) {
        return { shouldDisable: true, reason: 'adx_trend_intensity_limit' };
    }
    // Breakout close confirmed
    if (parts.breakout_close_confirmed === true) {
        return { shouldDisable: true, reason: 'breakout_intensity_high' };
    }
    // Model accuracy decay
    const modelAccuracy = getModelEvalScore();
    if (modelAccuracy !== null && modelAccuracy < 0.45) {
        return { shouldDisable: true, reason: 'model_accuracy_decay' };
    }
    if (parts.spread_pct && parts.spread_pct > 0.08) {
        return { shouldDisable: true, reason: 'excessive_bid_ask_spread' };
    }
    return { shouldDisable: false, reason: '' };
}

function buildGridLevels(symbol: string, price: number, atrPct: number, side: string, strategyParams: any, layers: number) {
    const stepPct = Math.max(0.05, (atrPct || 0.5) * (strategyParams.grid_step_atr_mult || 0.35) / 100);
    const tpPct = (strategyParams.grid_take_profit_pct || 0.18) / 100;
    const slPct = (strategyParams.grid_stop_loss_pct || 0.55) / 100;
    const levels: any[] = [];
    for (let i = 1; i <= layers; i++) {
        const offset = stepPct * i;
        const entry = roundPrice(symbol, side === 'long' ? price * (1 - offset) : price * (1 + offset));
        const tp = roundPrice(symbol, side === 'long' ? entry * (1 + tpPct) : entry * (1 - tpPct));
        const sl = roundPrice(symbol, side === 'long' ? entry * (1 - slPct) : entry * (1 + slPct));
        levels.push({ layer: i, entry, tp, sl });
    }
    return levels;
}

// ---------- RISK/POSITION SIZING ----------
function calculateQty(
    symbol: string,
    price: number,
    equity: number,
    atrPercent: number = 0.5,
    strategyParams?: any,
    parts?: any,
    mtf?: any,
    score?: number
): number {
    const riskPercent = strategyParams?.risk_percent ?? CONFIG.RISK_PERCENT;
    const maxPosUsdt = strategyParams?.max_position_usdt ?? CONFIG.MAX_POSITION_USDT;
    const minPosUsdt = strategyParams?.min_position_usdt ?? CONFIG.MIN_POSITION_USDT;
    const riskAmount = equity * (riskPercent / 100);
    const minStopDistance = Math.max(price * 0.001, 0.001);
    let stopDistance = price * (atrPercent / 100);
    if (stopDistance < minStopDistance) stopDistance = minStopDistance;
    let rawQty = riskAmount / stopDistance;
    let rounded = roundQty(symbol, rawQty);
    const positionValue = rounded * price;
    if (positionValue > maxPosUsdt) rounded = roundQty(symbol, maxPosUsdt / price);
    if (rounded * price < minPosUsdt) return 0;
    if (rounded * price > equity * 0.9) rounded = roundQty(symbol, (equity * 0.9) / price);

    // Apply the custom Perplexity sizing adjustment
    const modelAccuracy = getModelEvalScore();
    const model_decay = modelAccuracy !== null ? Math.max(0, 0.60 - modelAccuracy) : 0;

    const signal = {
        ml_prob: parts?.ml_prob ?? parts?.tf_confidence ?? 0.5,
        tf_confidence: parts?.tf_confidence ?? parts?.ml_prob ?? 0.5,
        volume_ratio: parts?.volume_ratio ?? 1.0,
        breakout_close_confirmed: parts?.breakout_close_confirmed !== undefined ? !!parts.breakout_close_confirmed : true,
        retest_ok: parts?.retest_ok !== undefined ? !!parts.retest_ok : true,
        is_bull_regime: parts?.is_bull_regime !== undefined ? !!parts.is_bull_regime : (mtf?.score > 0),
        is_bear_regime: parts?.is_bear_regime !== undefined ? !!parts.is_bear_regime : (mtf?.score < 0),
        adx: parts?.adx ?? 25,
        model_decay,
        cvd_delta: parts?.cvd_delta ?? 1,
        obv_slope: parts?.obv_slope ?? 1
    };

    const regime = mtf?.score > 0 ? "bull" : mtf?.score < 0 ? "bear" : "sideways";
    const stateLog = {
        baseSize: rounded,
        regime
    };

    const getRegimeMultiplier = (sig: any, st: any): number => {
        if (st.regime === "bull" && sig.is_bull_regime) return 1.0;
        if (st.regime === "bear" && sig.is_bear_regime) return 1.0;
        if (st.regime === "sideways") return 0.7;
        return 0.5;
    };

    const getStructureMultiplier = (sig: any): number => {
        if (!sig.breakout_close_confirmed && !sig.retest_ok) return 0.35;
        if (!sig.breakout_close_confirmed) return 0.55;
        if (!sig.retest_ok) return 0.65;
        return 1.0;
    };

    const getConfidenceMultiplier = (sig: any): number => {
        const raw = 0.5 * sig.ml_prob + 0.5 * sig.tf_confidence;
        return Math.max(0, Math.min(1, raw));
    };

    const getVolumeMultiplier = (sig: any): number => {
        if (sig.volume_ratio >= 1.5) return 1.1;
        if (sig.volume_ratio >= 1.0) return 1.0;
        if (sig.volume_ratio >= 0.7) return 0.8;
        return 0.65;
    };

    const getRiskMultiplier = (sig: any): number => {
        let mult = 1.0;
        if (sig.model_decay !== undefined && sig.model_decay > 0.35) {
            mult *= 0.4;
        } else if (sig.model_decay !== undefined && sig.model_decay > 0.25) {
            mult *= 0.7;
        }
        if (sig.adx < 20) mult *= 0.8;
        if (sig.cvd_delta < 0) mult *= 0.85;
        if (sig.obv_slope < 0) mult *= 0.85;
        return Math.max(0, Math.min(1, mult));
    };

    const getQualityScore = (sig: any): number => {
        const confidence = 0.5 * sig.ml_prob + 0.5 * sig.tf_confidence;
        const regimeScore = sig.is_bull_regime || sig.is_bear_regime ? 1.0 : 0.6;
        let structureScore = 1.0;
        if (!sig.breakout_close_confirmed && !sig.retest_ok) structureScore = 0.35;
        else if (!sig.breakout_close_confirmed) structureScore = 0.55;
        else if (!sig.retest_ok) structureScore = 0.65;
        const volumeScore = sig.volume_ratio >= 1.0 ? 1.0 : sig.volume_ratio >= 0.7 ? 0.7 : 0.4;

        return (
            0.30 * confidence +
            0.20 * regimeScore +
            0.20 * structureScore +
            0.15 * volumeScore +
            0.15 * Math.max(0, Math.min(1, sig.adx / 30))
        );
    };

    const getSizeFromScore = (sc: number): number => {
        if (sc < 0.40) return 0.0;
        if (sc < 0.50) return 0.10;
        if (sc < 0.58) return 0.20;
        if (sc < 0.65) return 0.35;
        if (sc < 0.72) return 0.50;
        if (sc < 0.80) return 0.75;
        return 1.0;
    };

    const qualityScore = getQualityScore(signal);
    const regimeMultiplier = getRegimeMultiplier(signal, stateLog);
    const structureMultiplier = getStructureMultiplier(signal);
    const confidenceMultiplier = getConfidenceMultiplier(signal);
    const volumeMultiplier = getVolumeMultiplier(signal);
    const riskMultiplier = getRiskMultiplier(signal);
    const sizeFromScore = getSizeFromScore(qualityScore);

    const finalMultiplier = Math.max(0, Math.min(1,
        regimeMultiplier *
        structureMultiplier *
        confidenceMultiplier *
        volumeMultiplier *
        riskMultiplier *
        sizeFromScore
    ));

    let finalQty = rounded * finalMultiplier;
    finalQty = roundQty(symbol, finalQty);

    // FIX 6: finalQty=0 olduğunda neden açılmadığı loglanmıyordu.
    // Her faktör artık ayrı ayrı görünür.
    const minUsdt = strategyParams?.min_position_usdt ?? CONFIG.MIN_POSITION_USDT;
    if (finalQty <= 0 || finalQty * price < minUsdt) {
        console.log(
            `[RISK SIZING] ${symbol}: REJECTED qty=${finalQty} `
            + `mult=${finalMultiplier.toFixed(4)} `
            + `regime=${regimeMultiplier} struct=${structureMultiplier.toFixed(2)} `
            + `conf=${confidenceMultiplier.toFixed(2)} vol=${volumeMultiplier} `
            + `risk=${riskMultiplier.toFixed(2)} scoreSize=${sizeFromScore}`
        );
        return 0;
    }
    console.log(
        `[RISK SIZING] ${symbol}: base=${rounded} -> final=${finalQty} `
        + `(mult=${finalMultiplier.toFixed(3)})`
    );

    return finalQty;
}

type PositionSizingDiagnostics = {
    symbol: string;
    price: number;
    equity: number;
    atr_percent: number;
    risk_percent: number;
    risk_amount_usdt: number;
    min_stop_distance: number;
    stop_distance: number;
    raw_qty_before_round: number;
    base_qty_after_round: number;
    base_notional_after_round: number;
    max_position_usdt: number;
    min_position_usdt: number;
    max_position_cap_applied: boolean;
    equity_cap_applied: boolean;
    rejected_before_final_multiplier: boolean;
    reject_reason_before_final_multiplier: string;
    signal: any;
    quality_score: number;
    multipliers: {
        regime: number;
        structure: number;
        confidence: number;
        volume: number;
        risk: number;
        score_size: number;
        final: number;
    };
    raw_final_qty_before_round: number;
    final_qty_after_round: number;
    final_notional_after_round: number;
    rejected_after_final_multiplier: boolean;
    reject_reason_after_final_multiplier: string;
    exchange_filters: any;
};

function getSymbolExchangeFilters(symbol: string) {
    const sym = String(symbol || '').toUpperCase();
    const info = symbolInfoCache.get(sym);
    return {
        cached: !!info,
        lot_precision: info?.lotPrecision ?? null,
        price_precision: info?.pricePrecision ?? null,
        quantity_precision: info?.quantityPrecision ?? null,
        price_precision_raw: info?.pricePrecisionRaw ?? null,
        lot_min_qty: info?.lotMinQty ?? null,
        lot_max_qty: info?.lotMaxQty ?? null,
        lot_step_size: info?.lotStepSize ?? null,
        market_min_qty: info?.marketMinQty ?? null,
        market_max_qty: info?.marketMaxQty ?? null,
        market_step_size: info?.marketStepSize ?? null,
        min_notional: info?.minNotional ?? null,
        status: info?.status ?? null,
        contract_type: info?.contractType ?? null
    };
}

function buildPositionSizingDiagnostics(
    symbol: string,
    price: number,
    equity: number,
    atrPercent: number = 0.5,
    strategyParams?: any,
    parts?: any,
    mtf?: any,
    score?: number
): PositionSizingDiagnostics {
    const riskPercent = strategyParams?.risk_percent ?? CONFIG.RISK_PERCENT;
    const maxPosUsdt = strategyParams?.max_position_usdt ?? CONFIG.MAX_POSITION_USDT;
    const minPosUsdt = strategyParams?.min_position_usdt ?? CONFIG.MIN_POSITION_USDT;
    const exchangeFilters = getSymbolExchangeFilters(symbol);
    const exchangeMinNotional = safeNum(exchangeFilters?.min_notional, 0);
    const riskAmount = equity * (riskPercent / 100);
    const minStopDistance = Math.max(price * 0.001, 0.001);
    let stopDistance = price * (atrPercent / 100);
    if (stopDistance < minStopDistance) stopDistance = minStopDistance;
    const rawQty = riskAmount / Math.max(stopDistance, 1e-12);
    let rounded = roundQty(symbol, rawQty);
    let maxPositionCapApplied = false;
    let equityCapApplied = false;
    const initialBaseNotional = rounded * price;
    if (initialBaseNotional > maxPosUsdt) {
        rounded = roundQty(symbol, maxPosUsdt / price);
        maxPositionCapApplied = true;
    }
    let baseNotional = rounded * price;
    let rejectedBeforeFinalMultiplier = false;
    let rejectReasonBeforeFinalMultiplier = '';
    if (exchangeMinNotional > 0 && baseNotional > 0 && baseNotional < exchangeMinNotional) {
        rejectedBeforeFinalMultiplier = true;
        rejectReasonBeforeFinalMultiplier = 'base_notional_below_exchange_min_notional';
    } else if (baseNotional < minPosUsdt) {
        rejectedBeforeFinalMultiplier = true;
        rejectReasonBeforeFinalMultiplier = 'base_notional_below_min_position_usdt';
    }
    if (baseNotional > equity * 0.9) {
        rounded = roundQty(symbol, (equity * 0.9) / price);
        equityCapApplied = true;
        baseNotional = rounded * price;
    }

    const modelAccuracy = getModelEvalScore();
    const model_decay = modelAccuracy !== null ? Math.max(0, 0.60 - modelAccuracy) : 0;
    const signal = {
        ml_prob: parts?.ml_prob ?? parts?.tf_confidence ?? 0.5,
        tf_confidence: parts?.tf_confidence ?? parts?.ml_prob ?? 0.5,
        volume_ratio: parts?.volume_ratio ?? 1.0,
        breakout_close_confirmed: parts?.breakout_close_confirmed !== undefined ? !!parts.breakout_close_confirmed : true,
        retest_ok: parts?.retest_ok !== undefined ? !!parts.retest_ok : true,
        is_bull_regime: parts?.is_bull_regime !== undefined ? !!parts.is_bull_regime : (mtf?.score > 0),
        is_bear_regime: parts?.is_bear_regime !== undefined ? !!parts.is_bear_regime : (mtf?.score < 0),
        adx: parts?.adx ?? 25,
        model_decay,
        cvd_delta: parts?.cvd_delta ?? 1,
        obv_slope: parts?.obv_slope ?? 1
    };

    const regime = mtf?.score > 0 ? 'bull' : mtf?.score < 0 ? 'bear' : 'sideways';
    const regimeMultiplier = regime === 'bull' && signal.is_bull_regime ? 1.0 : regime === 'bear' && signal.is_bear_regime ? 1.0 : regime === 'sideways' ? 0.7 : 0.5;
    const structureMultiplier = !signal.breakout_close_confirmed && !signal.retest_ok ? 0.35 : !signal.breakout_close_confirmed ? 0.55 : !signal.retest_ok ? 0.65 : 1.0;
    const confidenceMultiplier = Math.max(0, Math.min(1, 0.5 * signal.ml_prob + 0.5 * signal.tf_confidence));
    const volumeMultiplier = signal.volume_ratio >= 1.5 ? 1.1 : signal.volume_ratio >= 1.0 ? 1.0 : signal.volume_ratio >= 0.7 ? 0.8 : 0.65;
    let riskMultiplier = 1.0;
    if (signal.model_decay !== undefined && signal.model_decay > 0.35) {
        riskMultiplier *= 0.4;
    } else if (signal.model_decay !== undefined && signal.model_decay > 0.25) {
        riskMultiplier *= 0.7;
    }
    if (signal.adx < 20) riskMultiplier *= 0.8;
    if (signal.cvd_delta < 0) riskMultiplier *= 0.85;
    if (signal.obv_slope < 0) riskMultiplier *= 0.85;
    riskMultiplier = Math.max(0, Math.min(1, riskMultiplier));

    const confidence = 0.5 * signal.ml_prob + 0.5 * signal.tf_confidence;
    const regimeScore = signal.is_bull_regime || signal.is_bear_regime ? 1.0 : 0.6;
    const structureScore = !signal.breakout_close_confirmed && !signal.retest_ok ? 0.35 : !signal.breakout_close_confirmed ? 0.55 : !signal.retest_ok ? 0.65 : 1.0;
    const volumeScore = signal.volume_ratio >= 1.0 ? 1.0 : signal.volume_ratio >= 0.7 ? 0.7 : 0.4;
    const qualityScore = 0.30 * confidence + 0.20 * regimeScore + 0.20 * structureScore + 0.15 * volumeScore + 0.15 * Math.max(0, Math.min(1, signal.adx / 30));
    const scoreSize = qualityScore < 0.40 ? 0.0 : qualityScore < 0.50 ? 0.10 : qualityScore < 0.58 ? 0.20 : qualityScore < 0.65 ? 0.35 : qualityScore < 0.72 ? 0.50 : qualityScore < 0.80 ? 0.75 : 1.0;
    const finalMultiplier = Math.max(0, Math.min(1, regimeMultiplier * structureMultiplier * confidenceMultiplier * volumeMultiplier * riskMultiplier * scoreSize));
    const rawFinalQty = rounded * finalMultiplier;
    const finalQty = roundQty(symbol, rawFinalQty);
    const finalNotional = finalQty * price;
    let rejectedAfterFinalMultiplier = false;
    let rejectReasonAfterFinalMultiplier = '';
    if (!rejectedBeforeFinalMultiplier && finalQty <= 0) {
        rejectedAfterFinalMultiplier = true;
        rejectReasonAfterFinalMultiplier = 'final_qty_rounded_to_zero';
    } else if (!rejectedBeforeFinalMultiplier && exchangeMinNotional > 0 && finalNotional < exchangeMinNotional) {
        rejectedAfterFinalMultiplier = true;
        rejectReasonAfterFinalMultiplier = 'final_notional_below_exchange_min_notional';
    } else if (!rejectedBeforeFinalMultiplier && finalNotional < minPosUsdt) {
        rejectedAfterFinalMultiplier = true;
        rejectReasonAfterFinalMultiplier = 'final_notional_below_min_position_usdt';
    }

    return {
        symbol,
        price,
        equity,
        atr_percent: atrPercent,
        risk_percent: riskPercent,
        risk_amount_usdt: riskAmount,
        min_stop_distance: minStopDistance,
        stop_distance: stopDistance,
        raw_qty_before_round: rawQty,
        base_qty_after_round: rounded,
        base_notional_after_round: baseNotional,
        max_position_usdt: maxPosUsdt,
        min_position_usdt: minPosUsdt,
        max_position_cap_applied: maxPositionCapApplied,
        equity_cap_applied: equityCapApplied,
        rejected_before_final_multiplier: rejectedBeforeFinalMultiplier,
        reject_reason_before_final_multiplier: rejectReasonBeforeFinalMultiplier,
        signal,
        quality_score: qualityScore,
        multipliers: {
            regime: regimeMultiplier,
            structure: structureMultiplier,
            confidence: confidenceMultiplier,
            volume: volumeMultiplier,
            risk: riskMultiplier,
            score_size: scoreSize,
            final: finalMultiplier
        },
        raw_final_qty_before_round: rawFinalQty,
        final_qty_after_round: finalQty,
        final_notional_after_round: finalNotional,
        rejected_after_final_multiplier: rejectedAfterFinalMultiplier,
        reject_reason_after_final_multiplier: rejectReasonAfterFinalMultiplier,
        exchange_filters: exchangeFilters
    };
}

// ---------- CORE SCORING ----------
function extractAdvancedBreakoutIndicators(klines: any[], parts: any) {
    if (!klines || klines.length < 20) {
        parts.breakout_close_confirmed = false;
        parts.wick_to_body_ratio = 0.1;
        parts.cvd_delta = 0;
        parts.obv_slope = 0;
        parts.retest_ok = true;
        return;
    }

    const closes = klines.map((k: any) => parseFloat(k.close) || 0);
    const opens = klines.map((k: any) => parseFloat(k.open) || 0);
    const highs = klines.map((k: any) => parseFloat(k.high) || 0);
    const lows = klines.map((k: any) => parseFloat(k.low) || 0);
    const volumes = klines.map((k: any) => parseFloat(k.volume) || 0);

    const last = closes[closes.length - 1];
    const lastOpen = opens[opens.length - 1];
    const lastHigh = highs[highs.length - 1];
    const lastLow = lows[lows.length - 1];

    // Bollinger Bands for breakout close confirmation
    const sma20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
    const variance = closes.slice(-20).reduce((s: number, c: number) => s + Math.pow(c - sma20, 2), 0) / 20;
    const stdDev = Math.sqrt(variance);
    const upperBand = sma20 + 2 * stdDev;
    const lowerBand = sma20 - 2 * stdDev;

    parts.breakout_close_confirmed = last > upperBand || last < lowerBand;

    // Wick to Body Ratio (ratio of the rejection wick to the candle body)
    const body = Math.abs(last - lastOpen);
    const upperWick = lastHigh - Math.max(lastOpen, last);
    const lowerWick = Math.min(lastOpen, last) - lastLow;
    parts.wick_to_body_ratio = body > 0 
        ? (last > lastOpen ? upperWick / body : lowerWick / body) 
        : (lastHigh - lastLow);

    // Cumulative Volume Delta (CVD) over the last 20 periods
    let cvd = 0;
    const len = klines.length;
    for (let i = Math.max(0, len - 20); i < len; i++) {
        const range = highs[i] - lows[i];
        const cBody = closes[i] - opens[i];
        const factor = range > 0 ? cBody / range : 0;
        cvd += volumes[i] * factor;
    }
    parts.cvd_delta = cvd;

    // OBV slope over the last 10 periods
    let obv = 0;
    let obvHistory: number[] = [];
    for (let i = Math.max(1, len - 11); i < len; i++) {
        const prevClose = closes[i - 1];
        const curClose = closes[i];
        if (curClose > prevClose) obv += volumes[i];
        else if (curClose < prevClose) obv -= volumes[i];
        obvHistory.push(obv);
    }
    parts.obv_slope = obvHistory.length > 1 ? (obvHistory[obvHistory.length - 1] - obvHistory[0]) : 0;

    // Retest filter: true by default, false if the previous candle closed outside BB, but the current pulled back completely inside
    const prevClose = closes[closes.length - 2] || last;
    const wasOutside = prevClose > upperBand || prevClose < lowerBand;
    const pulledBackIn = wasOutside && (last > lowerBand && last < upperBand);
    parts.retest_ok = !pulledBackIn;
}

function checkLongPullbackAndReversal(klines: any[], parts: any, prevMacdHist: number): { pullbackWarning: boolean; reversalConfirm: boolean } {
    if (!klines || klines.length < 20) return { pullbackWarning: false, reversalConfirm: false };
    
    const closes = klines.map((k: any) => parseFloat(k.close) || 0);
    const opens = klines.map((k: any) => parseFloat(k.open) || 0);
    const highs = klines.map((k: any) => parseFloat(k.high) || 0);
    const lows = klines.map((k: any) => parseFloat(k.low) || 0);
    
    const len = klines.length;
    const last = closes[len - 1];
    
    // EMA calculations
    const ema20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
    const ema50 = len >= 50 ? closes.slice(-50).reduce((a: number, b: number) => a + b, 0) / 50 : ema20;
    
    // Pullback Candle Detection
    const lastHigh = highs[len - 1];
    const lastLow = lows[len - 1];
    const lastOpen = opens[len - 1];
    const candleRange = lastHigh - lastLow;
    const body = Math.abs(last - lastOpen);
    const upperWick = lastHigh - Math.max(lastOpen, last);
    const lowerWick = Math.min(lastOpen, last) - lastLow;
    
    const bodyRatio = candleRange > 0 ? body / candleRange : 0;
    const upperWickRatio = candleRange > 0 ? upperWick / candleRange : 0;
    const lowerWickRatio = candleRange > 0 ? lowerWick / candleRange : 0;
    
    const isPullbackCandle = bodyRatio < 0.35 || upperWickRatio > 0.5 || lowerWickRatio > 0.5;

    // Pullback Warning Conditions:
    // 1. Price below EMA20 but above EMA50 (healthy consolidation zone)
    // 2. RSI slightly cooling off but still bullish (between 45 and 65)
    // 3. MACD histogram decreasing (showing short term loss of momentum)
    // 4. Candle exhibits indecision/pullback characteristics
    // 5. Volume is low (lack of aggressive selling pressure, healthy pullback)
    const pullbackWarning = (
        last < ema20 &&
        last > ema50 &&
        parts.rsi > 45 && parts.rsi < 65 &&
        parts.macd_hist < prevMacdHist &&
        isPullbackCandle &&
        parts.volume_ratio < 1.2
    );

    // Reversal Confirmation (Bearish breakdown)
    // 1. Moving averages crossed bearish/bearish alignment: EMA20 < EMA50
    // 2. RSI breaks below 50
    // 3. MACD histogram crossed negative
    // 4. Market structure break: current lower than low of previous candles
    const isBearishAlignment = ema20 < ema50;
    const rsiBelow50 = parts.rsi < 50;
    const macdHistNegative = parts.macd_hist < 0;
    
    const previousLows = lows.slice(-7, -2);
    const minLow = Math.min(...previousLows);
    const marketStructureBrokenDown = last < minLow;

    const reversalConfirm = (
        isBearishAlignment &&
        rsiBelow50 &&
        macdHistNegative &&
        marketStructureBrokenDown
    );

    return { pullbackWarning, reversalConfirm };
}

function checkShortPullbackAndReversal(klines: any[], parts: any, prevMacdHist: number): { pullbackWarning: boolean; reversalConfirm: boolean } {
    if (!klines || klines.length < 20) return { pullbackWarning: false, reversalConfirm: false };
    
    const closes = klines.map((k: any) => parseFloat(k.close) || 0);
    const opens = klines.map((k: any) => parseFloat(k.open) || 0);
    const highs = klines.map((k: any) => parseFloat(k.high) || 0);
    const lows = klines.map((k: any) => parseFloat(k.low) || 0);
    
    const len = klines.length;
    const last = closes[len - 1];
    
    // EMA calculations
    const ema20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
    const ema50 = len >= 50 ? closes.slice(-50).reduce((a: number, b: number) => a + b, 0) / 50 : ema20;
    
    // Pullback Candle Detection
    const lastHigh = highs[len - 1];
    const lastLow = lows[len - 1];
    const lastOpen = opens[len - 1];
    const candleRange = lastHigh - lastLow;
    const body = Math.abs(last - lastOpen);
    const upperWick = lastHigh - Math.max(lastOpen, last);
    const lowerWick = Math.min(lastOpen, last) - lastLow;
    
    const bodyRatio = candleRange > 0 ? body / candleRange : 0;
    const upperWickRatio = candleRange > 0 ? upperWick / candleRange : 0;
    const lowerWickRatio = candleRange > 0 ? lowerWick / candleRange : 0;
    
    const isPullbackCandle = bodyRatio < 0.35 || upperWickRatio > 0.5 || lowerWickRatio > 0.5;

    // Pullback Warning Conditions:
    // 1. Price above EMA20 but below EMA50
    // 2. RSI slightly warming up but still bearish (between 35 and 55)
    // 3. MACD histogram increasing (short term loss of downward momentum)
    // 4. Candle exhibits pullback/indecision characteristics
    // 5. Volume is low (lack of aggressive buying pressure)
    const pullbackWarning = (
        last > ema20 &&
        last < ema50 &&
        parts.rsi > 35 && parts.rsi < 55 &&
        parts.macd_hist > prevMacdHist &&
        isPullbackCandle &&
        parts.volume_ratio < 1.2
    );

    // Reversal Confirmation (Bullish breakout)
    // 1. Moving averages crossed bullish: EMA20 > EMA50
    // 2. RSI breaks above 50
    // 3. MACD histogram crossed positive
    // 4. Market structure broken up: price is greater than highest high of the previous candles
    const isBullishAlignment = ema20 > ema50;
    const rsiAbove50 = parts.rsi > 50;
    const macdHistPositive = parts.macd_hist > 0;
    
    const previousHighs = highs.slice(-7, -2);
    const maxHigh = Math.max(...previousHighs);
    const marketStructureBrokenUp = last > maxHigh;

    const reversalConfirm = (
        isBullishAlignment &&
        rsiAbove50 &&
        macdHistPositive &&
        marketStructureBrokenUp
    );

    return { pullbackWarning, reversalConfirm };
}

async function calculateScore(parts: any, symbol: string): Promise<{ score: number; blockers: string[]; mtf: any; mlProb: number; raw_blockers?: string[]; tradeRegime?: TradeRegime; gateSizeMult?: number; gateSoftBlockers?: string[]; gateSkippedBlockers?: string[]; v4Policy?: any; killSwitchDetails?: KillSwitchDetails; scoreContributions?: any[]; shortBlockerTrace?: any }> {
    // FIX 2: Cache kontrolü — 5s TTL
    const cached = scoreCache.get(symbol);
    if (cached) return cached;

    let score = 0;
    const scoreContributions: any[] = [];
    const addScore = (name: string, delta: number, details: any = {}) => {
        if (!Number.isFinite(delta) || delta === 0) return;
        score += delta;
        safePushDiag(scoreContributions, {
            name,
            delta: roundDiag(delta, 6),
            score_after: roundDiag(score, 6),
            ...details,
        });
    };
    const applyScoreMultiplier = (name: string, mult: number, details: any = {}) => {
        if (!Number.isFinite(mult)) return;
        const before = score;
        score *= mult;
        safePushDiag(scoreContributions, {
            name,
            multiplier: roundDiag(mult, 6),
            score_before: roundDiag(before, 6),
            score_after: roundDiag(score, 6),
            ...details,
        });
    };

    addScore('ema_gap_direction', n(parts.ema_gap) > 0 ? 1 : -1, { ema_gap: roundDiag(parts.ema_gap, 6) });
    // FIX B2: ADX yön doğrulaması — büyüklük × yön
    // Önceki: ADX >= 25 her zaman +1.5 puan veriyordu
    // Yeni: EMA gap yönüyle çarpılır → aşağı trendde ADX skoru negatife döner
    const _adxVal = n(parts.adx, 0);
    const _emaDir = n(parts.ema_gap, 0) >= 0.001 ? 1
                  : n(parts.ema_gap, 0) <= -0.001 ? -1
                  : 0;
    const _adxBase = _adxVal >= 25 ? 1.5
                   : _adxVal >= 18 ? 0.8
                   : -0.5;
    // Yön netse: tam ağırlık × yön
    // Yön belirsizse (emaGap ≈ 0): yarı ağırlık
    const _adxScore = _emaDir !== 0
        ? _adxBase * _emaDir
        : _adxBase * 0.5;
    addScore('adx_directional', _adxScore, { adx: roundDiag(_adxVal, 4), ema_dir: _emaDir, adx_base: roundDiag(_adxBase, 4) });
    if (Math.abs(_adxVal - 0) > 5) {
        parts.adx_direction_bias = parseFloat((_adxVal * _emaDir).toFixed(2));
        parts.adx_score_applied  = parseFloat(_adxScore.toFixed(3));
    }
    if (n(parts.rsi) > 60) addScore('rsi_over_60', 1, { rsi: roundDiag(parts.rsi, 4) });
    else if (n(parts.rsi) < 35) addScore('rsi_under_35', -1, { rsi: roundDiag(parts.rsi, 4) });
    addScore('macd_hist_direction', n(parts.macd_hist) > 0 ? 1 : -1, { macd_hist: roundDiag(parts.macd_hist, 6) });
    const earlyScoreDirection = inferScoreDirection(parts);
    const earlyScoreDirectionSign = sideToSign(earlyScoreDirection);
    parts.score_direction_bias = earlyScoreDirection;

    if (n(parts.volume_ratio) >= 1.2 && earlyScoreDirectionSign !== 0) {
        addScore('volume_ratio_directional', earlyScoreDirectionSign * 1, {
            volume_ratio: roundDiag(parts.volume_ratio, 4),
            direction: earlyScoreDirection,
            note: 'direction-aware replacement for the former always-positive volume contribution',
        });
    }
    if (parts.is_squeezing && earlyScoreDirectionSign !== 0) {
        addScore('squeeze_directional', earlyScoreDirectionSign * 1.5, {
            direction: earlyScoreDirection,
            note: 'direction-aware replacement for the former always-positive squeeze contribution',
        });
    }
    if (n(parts.oi_change) > 0 && earlyScoreDirectionSign !== 0) {
        addScore('oi_change_directional', earlyScoreDirectionSign * 0.8, {
            oi_change: roundDiag(parts.oi_change, 6),
            direction: earlyScoreDirection,
            note: 'direction-aware replacement for the former always-positive OI change contribution',
        });
    }

    const ctx: UnifiedMarketContext | null = (parts?.oi || parts?.vwap || parts?.btcDom) ? {
        oi: parts.oi,
        vwap: parts.vwap,
        liq: parts.liq,
        btcDom: parts.btcDom,
        regime: parts.regime || 'neutral',
        momentumConfirmed: !!parts?.momentumConfirmed,
        score: parts?.contextScore || 0,
        blockers: parts?.contextBlockers || []
    } : null;

    if (ctx?.oi?.confirmedMomentum && !ctx.oi.isStale) {
        const oiDirection = String(ctx.oi.direction || '').toLowerCase();
        const oiDirectionSide: ScoreDirection = oiDirection === 'short' ? 'short' : (oiDirection === 'long' ? 'long' : earlyScoreDirection);
        const oiDirectionSign = sideToSign(oiDirectionSide);
        if (oiDirectionSign !== 0) {
            addScore('oi_confirmed_momentum_directional', oiDirectionSign * 1.4, {
                direction: oiDirectionSide,
                note: 'direction-aware replacement for the former always-positive OI momentum contribution',
            });
        }
    }
    if (ctx?.vwap?.aboveVwap) addScore('vwap_above', 0.6);
    if (ctx?.vwap?.belowVwap) addScore('vwap_below', -0.6);
    if (ctx?.btcDom?.altSeason && symbol !== 'BTCUSDT') addScore('btc_dominance_alt_season', 0.45);
    if (ctx?.regime === 'bull_momentum') addScore('context_bull_momentum', 0.9);
    if (ctx?.regime === 'bear_momentum') addScore('context_bear_momentum', -0.9);
    if (ctx?.regime === 'alt_season' && symbol !== 'BTCUSDT') addScore('context_alt_season', 0.3);

    const strategyName = settings.trading?.active_strategy || 'unknown';
    const strategyParams = getActiveStrategy();

    // Fill orderbook signals needed for features
    try {
        const ob = await getOrderbookSignals(symbol);
        parts.ob_imbalance = ob.imbalance;
        parts.ob_spread_pct = ob.spread_pct;
    } catch {}

    // Compute divergence first so it's populated in parts
    const recentCandles = safeArr<any>(parts.recent_candles) || [];
    const rsiSeries = getCoinHistory(state.rsiHistory, symbol);
    const macdHistSeries = getCoinHistory(state.macdHistHistory, symbol);
    const divergence = detectPriceRsiMacdDivergence(recentCandles, rsiSeries, macdHistSeries);

    const divergenceGateEnabled = isAdaptiveDivergenceEnabled(strategyName, strategyParams);
    const divergenceWeight = getAdaptiveDivergenceWeight(strategyName, strategyParams);

    parts.divergence_bullish = divergence.bullish;
    parts.divergence_bearish = divergence.bearish;
    parts.divergence_hidden_bullish = divergence.hiddenBullish;
    parts.divergence_hidden_bearish = divergence.hiddenBearish;
    parts.divergence_score = divergence.score;
    parts.divergence_reason = divergence.reason;
    parts.divergence_gate_enabled = divergenceGateEnabled;

    if (divergenceGateEnabled) {
        addScore('divergence', divergence.score * divergenceWeight, {
            divergence_score: roundDiag(divergence.score, 4),
            divergence_weight: roundDiag(divergenceWeight, 4),
            reason: divergence.reason,
        });
        parts.divergence_confirmed = Math.abs(divergence.score) >= n(strategyParams.divergence_min_score, 0.8);
    } else {
        parts.divergence_confirmed = false;
    }

    let mtf = { score: 0, conflict: false }, mlProb = 0.5;
    try {
        mtf = await mtfScore(symbol);
        addScore('mtf_score', mtf.score * 0.5, { mtf_score: roundDiag(mtf.score, 4) });
        if (mtf.conflict) applyScoreMultiplier('mtf_conflict_penalty', CONFIG.MTF_CONFLICT_PENALTY, { mtf_score: roundDiag(mtf.score, 4) });

        // Extract and predict 12 features
        const features = normalizeEntryFeatures(parts, mtf);
        mlProb = await mlPredict(features);
        parts.ml_prob = mlProb;
        parts.tf_confidence = mlProb;

        // FIX C: Değerlendirme artık burada DEĞİL — gerçek işlem kapanışında yapılır
        // (closePosition içinde). Skor tahminiyle accuracy ölçmek yanıltıcıydı; kaldırıldı.

        // FIX A+B: Kademeli olgunlaşma — ML ağırlığı maturity'ye göre 0→1.5
        const mlWeight = getMlScoreWeight();
        parts.ml_weight = mlWeight;
        parts.ml_maturity_phase = getMlMaturityPhase();

        if (mlWeight > 0) {
            // Sürekli katkı: 0.5 merkezli, ±0.18 bandında ölçekli
            // mlProb 0.68 → +mlWeight, mlProb 0.32 → -mlWeight (eski sert eşik yerine yumuşak)
            const mlSignal = Math.max(-1, Math.min(1, (mlProb - 0.5) / 0.18));
            const mlContribution = mlSignal * mlWeight;
            addScore('ml_probability', mlContribution, {
                ml_prob: roundDiag(mlProb, 6),
                ml_weight: roundDiag(mlWeight, 4),
                ml_signal: roundDiag(mlSignal, 4),
                maturity_phase: parts.ml_maturity_phase,
            });
            // Sadece kayda değer katkıda logla
            if (Math.abs(mlContribution) >= 0.3) {
                console.log(
                    `[ML ${parts.ml_maturity_phase.toUpperCase()}] ${symbol} `
                    + `prob=${mlProb.toFixed(3)} weight=${mlWeight.toFixed(2)} `
                    + `→ score ${mlContribution >= 0 ? '+' : ''}${mlContribution.toFixed(2)}`
                );
            }
        } else if (mlProb !== 0.5) {
            console.log(`[ML SHADOW] ${symbol} prob=${mlProb.toFixed(3)} phase=${parts.ml_maturity_phase} (skora etki yok)`);
        }
    } catch {}
    
    if (strategyParams.use_quality_filter !== false) {
        let qMult = 1.0;
        if (parts.is_squeezing) qMult *= 1.25;
        if (parts.momentum_expansion) qMult *= 1.2;
        if (parts.volume_spike) qMult *= 1.25;
        const mtfStr = mtfAlignmentStrength(mtf.score, mtf.conflict);
        if (mtfStr > 0.6) qMult *= 1.15; else if (mtfStr < 0.3) qMult *= 0.8;
        const atrHist = getCoinHistory(state.atrHistory, symbol);
        atrHist.push(n(parts.atr_pct, 0.5)); if (atrHist.length > 20) atrHist.shift();
        const perc = atrPercentile(n(parts.atr_pct, 0.5), atrHist);
        if (perc < 0.3) qMult *= 0.75; else if (perc > 0.7) qMult *= 1.1;
        const volHist = getCoinHistory(state.volumeHistory, symbol);
        volHist.push(n(parts.volume_ratio, 1)); if (volHist.length > 20) volHist.shift();
        const vTrend = volumeTrend(volHist);
        if (vTrend > 0.3) qMult *= 1.15; else if (vTrend < -0.3) qMult *= 0.85;
        if (n(parts.adx) >= 25 && score > 0 && n(parts.ema_gap) > 0) qMult *= 1.2;
        else if (n(parts.adx) >= 25 && score < 0 && n(parts.ema_gap) < 0) qMult *= 1.2;
        else if (n(parts.adx) < 18) qMult *= 0.85;
        applyScoreMultiplier('quality_filter_multiplier', qMult, { quality_multiplier: roundDiag(qMult, 4) });
    }
    
    // 6. Mum Formasyonu Filtresi
    if (strategyParams.use_candle_filter !== false) {
        const recentCandles = safeArr<any>(parts.recent_candles);
        if (recentCandles && recentCandles.length >= 3) {
            const trend = n(parts.ema_gap) > 0.001 ? 'up' : (n(parts.ema_gap) < -0.001 ? 'down' : 'neutral');
            const candleScore = getCandleFormationScore(recentCandles, trend, symbol);
            if (candleScore !== 0) {
                addScore('candle_formation', candleScore, { candle_score: roundDiag(candleScore, 4) });
                const candleKey = `${symbol}:candleScore`;
                if (lastCandleDetection.get(candleKey) !== String(candleScore)) {
                    console.log(`[CANDLE] Formation score applied for ${symbol}: ${candleScore > 0 ? '+' : ''}${candleScore.toFixed(1)}`);
                    lastCandleDetection.set(candleKey, String(candleScore));
                }
            } else {
                lastCandleDetection.delete(`${symbol}:candleScore`);
            }
        }
    }
    
    const pullbackBoost = getPullbackBoost(parts, strategyParams, symbol);
    if (pullbackBoost !== 0) addScore('pullback_boost', pullbackBoost, { pullback_boost: roundDiag(pullbackBoost, 4) });
    
    if (parts.ob_spread_pct > CONFIG.MAX_SPREAD_PCT) applyScoreMultiplier('orderbook_spread_penalty', 0.65, { ob_spread_pct: roundDiag(parts.ob_spread_pct, 4), max_spread_pct: CONFIG.MAX_SPREAD_PCT });
    if (Math.abs(parts.ob_imbalance || 0) > 0.12) addScore('orderbook_imbalance', Math.sign(parts.ob_imbalance) * 0.7, { ob_imbalance: roundDiag(parts.ob_imbalance, 6) });
    
    const adaptive = getAdaptiveRiskProfile(strategyName, parts, mtf, score, strategyParams);
    if (isMeanReversionStrategy(strategyName) && adaptive.gridMode) {
        score *= 0.9;
    }

    const blockers: string[] = [];

    if (ctx?.oi && !ctx.oi.confirmedMomentum) blockers.push('oi_not_confirmed');
    if (ctx?.vwap && Math.abs(ctx.vwap.distancePct) > 2.5) blockers.push('vwap_far');

    if (parts.recent_candles && parts.recent_candles.length > 0) {
        if (!hasValidRecentCandles(parts.recent_candles)) {
            blockers.push('bad_candle_quality');
            score = 0;
        }
    }

    const strategyKind = inferStrategyKind(strategyName, parts, mtf, score);
    const scalpParams = getScalpParams(strategyParams);
    const longTh = strategyKind === 'scalp' ? scalpParams.longthreshold : (strategyParams.long_threshold || CONFIG.BUY_THRESHOLD);
    const shortTh = strategyKind === 'scalp' ? scalpParams.shortthreshold : (strategyParams.short_threshold || CONFIG.SELL_THRESHOLD);

    if (strategyKind === 'scalp') {
        const scalpGate = shouldEnterScalp(parts, mtf, mlProb, strategyName, strategyParams, score);
        if (!scalpGate.ok) {
            blockers.push(...scalpGate.blockers);
        }
    }

    const currentSide = score >= longTh ? 'long' : score <= shortTh ? 'short' : 'none';
    if (currentSide === 'none') {
        blockers.push('score_below_threshold');
    }

    // FIX D: Veri-temelli dead-zone. Score 3-4 bandı geçmişte WR %0 verdi.
    // Bu banda girişe ancak ML olgun+olumlu VEYA güçlü momentum varsa izin ver.
    const absScore = Math.abs(score);
    if (currentSide !== 'none' && absScore >= 3.0 && absScore < 4.0) {
        const mlPhase = parts.ml_maturity_phase || 'no_model';
        const mlConfirms = (currentSide === 'long' && n(parts.ml_prob, 0.5) >= 0.58)
                        || (currentSide === 'short' && n(parts.ml_prob, 0.5) <= 0.42);
        const strongMomentum = Math.abs(n(parts.adx_direction_bias, 0)) >= 20;
        if (!mlConfirms && !strongMomentum) {
            blockers.push('weak_score_dead_zone');
        }
    }

    if (parts.neural_rejection === -1) blockers.push('Neural Rejection');
    if (parts.wall_blocker === -1) blockers.push('S/R Collision');

    // --- PREMIUM ENTRY GATE CONTROLS ---
    const isBull = parts.is_bull_regime;
    const isBear = parts.is_bear_regime;
    const isSqueezing = parts.is_squeezing;

    if (bool(strategyParams.use_divergence_filter, false) && divergenceGateEnabled) {
        if (currentSide === 'long' && divergence.bearish && bool(strategyParams.divergence_block_against_side, true)) {
            blockers.push('bearish_divergence_against_long');
        }

        if (currentSide === 'short' && divergence.bullish && bool(strategyParams.divergence_block_against_side, true)) {
            blockers.push('bullish_divergence_against_short');
        }

        if (bool(strategyParams.divergence_allow_hidden_only_in_trend, true)) {
            if (divergence.hiddenBullish && !(parts.adx >= 18 || parts.ema_gap > 0)) {
                blockers.push('hidden_bullish_without_trend');
            }

            if (divergence.hiddenBearish && !(parts.adx >= 18 || parts.ema_gap < 0)) {
                blockers.push('hidden_bearish_without_trend');
            }
        }
    }

    const winProb = Math.max(0.40, Math.min(0.80, mlProb || 0.5));
    const tpDist = strategyParams.tp1 || 1.8;
    const slDist = strategyParams.sl || 1.2;
    const estimatedR = tpDist / slDist;
    const netExpectedValue = (winProb * tpDist) - ((1 - winProb) * slDist) - 0.15;

    parts.expected_R = parseFloat(estimatedR.toFixed(2));
    parts.net_expected_value = parseFloat(netExpectedValue.toFixed(3));

    const mlSamplesCount = state.training_samples?.length || 0;
    const mlTrainingsCount = state.model_trainings || 0;
    const mlRecentEvals = (state.model_eval_log || []).slice(-100);
    const mlEvalAccuracy = mlRecentEvals.length > 20 
        ? mlRecentEvals.filter((x: any) => x.correct).length / mlRecentEvals.length 
        : 0.50;

    const mlReliable = mlTrainingsCount >= 3 && mlSamplesCount >= 500 && mlEvalAccuracy >= 0.56;

    if (currentSide === 'long') {
        // 1. Regime mismatch: Long triggers only under a strong bullish regime unless mean-reversion with grids is active
        const isMR = isMeanReversionStrategy(strategyName);
        if (!isBull && !isMR) {
            blockers.push('anti_trend_regime_long');
        }
        // 2. MTF Regime alignment: Long should align with positive MTF score
        if (mtf && mtf.score < 0) {
            blockers.push('mtf_regime_conflict_long');
        }
        // 3. Model confidence: TensorFlow/ML confidence validation
        if (mlReliable && mlProb < 0.50) {
            blockers.push('ml_confidence_low_long');
        }
        
        // 4. Squeeze breakout false breakout protections
        if (isSqueezing) {
            if (parts.breakout_close_confirmed === false) {
                blockers.push('squeeze_breakout_not_confirmed');
            }
            if (parts.volume_ratio < 1.5) {
                blockers.push('volume_too_low_for_squeeze');
            }
            if (parts.wick_to_body_ratio > 1.5) {
                blockers.push('squeeze_fake_rejection_wick_long');
            }
            if (parts.cvd_delta <= 0) {
                blockers.push('negative_volume_delta_on_breakout');
            }
            if (parts.retest_ok === false) {
                blockers.push('breakout_failed_retest');
            }
        }
    } else if (currentSide === 'short') {
        const isMR = isMeanReversionStrategy(strategyName);
        if (!isBear && !isMR) {
            blockers.push('anti_trend_regime_short');
        }
        if (mtf && mtf.score > 0) {
            blockers.push('mtf_regime_conflict_short');
        }
        if (mlReliable && mlProb > 0.50) {
            blockers.push('ml_confidence_low_short');
        }
        
        if (isSqueezing) {
            if (parts.breakout_close_confirmed === false) {
                blockers.push('squeeze_breakout_not_confirmed');
            }
            if (parts.volume_ratio < 1.5) {
                blockers.push('volume_too_low_for_squeeze');
            }
            if (parts.wick_to_body_ratio > 1.5) {
                blockers.push('squeeze_fake_rejection_wick_short');
            }
            if (parts.cvd_delta >= 0) {
                blockers.push('positive_volume_delta_on_breakout');
            }
            if (parts.retest_ok === false) {
                blockers.push('breakout_failed_retest');
            }
        }
    }

    if (currentSide !== 'none') {
        if (estimatedR < 1.2) {
            blockers.push('risk_reward_skew_unfavorable');
        }
        if (netExpectedValue <= 0) {
            blockers.push('expected_value_negative');
        }
    }

    // Manual Close Cooldown Logic (Avoids immediate re-opening on manual intervention)
    const lastCloseTime = lastManualCloseMap.get(symbol) || 0;
    if (lastCloseTime > 0) {
        const cooldownMs = 5 * 60 * 1000; // 5 minutes cooldown
        const timeElapsed = Date.now() - lastCloseTime;
        const longTh = strategyParams.long_threshold || CONFIG.BUY_THRESHOLD;
        const shortTh = strategyParams.short_threshold || CONFIG.SELL_THRESHOLD;
        const side = score >= longTh ? 'long' : score <= shortTh ? 'short' : 'none';

        if (timeElapsed >= cooldownMs || side === 'none') {
            lastManualCloseMap.delete(symbol);
        } else {
            blockers.push('manual_close_cooldown');
        }
    }

    const killDetails = getKillSwitchDetails({ ...parts, tf_confidence: mlProb, mtf_score: mtf?.score || 0 });
    if (killDetails.level === KillSwitchState.HARD) blockers.push("kill_switch_hard");
    if (killDetails.level === KillSwitchState.MEDIUM) blockers.push("kill_switch_medium");
    if (killDetails.level === KillSwitchState.SOFT) blockers.push("kill_switch_soft");
    parts.kill_switch_details = killDetails;

    const rawBlockers = [...new Set(blockers)];
    const tradeRegime = classifyTradeRegime(parts, { ...ctx, score: mtf?.score });
    const gateResult = applyRegimeGate(rawBlockers, tradeRegime);
    const v4Policy = applyV4PostRouterPolicy({ symbol, parts, mlProb, score, tradeRegime, gateResult });

    parts.score_contributions = scoreContributions;
    parts.short_blocker_trace = {
        ...(parts.short_blocker_trace || {}),
        symbol,
        strategy: strategyName,
        strategy_kind: strategyKind,
        final_score: roundDiag(score, 6),
        thresholds: { long: roundDiag(longTh, 4), short: roundDiag(shortTh, 4) },
        inferred_side: currentSide,
        ml_prob: roundDiag(mlProb, 6),
        mtf_score: roundDiag(mtf?.score, 4),
        trade_regime: tradeRegime,
        raw_blockers: rawBlockers,
        gate_hard_blockers: gateResult.hardBlockers,
        gate_soft_blockers: gateResult.softBlockers,
        gate_skipped_blockers: gateResult.skippedBlockers,
        score_contributions: scoreContributions,
        score_direction_bias: earlyScoreDirection,
        direction_aware_contributors: scoreContributions.filter((x: any) => String(x?.name || '').includes('_directional')),
        long_bias_contributors: scoreContributions.filter((x: any) => String(x?.name || '').includes('long_bias_existing')),
    };

    parts.trade_regime = tradeRegime;
    parts.raw_blockers = rawBlockers;
    parts.gate_hard_blockers = gateResult.hardBlockers;
    parts.gate_soft_blockers = gateResult.softBlockers;
    parts.gate_skipped_blockers = gateResult.skippedBlockers;
    parts.gate_size_mult = v4Policy.size_mult;
    parts.v4_policy = { ...v4Policy, kill_switch_details: killDetails };

    if (v4Policy.enabled && getV4RegimeGateConfig().logDecisions && (gateResult.softBlockers.length > 0 || gateResult.skippedBlockers.length > 0 || v4Policy.size_mult < 1.0)) {
        console.log(
            `[V4 GATE] ${symbol} regime=${tradeRegime} `
            + `hard=[${gateResult.hardBlockers.join(',')}] `
            + `soft=[${gateResult.softBlockers.join(',')}] `
            + `skip=[${gateResult.skippedBlockers.join(',')}] `
            + `gate=${v4Policy.base_gate_size_mult.toFixed(2)} `
            + `kelly=${v4Policy.kelly_mult.toFixed(2)} `
            + `online=${v4Policy.online_risk_mult.toFixed(2)} `
            + `final=${v4Policy.size_mult.toFixed(2)}`
        );
    }

    const result = {
        score,
        blockers: gateResult.hardBlockers,
        raw_blockers: rawBlockers,
        mtf,
        mlProb,
        tradeRegime,
        gateSizeMult: v4Policy.size_mult,
        gateSoftBlockers: gateResult.softBlockers,
        gateSkippedBlockers: gateResult.skippedBlockers,
        v4Policy: parts.v4_policy,
        killSwitchDetails: killDetails,
        scoreContributions,
        shortBlockerTrace: parts.short_blocker_trace
    };
    // FIX 2: Sonucu cache'e yaz
    scoreCache.set(symbol, result);
    return result;
}

// ---------- POSITION MANAGEMENT (Kısmi TP desteği eklendi) ----------
function deductCommission(amount: number): number { return amount * (1 - CONFIG.COMMISSION_RATE); }

const closingLocks = new Map<string, number>();
const lastManualCloseMap = new Map<string, number>();

async function closePosition(symbol: string, price: number, reason: string, closeRatio: number = 1.0) {
    if (!price || price <= 0 || price === 65000) {
        console.error(`[CLOSE CRITICAL ERROR] ${symbol} verified price missing or invalid: ${price}`);
        return { ok: false, blocked: true, reason: "verified_price_missing" };
    }
    const pos = state.open_positions.get(symbol); if (!pos) return;
    
    // Prevent overlapping close requests or dual triggers for 8 seconds
    const lockUntil = closingLocks.get(symbol) || 0;
    if (Date.now() < lockUntil) {
        console.log(`[CLOSE LOCK] Close position already in progress for ${symbol}, skipping duplicate call.`);
        return;
    }
    closingLocks.set(symbol, Date.now() + 8000);

    const isLive = checkIsLive();
    const closeQty = pos.qty * closeRatio;
    const regime = (pos.entry_regime || 'neutral') as Regime;
    const strategyName = pos.entry_strategy || pos.strategy || settings.trading?.active_strategy || 'profit_hunter';
    const costs = executionCostEstimate(pos.entry_parts || {}, pos.entry_funding_rate || 0);
    const entryTime = n(pos.entry_time, Date.now());
    const positionId = pos.position_id || makePositionId(symbol, pos.side, pos.entry, entryTime, strategyName);
    pos.position_id = positionId;

    if (hasCompletedPosition(positionId)) {
        logDuplicateCloseIgnored(symbol, pos.side, price, reason, positionId, { stage: 'already_completed_before_close', closeRatio, qty: pos.qty });
        closingLocks.delete(symbol);
        return { ok: false, blocked: true, reason: 'duplicate_close_ignored' };
    }

    let grossPnl = (pos.side === 'long' ? price - pos.entry : pos.entry - price) * closeQty;
    let netPnl = grossPnl - (closeQty * pos.entry) * (costs.totalPct / 100);
    const isFinalClose = closeRatio >= 0.999 || closeQty >= Math.max(0, n(pos.qty, 0) - 1e-12);
    
    try {
        if (isLive) {
            try {
                const order = await queryBinance('/fapi/v1/order', 'POST', { symbol, side: pos.side === 'long' ? 'SELL' : 'BUY', type: 'MARKET', quantity: normalizeQtyString(symbol, closeQty), reduceOnly: 'true' });
                const fillPrice = parseFloat(order.avgPrice) || price;
                grossPnl = (pos.side === 'long' ? fillPrice - pos.entry : pos.entry - fillPrice) * closeQty;
                netPnl = grossPnl - (closeQty * pos.entry) * (costs.totalPct / 100);
                if (closeRatio === 1.0) await queryBinance('/fapi/v1/allOpenOrders', 'DELETE', { symbol });
            } catch (e: any) {
                state.last_error = e.message;
                console.error(`[CLOSE ERROR] Binance close failed for ${symbol}:`, e.message);
                
                const lowerError = String(e.message || "").toLowerCase();
                const isTimeoutOrUnknown = lowerError.includes('timeout') ||
                                           lowerError.includes('unknown') ||
                                           lowerError.includes('backend server') ||
                                           lowerError.includes('send status unknown');

                // 1) Testnet timeout vb. durumlarda force clear YAPMA.
                //    Emrin akıbeti bilinmediği için pozisyonu silme; bir sonraki arka plan sync'i gerçek durumu getirecek.
                if (isTimeoutOrUnknown) {
                    console.log(`[CLOSE] Timeout/unknown error for ${symbol}, skipping force clear. Waiting for next sync.`);
                    return; // ← Bu satır eklenir, fonksiyondan çıkılır.
                }

                // 2) Diğer hatalar (reduceOnly, pozisyon bulunamadı, margin vs.) veya manuel durdurma:
                //    Bunlarda emrin başarısız olduğu kesindir, pozisyonu yerel state'ten silmek güvenlidir.
                const isManualOrDesync = reason.toLowerCase().includes('ui') || 
                                         reason.toLowerCase().includes('stop') || 
                                         lowerError.includes('reduce') || 
                                         lowerError.includes('position') || 
                                         lowerError.includes('not set') ||
                                         lowerError.includes('margin');
                if (isManualOrDesync) {
                    console.log(`[CLOSE] Force clearing local position state for ${symbol} due to Binance error or manual instruction.`);
                    grossPnl = (pos.side === 'long' ? price - pos.entry : pos.entry - price) * closeQty;
                    netPnl = grossPnl - (closeQty * pos.entry) * (costs.totalPct / 100);
                } else {
                    return;
                }
            }
        } else {
            netPnl = grossPnl - (closeQty * pos.entry) * (costs.totalPct / 100);
        }
        
        const previousNetPnl = n(pos.realized_pnl, 0);
        const previousGrossPnl = n(pos.realized_gross_pnl, 0);
        const completedNetPnl = previousNetPnl + netPnl;
        const completedGrossPnl = previousGrossPnl + grossPnl;

        recordCloseTrade(symbol, pos.side, price, closeQty, grossPnl, netPnl, reason, strategyName, regime, costs, closeRatio, "bot", positionId, isFinalClose, completedNetPnl, completedGrossPnl);
        
        if (isFinalClose) {
            await recordMlTradeOutcome(pos, symbol, strategyName, regime, completedGrossPnl, completedNetPnl, reason);

            updateAttributionMatrix(symbol, regime, strategyName, completedGrossPnl, completedNetPnl, costs);
            updateSymbolBucketScore(symbol, regime, strategyName, completedNetPnl > 0 ? 1 : -1);
        }
        
        scoreCache.invalidate(symbol); // FIX 2

        const ctx = pos.entry_ctx || null;
        if (ctx?.oi?.confirmedMomentum && !ctx.oi.isStale) {
            const strategyParams = getActiveStrategy();
            updateAdaptiveDivergenceGate(strategyName, strategyParams, { bullish: pos.side === 'long', bearish: pos.side === 'short', score: ctx.oi.score || 1.0 }, { win: netPnl > 0, pnl: netPnl });
        }

        marketCache.delete(`oi:${symbol.toUpperCase()}:5m:30`);
        marketCache.delete(`liq:${symbol.toUpperCase()}`);
        marketCache.delete('btcd');

        const entryDiv = pos.entry_divergence;
        if (entryDiv) {
            const strategyName = pos.entry_strategy || pos.strategy || settings.trading?.active_strategy || 'unknown';
            const strategyParams = getActiveStrategy();
            updateAdaptiveDivergenceGate(strategyName, strategyParams, entryDiv, {
                win: netPnl > 0,
                pnl: netPnl,
            });
        }
        
        if (isFinalClose) {
            state.open_positions.delete(symbol);
            state.open_prices_by_symbol.delete(symbol);

            const symState = getSymbolStrategyState(symbol);
            symState.lastExitAt = Date.now();
            symState.exitCooldownUntil = Date.now() + (getScalpParams(settings.strategies?.[pos.entry_strategy || pos.entrystrategy || pos.active_strategy || 'profit_hunter'] || {}).reentrycooldownsec * 1000);
            symState.lastSide = pos.side;
            symState.lastReason = reason;
        } else {
            pos.qty = Math.max(0, n(pos.qty, 0) - closeQty);
            pos.remaining_qty = pos.qty;
            pos.realized_pnl = n(pos.realized_pnl, 0) + netPnl;
            pos.realized_gross_pnl = n(pos.realized_gross_pnl, 0) + grossPnl;
            pos.position_id = positionId;
            pos.partial_tp_hit = true;
            pos.sl = pos.entry; // SL'i başabaş noktaya çek
            state.open_positions.set(symbol, pos);
        }
        state.last_close_time = Date.now();
        console.log(`[CLOSE] ${symbol} ${pos.side} ${(closeRatio*100).toFixed(0)}% at ${price} reason=${reason} pnl=${netPnl.toFixed(2)}`);
        saveRuntimeState();
    } finally {
        closingLocks.delete(symbol);
    }
}

async function openPosition(symbol: string, side: string, price: number, score: number, meta: any): Promise<{ ok: boolean; blocked?: boolean; reason?: string; open_preflight?: any }> {
    if (!price || price <= 0 || price === 65000) {
        console.error(`[OPEN CRITICAL ERROR] ${symbol} verified price missing or invalid: ${price}`);
        return { ok: false, blocked: true, reason: "verified_price_missing" };
    }
    if (!isValidFuturesSymbol(symbol)) {
        console.warn(`[VALIDATION WARNING] Rejected opening position for invalid futures symbol: ${symbol}`);
        state.last_error = 'Invalid symbol.';
        return { ok: false, blocked: true, reason: "invalid_symbol" };
    }
    if (!checkSystemGuardrails()) {
        return { ok: false, blocked: true, reason: "system_guardrails" };
    }

    // Safety Gate: Ensure price source is fresh and not fallback/stale/mock
    const priceSrc = getPriceSource(symbol);
    if (priceSrc !== 'live_ws') {
        console.warn(`[OPEN SAFETY GATE] Blocked opening ${symbol} because price source is NOT live WebSocket but rather ${priceSrc}`);
        return {
            ok: false,
            blocked: true,
            reason: `ticker_price_${priceSrc}`,
            open_preflight: {
                stage: 'preflight_price_source_gate',
                ok: false,
                reason: `ticker_price_${priceSrc}`,
                symbol,
                side,
                price,
                score,
                price_source: priceSrc
            }
        };
    }

    // Safety Gate: Ensure position sync cache is fresh and not under backoff
    const posCacheDiag = getPositionCacheDiagnostics();
    if (posCacheDiag.position_sync_blocking_new_orders) {
        console.warn(`[OPEN SAFETY GATE] Blocked opening ${symbol} because position sync is stale or under backoff: age=${posCacheDiag.position_cache_age_ms}ms, source=${posCacheDiag.position_cache_source}`);
        return {
            ok: false,
            blocked: true,
            reason: 'position_sync_stale_or_backoff',
            open_preflight: {
                stage: 'preflight_position_sync_gate',
                ok: false,
                reason: 'position_sync_stale_or_backoff',
                symbol,
                side,
                price,
                score,
                position_cache: posCacheDiag
            }
        };
    }

    const isExplorationOpen = meta?.exploration_mode === true;
    let blockReason: string | undefined;
    let openPreflightDetails: any = null;
    const opened = await positionGate.tryOpen(symbol, async () => {
        const equityCheck = getTradingEquity();
        if (!canOpenNewPosition(equityCheck)) {
            blockReason = "can_not_open_new_position";
            console.log(
                `[POSITION_GATE] ${symbol}: canOpenNewPosition=false `
                + `(equity=${equityCheck.toFixed(2)}, open=${state.open_positions.size})`
            );
            return;
        }

        const killDetails = getKillSwitchDetails(meta?.parts || {});
        if (killDetails.level === KillSwitchState.HARD) {
            blockReason = "kill_switch_hard";
            console.log(`[SAFETY] HARD kill switch blocks ${symbol}: ${killDetails.reasons.join(',')}`);
            return;
        }
        if (killDetails.level === KillSwitchState.MEDIUM) {
            console.log(`[SAFETY] MEDIUM kill switch active for ${symbol}: size x${killDetails.size_mult.toFixed(2)} reasons=[${killDetails.reasons.join(',')}]`);
        } else if (killDetails.level === KillSwitchState.SOFT) {
            console.log(`[SAFETY] SOFT kill switch active for ${symbol}: size x${killDetails.size_mult.toFixed(2)} reasons=[${killDetails.reasons.join(',')}]`);
        }

        const regime = regimeFromIndicators(meta?.parts || {}, meta?.ob || {});
        const activeStrat = settings.trading?.active_strategy || settings?.trading?.activeStrategy || 'alpha_stalker';
        const strategyName = resolveExecutableStrategyName(meta, regime, activeStrat);
        const strategyParams = settings.strategies?.[strategyName] || {};
        const adaptiveTh = adaptiveThresholdFor(regime, strategyParams);

        // Cost and Adaptive indicator gate
        const fundingRate = meta?.fundingRate ?? meta?.ctx?.fundingRate ?? meta?.parts?.fundingRate ?? 0;
        const costs = executionCostEstimate(meta?.parts || {}, fundingRate);
        const buildAdaptiveGatePreflight = (reason: string, failedCheck: string, value: number, limit: number) => ({
            stage: 'adaptive_gate',
            ok: false,
            reason,
            failed_check: failedCheck,
            symbol,
            side,
            price,
            score,
            strategy_name: strategyName,
            active_strategy: activeStrat,
            selected_strategy: meta?.selected_strategy ?? null,
            best_strategy: meta?.best_strategy ?? null,
            regime,
            adaptive_threshold: adaptiveTh,
            costs,
            values: {
                adx: safeNum(meta?.parts?.adx, 0),
                volume_ratio: safeNum(meta?.parts?.volume_ratio ?? meta?.parts?.volumeratio, 0),
                atr_pct: safeNum(meta?.parts?.atr_pct, 0),
                failed_value: value
            },
            limits: {
                min_adx: adaptiveTh.min_adx,
                min_volume_ratio: adaptiveTh.min_volume_ratio,
                min_atr_pct: adaptiveTh.min_atr_pct,
                failed_limit: limit
            },
            sizing_trace: {
                reached_qty_calculation: false,
                reason: `${reason}_before_qty_calculation`,
                gate_size_mult: meta?.parts?.gate_size_mult ?? meta?.gate_size_mult ?? null,
                risk_multiplier: meta?.risk_multiplier ?? meta?.parts?.risk_multiplier ?? null,
                v4_policy: meta?.parts?.v4_policy ?? null,
                kill_switch_details: killDetails,
            },
            blockers_at_open: {
                hard_blockers: meta?.hard_blockers || meta?.parts?.gate_hard_blockers || [],
                soft_warnings: meta?.soft_warnings || meta?.parts?.gate_soft_blockers || [],
                raw_blockers: meta?.raw_blockers || meta?.parts?.raw_blockers || [],
            }
        });
        if (costs.totalPct > safeNum(strategyParams?.max_cost_pct ?? 0.45, 0.45)) {
            blockReason = "cost_gate_failed";
            openPreflightDetails = buildAdaptiveGatePreflight("cost_gate_failed", "total_cost_pct", costs.totalPct, safeNum(strategyParams?.max_cost_pct ?? 0.45, 0.45));
            console.log(`[COST_GATE] ${symbol} cost ${costs.totalPct.toFixed(3)}% is higher than max_cost_pct (${safeNum(strategyParams?.max_cost_pct ?? 0.45, 0.45)}%), skipping opening.`);
            return;
        }
        const openAdx = safeNum(meta?.parts?.adx, 0);
        if (!isExplorationOpen && openAdx < adaptiveTh.min_adx) {
            blockReason = "adaptive_gate_low_adx";
            openPreflightDetails = buildAdaptiveGatePreflight("adaptive_gate_low_adx", "adx", openAdx, adaptiveTh.min_adx);
            console.log(`[ADAPTIVE_GATE] ${symbol} adx ${openAdx} is lower than min_adx ${adaptiveTh.min_adx}, skipping.`);
            return;
        }
        const openVolumeRatio = safeNum(meta?.parts?.volume_ratio ?? meta?.parts?.volumeratio, 0);
        if (!isExplorationOpen && openVolumeRatio < adaptiveTh.min_volume_ratio) {
            blockReason = "adaptive_gate_low_volume_ratio";
            openPreflightDetails = buildAdaptiveGatePreflight("adaptive_gate_low_volume_ratio", "volume_ratio", openVolumeRatio, adaptiveTh.min_volume_ratio);
            console.log(`[ADAPTIVE_GATE] ${symbol} volume_ratio ${openVolumeRatio} is lower than min_volume_ratio ${adaptiveTh.min_volume_ratio}, skipping.`);
            return;
        }
        const openAtrPct = safeNum(meta?.parts?.atr_pct, 0);
        if (!isExplorationOpen && openAtrPct < adaptiveTh.min_atr_pct) {
            blockReason = "adaptive_gate_low_atr";
            openPreflightDetails = buildAdaptiveGatePreflight("adaptive_gate_low_atr", "atr_pct", openAtrPct, adaptiveTh.min_atr_pct);
            console.log(`[ADAPTIVE_GATE] ${symbol} atr_pct ${openAtrPct} is lower than min_atr_pct ${adaptiveTh.min_atr_pct}, skipping.`);
            return;
        }

        if (!isExplorationOpen) {
            const finalRiskEnvelope = getRiskEnvelopeDetails(strategyName, meta?.parts || {});
            if (!finalRiskEnvelope.ok) {
                blockReason = "risk_envelope_failed";
                openPreflightDetails = {
                    stage: 'final_preflight_risk_envelope',
                    ok: false,
                    reason: 'risk_envelope_failed',
                    symbol,
                    side,
                    price,
                    score,
                    strategy_name: strategyName,
                    active_strategy: activeStrat,
                    selected_strategy: meta?.selected_strategy ?? null,
                    strategy_resolution: {
                        active_strategy: activeStrat,
                        selected_strategy: meta?.selected_strategy ?? null,
                        best_strategy: meta?.best_strategy ?? null,
                        matrix_first: Array.isArray(meta?.strategy_matrix_top) ? meta.strategy_matrix_top[0]?.strategy : null,
                        resolved_strategy: strategyName,
                        active_strategy_is_router: isPseudoRouterStrategyName(activeStrat)
                    },
                    regime,
                    adaptive_threshold: adaptiveTh,
                    costs,
                    risk_envelope_details: finalRiskEnvelope,
                    sizing_trace: {
                        reached_qty_calculation: false,
                        reason: 'risk_envelope_failed_before_qty_calculation',
                        gate_size_mult: meta?.parts?.gate_size_mult ?? null,
                        risk_multiplier: meta?.risk_multiplier ?? meta?.parts?.risk_multiplier ?? null,
                        v4_policy: meta?.parts?.v4_policy ?? null,
                        kill_switch_details: killDetails,
                    },
                    blockers_at_open: {
                        hard_blockers: meta?.hard_blockers || meta?.parts?.gate_hard_blockers || [],
                        soft_warnings: meta?.soft_warnings || meta?.parts?.gate_soft_blockers || [],
                        raw_blockers: meta?.raw_blockers || meta?.parts?.raw_blockers || [],
                    }
                };
                console.log(
                    `[RISK_GATE] ${symbol}: riskEnvelopeOk = false for strategy ${strategyName} `
                    + `(reason=${finalRiskEnvelope.reason}, sl=${strategyParams.sl}% tp1=${strategyParams.tp1}%)`
                );
                return;
            }
        }

        const adaptive = getAdaptiveRiskProfile(strategyName, meta?.parts || {}, meta?.mtf || { score: 0, conflict: false }, score, strategyParams);
        
        const strategyKind = inferStrategyKind(strategyName, meta?.parts, meta?.mtf, score);
        const scalpParams = getScalpParams(strategyParams);
        const symState = getSymbolStrategyState(symbol);

        if (Date.now() < symState.reentryUntil) {
            blockReason = "reentry_cooldown";
            return;
        }

        if (strategyKind === 'scalp') {
            if (score >= scalpParams.longthreshold) side = 'long';
            else if (score <= scalpParams.shortthreshold) side = 'short';
        }

        if (strategyKind === 'scalp' && Date.now() - symState.lastExitAt < scalpParams.reentrycooldownsec * 1000) {
            blockReason = "scalp_cooldown";
            return;
        }

        if (strategyParams.reentry_cooldown_sec && side === state.last_entry_side && Date.now() - state.last_close_time < strategyParams.reentry_cooldown_sec * 1000) {
            blockReason = "reentry_cooldown";
            return;
        }
        const equity = getTradingEquity();
        if (!baseCorrelationGate(symbol, equity)) {
            blockReason = "portfolio_correlation_gate";
            console.log(`[PORTFOLIO] Correlation Gate blocked position for ${symbol}`);
            return;
        }

        const budgetLimit = calcPositionBudget(equity, strategyParams);
        if (budgetLimit <= 0) {
            blockReason = "budget_limit_low";
            console.log(`[RISK PORTFOLIO] Budget limit for ${symbol} under ${strategyName} is too low: ${budgetLimit}`);
            return;
        }

        const explorationPositionCap = Number.isFinite(meta?.max_position_usdt_override)
            ? safeNum(meta.max_position_usdt_override, 25)
            : Infinity;
        const riskAwareParams = {
            ...strategyParams,
            risk_percent: Math.min(adaptive.risk_percent, safeNum(meta?.risk_percent_override, adaptive.risk_percent)),
            max_position_usdt: Math.min(adaptive.max_position_usdt, budgetLimit, explorationPositionCap)
        };

        const sizingDiagnostics = buildPositionSizingDiagnostics(symbol, price, equity, meta?.parts?.atr_pct || 0.5, riskAwareParams, meta?.parts, meta?.mtf, score);
        const qtyBeforeFinalGate = calculateQty(symbol, price, equity, meta?.parts?.atr_pct || 0.5, riskAwareParams, meta?.parts, meta?.mtf, score);
        const hasV4GateSizeMult = Number.isFinite(Number(meta?.parts?.gate_size_mult));
        const killRiskMult = hasV4GateSizeMult ? 1.0 : getKillSwitchRiskMultiplier(meta?.parts || {});
        const explorationRiskMult = isExplorationOpen ? Math.max(0.05, Math.min(1, safeNum(meta?.risk_multiplier, 0.25))) : 1.0;
        const gateSizeMult = Math.max(0.05, Math.min(1, n(meta?.parts?.gate_size_mult, 1.0)));
        const reversalFlipSizeMult = meta?.reversal_flip === true
            ? Math.max(0.05, Math.min(1, n(meta?.parts?.reversal_flip_size_mult, 1.0)))
            : 1.0;
        const finalGateMult = Math.min(killRiskMult, explorationRiskMult) * gateSizeMult * reversalFlipSizeMult;
        const rawQtyAfterFinalGate = qtyBeforeFinalGate * finalGateMult;
        let qty = roundQty(symbol, rawQtyAfterFinalGate);
        const notionalAfterRound = qty * price;
        const exchangeMinNotional = safeNum(sizingDiagnostics.exchange_filters?.min_notional, 0);
        const botMinPositionUsdt = safeNum(riskAwareParams?.min_position_usdt ?? CONFIG.MIN_POSITION_USDT, CONFIG.MIN_POSITION_USDT);
        const sizingRejectReason = String(
            sizingDiagnostics.reject_reason_after_final_multiplier
            || sizingDiagnostics.reject_reason_before_final_multiplier
            || ''
        );
        const finalGateSizingReason = qty <= 0
            ? (rawQtyAfterFinalGate > 0 ? 'final_gate_qty_rounded_to_zero' : 'final_qty_rounded_to_zero')
            : (exchangeMinNotional > 0 && notionalAfterRound < exchangeMinNotional
                ? 'final_notional_below_exchange_min_notional'
                : (botMinPositionUsdt > 0 && notionalAfterRound < botMinPositionUsdt
                    ? 'final_notional_below_min_position_usdt'
                    : ''));
        const finalSizingBlockReason = finalGateSizingReason || sizingRejectReason;
        const shouldBlockFinalSizing = qty <= 0 || finalSizingBlockReason === 'final_notional_below_exchange_min_notional' || finalSizingBlockReason === 'final_notional_below_min_position_usdt';
        if (gateSizeMult < 1.0) {
            console.log(
                `[REGIME GATE] ${symbol} position size reduced `
                + `x${gateSizeMult.toFixed(2)} regime=${meta?.parts?.trade_regime || 'unknown'} `
                + `soft=[${safeArr<string>(meta?.parts?.gate_soft_blockers).join(',')}]`
            );
        }
        if (shouldBlockFinalSizing) {
            blockReason = finalSizingBlockReason || 'final_qty_rounded_to_zero';
            openPreflightDetails = {
                stage: 'final_preflight_sizing',
                ok: false,
                reason: blockReason,
                legacy_reason: 'zero_qty_rounded',
                symbol,
                side,
                price,
                score,
                strategy_name: strategyName,
                active_strategy: activeStrat,
                selected_strategy: meta?.selected_strategy ?? null,
                best_strategy: meta?.best_strategy ?? null,
                regime,
                adaptive_threshold: adaptiveTh,
                costs,
                exchange_filters: getSymbolExchangeFilters(symbol),
                sizing_diagnostics: sizingDiagnostics,
                sizing_trace: {
                    qty_before_final_gate: qtyBeforeFinalGate,
                    raw_qty_after_final_gate: rawQtyAfterFinalGate,
                    qty_after_round: qty,
                    notional_after_round: notionalAfterRound,
                    final_sizing_block_reason: blockReason,
                    final_gate_sizing_reason: finalGateSizingReason || null,
                    sizing_reject_reason: sizingRejectReason || null,
                    exchange_min_notional: exchangeMinNotional || null,
                    bot_min_position_usdt: botMinPositionUsdt,
                    gate_size_mult: gateSizeMult,
                    kill_risk_mult: killRiskMult,
                    exploration_risk_mult: explorationRiskMult,
                    reversal_flip_size_mult: reversalFlipSizeMult,
                    final_gate_mult: finalGateMult,
                    effective_risk_usdt_estimate: sizingDiagnostics.risk_amount_usdt * finalGateMult,
                    required_min_risk_usdt_estimate: sizingDiagnostics.stop_distance * Math.max(
                        sizingDiagnostics.exchange_filters?.lot_min_qty ?? 0,
                        sizingDiagnostics.exchange_filters?.market_min_qty ?? 0,
                        sizingDiagnostics.exchange_filters?.lot_step_size ?? 0,
                        0
                    ),
                    v4_policy: meta?.parts?.v4_policy ?? null,
                    kill_switch_details: killDetails,
                },
                blockers_at_open: {
                    hard_blockers: meta?.hard_blockers || meta?.parts?.gate_hard_blockers || [],
                    soft_warnings: meta?.soft_warnings || meta?.parts?.gate_soft_blockers || [],
                    raw_blockers: meta?.raw_blockers || meta?.parts?.raw_blockers || [],
                }
            };
            console.log(
                `[SIZING_GATE] ${symbol}: ${blockReason} `
                + `(legacy=zero_qty_rounded) qtyBeforeGate=${qtyBeforeFinalGate} rawAfterGate=${rawQtyAfterFinalGate} `
                + `qtyAfterRound=${qty} notionalAfterRound=${notionalAfterRound} `
                + `botMinPositionUsdt=${botMinPositionUsdt} exchangeMinNotional=${exchangeMinNotional || 'n/a'} `
                + `filters=${JSON.stringify(getSymbolExchangeFilters(symbol))}`
            );
            return;
        }

        const tp1Pct = strategyKind === 'scalp' ? scalpParams.tp1 : (strategyParams.tp1 || CONFIG.TP_PERCENT[0]);
        const tp2Pct = strategyKind === 'scalp' ? scalpParams.tp2 : (strategyParams.tp2 || CONFIG.TP_PERCENT[1]);
        const tp3Pct = strategyKind === 'scalp' ? scalpParams.tp3 : (strategyParams.tp3 || CONFIG.TP_PERCENT[2]);
        const slPct = strategyKind === 'scalp' ? scalpParams.sl : (strategyParams.sl || CONFIG.SL_PERCENT);

        let sl = side === 'long' ? price * (1 - slPct / 100) : price * (1 + slPct / 100);
        let tp1 = side === 'long' ? price * (1 + tp1Pct / 100) : price * (1 - tp1Pct / 100);
        let tp2 = side === 'long' ? price * (1 + tp2Pct / 100) : price * (1 - tp2Pct / 100);
        let tp3 = side === 'long' ? price * (1 + tp3Pct / 100) : price * (1 - tp3Pct / 100);

        if (meta?.ctx?.target && meta?.ctx?.stop) {
            tp1 = meta.ctx.target;
            sl = meta.ctx.stop;
        }

        const isLive = checkIsLive();
        if (isLive) {
            try {
                await queryBinance('/fapi/v1/leverage', 'POST', { symbol, leverage: CONFIG.LEVERAGE });
                const liveQtyStr = normalizeQtyString(symbol, qty);
                const order = await queryBinance('/fapi/v1/order', 'POST', { symbol, side: side === 'long' ? 'BUY' : 'SELL', type: 'MARKET', quantity: liveQtyStr });
                price = parseFloat(order.avgPrice) || price;
                qty = parseFloat(liveQtyStr);
                
                sl = roundPrice(symbol, side === 'long' ? price * (1 - slPct / 100) : price * (1 + slPct / 100));
                tp1 = roundPrice(symbol, side === 'long' ? price * (1 + tp1Pct / 100) : price * (1 - tp1Pct / 100));
                tp2 = roundPrice(symbol, side === 'long' ? price * (1 + tp2Pct / 100) : price * (1 - tp2Pct / 100));
                tp3 = roundPrice(symbol, side === 'long' ? price * (1 + tp3Pct / 100) : price * (1 - tp3Pct / 100));

                if (meta?.ctx?.target && meta?.ctx?.stop) {
                    tp1 = roundPrice(symbol, meta.ctx.target);
                    sl = roundPrice(symbol, meta.ctx.stop);
                }

                try {
                    await queryBinance('/fapi/v1/order', 'POST', {
                        symbol,
                        side: side === 'long' ? 'SELL' : 'BUY',
                        type: 'STOP_MARKET',
                        stopPrice: normalizePriceString(symbol, sl),
                        closePosition: 'true'
                    });
                } catch (err: any) {
                    console.warn(`[BINANCE API] Failed to place native STOP_MARKET: ${err.message}. Relying on bot's real-time tick-based exit engine.`);
                }

                try {
                    await queryBinance('/fapi/v1/order', 'POST', {
                        symbol,
                        side: side === 'long' ? 'SELL' : 'BUY',
                        type: 'TAKE_PROFIT_MARKET',
                        stopPrice: normalizePriceString(symbol, tp1),
                        closePosition: 'true'
                    });
                } catch (err: any) {
                    console.warn(`[BINANCE API] Failed to place native TAKE_PROFIT_MARKET: ${err.message}. Relying on bot's real-time tick-based exit engine.`);
                }
                
                if (adaptive.gridMode) {
                    const gridLevels = buildGridLevels(symbol, price, meta?.parts?.atr_pct || 0.5, side, strategyParams, adaptive.grid_max_layers);
                    const perLayerQty = roundQty(symbol, qty / gridLevels.length);
                    for (const lvl of gridLevels) {
                        await queryBinance('/fapi/v1/order', 'POST', {
                            symbol,
                            side: side === 'long' ? 'BUY' : 'SELL',
                            type: 'LIMIT',
                            quantity: normalizeQtyString(symbol, perLayerQty),
                            price: normalizePriceString(symbol, lvl.entry),
                            timeInForce: 'GTC'
                        });
                    }
                }
            } catch (e: any) {
                state.last_error = e.message;
                blockReason = `binance_api_error: ${e.message}`;
                openPreflightDetails = {
                    stage: 'binance_execution',
                    ok: false,
                    reason: 'binance_api_error',
                    symbol,
                    side,
                    price,
                    score,
                    strategy_name: strategyName,
                    regime,
                    message: compactApiErrorMessage(e.message),
                    api_error_details: getApiErrorDetails(),
                    sizing_trace: {
                        gate_size_mult: gateSizeMult,
                        kill_risk_mult: killRiskMult,
                        exploration_risk_mult: explorationRiskMult,
                        reversal_flip_size_mult: reversalFlipSizeMult,
                        v4_policy: meta?.parts?.v4_policy ?? null,
                        kill_switch_details: killDetails,
                    }
                };
                return;
            }
        }
        
        const entry_divergence = meta?.parts ? {
            bullish: meta.parts.divergence_bullish,
            bearish: meta.parts.divergence_bearish,
            hiddenBullish: meta.parts.divergence_hidden_bullish,
            hiddenBearish: meta.parts.divergence_hidden_bearish,
            score: meta.parts.divergence_score,
            reason: meta.parts.divergence_reason,
        } : undefined;

        const entryTime = Date.now();
        const positionId = makePositionId(symbol, side, price, entryTime, strategyName);

        state.open_positions.set(symbol, { 
            side, entry: price, qty, entry_score: score, entry_time: entryTime, 
            position_id: positionId,
            realized_pnl: 0,
            realized_gross_pnl: 0,
            sl, tp1, tp2, tp3,
            peak_pnl_pct: 0, 
            peakpnlprice: price,
            peak_pnl_price: price,
            entry_parts: meta?.parts,
            entry_mtf: meta?.mtf,
            entry_mlProb: meta?.mlProb,
            entry_ml_prob: n(meta?.parts?.ml_prob, 0.5),   // FIX C: ML tahmini kaydı
            entry_ml_weight: n(meta?.parts?.ml_weight, 0),
            entry_ml_prediction: Number.isFinite(meta?.mlProb) ? Number(meta.mlProb) : undefined,
            entry_features: meta?.entry_features || (meta?.parts && meta?.mtf ? normalizeEntryFeatures(meta.parts, meta.mtf) : undefined),
            entry_divergence,
            partial_tp_hit: false,
            remaining_qty: qty,
            entry_strategy: strategyName,
            active_strategy: strategyName,
            selected_strategy: strategyName,
            strategy_matrix_top: meta?.strategy_matrix_top || [],
            locked_strategy: strategyName, // ← ADAPTIVE ROUTER FIX
            grid_mode: adaptive.gridMode,
            grid_reason: adaptive.gridReason,
            adaptive_risk: adaptive,
            strategy_kind: strategyKind,
            strategykind: strategyKind,
            entry_regime: regime,
            entry_funding_rate: fundingRate,
            entry_ctx: meta?.ctx || null,
            exploration_mode: isExplorationOpen,
            exploration_reason: meta?.exploration_reason || ''
        });

        symState.mode = strategyKind;
        symState.lastEntryAt = Date.now();
        symState.armedAt = 0;
        symState.lastSide = side as Side;
        symState.lastSignalScore = score;
        symState.lastReason = 'opened';

        recordOpenTrade(symbol, side, price, qty, strategyName, score, regime, costs, "bot", positionId);
        scoreCache.invalidate(symbol); // FIX 2
    });

    if (!opened) {
        return { ok: false, blocked: true, reason: "duplicate_opening", open_preflight: openPreflightDetails };
    }
    if (blockReason) {
        return { ok: false, blocked: true, reason: blockReason, open_preflight: openPreflightDetails };
    }
    return { ok: true };
}

// ---------- RADAR ----------
async function calculateIndicators(symbol: string, price: number, change24h: number, volume: number, high: number, low: number) {
    if (!isValidFuturesSymbol(symbol)) return null;
    try {
        const klines = await fetchKlines(symbol, '1h', 50);
        if (!klines || klines.length < 20) return null;
        const closes = klines.map((k: any) => k.close), highs = klines.map((k: any) => k.high), lows = klines.map((k: any) => k.low), volumes = klines.map((k: any) => k.volume);
        const last = closes[closes.length - 1];
        const ema20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
        const ema_gap = (last - ema20) / last;
        let trSum = 0; for (let i = closes.length - 14; i < closes.length; i++) trSum += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
        const atr_pct = (trSum / 14) / last * 100;
        let plusDM = 0, minusDM = 0, tr = 0;
        for (let i = closes.length - 14; i < closes.length; i++) {
            const up = highs[i] - highs[i - 1], dn = lows[i - 1] - lows[i];
            if (up > dn && up > 0) plusDM += up; if (dn > up && dn > 0) minusDM += dn;
            tr += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
        }
        const adx = tr > 0 ? 100 * Math.abs(plusDM - minusDM) / (plusDM + minusDM) : 0;
        const avgVol = volumes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
        const volume_ratio = volumes[volumes.length - 1] / avgVol;
        const spread_pct = (high - low) / low * 100;
        const ob = await getOrderbookSignals(symbol);
        const regime = regimeClassifier({ ema_gap, adx, bb_width: 0.02, is_squeezing: false, volume_spike: volume_ratio > 1.5 }, ob);
        
        let ctx;
        try {
            const klines5m = await fetchKlines(symbol, '5m', 60);
            ctx = await getUnifiedMarketContext(symbol, klines5m || [], { symbol, ema_gap, adx, atr_pct, volume_ratio, spread_pct, ob_imbalance: ob.imbalance, ob_spread_pct: ob.spread_pct, bb_width: 0.02 });
        } catch (e) {
            console.error(`[INDICATORS CONTEXT ERROR] Failed to fetch contexts:`, e);
        }

        return { 
            symbol, 
            ema_gap, 
            emagap: ema_gap, 
            adx, 
            atr_pct, 
            atrpct: atr_pct, 
            volume_ratio, 
            volumeratio: volume_ratio, 
            spread_pct, 
            spreadpct: spread_pct, 
            ob_imbalance: ob.imbalance, 
            obimbalance: ob.imbalance, 
            ob_spread_pct: ob.spread_pct, 
            obspreadpct: ob.spread_pct, 
            regime, 
            ...ctx 
        };
    } catch { return null; }
}

function scoreStrategyForCoin(ind: any, strategy: any, mtfScore: number, strategyName: string = '') {
    if (!ind) return 0;
    let score = 0;
    if (ind.adx >= (strategy.min_adx || 15)) score += 2;
    if (ind.volume_ratio >= (strategy.min_volume_ratio || 0.5)) score += 2;
    if (ind.atr_pct >= (strategy.min_atr_pct || 0.05)) score += 2;
    if (ind.spread_pct <= 0.1) score += 1;
    if (strategy.use_regime_filter && mtfScore > 0.3) score += 1;
    if (strategy.use_ml_filter && state.model_trainings > 0) score += 1;
    if (ind.ob_spread_pct <= CONFIG.MAX_SPREAD_PCT) score += 1;
    if (Math.abs(ind.ob_imbalance || 0) > 0.08) score += 1;

    if (ind?.momentumConfirmed && !ind?.oi?.isStale) score += 1.0;
    if (ind?.oi?.confirmedMomentum && !ind?.oi?.isStale) score += 1.0;
    if (ind?.vwap?.aboveVwap) score += 0.5;
    if (ind?.vwap?.belowVwap) score -= 0.5;
    if (ind?.btcDom?.altSeason && ind?.symbol !== 'BTCUSDT') score += 0.35;
    if (ind?.regime === 'bull_momentum') score += 0.75;
    if (ind?.regime === 'bear_momentum') score -= 0.75;

    // Unify integration
    const symbol = ind?.symbol || state.symbol || 'BTCUSDT';
    const ob = ind?.ob || {};
    const regime = regimeFromIndicators(ind, ob);
    const selectedStrategy = strategyName || strategyForRegime(regime, settings.trading?.active_strategy || 'profit_hunter');
    const exp = getBucketExpectation(symbol, regime, selectedStrategy);
    const cost = executionCostEstimate(ind, ind?.fundingRate || 0);

    return score + exp * 2 - cost.totalPct * 0.02;
}

// ---------- COCKPIT CACHE LAYER ----------
const cachedCockpitSingle = new Map<string, { ts: number; data: any }>();
let cachedCockpitMulti: { ts: number; data: any } | null = null;
const cachedScoreAnalysis = new Map<string, { ts: number; data: any }>();

const activeBackgroundCockpitSingle = new Set<string>();
let activeBackgroundCockpitMulti = false;
const activeBackgroundScoreAnalysis = new Set<string>();

// ---------- SECURITY: Auth middleware & helpers ----------
const API_AUTH_TOKEN = process.env.API_AUTH_TOKEN || '';

function requireAuth(req: any, res: any, next: any) {
    if (!API_AUTH_TOKEN) return next(); // auth disabled if no token configured
    const header = req.headers['authorization'] || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (token === API_AUTH_TOKEN) return next();
    return res.status(401).json({ ok: false, error: 'unauthorized' });
}

const VALID_SYMBOL_RE = /^[A-Z0-9]{2,20}$/;
function sanitizeSymbol(raw: string | undefined, fallback: string = 'BTCUSDT'): string {
    const s = (raw || fallback).toUpperCase().trim();
    return VALID_SYMBOL_RE.test(s) ? s : fallback;
}

function maskSecret(value: string | undefined): string {
    if (!value) return '';
    if (value.length <= 8) return '****';
    return value.slice(0, 4) + '****' + value.slice(-4);
}

function sanitizeSettingsForResponse(s: any): any {
    const clone = JSON.parse(JSON.stringify(s));
    if (clone?.integrations?.binance) {
        clone.integrations.binance.api_key = maskSecret(clone.integrations.binance.api_key);
        clone.integrations.binance.api_secret = maskSecret(clone.integrations.binance.api_secret);
    }
    if (clone?.integrations?.telegram?.bot_token) {
        clone.integrations.telegram.bot_token = maskSecret(clone.integrations.telegram.bot_token);
    }
    if (clone?.integrations?.twitter?.bearer_token) {
        clone.integrations.twitter.bearer_token = maskSecret(clone.integrations.twitter.bearer_token);
    }
    return clone;
}

// ---------- EXPRESS ROUTES ----------
app.use(express.json());

app.get('/api/v833/version', (_, res) => res.json({ ok: true, version: state.version }));
app.get('/api/v833/settings', (_, res) => res.json(sanitizeSettingsForResponse(settings)));

app.get('/api/v833/ws/status', (_, res) => {
    const rawSubs = typeof activeSubscriptions !== 'undefined' ? Array.from(activeSubscriptions) : [];
    const heartbeatSec = state.ws_last_ping_ts ? Math.max(0, Math.floor((Date.now() - state.ws_last_ping_ts) / 1000)) : 5;
    
    const isLive = !!(state.ws_online && rawSubs.length > 0);
    const statusVal = isLive ? 'live' : 'connecting';
    
    const responsePayload: any = {
        ok: true,
        status: statusVal,
        ws_status: statusVal,
        source: 'websocket_bookTicker',
        price_source: 'websocket_bookTicker',
        arch: 'split_public_market_decoupled_queue',
        heartbeat_age: heartbeatSec,
        reconnects: state.ws_reconnects || 0,
        latency_ms: state.ws_latency_ms || 12,
        last_ping_ts: state.ws_last_ping_ts || (Date.now() - 5000),
        subscription_count: rawSubs.length,
        symbols_subscribed: rawSubs
    };
    
    if (!isLive) {
        responsePayload.blocker = 'no_active_subscription_or_fresh_price';
    }
    
    res.json(responsePayload);
});

app.get('/api/v833/ledger', (_, res) => {
    res.json({
        ok: true,
        count: state.trade_log?.length || 0,
        ledger: state.trade_log || [],
        stats: state.stats,
        completed_trade_stats: getCompletedTradeStats(),
        duplicate_close_ignored_count: n(state.duplicate_close_ignored_count, 0),
        api_error_details: getApiErrorDetails()
    });
});

app.get('/api/v833/equity', (_, res) => {
    res.json({
        ok: true,
        equity: getTradingEquity(),
        balance: state.balance,
        total_pnl: state.total_pnl,
        initial_balance: state.initial_balance
    });
});

app.get('/api/v833/trade/diagnostics', (_, res) => {
    const symbols = settings.trading?.multi_coin_mode
        ? (state.multi_coin_slots ? state.multi_coin_slots.filter((s: any) => s.trading_enabled).map((s: any) => s.symbol) : [])
        : [state.symbol || 'BTCUSDT'];
        
    const diagnostics = state.last_diagnostics || {
        ts: Date.now(),
        trading_enabled: state.trading_enabled,
        active_slots: symbols,
        last_scan: symbols.map((sym: string) => {
            const hasPos = state.open_positions.has(sym);
            const scoreObj = getSymbolStrategyState(sym);
            const fallbackBlockers = state.trading_enabled ? ['waiting_background_scan'] : ['trading_disabled_globally'];
            return {
                symbol: sym,
                score: scoreObj.lastSignalScore || 0,
                side: 'none',
                would_open: false,
                blockers: fallbackBlockers,
                hard_blockers: fallbackBlockers,
                soft_warnings: [],
                exploration_candidate: false,
                exploration_mode: false,
                exploration_reason: '',
                risk_multiplier: 0,
                open_attempted: false,
                open_result: null,
                action: 'waiting_background_scan',
                price_ok: (state.prices.get(sym) || 0) > 0,
                slot_enabled: true,
                position_exists: hasPos,
                kill_switch_details: getKillSwitchDetails({}),
                kill_switch_state: getKillSwitchState({}),
                parts: { kill_switch_details: getKillSwitchDetails({}) }
            };
        })
    };
    const rootKillSwitchDetails = getKillSwitchDetails({});
    res.json({
        ...diagnostics,
        position_cache: getPositionCacheDiagnostics(),
        kill_switch: state.kill_switch,
        kill_switch_reason: state.kill_switch_reason,
        kill_switch_state: rootKillSwitchDetails.level,
        kill_switch_details: rootKillSwitchDetails,
        reset_health: getKillSwitchResetHealth(),
        daily_drawdown_pct: parseFloat(currentDrawdownPct().toFixed(3)),
        consecutive_losses: state.consecutive_losses,
        completed_trade_stats: getCompletedTradeStats(),
        duplicate_close_ignored_count: n(state.duplicate_close_ignored_count, 0),
        api_error_details: getApiErrorDetails()
    });
});

app.get('/api/v833/verify', (_, res) => {
    let ledgerAvailable = false;
    let runtimeSaveOk = false;
    try {
        if (fs.existsSync(RUNTIME_STATE_FILE_PATH)) {
            const raw = fs.readFileSync(RUNTIME_STATE_FILE_PATH, 'utf-8');
            JSON.parse(raw);
            ledgerAvailable = true;
            runtimeSaveOk = true;
        } else {
            saveRuntimeState();
            if (fs.existsSync(RUNTIME_STATE_FILE_PATH)) {
                ledgerAvailable = true;
                runtimeSaveOk = true;
            }
        }
    } catch (e) {
        console.error("[VERIFY LEDGER FAULT]", e);
    }

    let priceOk = false;
    if (state.price > 0) {
        priceOk = true;
    } else if (state.prices && state.prices.size > 0) {
        for (const val of state.prices.values()) {
            if (val > 0) {
                priceOk = true;
                break;
            }
        }
    }

    const activeSlotExists = (state.multi_coin_slots && state.multi_coin_slots.length > 0) || (settings.trading?.symbols && settings.trading.symbols.length > 0);
    const tradingLoopRunning = lastAutonomousLoopTs > 0 && (Date.now() - lastAutonomousLoopTs < 45000);
    const killSwitchOff = state.kill_switch !== true;
    const versionOk = state.version === "v8.7.2-final-runtime-cleanup";
    const wsOnline = state.ws_online === true;
    const binanceApiOk = isBinanceRestHealthy();

    const systemOk = versionOk && wsOnline && priceOk && activeSlotExists && tradingLoopRunning && ledgerAvailable && killSwitchOff;

    res.json({
        ok: systemOk,
        version: state.version,
        version_ok: versionOk,
        ws_online: wsOnline,
        is_live: checkIsLive(),
        kill_switch_off: killSwitchOff,
        price_ok: priceOk,
        active_slot_exists: activeSlotExists,
        trading_loop_running: tradingLoopRunning,
        ledger_available: ledgerAvailable,
        runtime_save_ok: runtimeSaveOk,
        binance_api_ok: binanceApiOk,
        last_loop_time_delta_sec: lastAutonomousLoopTs > 0 ? parseFloat(((Date.now() - lastAutonomousLoopTs) / 1000).toFixed(1)) : -1
    });
});

app.get('/api/v833/radar', (_, res) => {
    res.json({
        items: cachedRadar.slice(0, 45),
        all_symbols: cachedAllSymbols,
        count: cachedRadar.length,
        source: 'binance_radar_strategy_aware_cache',
        scanning: isRadarScanning
    });
});

app.post('/api/v833/select_symbol', requireAuth, (req, res) => {
    const symbol = sanitizeSymbol(req.query.symbol as string || req.body?.symbol, 'BTCUSDT');
    state.symbol = symbol;
    
    if (!state.multi_coin_slots) {
        state.multi_coin_slots = [];
    }
    
    let slot = state.multi_coin_slots.find((s: any) => s.symbol === symbol);
    if (!slot) {
        slot = { symbol, trading_enabled: true };
        state.multi_coin_slots.push(slot);
    } else {
        slot.trading_enabled = true;
    }
    
    if (settings.trading) {
        if (!settings.trading.symbols) {
            settings.trading.symbols = [];
        }
        if (!settings.trading.symbols.includes(symbol)) {
            settings.trading.symbols.push(symbol);
            saveSettingsToFile();
        }
    }
    
    res.json({
        ok: true,
        symbol,
        active_slots: state.multi_coin_slots
    });
});

app.get('/api/v833/attribution', (_, res) => {
    const buckets = Object.entries(attributionMatrix).map(([key, value]: any) => ({
        key,
        ...value
    })).sort((a: any, b: any) => b.netPnl - a.netPnl);

    const best = buckets.slice(0, 10);
    const worst = buckets.slice(-10).reverse();

    res.json({
        ok: true,
        attributionMatrix,
        symbolBucketState,
        summary: {
            bucket_count: buckets.length,
            best,
            worst,
            total_trades: buckets.reduce((sum: number, b: any) => sum + n(b.trades, 0), 0),
            total_net_pnl: buckets.reduce((sum: number, b: any) => sum + n(b.netPnl, 0), 0),
            total_gross_pnl: buckets.reduce((sum: number, b: any) => sum + n(b.grossPnl, 0), 0),
            total_costs: buckets.reduce((sum: number, b: any) => sum + n(b.costs, 0), 0)
        }
    });
});

app.get('/api/v833/heatmap', (_, res) => {
    const results: any[] = [];
    const symbols = settings.trading?.symbols || ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT'];
    for (const sym of symbols) {
        const p = state.open_positions.get(sym);
        const stateObj = getSymbolStrategyState(sym);
        const lastScore = stateObj.lastSignalScore || 0;
        const mockInd = { symbol: sym, ema_gap: lastScore / 10, adx: 25, atr_pct: 0.8, volume_ratio: 1.1, spread_pct: 0.05 };
        const regime = p?.entry_regime || regimeFromIndicators(mockInd, {});
        const strat = p?.entry_strategy || strategyForRegime(regime, settings.trading?.active_strategy || 'profit_hunter');
        const exp = getBucketExpectation(sym, regime, strat);
        results.push({
            symbol: sym,
            regime,
            strategy: strat,
            expectation: exp,
            score: lastScore,
            status: p ? 'holding' : 'scanning',
            pnl_pct: p ? ((state.prices.get(sym) || p.entry) - p.entry) / p.entry * 100 * (p.side === 'long' ? 1 : -1) : 0
        });
    }
    res.json({ ok: true, heatmap: results });
});
app.post('/api/v833/settings/section/:section', requireAuth, (req, res) => {
    const allowedSections = ['integrations', 'trading', 'strategies'];
    if (!allowedSections.includes(req.params.section)) {
        return res.status(400).json({ ok: false, error: 'invalid_section' });
    }
    settings[req.params.section] = { ...settings[req.params.section], ...req.body.data };
    saveSettingsToFile();
    if (req.params.section === 'integrations') {
        const targetUrl = getWsUrl();
        if (klineWs && klineWs.url !== targetUrl) {
            console.log(`[WS] Switching integration env, closing WS to reconnect to ${targetUrl}`);
            klineWs.close();
            activeSubscriptions.clear();
            klineCache.clear();
        }
    }
    res.json({ ok: true, settings: sanitizeSettingsForResponse(settings) });
});
app.post('/api/v833/settings/strategy/:strategyId', requireAuth, (req, res) => {
    settings.strategies[req.params.strategyId] = { ...settings.strategies[req.params.strategyId], ...req.body.data };
    saveSettingsToFile();
    res.json({ ok: true, settings: sanitizeSettingsForResponse(settings) });
});
app.post('/api/v833/settings/toggle_auto_strategy', requireAuth, (req, res) => {
    if (settings.trading) {
        settings.trading.auto_strategy = req.body?.enabled ?? !settings.trading.auto_strategy;
        saveSettingsToFile();
    }
    res.json({ ok: true, auto_strategy: settings.trading?.auto_strategy });
});

app.get('/api/v833/state', async (_, res) => {
    checkSystemGuardrails();
    const isLive = checkIsLive();
    const pos = state.open_positions.get(state.symbol);
    const totalClosed = state.stats.closes || (state.stats.wins + state.stats.losses) || 0;
    const wr = totalClosed > 0 ? (state.stats.wins / totalClosed) * 100 : 0;
    res.json({
        version: state.version, enabled: state.trading_enabled, trading_enabled: state.trading_enabled,
        balance: state.balance, total_pnl: state.total_pnl, model_experience: computeMlXpFromState(),
        open_positions_count: pos ? 1 : 0, is_searching_entry: state.trading_enabled && !pos,
        entry_price: pos?.entry || 0, position_qty: pos?.qty || 0, side: pos?.side || 'long',
        peak_profit_pct: pos?.peak_pnl_pct || 0,
        summary: { total_trades: state.stats.closes, winning_trades: state.stats.wins, losing_trades: state.stats.losses, flats: state.stats.flats, 'winrate_%': parseFloat(wr.toFixed(1)) },
        trade_stats: { opened_total: state.stats.opens, open_now: state.open_positions.size, closed_total: state.stats.closes, wins: state.stats.wins, losses: state.stats.losses, flats: state.stats.flats, "winrate_%": parseFloat(wr.toFixed(1)) },
        symbol: state.symbol, price: state.price, equity: getTradingEquity(),
        kill_switch: state.kill_switch,
        kill_switch_reason: state.kill_switch_reason,
        kill_switch_state: getKillSwitchState({}),
        kill_switch_details: getKillSwitchDetails({}),
        v4_regime_gate: getV4RegimeGateConfig(),
        daily_drawdown_pct: parseFloat(currentDrawdownPct().toFixed(3)),
        consecutive_losses: state.consecutive_losses,
        completed_trade_stats: getCompletedTradeStats(),
        duplicate_close_ignored_count: n(state.duplicate_close_ignored_count, 0),
        trade_log: state.trade_log,
        model_eval_log: state.model_eval_log
    });
});

async function runScoreAnalysisCalculation(symbol: string) {
    let price = state.prices.get(symbol) || (symbol === state.symbol ? state.price : 0);
    let ticker: any = { lastPrice: String(price || "65000"), priceChangePercent: "0" };
    if (!price || price === 0) {
        try {
            ticker = await fetchBinancePublic(`/fapi/v1/ticker/24hr?symbol=${symbol}`);
            price = parseFloat(ticker.lastPrice) || state.price || 65000;
        } catch {}
    }
    let parts: any = { ema_gap: 0, adx: 0, rsi: 50, macd_hist: 0, volume_ratio: 1, is_squeezing: false, oi_change: 0, atr_pct: 0.5, stoch_k: 50, support_distance: -0.5, resistance_distance: 0.5, bb_width: 0.2, momentum_expansion: 0, is_bull_regime: true, is_bear_regime: false, volume_spike: 0, neural_convergence: 80, wall_blocker: 0, neural_rejection: 0, searching_cycles: 42, expected_R: 1.5, breakout_close_confirmed: false, wick_to_body_ratio: 0.1, cvd_delta: 0, obv_slope: 0, retest_ok: true };
    try {
        const klines = await fetchKlines(symbol, '1m', 100);
        if (klines && klines.length >= 50) {
            const closes = klines.map((k: any) => k.close), highs = klines.map((k: any) => k.high), lows = klines.map((k: any) => k.low), volumes = klines.map((k: any) => k.volume);
            const last = closes[closes.length - 1];
            const ema20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
            parts.ema_gap = (last - ema20) / last;
            let trSum = 0; for (let i = closes.length - 14; i < closes.length; i++) trSum += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
            parts.atr_pct = (trSum / 14) / last * 100;
            let plusDM = 0, minusDM = 0, tr = 0;
            for (let i = closes.length - 14; i < closes.length; i++) { const up = highs[i] - highs[i - 1], dn = lows[i - 1] - lows[i]; if (up > dn && up > 0) plusDM += up; if (dn > up && dn > 0) minusDM += dn; tr += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1])); }
            parts.adx = tr > 0 ? 100 * Math.abs(plusDM - minusDM) / (plusDM + minusDM) : 0;
            let gain = 0, loss = 0; for (let i = closes.length - 14; i < closes.length; i++) { const diff = closes[i] - closes[i - 1]; if (diff > 0) gain += diff; else loss -= diff; }
            parts.rsi = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
            parts.macd_hist = (last - closes[closes.length - 12]) / closes[closes.length - 12] * 100;
            const avgVol = volumes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
            parts.volume_ratio = volumes[volumes.length - 1] / avgVol;
            const sma20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
            const variance = closes.slice(-20).reduce((s: number, c: number) => s + Math.pow(c - sma20, 2), 0) / 20;
            parts.bb_width = Math.sqrt(variance) * 2 / sma20;
            const low14 = Math.min(...lows.slice(-14)), high14 = Math.max(...highs.slice(-14));
            parts.stoch_k = ((last - low14) / (high14 - low14)) * 100;
            parts.is_squeezing = parts.bb_width < 0.005;
            parts.momentum_expansion = parts.macd_hist > 0.5 ? 1 : 0;
            parts.volume_spike = parts.volume_ratio > 1.5 ? 1 : 0;
            parts.is_bull_regime = parts.ema_gap > 0.001 && parts.adx > 18;
            parts.is_bear_regime = parts.ema_gap < -0.001 && parts.adx > 18;
            parts.recent_candles = klines.slice(-3);

            // Extract premium advanced indicators & false breakout triggers
            extractAdvancedBreakoutIndicators(klines, parts);
        }
    } catch {}
    const { score, blockers, mtf, mlProb } = await calculateScore(parts, symbol);
    const groups = {
        technical: {
            ema_gap: parts.ema_gap,
            rsi: parts.rsi,
            adx: parts.adx,
            macd_hist: parts.macd_hist,
            stoch_k: parts.stoch_k
        },
        strategies: {
            ema_gap_cross: parts.ema_gap > 0,
            macd_reversal: parts.macd_hist > 0.2
        },
        ml: {
            confidence: mlProb,
            score
        },
        risk: {
            blocker_count: blockers.length,
            is_blocked: blockers.length > 0
        },
        extended_groups: {
            trend: {
                ema_gap: parts.ema_gap,
                adx: parts.adx,
                mtf_score: mtf?.score || 0
            },
            dynamic_oscillator: {
                rsi: parts.rsi,
                stoch_k: parts.stoch_k,
                macd_hist: parts.macd_hist
            },
            orderbook: {
                ob_imbalance: parts.ob_imbalance || 0,
                ob_spread_pct: parts.ob_spread_pct || 0.01,
                wall_blocker: parts.wall_blocker || 0
            },
            price_action: {
                breakout_close_confirmed: parts.breakout_close_confirmed || false,
                wick_to_body_ratio: parts.wick_to_body_ratio || 0.1,
                retest_ok: parts.retest_ok || true
            },
            volatility: {
                bb_width: parts.bb_width,
                atr_pct: parts.atr_pct,
                volume_ratio: parts.volume_ratio
            }
        }
    };
    return {
        regime: mtf.score > 0 ? 'bull' : mtf.score < 0 ? 'bear' : 'neutral',
        buy_threshold: CONFIG.BUY_THRESHOLD, sell_threshold: CONFIG.SELL_THRESHOLD,
        score, parts: { ...parts, tf_confidence: mlProb, tf_reversal_prob: 0.1, mtf_score: mtf?.score || 0 },
        blockers, indicator_count: 15, groups, candidates: []
    };
}

function getFallbackScoreAnalysis(symbol: string) {
    const price = state.prices.get(symbol) || 65000;
    const parts = { ema_gap: 0, adx: 18, rsi: 50, macd_hist: 0, volume_ratio: 1, is_squeezing: false, oi_change: 0, atr_pct: 0.5, stoch_k: 50, support_distance: -0.5, resistance_distance: 0.5, bb_width: 0.2, momentum_expansion: 0, is_bull_regime: true, is_bear_regime: false, volume_spike: 0, neural_convergence: 80, wall_blocker: 0, neural_rejection: 0, searching_cycles: 42, expected_R: 1.5, breakout_close_confirmed: false, wick_to_body_ratio: 0.1, cvd_delta: 0, obv_slope: 0, retest_ok: true, recent_candles: [] };
    const groups = {
        technical: { ema_gap: 0, rsi: 50, adx: 18, macd_hist: 0, stoch_k: 50 },
        strategies: { ema_gap_cross: false, macd_reversal: false },
        ml: { confidence: 0.5, score: 0 },
        risk: { blocker_count: 1, is_blocked: true },
        extended_groups: {
            trend: { ema_gap: 0, adx: 18, mtf_score: 0 },
            dynamic_oscillator: { rsi: 50, stoch_k: 50, macd_hist: 0 },
            orderbook: { ob_imbalance: 0, ob_spread_pct: 0.01, wall_blocker: 0 },
            price_action: { breakout_close_confirmed: false, wick_to_body_ratio: 0.1, retest_ok: true },
            volatility: { bb_width: 0.2, atr_pct: 0.5, volume_ratio: 1 }
        }
    };
    return {
        regime: 'neutral',
        buy_threshold: CONFIG.BUY_THRESHOLD, sell_threshold: CONFIG.SELL_THRESHOLD,
        score: 0, parts: { ...parts, tf_confidence: 0.5, tf_reversal_prob: 0.1, mtf_score: 0 },
        blockers: ['fetching_indicators_stream'], indicator_count: 15, groups, candidates: []
    };
}

app.get('/api/v833/score_analysis', async (req, res) => {
    const symbol = ((req.query.symbol as string) || state.symbol || 'BTCUSDT').toUpperCase();
    const cache = cachedScoreAnalysis.get(symbol);
    if (cache) {
        res.json(cache.data);
        if (Date.now() - cache.ts > 12000 && !activeBackgroundScoreAnalysis.has(symbol)) {
            activeBackgroundScoreAnalysis.add(symbol);
            (async () => {
                try {
                    const data = await runScoreAnalysisCalculation(symbol);
                    cachedScoreAnalysis.set(symbol, { ts: Date.now(), data });
                } catch (e: any) {
                    console.error(`[BACKGROUND SCORE_ANALYSIS ERROR] ${symbol}:`, e.message);
                } finally {
                    activeBackgroundScoreAnalysis.delete(symbol);
                }
            })();
        }
        return;
    }

    const fallback = getFallbackScoreAnalysis(symbol);
    cachedScoreAnalysis.set(symbol, { ts: Date.now(), data: fallback });
    if (!activeBackgroundScoreAnalysis.has(symbol)) {
        activeBackgroundScoreAnalysis.add(symbol);
        (async () => {
            try {
                const data = await runScoreAnalysisCalculation(symbol);
                cachedScoreAnalysis.set(symbol, { ts: Date.now(), data });
            } catch (e: any) {
                console.error(`[BACKGROUND SCORE_ANALYSIS SEED ERROR] ${symbol}:`, e.message);
            } finally {
                activeBackgroundScoreAnalysis.delete(symbol);
            }
        })();
    }
    return res.json(fallback);
});

async function computeCockpitSingle(symbol: string) {
    const hasWsPrice = typeof state.prices !== 'undefined' && state.prices.has(symbol) && (state.prices.get(symbol) || 0) > 0;
    const wsPrice = hasWsPrice ? (state.prices.get(symbol) || 0) : 0;
    
    let price = wsPrice;
    let priceSource = 'none';
    let displayPrice = 65000;
    let displayOnly = true;
    let hasRestPrice = false;
    
    let ticker: any = { lastPrice: "65000", priceChangePercent: "0" };
    
    if (hasWsPrice) {
        price = wsPrice;
        priceSource = 'websocket';
        displayPrice = wsPrice;
        displayOnly = false;
    } else {
        try {
            ticker = await fetchBinancePublic(`/fapi/v1/ticker/24hr?symbol=${symbol}`);
            const val = parseFloat(ticker?.lastPrice);
            if (val > 0) {
                price = val;
                priceSource = 'rest_fallback';
                displayPrice = val;
                displayOnly = true;
                hasRestPrice = true;
            } else {
                price = 0;
                priceSource = 'none';
                displayPrice = 65000;
                displayOnly = true;
            }
        } catch {
            price = 0;
            priceSource = 'none';
            displayPrice = 65000;
            displayOnly = true;
        }
    }
    
    state.price = price > 0 ? price : 65000;
    state.symbol = symbol;
    const isLive = checkIsLive();
    
    let klines: any[] = [];
    let parts: any = { ema_gap: 0, adx: 0, rsi: 50, macd_hist: 0, volume_ratio: 1, is_squeezing: false, oi_change: 0, atr_pct: 0.5, stoch_k: 50, support_distance: -0.5, resistance_distance: 0.5, bb_width: 0.2, momentum_expansion: 0, is_bull_regime: true, is_bear_regime: false, volume_spike: 0, neural_convergence: 80, wall_blocker: 0, neural_rejection: 0, searching_cycles: 42, expected_R: 1.5, breakout_close_confirmed: false, wick_to_body_ratio: 0.1, cvd_delta: 0, obv_slope: 0, retest_ok: true };
    try {
        klines = await fetchKlines(symbol, '1m', 100);
        if (klines && klines.length >= 50) {
            const closes = klines.map((k: any) => k.close), highs = klines.map((k: any) => k.high), lows = klines.map((k: any) => k.low), volumes = klines.map((k: any) => k.volume);
            const last = closes[closes.length - 1];
            const ema20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
            parts.ema_gap = (last - ema20) / last;
            let trSum = 0; for (let i = closes.length - 14; i < closes.length; i++) trSum += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
            parts.atr_pct = (trSum / 14) / last * 100;
            let plusDM = 0, minusDM = 0, tr = 0;
            for (let i = closes.length - 14; i < closes.length; i++) { const up = highs[i] - highs[i - 1], dn = lows[i - 1] - lows[i]; if (up > dn && up > 0) plusDM += up; if (dn > up && dn > 0) minusDM += dn; tr += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1])); }
            parts.adx = tr > 0 ? 100 * Math.abs(plusDM - minusDM) / (plusDM + minusDM) : 0;
            let gain = 0, loss = 0; for (let i = closes.length - 14; i < closes.length; i++) { const diff = closes[i] - closes[i - 1]; if (diff > 0) gain += diff; else loss -= diff; }
            parts.rsi = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
            parts.macd_hist = (last - closes[closes.length - 12]) / closes[closes.length - 12] * 100;
            const avgVol = volumes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
            parts.volume_ratio = volumes[volumes.length - 1] / avgVol;
            const sma20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
            const variance = closes.slice(-20).reduce((s: number, c: number) => s + Math.pow(c - sma20, 2), 0) / 20;
            parts.bb_width = Math.sqrt(variance) * 2 / sma20;
            const low14 = Math.min(...lows.slice(-14)), high14 = Math.max(...highs.slice(-14));
            parts.stoch_k = ((last - low14) / (high14 - low14)) * 100;
            parts.is_squeezing = parts.bb_width < 0.005;
            parts.momentum_expansion = parts.macd_hist > 0.5 ? 1 : 0;
            parts.volume_spike = parts.volume_ratio > 1.5 ? 1 : 0;
            parts.is_bull_regime = parts.ema_gap > 0.001 && parts.adx > 18;
            parts.is_bear_regime = parts.ema_gap < -0.001 && parts.adx > 18;
            
            // Coin bazlı geçmiş güncelleme
            const emaHist = getCoinHistory(state.emaGapHistory, symbol);
            const rsiHist = getCoinHistory(state.rsiHistory, symbol);
            const macdHist = getCoinHistory(state.macdHistHistory, symbol);
            emaHist.push(parts.ema_gap); if (emaHist.length > 20) emaHist.shift();
            rsiHist.push(parts.rsi); if (rsiHist.length > 20) rsiHist.shift();
            macdHist.push(parts.macd_hist); if (macdHist.length > 20) macdHist.shift();
            // Son 3 mumu parts'a ekle (formasyon için)
            parts.recent_candles = klines.slice(-3);

            // Extract premium advanced indicators & false breakout triggers
            extractAdvancedBreakoutIndicators(klines, parts);
        }
    } catch {}
    
    const ob = await getOrderbookSignals(symbol);
    const regime = regimeFromIndicators({ ...parts, ob_spread_pct: ob.spread_pct, ob_imbalance: ob.imbalance }, ob);
    const selectedStrategy = strategyForRegime(regime, settings.trading?.active_strategy || 'profit_hunter');
    const adaptiveTh = adaptiveThresholdFor(regime, settings.strategies?.[selectedStrategy] || {});

    let ctx = { oi: undefined, vwap: undefined, liq: { bias: 0, source: 'none' as const }, btcDom: undefined, regime: 'neutral' as MarketRegime, momentumConfirmed: false, score: 0, blockers: [] as string[], target: undefined, stop: undefined };
    try {
        const klines5m = await fetchKlines(symbol, '5m', 60);
        ctx = await getUnifiedMarketContext(symbol, klines5m || [], parts) as any;
        parts.oi = ctx.oi;
        parts.vwap = ctx.vwap;
        parts.liq = ctx.liq;
        parts.btcDom = ctx.btcDom;
        parts.regime = ctx.regime;
        parts.momentumConfirmed = ctx.momentumConfirmed;
        parts.contextScore = ctx.score;
        parts.contextBlockers = ctx.blockers;
    } catch (e) {
        console.error(`[COCKPIT CONTEXT ERROR] Failed to fetch context in single cockpit route:`, e);
    }

    const { score: baseScore, blockers, mtf, mlProb } = await calculateScore(parts, symbol);
    const score = baseScore + getBucketExpectation(symbol, regime, selectedStrategy) * 2 - executionCostEstimate(parts, 0).totalPct * 0.02;
    
    // ADAPTIVE ROUTER
    if (settings.trading?.auto_strategy || settings.trading?.active_strategy === 'auto_router_v833') {
        const newStrategy = adaptiveRouter(parts, mtf, mlProb);
        if (settings.trading.active_strategy !== 'auto_router_v833' && newStrategy !== settings.trading.active_strategy) {
            console.log(`[ADAPTIVE] Strateji değişti: ${settings.trading.active_strategy} → ${newStrategy}`);
            settings.trading.active_strategy = newStrategy;
            saveSettingsToFile();
        }
    }
    
    // FIX A: sembol bazında doğru strateji parametresini al
    const { name: strategyName, params: strategyParams } = getSymbolStrategyParams(symbol);
    const adaptive = getAdaptiveRiskProfile(strategyName, parts, mtf, score, strategyParams);
    const longTh = strategyParams.long_threshold || CONFIG.BUY_THRESHOLD;
    const shortTh = strategyParams.short_threshold || CONFIG.SELL_THRESHOLD;
    let side = score >= longTh ? 'long' : score <= shortTh ? 'short' : 'none';
    
    if (isMeanReversionStrategy(strategyName) && adaptive.gridMode && Math.abs(score) < (strategyParams.grid_max_score_abs || 2.5)) {
        side = side === 'none' ? (score >= 0 ? 'long' : 'short') : side;
    }
    
    if (side === 'none' && blockers.length === 0) {
        blockers.push('score_below_threshold');
    } else if (side !== 'none' && blockers.includes('score_below_threshold')) {
        const idx = blockers.indexOf('score_below_threshold');
        if (idx > -1) blockers.splice(idx, 1);
    }
    
    let action = 'hold'; const pos = state.open_positions.get(symbol);
    if (pos) {
        pos.active_strategy = settings.trading?.active_strategy;
        if (!pos.entry_strategy) {
            pos.entry_strategy = pos.strategy || settings.trading?.active_strategy;
        }
        if (!pos.locked_strategy) {
            pos.locked_strategy = pos.entry_strategy;
        }
        state.open_positions.set(symbol, pos);
        
        // ADAPTIVE ROUTER FIX: Pozisyon hangi strateji ile açıldıysa o stratejinin target'ları kullanılır
        const posStrategyName = pos.locked_strategy;
        const posStrategyParams = settings.strategies?.[posStrategyName] || strategyParams;

        const pnlPct = (pos.side === 'long' ? (price - pos.entry) : (pos.entry - price)) / pos.entry * 100;
        if (pnlPct > pos.peak_pnl_pct) {
            pos.peak_pnl_pct = pnlPct;
            pos.peak_pnl_price = price;
            pos.peakpnlprice = price;
        }
        
        const isScalpNode = pos.strategy_kind === 'scalp' || pos.strategykind === 'scalp' || bool(settings?.trading?.scalp_mode, bool(settings?.trading?.scalpmode, false));
        if (isScalpNode) {
            const scalpExit = shouldExitScalp(pos, price);
            if (scalpExit.exit) {
                await closePosition(symbol, price, scalpExit.reason, scalpExit.ratio);
                action = scalpExit.reason;
                if (scalpExit.ratio < 1.0) {
                    pos.partial_tp_hit = true;
                    state.open_positions.set(symbol, pos);
                }
            }
        }

        if (action === 'hold') {
            // Kademeli TP ve SL Yönetimi — posStrategyParams üzerinden alınır
            const usePartialTP = posStrategyParams.use_partial_tp && !pos.partial_tp_hit;
            const tp1Threshold = posStrategyParams.tp1 || CONFIG.TP_PERCENT[0];
            const tp2Threshold = posStrategyParams.tp2 || CONFIG.TP_PERCENT[1];
            const slThreshold = posStrategyParams.sl || CONFIG.SL_PERCENT;
            
            const isSlHit = pos.sl && pos.sl !== 0
                ? (pos.side === 'long' ? (price <= pos.sl) : (price >= pos.sl))
                : (pnlPct <= -slThreshold);
                
            const isTp1Hit = pos.tp1 && pos.tp1 !== 0
                ? (pos.side === 'long' ? (price >= pos.tp1) : (price <= pos.tp1))
                : (pnlPct >= tp1Threshold);
                
            const isTp2Hit = pos.tp2 && pos.tp2 !== 0
                ? (pos.side === 'long' ? (price >= pos.tp2) : (price <= pos.tp2))
                : (pnlPct >= tp2Threshold);

            if (isTp1Hit && usePartialTP) {
                const partialRatio = posStrategyParams.partial_tp_ratio || 0.5;
                await closePosition(symbol, price, 'partial_tp', partialRatio);
                action = 'partial_tp';
            } else if (isSlHit) {
                await closePosition(symbol, price, 'stop_loss');
                action = 'stop_loss';
            } else if (pos.partial_tp_hit && isTp2Hit) {
                await closePosition(symbol, price, 'take_profit_2');
                action = 'take_profit_2';
            } else if (!posStrategyParams.use_partial_tp && isTp1Hit) {
                await closePosition(symbol, price, 'take_profit_1');
                action = 'take_profit_1';
            } else if (pos.peak_pnl_pct > trailActivationRR && pnlPct < pos.peak_pnl_pct * 0.7) {
                await closePosition(symbol, price, 'trailing');
                action = 'trailing';
            } else if (posStrategyParams.max_hold_minutes && (Date.now() - pos.entry_time) / 60000 > posStrategyParams.max_hold_minutes) {
                await closePosition(symbol, price, 'time_exit');
                action = 'time_exit';
            }
        }
        // High-Precision Pullback & Reversal State Machine
        const macdHistArr = getCoinHistory(state.macdHistHistory, symbol);
        const prevMacdHist = macdHistArr.length > 1 ? macdHistArr[macdHistArr.length - 2] : parts.macd_hist;

        let pullbackWarning = false;
        let reversalConfirm = false;

        if (pos.side === 'long') {
            const checks = checkLongPullbackAndReversal(klines, parts, prevMacdHist);
            pullbackWarning = checks.pullbackWarning;
            reversalConfirm = checks.reversalConfirm;
        } else if (pos.side === 'short') {
            const checks = checkShortPullbackAndReversal(klines, parts, prevMacdHist);
            pullbackWarning = checks.pullbackWarning;
            reversalConfirm = checks.reversalConfirm;
        }

        if (reversalConfirm) {
            const targetSide = pos.side === 'long' ? 'short' : 'long';
            console.log(`[STATE MACHINE] Reversal confirmed for ${symbol}<sup>${pos.side} → ${targetSide}</sup>. Executing flip Transition.`);
            const flipBlockerDecision = buildReversalFlipBlockerDecision(blockers);
            const rawFlipBlockers = flipBlockerDecision.raw_blockers;
            const cleanBlockers = flipBlockerDecision.clean_blockers;
            if (flipBlockerDecision.weak_score_dead_zone_softened) {
                parts.reversal_flip_size_mult = Math.min(n(parts.reversal_flip_size_mult, 1), 0.5);
            }
            parts.reversal_flip_trace = {
                ts: Date.now(),
                symbol,
                source: 'single_slot_state_machine',
                from_side: pos.side,
                target_side: targetSide,
                score: roundDiag(score, 6),
                raw_blockers: rawFlipBlockers,
                clean_blockers: cleanBlockers,
                softened_blockers: flipBlockerDecision.softened_blockers,
                weak_score_dead_zone_softened: flipBlockerDecision.weak_score_dead_zone_softened,
                reversal_flip_size_mult: parts.reversal_flip_size_mult ?? 1,
                trading_enabled: state.trading_enabled,
                flip_open_attempted: false,
                flip_opened: false,
            };
            await closePosition(symbol, price, 'reversal_confirm');
            if (state.trading_enabled) {
                if (cleanBlockers.length === 0) {
                    const flipOpenResult = await openPosition(symbol, targetSide, price, score, { mtf, mlProb, parts, reversal_flip: true });
                    parts.reversal_flip_trace.flip_open_attempted = true;
                    parts.reversal_flip_trace.flip_opened = !!flipOpenResult?.ok;
                    parts.reversal_flip_trace.flip_open_result = flipOpenResult || null;
                    action = flipOpenResult?.ok ? 'reversal_opened' : 'reversal_confirmed_closed';
                } else {
                    parts.reversal_flip_trace.block_reason = 'clean_blockers_not_empty';
                    action = 'reversal_confirmed_closed';
                }
            }
        } else if (pullbackWarning) {
            pos.pullback_warning_active = true;
            if (!pos.pullback_size_reduced) {
                pos.pullback_size_reduced = true;
                const reduceRatio = 0.3; // 30% risk mitigation reduction
                console.log(`[STATE MACHINE] Pullback Warning activated for ${symbol} (${pos.side}). Reducing size by 30%.`);
                await closePosition(symbol, price, 'pullback_warning_reduction', reduceRatio);
                action = 'pullback_reduced';
            }
            // Tighten stop loss to break-even to neutralize downside risk
            const isLong = pos.side === 'long';
            if (isLong) {
                pos.sl = Math.max(pos.sl || 0, pos.entry);
            } else {
                pos.sl = pos.sl !== 0 ? Math.min(pos.sl, pos.entry) : pos.entry;
            }
            state.open_positions.set(symbol, pos);
            console.log(`[STATE MACHINE] Tightening stop loss to break-even for ${symbol} state=PULLBACK_WARNING.`);
        } else {
            pos.pullback_warning_active = false;
        }

        // Dynamic Grid safety de-activation / termination
        if (pos.grid_mode) {
            const gridCheck = shouldDisableGrid(parts, mtf);
            if (gridCheck.shouldDisable) {
                console.log(`[STATE MACHINE] [GRID SAFETY] Grid Mode Disabled during holding for ${symbol}. Reason: ${gridCheck.reason}`);
                pos.grid_mode = false;
                pos.grid_disabled_mid_holding = true;
                pos.grid_disabled_reason = gridCheck.reason;
                try {
                    await queryBinance('/fapi/v1/allOpenOrders', 'DELETE', { symbol });
                    console.log(`[STATE MACHINE] [GRID SAFETY] Successfully cancelled residual limit layers on Binance.`);
                } catch (e: any) {
                    console.log(`[STATE MACHINE] Cancel layers failed or paper trading: ${e.message}`);
                }
            }
        }
    }
    if (!pos && side !== 'none' && blockers.length === 0 && state.trading_enabled && price > 0) {
        if (canOpenNewPosition(getTradingEquity())) {
            const openResult = await openPosition(symbol, side, price, score, { mtf, mlProb, parts, ctx });
            if (openResult && openResult.ok) {
                action = adaptive.gridMode ? 'opened_grid' : 'opened';
            } else {
                const failReason = openResult?.reason || 'open_failed';
                blockers.push(failReason);
                action = 'open_failed';
            }
        } else {
            blockers.push('can_not_open_new_position');
            action = 'open_failed';
        }
    }
    
    const currentPos = state.open_positions.get(symbol);
    const unrealizedPnl = currentPos ? (currentPos.side === 'long' ? price - currentPos.entry : currentPos.entry - price) * currentPos.qty : 0;
    const totalClosed = state.stats.closes || (state.stats.wins + state.stats.losses) || 0;
    const winrate = totalClosed > 0 ? (state.stats.wins / totalClosed) * 100 : 0;
    
    const groups = {
        technical: {
            ema_gap: parts.ema_gap,
            rsi: parts.rsi,
            adx: parts.adx,
            macd_hist: parts.macd_hist,
            stoch_k: parts.stoch_k
        },
        strategies: {
            ema_gap_cross: parts.ema_gap > 0,
            macd_reversal: parts.macd_hist > 0.2
        },
        ml: {
            confidence: mlProb,
            score
        },
        risk: {
            blocker_count: blockers.length,
            is_blocked: blockers.length > 0
        },
        extended_groups: {
            trend: {
                ema_gap: parts.ema_gap,
                adx: parts.adx,
                mtf_score: mtf?.score || 0
            },
            dynamic_oscillator: {
                rsi: parts.rsi,
                stoch_k: parts.stoch_k,
                macd_hist: parts.macd_hist
            },
            orderbook: {
                ob_imbalance: parts.ob_imbalance || 0,
                ob_spread_pct: parts.ob_spread_pct || 0.01,
                wall_blocker: parts.wall_blocker || 0
            },
            price_action: {
                breakout_close_confirmed: parts.breakout_close_confirmed || false,
                wick_to_body_ratio: parts.wick_to_body_ratio || 0.1,
                retest_ok: parts.retest_ok || true
            },
            volatility: {
                bb_width: parts.bb_width,
                atr_pct: parts.atr_pct,
                volume_ratio: parts.volume_ratio
            }
        }
    };

    const cockpitResponseObj = {
        marketContext: ctx,
        oi: ctx.oi,
        vwap: ctx.vwap,
        liquidation: ctx.liq,
        btcDominance: ctx.btcDom,
        enabled: state.trading_enabled, trading_enabled: state.trading_enabled, active_strategy: settings.trading?.active_strategy, strategy: settings.trading?.active_strategy,
        balance: state.balance, initial_balance: state.initial_balance, total_pnl: state.total_pnl,
        model_experience: computeMlXpFromState(), open_positions_count: currentPos ? 1 : 0,
        is_searching_entry: state.trading_enabled && !currentPos, entry_price: currentPos?.entry || 0, position_qty: currentPos?.qty || 0,
        side: currentPos?.side || 'long', peak_profit_pct: currentPos?.peak_pnl_pct || 0,
        summary: { total_trades: state.stats.closes, winning_trades: state.stats.wins, losing_trades: state.stats.losses, flats: state.stats.flats, 'winrate_%': parseFloat(winrate.toFixed(1)) },
        trade_stats: { opened_total: state.stats.opens, open_now: state.open_positions.size, closed_total: state.stats.closes, wins: state.stats.wins, losses: state.stats.losses, flats: state.stats.flats, "winrate_%": parseFloat(winrate.toFixed(1)) },
        symbol, price, change24h_pct: parseFloat(ticker.priceChangePercent) || 0, equity: getTradingEquity(unrealizedPnl),
        price_source: priceSource,
        display_price: displayPrice,
        display_only: displayOnly,
        ws: { status: (state.ws_online && typeof activeSubscriptions !== 'undefined' && activeSubscriptions.size > 0) ? 'ws_online' : 'ws_connecting', ready: !!(state.ws_online && typeof activeSubscriptions !== 'undefined' && activeSubscriptions.size > 0) },
        last_error: state.last_error, is_live: isLive, paper_only_lock: settings.trading?.paper_only_lock,
        regime, selected_strategy: selectedStrategy, adaptive_thresholds: adaptiveTh,
        diagnostics: { regime: mtf.score > 0 ? 'bull' : mtf.score < 0 ? 'bear' : 'neutral', buy_threshold: CONFIG.BUY_THRESHOLD, sell_threshold: CONFIG.SELL_THRESHOLD, score, parts: { ...parts, mtf_score: mtf?.score || 0 }, mtf: mtf || { score: 0, conflict: false } },
        score_analysis: { regime: mtf.score > 0 ? 'bull' : mtf.score < 0 ? 'bear' : 'neutral', buy_threshold: CONFIG.BUY_THRESHOLD, sell_threshold: CONFIG.SELL_THRESHOLD, score, parts: { ...parts, tf_confidence: mlProb, tf_reversal_prob: 0.1, mtf_score: mtf?.score || 0 }, blockers, indicator_count: 14, groups, ml_maturity_phase: parts.ml_maturity_phase || 'no_model', ml_weight: parts.ml_weight ?? 0, ml_prob: parts.ml_prob ?? 0.5, ml_completed_trades: getCompletedTradeCount() },
        signal: { side, score, reasons: blockers.length ? blockers : [mtf && mtf.score > 0 ? 'MTF Bullish' : 'Neutral'], parts },
        ml_router: { confidence: mlProb, verdict: side !== 'none' ? 'READY' : 'WAIT', mtf_score: mtf?.score || 0, expected_R: 1.5, selected_strategy: settings.trading?.active_strategy },
        risk_manager: { blockers, consensus: mlProb > 0.65 ? "Confirmed" : "Divergent", is_confirmed: mlProb > 0.55, score_pct: Math.min(100, Math.abs(score / CONFIG.BUY_THRESHOLD) * 100) || 0 },
        adaptive_risk: strategyParams ? getAdaptiveRiskProfile(settings.trading?.active_strategy || '', parts, mtf, score, strategyParams) : null,
        support: { price: (price > 0 ? price : displayPrice) * 0.98, distance_pct: 2 }, resistance: { price: (price > 0 ? price : displayPrice) * 1.02, distance_pct: 2 },
        position: { 
            is_searching: state.trading_enabled && !currentPos, 
            long: currentPos?.side === 'long' ? { entry: currentPos.entry, qty: currentPos.qty, pnl: unrealizedPnl, tp1: currentPos.tp1, tp2: currentPos.tp2, tp3: currentPos.tp3, sl: currentPos.sl, move_pct: ((price - currentPos.entry) / currentPos.entry) * 100, partial_tp_hit: currentPos.partial_tp_hit || false, remaining_qty: currentPos.remaining_qty || currentPos.qty, entry_strategy: currentPos.entry_strategy || currentPos.strategy || settings.trading?.active_strategy, active_strategy: currentPos.active_strategy || settings.trading?.active_strategy } : {}, 
            short: currentPos?.side === 'short' ? { entry: currentPos.entry, qty: currentPos.qty, pnl: unrealizedPnl, tp1: currentPos.tp1, tp2: currentPos.tp2, tp3: currentPos.tp3, sl: currentPos.sl, move_pct: ((currentPos.entry - price) / currentPos.entry) * 100, partial_tp_hit: currentPos.partial_tp_hit || false, remaining_qty: currentPos.remaining_qty || currentPos.qty, entry_strategy: currentPos.entry_strategy || currentPos.strategy || settings.trading?.active_strategy, active_strategy: currentPos.active_strategy || settings.trading?.active_strategy } : {} 
        }
    };
    return cockpitResponseObj;
}

function getFallbackCockpitSingle(symbol: string) {
    const hasWsPrice = typeof state.prices !== 'undefined' && state.prices.has(symbol) && (state.prices.get(symbol) || 0) > 0;
    const price = hasWsPrice ? (state.prices.get(symbol) || 0) : 0;
    const calcPrice = hasWsPrice ? price : 65000;
    
    const isLive = checkIsLive();
    const parts = { ema_gap: 0, adx: 18, rsi: 50, macd_hist: 0, volume_ratio: 1, is_squeezing: false, oi_change: 0, atr_pct: 0.5, stoch_k: 50, support_distance: -0.5, resistance_distance: 0.5, bb_width: 0.2, momentum_expansion: 0, is_bull_regime: true, is_bear_regime: false, volume_spike: 0, neural_convergence: 80, wall_blocker: 0, neural_rejection: 0, searching_cycles: 42, expected_R: 1.5, breakout_close_confirmed: false, wick_to_body_ratio: 0.1, cvd_delta: 0, obv_slope: 0, retest_ok: true, recent_candles: [] };
    const groups = {
        technical: { ema_gap: 0, rsi: 50, adx: 18, macd_hist: 0, stoch_k: 50 },
        strategies: { ema_gap_cross: false, macd_reversal: false },
        ml: { confidence: 0.5, score: 0 },
        risk: { blocker_count: 1, is_blocked: true },
        extended_groups: {
            trend: { ema_gap: 0, adx: 18, mtf_score: 0 },
            dynamic_oscillator: { rsi: 50, stoch_k: 50, macd_hist: 0 },
            orderbook: { ob_imbalance: 0, ob_spread_pct: 0.01, wall_blocker: 0 },
            price_action: { breakout_close_confirmed: false, wick_to_body_ratio: 0.1, retest_ok: true },
            volatility: { bb_width: 0.2, atr_pct: 0.5, volume_ratio: 1 }
        }
    };
    const ctx = { oi: undefined, vwap: undefined, liq: { bias: 0, source: 'none' as const }, btcDom: undefined, regime: 'neutral' as MarketRegime, momentumConfirmed: false, score: 0, blockers: [] as string[] };
    const currentPos = state.open_positions.get(symbol);
    const unrealizedPnl = currentPos ? (currentPos.side === 'long' ? (calcPrice - currentPos.entry) : (currentPos.entry - calcPrice)) * currentPos.qty : 0;

    return {
        marketContext: ctx, oi: undefined, vwap: undefined, liquidation: ctx.liq, btcDominance: undefined,
        symbol, price, change24h_pct: 0, equity: getTradingEquity(unrealizedPnl),
        price_source: hasWsPrice ? 'websocket' : 'none',
        display_price: calcPrice,
        display_only: !hasWsPrice,
        ws: { status: (state.ws_online && typeof activeSubscriptions !== 'undefined' && activeSubscriptions.size > 0) ? 'ws_online' : 'ws_connecting', ready: !!(state.ws_online && typeof activeSubscriptions !== 'undefined' && activeSubscriptions.size > 0) },
        last_error: state.last_error, is_live: isLive, paper_only_lock: settings.trading?.paper_only_lock,
        regime: 'neutral', selected_strategy: settings.trading?.active_strategy, adaptive_thresholds: {},
        diagnostics: { regime: 'neutral', buy_threshold: CONFIG.BUY_THRESHOLD, sell_threshold: CONFIG.SELL_THRESHOLD, score: 0, parts: { ...parts, mtf_score: 0 }, mtf: { score: 0, conflict: false } },
        score_analysis: { regime: 'neutral', buy_threshold: CONFIG.BUY_THRESHOLD, sell_threshold: CONFIG.SELL_THRESHOLD, score: 0, parts: { ...parts, tf_confidence: 0.5, tf_reversal_prob: 0.1, mtf_score: 0 }, blockers: ['fetching_indicators_stream'], indicator_count: 14, groups },
        signal: { side: 'none', score: 0, reasons: ['fetching_indicators_stream'], parts },
        ml_router: { confidence: 0.5, verdict: 'WAIT', mtf_score: 0, expected_R: 1.5, selected_strategy: settings.trading?.active_strategy },
        risk_manager: { blockers: ['fetching_indicators_stream'], consensus: "Divergent", is_confirmed: false, score_pct: 0 },
        adaptive_risk: null,
        support: { price: calcPrice * 0.98, distance_pct: 2 }, resistance: { price: calcPrice * 1.02, distance_pct: 2 },
        position: {
            is_searching: state.trading_enabled && !currentPos,
            long: currentPos?.side === 'long' ? { entry: currentPos.entry, qty: currentPos.qty, pnl: unrealizedPnl, tp1: currentPos.tp1, tp2: currentPos.tp2, tp3: currentPos.tp3, sl: currentPos.sl, move_pct: ((calcPrice - currentPos.entry) / currentPos.entry) * 100, partial_tp_hit: currentPos.partial_tp_hit || false, remaining_qty: currentPos.remaining_qty || currentPos.qty, entry_strategy: currentPos.entry_strategy || currentPos.strategy || settings.trading?.active_strategy, active_strategy: currentPos.active_strategy || settings.trading?.active_strategy } : {},
            short: currentPos?.side === 'short' ? { entry: currentPos.entry, qty: currentPos.qty, pnl: unrealizedPnl, tp1: currentPos.tp1, tp2: currentPos.tp2, tp3: currentPos.tp3, sl: currentPos.sl, move_pct: ((currentPos.entry - calcPrice) / currentPos.entry) * 100, partial_tp_hit: currentPos.partial_tp_hit || false, remaining_qty: currentPos.remaining_qty || currentPos.qty, entry_strategy: currentPos.entry_strategy || currentPos.strategy || settings.trading?.active_strategy, active_strategy: currentPos.active_strategy || settings.trading?.active_strategy } : {}
        }
    };
}

app.get('/api/v833/cockpit', async (req, res) => {
    const symbol = ((req.query.symbol as string) || state.symbol || 'BTCUSDT').toUpperCase();
    const cache = cachedCockpitSingle.get(symbol);
    if (cache) {
        res.json(cache.data);
        if (Date.now() - cache.ts > 12000 && !activeBackgroundCockpitSingle.has(symbol)) {
            activeBackgroundCockpitSingle.add(symbol);
            (async () => {
                try {
                    const data = await computeCockpitSingle(symbol);
                    cachedCockpitSingle.set(symbol, { ts: Date.now(), data });
                } catch (e: any) {
                    console.error(`[BACKGROUND COCKPIT SINGLE ERROR] ${symbol}:`, e.message);
                } finally {
                    activeBackgroundCockpitSingle.delete(symbol);
                }
            })();
        }
        return;
    }

    const fallback = getFallbackCockpitSingle(symbol);
    cachedCockpitSingle.set(symbol, { ts: Date.now(), data: fallback });
    if (!activeBackgroundCockpitSingle.has(symbol)) {
        activeBackgroundCockpitSingle.add(symbol);
        (async () => {
            try {
                const data = await computeCockpitSingle(symbol);
                cachedCockpitSingle.set(symbol, { ts: Date.now(), data });
            } catch (e: any) {
                console.error(`[BACKGROUND COCKPIT SINGLE SEED ERROR] ${symbol}:`, e.message);
            } finally {
                activeBackgroundCockpitSingle.delete(symbol);
            }
        })();
    }
    return res.json(fallback);
});

/**
 * Çoklu coin modu için cockpit_multi endpoint'i.
 * Tanımlı slotlar üzerinde döner ve her slotun kendi durumunu korur.
 */
async function computeCockpitMulti() {
    const isLive = checkIsLive();
    // Slotları kontrol et, yoksa varsayılan tanımla
    if (!state.multi_coin_slots || state.multi_coin_slots.length === 0) {
        state.multi_coin_slots = [
            { symbol: 'BTCUSDT', trading_enabled: false },
            { symbol: 'ETHUSDT', trading_enabled: false },
            { symbol: 'SOLUSDT', trading_enabled: false }
        ];
    }
    const symbols = state.multi_coin_slots.map((s: any) => s.symbol);
    const results: any[] = [];

    for (const symbol of symbols) {
        let price = state.prices.get(symbol) || 0;
        let ticker: any = { lastPrice: String(price), priceChangePercent: "0" };
        if (price <= 0 && Date.now() - (lastManualCloseMap.get(symbol) || 0) > 30000) {
            try {
                ticker = await fetchBinancePublic(`/fapi/v1/ticker/24hr?symbol=${symbol}`);
                price = parseFloat(ticker.lastPrice) || 0;
            } catch {
                continue;
            }
        }
        if (price <= 0) continue;

        let klines: any[] = [];
        let parts: any = { ema_gap: 0, adx: 0, rsi: 50, macd_hist: 0, volume_ratio: 1, is_squeezing: false, oi_change: 0, atr_pct: 0.5, stoch_k: 50, support_distance: -0.5, resistance_distance: 0.5, bb_width: 0.2, momentum_expansion: 0, is_bull_regime: true, is_bear_regime: false, volume_spike: 0, neural_convergence: 80, wall_blocker: 0, neural_rejection: 0, searching_cycles: 42, expected_R: 1.5, breakout_close_confirmed: false, wick_to_body_ratio: 0.1, cvd_delta: 0, obv_slope: 0, retest_ok: true };
        try {
            klines = await fetchKlines(symbol, '1m', 100);
            if (klines && klines.length >= 50) {
                const closes = klines.map((k: any) => k.close), highs = klines.map((k: any) => k.high), lows = klines.map((k: any) => k.low), volumes = klines.map((k: any) => k.volume);
                const last = closes[closes.length - 1];
                const ema20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
                parts.ema_gap = (last - ema20) / last;
                let trSum = 0; for (let i = closes.length - 14; i < closes.length; i++) trSum += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
                parts.atr_pct = (trSum / 14) / last * 100;
                let plusDM = 0, minusDM = 0, tr = 0;
                for (let i = closes.length - 14; i < closes.length; i++) { const up = highs[i] - highs[i - 1], dn = lows[i - 1] - lows[i]; if (up > dn && up > 0) plusDM += up; if (dn > up && dn > 0) minusDM += dn; tr += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1])); }
                parts.adx = tr > 0 ? 100 * Math.abs(plusDM - minusDM) / (plusDM + minusDM) : 0;
                let gain = 0, loss = 0; for (let i = closes.length - 14; i < closes.length; i++) { const diff = closes[i] - closes[i - 1]; if (diff > 0) gain += diff; else loss -= diff; }
                parts.rsi = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
                parts.macd_hist = (last - closes[closes.length - 12]) / closes[closes.length - 12] * 100;
                const avgVol = volumes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
                parts.volume_ratio = volumes[volumes.length - 1] / avgVol;
                const sma20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
                const variance = closes.slice(-20).reduce((s: number, c: number) => s + Math.pow(c - sma20, 2), 0) / 20;
                parts.bb_width = Math.sqrt(variance) * 2 / sma20;
                const low14 = Math.min(...lows.slice(-14)), high14 = Math.max(...highs.slice(-14));
                parts.stoch_k = ((last - low14) / (high14 - low14)) * 100;
                parts.is_squeezing = parts.bb_width < 0.005;
                parts.momentum_expansion = parts.macd_hist > 0.5 ? 1 : 0;
                parts.volume_spike = parts.volume_ratio > 1.5 ? 1 : 0;
                parts.is_bull_regime = parts.ema_gap > 0.001 && parts.adx > 18;
                parts.is_bear_regime = parts.ema_gap < -0.001 && parts.adx > 18;
                // Son 3 mumu parts'a ekle
                parts.recent_candles = klines.slice(-3);

                // Extract premium advanced indicators & false breakout triggers
                extractAdvancedBreakoutIndicators(klines, parts);
            }
        } catch {}
        
        // Coin bazlı geçmiş güncelleme (multi modda her coin için ayrı)
        if (symbol) {
            const emaHist = getCoinHistory(state.emaGapHistory, symbol);
            const rsiHist = getCoinHistory(state.rsiHistory, symbol);
            const macdHist = getCoinHistory(state.macdHistHistory, symbol);
            emaHist.push(parts.ema_gap); if (emaHist.length > 20) emaHist.shift();
            rsiHist.push(parts.rsi); if (rsiHist.length > 20) rsiHist.shift();
            macdHist.push(parts.macd_hist); if (macdHist.length > 20) macdHist.shift();
        }

        let ctx = { oi: undefined, vwap: undefined, liq: { bias: 0, source: 'none' as const }, btcDom: undefined, regime: 'neutral' as MarketRegime, momentumConfirmed: false, score: 0, blockers: [] as string[], target: undefined, stop: undefined };
        try {
            const klines5m = await fetchKlines(symbol, '5m', 60);
            ctx = await getUnifiedMarketContext(symbol, klines5m || [], parts) as any;
            parts.oi = ctx.oi;
            parts.vwap = ctx.vwap;
            parts.liq = ctx.liq;
            parts.btcDom = ctx.btcDom;
            parts.regime = ctx.regime;
            parts.momentumConfirmed = ctx.momentumConfirmed;
            parts.contextScore = ctx.score;
            parts.contextBlockers = ctx.blockers;
        } catch (e) {
            console.error(`[COCKPIT CONTEXT ERROR] Failed to fetch context in cockpit_multi for ${symbol}:`, e);
        }

        const { score, blockers, mtf, mlProb } = await calculateScore(parts, symbol);

        // Her sembol için adaptiveRouter geçici olarak strateji seçsin
        const originalStrategy = settings.trading.active_strategy;
        if (settings.trading?.auto_strategy || settings.trading?.active_strategy === 'auto_router_v833') {
            const newStrategy = adaptiveRouter(parts, mtf, mlProb);
            if (settings.trading.active_strategy !== 'auto_router_v833') {
                settings.trading.active_strategy = newStrategy;
            }
        }

        // FIX A: sembol bazında doğru strateji parametresini al
        const { name: strategyName, params: strategyParams } = getSymbolStrategyParams(symbol);
        const adaptive = getAdaptiveRiskProfile(strategyName, parts, mtf, score, strategyParams);
        const longTh = strategyParams.long_threshold || CONFIG.BUY_THRESHOLD;
        const shortTh = strategyParams.short_threshold || CONFIG.SELL_THRESHOLD;
        let side = score >= longTh ? 'long' : score <= shortTh ? 'short' : 'none';
        
        if (isMeanReversionStrategy(strategyName) && adaptive.gridMode && Math.abs(score) < (strategyParams.grid_max_score_abs || 2.5)) {
            side = side === 'none' ? (score >= 0 ? 'long' : 'short') : side;
        }
        
        if (side === 'none' && blockers.length === 0) {
            blockers.push('score_below_threshold');
        } else if (side !== 'none' && blockers.includes('score_below_threshold')) {
            const idx = blockers.indexOf('score_below_threshold');
            if (idx > -1) blockers.splice(idx, 1);
        }

        let action = 'hold';
        const pos = state.open_positions.get(symbol);
        const slot = state.multi_coin_slots.find((s: any) => s.symbol === symbol);
        const isSlotTradingEnabled = slot ? slot.trading_enabled : false;

        if (!pos && side !== 'none' && blockers.length === 0 && state.trading_enabled && isSlotTradingEnabled && price > 0) {
            if (canOpenNewPosition(getTradingEquity())) {
                const openResult = await openPosition(symbol, side, price, score, { mtf, mlProb, parts, ctx });
                if (openResult && openResult.ok) {
                    action = adaptive.gridMode ? 'opened_grid' : 'opened';
                } else {
                    const failReason = openResult?.reason || 'open_failed';
                    blockers.push(failReason);
                    action = 'open_failed';
                }
            } else {
                blockers.push('can_not_open_new_position');
                action = 'open_failed';
            }
        } else if (pos) {
            pos.active_strategy = settings.trading?.active_strategy;
            if (!pos.entry_strategy) {
                pos.entry_strategy = pos.strategy || settings.trading?.active_strategy;
            }
            if (!pos.locked_strategy) {
                pos.locked_strategy = pos.entry_strategy;
            }
            state.open_positions.set(symbol, pos);
            
            // ADAPTIVE ROUTER FIX: Pozisyon hangi strateji ile açıldıysa o stratejinin target'ları kullanılır
            const posStrategyName = pos.locked_strategy;
            const posStrategyParams = settings.strategies?.[posStrategyName] || strategyParams;

            const pnlPct = (pos.side === 'long' ? (price - pos.entry) : (pos.entry - price)) / pos.entry * 100;
            if (pnlPct > pos.peak_pnl_pct) {
                pos.peak_pnl_pct = pnlPct;
                pos.peak_pnl_price = price;
                pos.peakpnlprice = price;
            }
            
            const isScalpNode = pos.strategy_kind === 'scalp' || pos.strategykind === 'scalp' || bool(settings?.trading?.scalp_mode, bool(settings?.trading?.scalpmode, false));
            if (isScalpNode) {
                const scalpExit = shouldExitScalp(pos, price);
                if (scalpExit.exit) {
                    await closePosition(symbol, price, scalpExit.reason, scalpExit.ratio);
                    action = scalpExit.reason;
                    if (scalpExit.ratio < 1.0) {
                        pos.partial_tp_hit = true;
                        state.open_positions.set(symbol, pos);
                    }
                }
            }

            if (action === 'hold') {
                // Kademeli TP ve SL Yönetimi — posStrategyParams üzerinden alınır
                const usePartialTP = posStrategyParams.use_partial_tp && !pos.partial_tp_hit;
                const tp1Threshold = posStrategyParams.tp1 || CONFIG.TP_PERCENT[0];
                const tp2Threshold = posStrategyParams.tp2 || CONFIG.TP_PERCENT[1];
                const slThreshold = posStrategyParams.sl || CONFIG.SL_PERCENT;

                const isSlHit = pos.sl && pos.sl !== 0
                    ? (pos.side === 'long' ? (price <= pos.sl) : (price >= pos.sl))
                    : (pnlPct <= -slThreshold);
                    
                const isTp1Hit = pos.tp1 && pos.tp1 !== 0
                    ? (pos.side === 'long' ? (price >= pos.tp1) : (price <= pos.tp1))
                    : (pnlPct >= tp1Threshold);
                    
                const isTp2Hit = pos.tp2 && pos.tp2 !== 0
                    ? (pos.side === 'long' ? (price >= pos.tp2) : (price <= pos.tp2))
                    : (pnlPct >= tp2Threshold);

                if (isTp1Hit && usePartialTP) {
                    const partialRatio = posStrategyParams.partial_tp_ratio || 0.5;
                    await closePosition(symbol, price, 'partial_tp', partialRatio);
                    action = 'partial_tp';
                } else if (isSlHit) {
                    await closePosition(symbol, price, 'stop_loss');
                    action = 'stop_loss';
                } else if (pos.partial_tp_hit && isTp2Hit) {
                    await closePosition(symbol, price, 'take_profit_2');
                    action = 'take_profit_2';
                } else if (!posStrategyParams.use_partial_tp && isTp1Hit) {
                    await closePosition(symbol, price, 'take_profit_1');
                    action = 'take_profit_1';
                } else if (pos.peak_pnl_pct > trailActivationRR && pnlPct < pos.peak_pnl_pct * 0.7) {
                    await closePosition(symbol, price, 'trailing');
                    action = 'trailing';
                } else if (posStrategyParams.max_hold_minutes && (Date.now() - pos.entry_time) / 60000 > posStrategyParams.max_hold_minutes) {
                    await closePosition(symbol, price, 'time_exit');
                    action = 'time_exit';
                }
            }
            // High-Precision Pullback & Reversal State Machine
            const macdHistArr = getCoinHistory(state.macdHistHistory, symbol);
            const prevMacdHist = macdHistArr.length > 1 ? macdHistArr[macdHistArr.length - 2] : parts.macd_hist;

            let pullbackWarning = false;
            let reversalConfirm = false;

            if (pos.side === 'long') {
                const checks = checkLongPullbackAndReversal(klines, parts, prevMacdHist);
                pullbackWarning = checks.pullbackWarning;
                reversalConfirm = checks.reversalConfirm;
            } else if (pos.side === 'short') {
                const checks = checkShortPullbackAndReversal(klines, parts, prevMacdHist);
                pullbackWarning = checks.pullbackWarning;
                reversalConfirm = checks.reversalConfirm;
            }

            if (reversalConfirm) {
                const targetSide = pos.side === 'long' ? 'short' : 'long';
                console.log(`[STATE MACHINE] [MULTI] Reversal confirmed for ${symbol}<sup>${pos.side} → ${targetSide}</sup>. Executing flip Transition.`);
                const flipBlockerDecision = buildReversalFlipBlockerDecision(blockers);
                const rawFlipBlockers = flipBlockerDecision.raw_blockers;
                const cleanBlockers = flipBlockerDecision.clean_blockers;
                if (flipBlockerDecision.weak_score_dead_zone_softened) {
                    parts.reversal_flip_size_mult = Math.min(n(parts.reversal_flip_size_mult, 1), 0.5);
                }
                parts.reversal_flip_trace = {
                    ts: Date.now(),
                    symbol,
                    source: 'multi_slot_state_machine',
                    from_side: pos.side,
                    target_side: targetSide,
                    score: roundDiag(score, 6),
                    raw_blockers: rawFlipBlockers,
                    clean_blockers: cleanBlockers,
                    softened_blockers: flipBlockerDecision.softened_blockers,
                    weak_score_dead_zone_softened: flipBlockerDecision.weak_score_dead_zone_softened,
                    reversal_flip_size_mult: parts.reversal_flip_size_mult ?? 1,
                    trading_enabled: state.trading_enabled,
                    slot_enabled: isSlotTradingEnabled,
                    flip_open_attempted: false,
                    flip_opened: false,
                };
                await closePosition(symbol, price, 'reversal_confirm');
                if (state.trading_enabled && isSlotTradingEnabled) {
                    if (cleanBlockers.length === 0) {
                        const flipOpenResult = await openPosition(symbol, targetSide, price, score, { mtf, mlProb, parts, reversal_flip: true });
                        parts.reversal_flip_trace.flip_open_attempted = true;
                        parts.reversal_flip_trace.flip_opened = !!flipOpenResult?.ok;
                        parts.reversal_flip_trace.flip_open_result = flipOpenResult || null;
                        action = flipOpenResult?.ok ? 'reversal_opened' : 'reversal_confirmed_closed';
                    } else {
                        parts.reversal_flip_trace.block_reason = 'clean_blockers_not_empty';
                        action = 'reversal_confirmed_closed';
                    }
                }
            } else if (pullbackWarning) {
                pos.pullback_warning_active = true;
                if (!pos.pullback_size_reduced) {
                    pos.pullback_size_reduced = true;
                    const reduceRatio = 0.3; // 30% risk mitigation reduction
                    console.log(`[STATE MACHINE] [MULTI] Pullback Warning activated for ${symbol} (${pos.side}). Reducing size by 30%.`);
                    await closePosition(symbol, price, 'pullback_warning_reduction', reduceRatio);
                    action = 'pullback_reduced';
                }
                // Tighten stop loss to break-even to neutralize downside risk
                const isLong = pos.side === 'long';
                if (isLong) {
                    pos.sl = Math.max(pos.sl || 0, pos.entry);
                } else {
                    pos.sl = pos.sl !== 0 ? Math.min(pos.sl, pos.entry) : pos.entry;
                }
                state.open_positions.set(symbol, pos);
                console.log(`[STATE MACHINE] [MULTI] Tightening stop loss to break-even for ${symbol} state=PULLBACK_WARNING.`);
            } else {
                pos.pullback_warning_active = false;
            }

            // Dynamic Grid safety de-activation / termination
            if (pos.grid_mode) {
                const gridCheck = shouldDisableGrid(parts, mtf);
                if (gridCheck.shouldDisable) {
                    console.log(`[STATE MACHINE] [MULTI] [GRID SAFETY] Grid Mode Disabled during holding for ${symbol}. Reason: ${gridCheck.reason}`);
                    pos.grid_mode = false;
                    pos.grid_disabled_mid_holding = true;
                    pos.grid_disabled_reason = gridCheck.reason;
                    try {
                        await queryBinance('/fapi/v1/allOpenOrders', 'DELETE', { symbol });
                        console.log(`[STATE MACHINE] [MULTI] [GRID SAFETY] Successfully cancelled residual limit layers on Binance.`);
                    } catch (e: any) {
                        console.log(`[STATE MACHINE] Cancel layers failed or paper trading: ${e.message}`);
                    }
                }
            }
        }

        const groups = {
            technical: {
                ema_gap: parts.ema_gap,
                rsi: parts.rsi,
                adx: parts.adx,
                macd_hist: parts.macd_hist,
                stoch_k: parts.stoch_k
            },
            strategies: {
                ema_gap_cross: parts.ema_gap > 0,
                macd_reversal: parts.macd_hist > 0.2
            },
            ml: {
                confidence: mlProb,
                score
            },
            risk: {
                blocker_count: blockers.length,
                is_blocked: blockers.length > 0
            },
            extended_groups: {
                trend: {
                    ema_gap: parts.ema_gap,
                    adx: parts.adx,
                    mtf_score: mtf?.score || 0
                },
                dynamic_oscillator: {
                    rsi: parts.rsi,
                    stoch_k: parts.stoch_k,
                    macd_hist: parts.macd_hist
                },
                orderbook: {
                    ob_imbalance: parts.ob_imbalance || 0,
                    ob_spread_pct: parts.ob_spread_pct || 0.01,
                    wall_blocker: parts.wall_blocker || 0
                },
                price_action: {
                    breakout_close_confirmed: parts.breakout_close_confirmed || false,
                    wick_to_body_ratio: parts.wick_to_body_ratio || 0.1,
                    retest_ok: parts.retest_ok || true
                },
                volatility: {
                    bb_width: parts.bb_width,
                    atr_pct: parts.atr_pct,
                    volume_ratio: parts.volume_ratio
                }
            }
        };

        results.push({
            symbol,
            price,
            side,
            score,
            action,
            best_strategy: settings.trading?.active_strategy,
            trading_enabled: isSlotTradingEnabled,
            is_searching: isSlotTradingEnabled && !pos,
            change24h_pct: parseFloat(ticker.priceChangePercent) || 0,
            blockers: blockers.length > 0 ? blockers : undefined,
            parts,
            marketContext: ctx,
            oi: ctx.oi,
            vwap: ctx.vwap,
            liquidation: ctx.liq,
            btcDominance: ctx.btcDom,
            score_analysis: { regime: mtf.score > 0 ? 'bull' : mtf.score < 0 ? 'bear' : 'neutral', score, parts: { ...parts, tf_confidence: mlProb, mtf_score: mtf?.score || 0 }, blockers, groups, ml_maturity_phase: parts.ml_maturity_phase || 'no_model', ml_weight: parts.ml_weight ?? 0, ml_prob: parts.ml_prob ?? 0.5, ml_completed_trades: getCompletedTradeCount() },
            signal: { side, score, reasons: blockers.length ? blockers : ['Signals Met'], parts }
        });

        // Orijinal stratejiyi geri yükle
        settings.trading.active_strategy = originalStrategy;
    }

    let totalUnrealizedPnl = 0;
    const openPositions: any[] = [];
    for (const [sym, p] of state.open_positions.entries()) {
        let currentPrice = state.prices.get(sym) || 0;
        if (currentPrice === 0 && Date.now() - (lastManualCloseMap.get(sym) || 0) > 30000) {
            try {
                const ticker: any = await fetchBinancePublic(`/fapi/v1/ticker/24hr?symbol=${sym}`);
                currentPrice = parseFloat(ticker.lastPrice) || p.entry;
            } catch {
                currentPrice = p.entry;
            }
        }
        const pPnl = (p.side === 'long' ? currentPrice - p.entry : p.entry - currentPrice) * p.qty;
        totalUnrealizedPnl += pPnl;
        openPositions.push({
            symbol: sym,
            side: p.side,
            entry: p.entry,
            qty: p.qty,
            pnl: pPnl,
            current_price: currentPrice,
            tp1: p.tp1,
            tp2: p.tp2,
            tp3: p.tp3,
            sl: p.sl,
            partial_tp_hit: p.partial_tp_hit,
            peak_pnl_pct: p.peak_pnl_pct || 0,
            entry_time: p.entry_time,
            entry_strategy: p.entry_strategy || p.strategy || settings.trading?.active_strategy,
            active_strategy: p.active_strategy || settings.trading?.active_strategy
        });
    }

    const totalClosedByStats = state.stats.closes || (state.stats.wins + state.stats.losses) || 0;
    const winrate = totalClosedByStats > 0 ? (state.stats.wins / totalClosedByStats) * 100 : 0;

    const multiCockpitResponseObj = {
        enabled: state.trading_enabled,
        trading_enabled: state.trading_enabled,
        raw_trading_enabled: state.trading_enabled,
        active_strategy: settings.trading?.active_strategy,
        balance: state.balance,
        initial_balance: state.initial_balance,
        total_pnl: state.total_pnl + totalUnrealizedPnl,
        unrealized_pnl: totalUnrealizedPnl,
        equity: getTradingEquity(totalUnrealizedPnl),
        open_positions_count: state.open_positions.size,
        open_positions: openPositions,
        slots: state.multi_coin_slots,
        results,
        dynamic_symbols_used: !(settings.trading?.symbols && settings.trading.symbols.length > 0),
        ws: { status: (state.ws_online && typeof activeSubscriptions !== 'undefined' && activeSubscriptions.size > 0) ? 'ws_online' : 'ws_connecting', ready: !!(state.ws_online && typeof activeSubscriptions !== 'undefined' && activeSubscriptions.size > 0) },
        summary: { 
            total_trades: state.stats.closes, 
            winning_trades: state.stats.wins, 
            losing_trades: state.stats.losses, 
            flats: state.stats.flats, 
            'winrate_%': parseFloat(winrate.toFixed(1)) 
        },
        last_error: state.last_error, 
        is_live: isLive, 
        paper_only_lock: settings.trading?.paper_only_lock
    };
    return multiCockpitResponseObj;
}

function getFallbackCockpitMulti() {
    const isLive = checkIsLive();
    const winrate = state.stats.closes > 0 ? (state.stats.wins / state.stats.closes) * 100 : 0;
    return {
        slots: state.multi_coin_slots || [],
        results: [],
        dynamic_symbols_used: !(settings.trading?.symbols && settings.trading.symbols.length > 0),
        ws: { status: (state.ws_online && typeof activeSubscriptions !== 'undefined' && activeSubscriptions.size > 0) ? 'ws_online' : 'ws_connecting', ready: !!(state.ws_online && typeof activeSubscriptions !== 'undefined' && activeSubscriptions.size > 0) },
        summary: {
            total_trades: state.stats.closes,
            winning_trades: state.stats.wins,
            losing_trades: state.stats.losses,
            flats: state.stats.flats,
            'winrate_%': parseFloat(winrate.toFixed(1))
        },
        last_error: state.last_error,
        is_live: isLive,
        paper_only_lock: settings.trading?.paper_only_lock
    };
}

app.get('/api/v833/cockpit_multi', async (req, res) => {
    if (cachedCockpitMulti) {
        res.json(cachedCockpitMulti.data);
        if (Date.now() - cachedCockpitMulti.ts > 12000 && !activeBackgroundCockpitMulti) {
            activeBackgroundCockpitMulti = true;
            (async () => {
                try {
                    const data = await computeCockpitMulti();
                    cachedCockpitMulti = { ts: Date.now(), data };
                } catch (e: any) {
                    console.error(`[BACKGROUND COCKPIT MULTI ERROR]:`, e.message);
                } finally {
                    activeBackgroundCockpitMulti = false;
                }
            })();
        }
        return;
    }

    const fallback = getFallbackCockpitMulti();
    cachedCockpitMulti = { ts: Date.now(), data: fallback };
    if (!activeBackgroundCockpitMulti) {
        activeBackgroundCockpitMulti = true;
        (async () => {
            try {
                const data = await computeCockpitMulti();
                cachedCockpitMulti = { ts: Date.now(), data };
            } catch (e: any) {
                console.error(`[BACKGROUND COCKPIT MULTI SEED ERROR]:`, e.message);
            } finally {
                activeBackgroundCockpitMulti = false;
            }
        })();
    }
    return res.json(fallback);
});

app.post('/api/v833/kill_switch', requireAuth, (req: any, res: any) => {
    const { action, reason } = req.body || {};
    if (action === 'trigger') {
        setKillSwitch(reason || 'manual_override');
        return res.json({ ok: true, kill_switch: true, reason: state.kill_switch_reason });
    }

    // Clear stale sync failed errors to allow manual reset to proceed
    if (state.last_error && state.last_error.toLowerCase().includes("sync failed")) {
        state.last_error = '';
    }

    const resetHealth = getKillSwitchResetHealth();
    if (!resetHealth.ok) {
        return res.status(400).json({ ok: false, error: 'System not healthy for reset', reset_health: resetHealth });
    }

    // Manual reset may clear performance/model locks. It should not be blocked by
    // model_decay or loss_streak; those are resettable kill-switch reasons.
    state.kill_switch = false;
    state.kill_switch_reason = '';
    state.consecutive_losses = 0;
    state.model_eval_log = [];
    state.api_errors = [];
    state.api_error_log = [];
    state.daily_start_equity = getTradingEquity() || state.balance || 1000;
    binanceBackoffUntil = 0;
    binanceBackoffLevel = 0;
    wsOnlyModeUntil = 0;
    binanceBackoffReason = '';
    state.last_error = '';
    saveRuntimeState();
    return res.json({ ok: true, kill_switch: false, reset_health: resetHealth });
});

app.post('/api/v833/reset_stats', requireAuth, (req: any, res: any) => {
    state.balance = 1000;
    state.initial_balance = 1000;
    state.total_pnl = 0;
    state.stats = { opens: 0, closes: 0, close_events: 0, wins: 0, losses: 0, flats: 0, realized_pnl: 0 };
    state.consecutive_losses = 0;
    state.trade_log = [];
    state.api_error_log = [];
    state.completed_trades = [];
    state.completed_position_ids = [];
    state.duplicate_close_ignored_count = 0;
    if (state.open_positions && typeof state.open_positions.clear === 'function') {
        state.open_positions.clear();
    } else {
        state.open_positions = new Map();
    }
    if (state.open_prices_by_symbol && typeof state.open_prices_by_symbol.clear === 'function') {
        state.open_prices_by_symbol.clear();
    } else {
        state.open_prices_by_symbol = new Map();
    }
    state.daily_start_equity = 1000;
    state.daily_start_day = new Date().toISOString().split('T')[0];
    state.kill_switch = false;
    state.kill_switch_reason = '';
    state.last_error = '';
    saveRuntimeState();
    console.log('[STATE] Manual stats reset completed!');
    return res.json({ ok: true });
});

app.get('/api/v833/risk', (req: any, res: any) => {
    checkSystemGuardrails();
    const equity = getTradingEquity();
    const netExposure = netExposurePct(equity);
    
    const matrix: any = {};
    const symbols = Array.from(state.open_prices_by_symbol.keys() as any) as string[];
    for (const a of symbols) {
        matrix[a] = {};
        for (const b of symbols) {
            if (a === b) {
                matrix[a][b] = 1.0;
            } else {
                const corrKey = `${a}:${b}`;
                matrix[a][b] = symbolStatsCache.get(corrKey)?.corr || 0;
            }
        }
    }
    
    res.json({
        ok: true,
        kill_switch: state.kill_switch,
        kill_switch_reason: state.kill_switch_reason,
        kill_switch_state: getKillSwitchState({}),
        kill_switch_details: getKillSwitchDetails({}),
        v4_regime_gate: getV4RegimeGateConfig(),
        daily_drawdown_pct: parseFloat(currentDrawdownPct().toFixed(3)),
        consecutive_losses: state.consecutive_losses,
        completed_trade_stats: getCompletedTradeStats(),
        duplicate_close_ignored_count: n(state.duplicate_close_ignored_count, 0),
        net_exposure_pct: parseFloat(netExposure.toFixed(3)),
        exposure_limit_pct: CONFIG.MAX_NET_EXPOSURE_PCT,
        correlation_matrix: matrix
    });
});

app.get('/api/v833/ops', (req: any, res: any) => {
    const freeMem = os.freemem();
    const totalMem = os.totalmem();
    res.json({
        ok: true,
        uptime_sec: Math.floor(process.uptime()),
        memory: {
            free_mb: Math.floor(freeMem / 1024 / 1024),
            total_mb: Math.floor(totalMem / 1024 / 1024),
            used_pct: parseFloat(((totalMem - freeMem) / totalMem * 100).toFixed(2))
        },
        api_metrics: {
            recent_errors_10m: state.api_errors?.length || 0,
            error_threshold_10m: CONFIG.MAX_API_ERRORS_10M,
            details: getApiErrorDetails()
        },
        model_decay: {
            historical_window: CONFIG.MODEL_DECAY_WINDOW,
            min_required_accuracy: CONFIG.MODEL_DECAY_MIN_ACCURACY,
            current_accuracy: getModelEvalScore(),
            critical: isModelCritical(),
            candidate_below_limit: isModelDecayCandidate(),
            ml_warmup_complete: isMlWarmupComplete(),
            completed_trades: getCompletedTradeCount(),
            min_completed_trades: CONFIG.ML_WARMUP_MIN_COMPLETED_TRADES,
            eval_samples: getModelEvalSampleCount(),
            min_eval_samples: CONFIG.ML_WARMUP_MIN_EVAL_SAMPLES
        }
    });
});

// ---------- RADAR ----------
let cachedRadar: any[] = [];
let cachedAllSymbols: string[] = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
let isRadarScanning = false;

async function runRadarScan() {
    if (isRadarScanning) return;
    if (state.kill_switch) return;
    if (!canUseBinanceRest()) {
        console.log(`[RADAR] Skipped scan. Binance API is under backoff.`);
        return;
    }
    isRadarScanning = true;
    try {
        const data: any = await fetchBinancePublic('/fapi/v1/ticker/24hr');
        if (!Array.isArray(data)) { isRadarScanning = false; return; }
        const filtered = data.filter((item: any) => item.symbol && typeof item.symbol === 'string' && item.symbol.endsWith('USDT') && isValidFuturesSymbol(item.symbol));
        cachedAllSymbols = filtered.map((item: any) => item.symbol);
        const sortedByVolume = filtered
            .map((item: any) => ({ ...item, volumeNum: parseFloat(item.quoteVolume) || 0 }))
            .sort((a: any, b: any) => b.volumeNum - a.volumeNum)
            .slice(0, 8);
        const results: any[] = [];
        const batchSize = 2; // Reduced batch size to 2 for tighter control
        for (let i = 0; i < sortedByVolume.length; i += batchSize) {
            // Check backoff mid-loop to respect any immediate limit hit
            if (!canUseBinanceRest()) break;
            const batch = sortedByVolume.slice(i, i + batchSize);
            const batchPromises = batch.map(async (item: any) => {
                try {
                    const symbol = item.symbol; const price = parseFloat(item.lastPrice); const change = parseFloat(item.priceChangePercent);
                    const high = parseFloat(item.highPrice); const low = parseFloat(item.lowPrice); const volume = parseFloat(item.quoteVolume);
                    const volatility = ((high - low) / low) * 100; const volumeInMillions = volume / 1000000;
                    const ind = await calculateIndicators(symbol, price, change, volume, high, low);
                    if (!ind) return null;
                    const strategyScores: any = {};
                    const strategyCandidates: any[] = [];
                    let bestStrategy = '';
                    let bestScore = -Infinity;
                    for (const [stratName, stratParams] of Object.entries(settings.strategies)) {
                        if ((stratParams as any).enabled === false || stratName === 'tensorflow_router_v833') continue;
                        const s = scoreStrategyForCoin(ind, stratParams, 0, stratName);
                        strategyScores[stratName] = s;
                        const { longTh, shortTh } = getStrategyThresholds(stratParams as any);
                        const direction = s >= longTh ? 'long' : s <= shortTh ? 'short' : (change >= 0 ? 'long' : 'short');
                        const regime = regimeFromIndicators(ind, ind?.ob || {});
                        const expectancy = getBucketExpectation(symbol, regime, stratName);
                        strategyCandidates.push({
                            strategy: stratName,
                            score: parseFloat(s.toFixed(4)),
                            side: direction,
                            regime,
                            expectancy,
                            threshold_gap: parseFloat((direction === 'long' ? s - longTh : direction === 'short' ? shortTh - s : Math.max(s - longTh, shortTh - s)).toFixed(4)),
                            thresholds: { long: longTh, short: shortTh }
                        });
                        if (s > bestScore) { bestScore = s; bestStrategy = stratName; }
                    }
                    strategyCandidates.sort((a, b) => b.score - a.score);
                    if (bestScore < 3) return null;
                    const bestCandidate = strategyCandidates[0] || null;
                    return {
                        symbol,
                        price,
                        change24h_pct: change,
                        volatility: volatility.toFixed(2),
                        volume_ratio: volumeInMillions.toFixed(2),
                        best_strategy: bestCandidate?.strategy || bestStrategy,
                        selected_strategy: bestCandidate?.strategy || bestStrategy,
                        strategy_scores: strategyScores,
                        strategy_candidates: strategyCandidates.slice(0, 8),
                        is_pump_candidate: bestScore > 6,
                        score: bestScore,
                        direction: bestCandidate?.side || (change >= 0 ? 'long' : 'short'),
                        is_high_volume: volumeInMillions > 250,
                        is_criteria_match: bestScore > 5,
                        liquidity_quality: volumeInMillions > 250 ? 'High' : (volumeInMillions > 100 ? 'Medium' : 'Low')
                    };
                } catch { return null; }
            });
            const batchResults = await Promise.all(batchPromises);
            for (const r of batchResults) { if (r) results.push(r); }
            // Introduce a 1-second delay between batches to space requests elegantly
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
        if (results.length > 0) {
            results.sort((a, b) => b.score - a.score);
            cachedRadar = results.filter((x: any) => isValidFuturesSymbol(x.symbol));
        }
    } catch (e: any) { console.error("Radar tarama hatası:", e.message); }
    finally { isRadarScanning = false; }
}

app.get('/api/ui/radar_lite', async (_, res) => {
    res.json({ items: cachedRadar.slice(0, 45), all_symbols: cachedAllSymbols, count: cachedRadar.length, source: 'binance_radar_strategy_aware_cache', scanning: isRadarScanning });
});

app.post('/api/v833/strategy', requireAuth, (req, res) => { 
    settings.trading.active_strategy = req.body.strategy; 
    if (settings.trading) {
        settings.trading.auto_strategy = req.body.strategy === 'auto_router_v833';
    }
    saveSettingsToFile(); 
    res.json({ ok: true }); 
});
app.post('/api/v833/start', requireAuth, async (req, res) => {
    state.trading_enabled = true;
    const isLive = checkIsLive();
    
    // Support query parameter ?symbol=X or post body {"symbol": "X"} or fall fallback to currently selected symbol
    const targetSymbol = (req.query.symbol as string) || req.body?.symbol || state.symbol || 'BTCUSDT';
    state.symbol = targetSymbol;
    
    let configuredSymbols = settings.trading?.symbols || [];
    if (configuredSymbols.length === 0) {
        configuredSymbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
    }
    
    // Ensure our targeted symbol is in the configured list
    if (!configuredSymbols.includes(targetSymbol)) {
        configuredSymbols.unshift(targetSymbol);
    }
    
    // Update settings safely
    if (settings.trading) {
        settings.trading.symbols = configuredSymbols;
        saveSettingsToFile();
    }
    
    // Build slot profiles. Set trading_enabled: true for all of them or at least the active target symbol slot
    state.multi_coin_slots = configuredSymbols.map((sym: string) => {
        return {
            symbol: sym,
            trading_enabled: true // Enable trade hunting for all configured coins dynamically
        };
    });
    
    if (isLive) {
        try {
            await syncBinanceBalance(true);
            for (const sym of configuredSymbols) {
                await syncBinancePosition(sym, true);
            }
        } catch (e: any) {
            state.last_error = `Start sync error: ${e.message}`;
        }
    } else {
        state.balance = parseFloat(req.body?.balance as string) || parseFloat(req.query.balance as string) || state.balance || 1000;
        state.initial_balance = state.balance;
        console.log(`[START] Bot started in PAPER mode with virtual balance ${state.balance}`);
    }

    res.json({
        ok: true,
        trading_enabled: true,
        mode: settings.trading?.multi_coin_mode ? 'multi' : 'single',
        active_symbol: targetSymbol,
        active_slots: state.multi_coin_slots
    });
});

app.post('/api/v833/multi/scan', requireAuth, async (req, res) => {
    try {
        // En güncel gösterge ve skorları hesaplamak için radarı çalıştırıyoruz
        await runRadarScan();
        
        let candidates = [...cachedRadar];
        const defaults = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT"];
        const candidateSymbols = candidates.map(c => c.symbol);
        
        // Eğer radarda yeterli aday yoksa varsayılan coinlerle tamamlıyoruz
        for (const sym of defaults) {
            if (candidates.length >= 3) break;
            if (!candidateSymbols.includes(sym)) {
                candidates.push({
                    symbol: sym,
                    price: 0,
                    change24h_pct: 0,
                    score: 3.0,
                    best_strategy: settings.trading?.active_strategy || 'MACD_REGIME',
                    direction: 'long',
                    blockers: []
                });
                candidateSymbols.push(sym);
            }
        }
        
        // En yüksek puanı olan ilk 3 adayı döndür
        const topCandidates = candidates.slice(0, 3);
        res.json({ ok: true, candidates: topCandidates });
    } catch (e: any) {
        res.status(500).json({ error: e.message || "Radar taraması başarısız oldu." });
    }
});

app.post('/api/v833/multi/launch', requireAuth, async (req, res) => {
    const { symbols } = req.body;
    if (!Array.isArray(symbols) || symbols.length === 0) {
        return res.status(400).json({ error: "Lütfen başlatmak için en az 1 sembol belirtin." });
    }
    
    state.trading_enabled = true;
    
    // Filtreden geçirerek yalnızca geçerli olan vadeli işlem sembollerini tut
    const filteredSymbols = symbols.map(sym => sym.trim().toUpperCase()).filter(sym => isValidFuturesSymbol(sym));
    if (filteredSymbols.length === 0) {
        return res.status(400).json({ error: "Lütfen başlatmak için en az 1 geçerli futures sembolü belirtin." });
    }
    
    // Listeden 3 slotu ata ve tamamını aktif (trading_enabled: true) yap
    state.multi_coin_slots = filteredSymbols.slice(0, 3).map(sym => ({
        symbol: sym,
        trading_enabled: true
    }));
    
    // Gerekirse 3'e tamamla
    const defaults = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
    while (state.multi_coin_slots.length < 3) {
        const used = state.multi_coin_slots.map((s: any) => s.symbol);
        const nextDefault = defaults.find(d => !used.includes(d)) || "BTCUSDT";
        state.multi_coin_slots.push({
            symbol: nextDefault,
            trading_enabled: false
        });
    }
    
    const isLive = checkIsLive();
    if (isLive) {
        try {
            await syncBinanceBalance(true);
            for (const slot of state.multi_coin_slots) {
                if (slot.trading_enabled) {
                    await syncBinancePosition(slot.symbol, true);
                }
            }
        } catch (e: any) {
            state.last_error = `Launch sync issue: ${e.message}`;
        }
    } else {
        state.initial_balance = state.balance || 1000;
    }
    
    res.json({ ok: true, slots: state.multi_coin_slots });
});

app.post('/api/v833/slots/control', requireAuth, async (req, res) => {
    const { index, action, symbol } = req.body;
    if (typeof index !== 'number' || index < 0 || index >= 3) {
        return res.status(400).json({ error: "Invalid slot index" });
    }
    
    if (!state.multi_coin_slots || state.multi_coin_slots.length === 0) {
        state.multi_coin_slots = [
            { symbol: 'BTCUSDT', trading_enabled: false },
            { symbol: 'ETHUSDT', trading_enabled: false },
            { symbol: 'SOLUSDT', trading_enabled: false }
        ];
    }
    
    const slot = state.multi_coin_slots[index];
    if (symbol) {
        const uSymbol = symbol.toUpperCase().trim();
        if (!isValidFuturesSymbol(uSymbol)) {
            return res.status(400).json({ error: `Geçersiz Binance Vadeli İşlem sembolü: ${uSymbol}` });
        }
        slot.symbol = uSymbol;
    }
    
    if (action === 'start') {
        slot.trading_enabled = true;
        state.trading_enabled = true; // Global ticareti de başlat
        
        const isLive = checkIsLive();
        if (isLive) {
            try {
                await syncBinanceBalance(true);
                await syncBinancePosition(slot.symbol, true);
            } catch (e: any) {
                console.error("Slot start sync issue:", e.message);
            }
        }
    } else if (action === 'stop') {
        slot.trading_enabled = false;
        
        // Eğer bu coine ait açık pozisyon varsa onu da hemen kapat
        if (state.open_positions.has(slot.symbol)) {
            let price = state.prices.get(slot.symbol) || state.price || 0;
            if (price <= 0) {
                try {
                    const ticker: any = await fetchBinancePublic(`/fapi/v1/ticker/24hr?symbol=${slot.symbol}`);
                    price = parseFloat(ticker.lastPrice) || 65000;
                } catch {
                    price = 65000;
                }
            }
            await closePosition(slot.symbol, price, 'Slot Stopped Control Call');
        }
    }
    
    res.json({ ok: true, slots: state.multi_coin_slots });
});

app.post('/api/v833/stop', requireAuth, (req, res) => { 
    state.trading_enabled = false; 
    if (settings.trading?.multi_coin_mode) {
        if (state.multi_coin_slots) {
            for (const slot of state.multi_coin_slots) {
                slot.trading_enabled = false;
            }
        }
    }
    
    res.json({ ok: true, message: "Stop initiated in the background safely." });

    (async () => {
        const targetSymbols = Array.from(state.open_positions.keys()) as string[];
        const isLive = checkIsLive();
        
        for (const s of targetSymbols) {
            try {
                if (isLive) {
                    try {
                        await queryBinance('/fapi/v1/allOpenOrders', 'DELETE', { symbol: s });
                    } catch (err: any) {
                        console.warn(`[STOP BACKGROUND] Failed to cancel open Binance orders for ${s}:`, err.message);
                    }
                }
                
                let price = state.prices.get(s) || state.price || 0;
                if (price <= 0 || price === 65000) {
                    try {
                        const ticker: any = await fetchBinancePublic(`/fapi/v1/ticker/price?symbol=${s}`);
                        price = parseFloat(ticker.price) || state.price || 0;
                    } catch {
                        price = 0;
                    }
                }
                
                if (price <= 0 || price === 65000) {
                    console.error(`[STOP BACKGROUND ERROR] Cannot close ${s} due to lack of verified price.`);
                    continue;
                }
                
                await closePosition(s, price, 'Stop Bot Call BG');
            } catch (err: any) {
                console.error(`[STOP BACKGROUND ERROR] Failed to close ${s}:`, err.message);
            }
        }
        
        saveRuntimeState();
    })();
});
app.post('/api/ui/close_side', requireAuth, async (req, res) => { 
    const isAll = req.body?.side === 'all';
    const sym = req.body?.symbol || state.symbol; 
    let price = state.price; 
    
    const targetSymbols: string[] = [];
    if (isAll) {
        targetSymbols.push(...(Array.from(state.open_positions.keys()) as string[]));
    } else {
        targetSymbols.push(sym);
    }
    if (targetSymbols.length === 0 && state.open_positions.size > 0) {
        targetSymbols.push(...(Array.from(state.open_positions.keys()) as string[]));
    }
    if (targetSymbols.length === 0) {
        targetSymbols.push(sym);
    }
    
    for (const s of targetSymbols) {
        let symPrice = state.prices.get(s) || price || state.price || 0;
        if (symPrice <= 0) {
            try { 
                const ticker: any = await fetchBinancePublic(`/fapi/v1/ticker/price?symbol=${s}`); 
                symPrice = parseFloat(ticker.price) || 0; 
            } catch (err) {
                console.error(`[CLOSE_SIDE ERROR] Failed to fetch price for ${s}:`, err);
            } 
        }
        
        if (!symPrice || symPrice <= 0 || symPrice === 65000) {
            return res.json({
                ok: false,
                blocked: true,
                reason: "verified_price_missing"
            });
        }
        
        await closePosition(s, symPrice, 'UI Close'); 
        lastManualCloseMap.set(s, Date.now());
    }
    res.json({ ok: true }); 
});
app.post('/api/ui/debug_test_signal', requireAuth, async (req, res) => { 
    if (checkIsLive()) {
        return res.status(403).json({ ok: false, error: 'debug_test_signal is disabled in live mode' });
    }
    const s = sanitizeSymbol(req.body?.symbol as string, state.symbol || 'BTCUSDT');
    lastManualCloseMap.delete(s);
    let testPrice = state.prices.get(s) || (s === state.symbol ? state.price : 0) || 0;
    const hadNoDirectPrice = (testPrice <= 0);
    
    if (hadNoDirectPrice) {
        try {
            const tickerPromise = fetchBinancePublic(`/fapi/v1/ticker/price?symbol=${s}`);
            const timeoutPromise = new Promise<any>((_, reject) => setTimeout(() => reject(new Error('timeout')), 1800));
            const ticker: any = await Promise.race([tickerPromise, timeoutPromise]);
            const val = parseFloat(ticker?.price || ticker?.lastPrice || "0");
            if (val > 0 && val !== 65000) {
                testPrice = val;
            }
        } catch (err: any) {
            console.warn(`[DEBUG_TEST_SIGNAL FETCH FAILURE/TIMEOUT] s=${s}:`, err.message);
        }
    }
    
    if (testPrice <= 0 || (hadNoDirectPrice && testPrice === 65000)) {
        return res.json({
            ok: false,
            blocked: true,
            reason: "verified_price_missing"
        });
    }
    const mockIndicatorParts = {
        ema_gap: 0.05,
        adx: 25,
        volume_ratio: 1.8,
        atr_pct: 0.12,
        rsi: 55,
        stoch_k: 60,
        macd_hist: 0.5,
        is_squeezing: false,
        volume_spike: 1,
        support_distance: -0.1,
        resistance_distance: 0.15,
        bb_width: 0.2
    };
    const originalTradingEnabled = state.trading_enabled;
    state.trading_enabled = true;
    
    const result = await openPosition(s, req.body?.side || 'long', testPrice, 3.5, { parts: mockIndicatorParts }); 
    
    state.trading_enabled = originalTradingEnabled || state.trading_enabled;

    if (result && result.ok === false) {
        return res.json({
            ok: false,
            blocked: true,
            reason: result.reason || "unknown_block"
        });
    }

    res.json({ ok: true, symbol: s, test_price: testPrice }); 
});
app.get('/api/ui/warm_symbol', (_, res) => res.json({ ok: true }));
app.get('/api/light_klines', async (req, res) => {
    const symbol = req.query.symbol as string || state.symbol; const interval = req.query.interval as string || '1m'; const limit = parseInt(req.query.limit as string) || 180;
    try { const klines = await fetchKlines(symbol, interval, limit); res.json({ items: klines, interval, source: 'binance_live_klines', last_price: klines[klines.length - 1].close }); } catch { res.json({ items: [], source: 'error' }); }
});
app.get('/api/v833/health', (_, res) => res.json({ status: 'ok', version: state.version }));

// ---------- BINANCE SYNC ----------
const syncLocks = {
  balance: false,
  positions: new Map<string, boolean>(),
};

const lastSyncAt = {
  balance: 0,
  position: new Map<string, number>(),
};

const SYNC_COOLDOWN_MS = {
  balance: 60000,
  position: 60000,
  positionLiveRoute: 60000,
};

let lastBalanceLogTime = 0;

function canRunBalanceSync(force = false) {
  if (!canUseBinanceRest()) return false;
  if (force) return !syncLocks.balance;
  return !syncLocks.balance && Date.now() - lastSyncAt.balance >= SYNC_COOLDOWN_MS.balance;
}

function canRunPositionSync(symbol: string, force = false) {
  if (!canUseBinanceRest()) return false;
  const key = symbol.toUpperCase();
  const locked = syncLocks.positions.get(key) === true;
  const last = lastSyncAt.position.get(key) || 0;
  if (force) return !locked;
  return !locked && Date.now() - last >= SYNC_COOLDOWN_MS.position;
}

function markBalanceSyncStart() {
  syncLocks.balance = true;
  lastSyncAt.balance = Date.now();
}

function markBalanceSyncEnd() {
  syncLocks.balance = false;
}

function markPositionSyncStart(symbol: string) {
  syncLocks.positions.set(symbol.toUpperCase(), true);
  lastSyncAt.position.set(symbol.toUpperCase(), Date.now());
}

function markPositionSyncEnd(symbol: string) {
  syncLocks.positions.set(symbol.toUpperCase(), false);
}

async function syncBinanceBalance(force = false) {
    if (!checkIsLive()) return;
    if (!isBinanceRestHealthy() && !force) return;
    if (!canRunBalanceSync(force)) return;

    markBalanceSyncStart();
    try {
        const balances = await queryBinance('/fapi/v2/balance', 'GET');
        const usdt = balances.find((b: any) => b.asset === 'USDT');
        if (usdt) {
            const newBal = parseFloat(usdt.balance);
            const now = Date.now();
            if (state.balance !== newBal || now - lastBalanceLogTime > 300000) {
                state.balance = newBal;
                console.log(`[SYNC] Binance balance synced successfully: ${state.balance} USDT`);
                lastBalanceLogTime = now;
            }
            if (!state.initial_balance || state.initial_balance === 1000) {
                state.initial_balance = state.balance;
            }
            if (state.last_error && state.last_error.includes("sync failed")) {
                state.last_error = '';
            }
        }
        saveRuntimeState();
    } catch (e: any) {
        const isRateLimit = e.message && (
            e.message.includes("429") || 
            e.message.includes("418") || 
            e.message.toLowerCase().includes("too many requests") || 
            e.message.toLowerCase().includes("banned")
        );
        if (isRateLimit) {
            state.last_error = `[LIMIT] Binance rate limit or temporary IP ban hit. WS streams are STILL ONLINE. API REST sync will auto-resume soon.`;
            blockBinanceRest(15 * 60 * 1000);
        } else {
            state.last_error = `Balance sync failed: ${e.message}`;
        }
        console.error(`[SYNC ERROR] Binance balance sync failed:`, e.message);
    } finally {
        markBalanceSyncEnd();
    }
}

function getPositionCacheDiagnostics() {
    const now = Date.now();
    const age = cachedAllPositionsTs > 0 ? now - cachedAllPositionsTs : 99999999;
    const isBackoff = !canUseBinanceRest();
    
    // Source: fresh, stale, fallback
    let source: 'fresh' | 'stale' | 'fallback' = 'fallback';
    if (cachedAllPositionsTs > 0) {
        if (isBackoff) {
            source = 'stale';
        } else if (age > 24000) { // e.g., if older than 2 cycles of position sync (position sync happens periodically, e.g. 10s or 12s)
            source = 'stale';
        } else {
            source = 'fresh';
        }
    }

    const blockingNewOrders = isBackoff || age > 30000;

    return {
        position_cache_age_ms: age === 99999999 ? null : age,
        position_cache_source: source,
        position_sync_backoff_active: isBackoff,
        position_sync_blocking_new_orders: blockingNewOrders
    };
}

function getPriceSource(symbol: string): 'live_ws' | 'stale_ws' | 'fallback_rest' | 'mock_default' {
    const symbolClean = symbol.toUpperCase();
    
    // Check if the current price we are using comes from a fresh WebSocket feed
    const ts = state.price_timestamps ? state.price_timestamps.get(symbolClean) : 0;
    const now = Date.now();
    const livePriceStored = state.prices ? (state.prices.get(symbolClean) || (symbolClean === state.symbol?.toUpperCase() ? state.price : 0)) : (symbolClean === state.symbol?.toUpperCase() ? state.price : 0);
    
    if (livePriceStored <= 0) {
        return 'mock_default';
    }
    
    if (ts > 0) {
        if (now - ts <= 15000) {
            return 'live_ws';
        } else {
            return 'stale_ws';
        }
    }
    
    // Check if REST cache ticker price is present
    const cachedPrice = cacheGet(`ticker_price:${symbolClean}`, 10000);
    if (cachedPrice !== null) {
        return 'fallback_rest';
    }
    
    return 'mock_default';
}

let cachedAllPositions: any[] | null = null;
let cachedAllPositionsTs = 0;

async function getAllBinancePositions(force = false): Promise<any[]> {
    const now = Date.now();
    if (!force && cachedAllPositions && (now - cachedAllPositionsTs < 12000)) {
        return cachedAllPositions;
    }
    const positions = await queryBinance('/fapi/v2/positionRisk', 'GET', {});
    if (Array.isArray(positions)) {
        cachedAllPositions = positions;
        cachedAllPositionsTs = now;
        return positions;
    }
    return cachedAllPositions || [];
}

async function syncBinancePosition(symbol: string, force = false) {
    const sym = symbol.toUpperCase();
    if (!isValidFuturesSymbol(sym)) {
        console.warn(`[VALIDATION WARNING] Rejected matching position sync for invalid futures symbol: ${sym}`);
        return;
    }
    if (!checkIsLive()) return;
    if (!isBinanceRestHealthy() && !force) return;
    if (!canRunPositionSync(sym, force)) return;

    markPositionSyncStart(sym);
    try {
        const positions = await getAllBinancePositions(force);
        const posInfo = positions.find((p: any) => p.symbol === sym);
        let hasChanged = true;
        
        if (posInfo && parseFloat(posInfo.positionAmt) !== 0) {
            const amt = parseFloat(posInfo.positionAmt);
            const side = amt > 0 ? 'long' : 'short';
            const entry = parseFloat(posInfo.entryPrice);
            
            const existing = state.open_positions.get(sym);
            if (existing) {
                if (existing.qty === Math.abs(amt) && existing.side === side && existing.entry === entry) {
                    hasChanged = false;
                }
                existing.qty = Math.abs(amt);
                existing.entry = entry;
                existing.side = side;
                existing.remaining_qty = existing.remaining_qty || Math.abs(amt);
                
                const strategyParams = settings.strategies?.[settings.trading?.active_strategy] || {};
                const tp1Pct = strategyParams.tp1 || CONFIG.TP_PERCENT[0];
                const tp2Pct = strategyParams.tp2 || CONFIG.TP_PERCENT[1];
                const tp3Pct = strategyParams.tp3 || CONFIG.TP_PERCENT[2];
                const slPct = strategyParams.sl || CONFIG.SL_PERCENT;

                if (!existing.tp1 || existing.tp1 === 0) {
                    existing.tp1 = side === 'long' ? entry * (1 + tp1Pct / 100) : entry * (1 - tp1Pct / 100);
                }
                if (!existing.tp2 || existing.tp2 === 0) {
                    existing.tp2 = side === 'long' ? entry * (1 + tp2Pct / 100) : entry * (1 - tp2Pct / 100);
                }
                if (!existing.tp3 || existing.tp3 === 0) {
                    existing.tp3 = side === 'long' ? entry * (1 + tp3Pct / 100) : entry * (1 - tp3Pct / 100);
                }
                if (!existing.sl || existing.sl === 0) {
                    existing.sl = side === 'long' ? entry * (1 - slPct / 100) : entry * (1 + slPct / 100);
                }
                state.open_positions.set(sym, existing);
            } else {
                const strategyParams = settings.strategies?.[settings.trading?.active_strategy] || {};
                const tp1Pct = strategyParams.tp1 || CONFIG.TP_PERCENT[0];
                const tp2Pct = strategyParams.tp2 || CONFIG.TP_PERCENT[1];
                const tp3Pct = strategyParams.tp3 || CONFIG.TP_PERCENT[2];
                const slPct = strategyParams.sl || CONFIG.SL_PERCENT;
                
                const tp1 = side === 'long' ? entry * (1 + tp1Pct / 100) : entry * (1 - tp1Pct / 100);
                const tp2 = side === 'long' ? entry * (1 + tp2Pct / 100) : entry * (1 - tp2Pct / 100);
                const tp3 = side === 'long' ? entry * (1 + tp3Pct / 100) : entry * (1 - tp3Pct / 100);
                const sl = side === 'long' ? entry * (1 - slPct / 100) : entry * (1 + slPct / 100);

                state.open_positions.set(sym, {
                    side,
                    entry,
                    qty: Math.abs(amt),
                    entry_score: 3.5,
                    entry_time: Date.now(),
                    sl,
                    tp1,
                    tp2,
                    tp3,
                    peak_pnl_pct: 0,
                    partial_tp_hit: false,
                    remaining_qty: Math.abs(amt)
                });
            }
            if (hasChanged) {
                console.log(`[SYNC] Binance position synced for ${sym}: ${amt > 0 ? 'LONG' : 'SHORT'} ${Math.abs(amt)}`);
                saveRuntimeState();
            }
            if (state.last_error && state.last_error.includes("sync failed")) {
                state.last_error = '';
            }
        } else {
            const existed = state.open_positions.has(sym);
            state.open_positions.delete(sym);
            if (existed) {
                console.log(`[SYNC] Binance position closed for ${sym} (detected empty on exchange)`);
                saveRuntimeState();
            }
            if (state.last_error && state.last_error.includes("sync failed")) {
                state.last_error = '';
            }
        }
    } catch (e: any) {
        const isRateLimit = e.message && (
            e.message.includes("429") || 
            e.message.includes("418") || 
            e.message.toLowerCase().includes("too many requests") || 
            e.message.toLowerCase().includes("banned")
        );
        if (isRateLimit) {
            state.last_error = `[LIMIT] Binance rate limit or temporary IP ban hit. WS streams are STILL ONLINE. API REST sync will auto-resume soon.`;
            blockBinanceRest(15 * 60 * 1000);
        } else {
            state.last_error = `Position sync failed: ${e.message}`;
        }
        console.error(`[SYNC ERROR] Binance position sync failed for ${sym}:`, e.message);
    } finally {
        markPositionSyncEnd(sym);
    }
}

let autonomousLoopRunning = false;
let autonomousLoopTimer: NodeJS.Timeout | null = null;
let lastAutonomousLoopTs = 0;

async function runAutonomousTradingLoop() {
    lastAutonomousLoopTs = Date.now();
    if (autonomousLoopRunning) return;
    autonomousLoopRunning = true;
    try {
        if (!state.trading_enabled) {
            return;
        }

        const symbolsToProcess: { symbol: string; enabled: boolean }[] = [];
        if (settings.trading?.multi_coin_mode) {
            if (!state.multi_coin_slots || state.multi_coin_slots.length === 0) {
                state.multi_coin_slots = [
                    { symbol: 'BTCUSDT', trading_enabled: true },
                    { symbol: 'ETHUSDT', trading_enabled: true },
                    { symbol: 'SOLUSDT', trading_enabled: true }
                ];
            }
            for (const slot of state.multi_coin_slots) {
                symbolsToProcess.push({ symbol: slot.symbol, enabled: slot.trading_enabled !== false });
            }
        } else {
            symbolsToProcess.push({ symbol: state.symbol || 'BTCUSDT', enabled: true });
        }

        // Keep track of diagnostics scan results
        const lastScanDiagnostics: any[] = [];

        for (const item of symbolsToProcess) {
            const { symbol, enabled } = item;
            
            // Get verified price
            let price = state.prices.get(symbol) || (symbol === state.symbol ? state.price : 0);
            if (price <= 0) {
                const cacheKey = `ticker_price:${symbol}`;
                const cachedPrice = cacheGet(cacheKey, 10000); // Cache for 10 seconds during offline state
                if (cachedPrice !== null) {
                    price = cachedPrice;
                } else {
                    try {
                        const priceTicker: any = await fetchBinancePublic(`/fapi/v1/ticker/price?symbol=${symbol}`);
                        price = parseFloat(priceTicker.price) || 0;
                        if (price > 0) {
                            cacheSet(cacheKey, price);
                        }
                    } catch {
                        price = 0;
                    }
                }
            }

            // Skip if price is completely invalid. Let's log it.
            if (price <= 0 || price === 65000) {
                lastScanDiagnostics.push({
                    symbol,
                    score: 0,
                    side: 'none',
                    would_open: false,
                    blockers: ['verified_price_missing'],
                    hard_blockers: ['verified_price_missing'],
                    soft_warnings: [],
                    exploration_candidate: false,
                    exploration_mode: false,
                    exploration_reason: '',
                    risk_multiplier: 0,
                    open_attempted: false,
                    open_result: null,
                    action: 'blocked_price_missing',
                    price_ok: false,
                    slot_enabled: enabled,
                    position_exists: state.open_positions.has(symbol)
                });
                continue;
            }

            let klines: any[] = [];
            let parts: any = { ema_gap: 0, adx: 0, rsi: 50, macd_hist: 0, volume_ratio: 1, is_squeezing: false, oi_change: 0, atr_pct: 0.5, stoch_k: 50, support_distance: -0.5, resistance_distance: 0.5, bb_width: 0.2, momentum_expansion: 0, is_bull_regime: true, is_bear_regime: false, volume_spike: 0, neural_convergence: 80, wall_blocker: 0, neural_rejection: 0, searching_cycles: 42, expected_R: 1.5, breakout_close_confirmed: false, wick_to_body_ratio: 0.1, cvd_delta: 0, obv_slope: 0, retest_ok: true };
            
            try {
                klines = await fetchKlines(symbol, '1m', 100);
                if (klines && klines.length >= 50) {
                    const closes = klines.map((k: any) => k.close), highs = klines.map((k: any) => k.high), lows = klines.map((k: any) => k.low), volumes = klines.map((k: any) => k.volume);
                    const last = closes[closes.length - 1];
                    const ema20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
                    parts.ema_gap = (last - ema20) / last;
                    let trSum = 0; for (let i = closes.length - 14; i < closes.length; i++) trSum += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
                    parts.atr_pct = (trSum / 14) / last * 100;
                    let plusDM = 0, minusDM = 0, tr = 0;
                    for (let i = closes.length - 14; i < closes.length; i++) { const up = highs[i] - highs[i - 1], dn = lows[i - 1] - lows[i]; if (up > dn && up > 0) plusDM += up; if (dn > up && dn > 0) minusDM += dn; tr += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1])); }
                    parts.adx = tr > 0 ? 100 * Math.abs(plusDM - minusDM) / (plusDM + minusDM) : 0;
                    let gain = 0, loss = 0; for (let i = closes.length - 14; i < closes.length; i++) { const diff = closes[i] - closes[i - 1]; if (diff > 0) gain += diff; else loss -= diff; }
                    parts.rsi = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
                    parts.macd_hist = (last - closes[closes.length - 12]) / closes[closes.length - 12] * 100;
                    const avgVol = volumes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
                    parts.volume_ratio = volumes[volumes.length - 1] / avgVol;
                    const sma20 = closes.slice(-20).reduce((a: number, b: number) => a + b, 0) / 20;
                    const variance = closes.slice(-20).reduce((s: number, c: number) => s + Math.pow(c - sma20, 2), 0) / 20;
                    parts.bb_width = Math.sqrt(variance) * 2 / sma20;
                    const low14 = Math.min(...lows.slice(-14)), high14 = Math.max(...highs.slice(-14));
                    parts.stoch_k = ((last - low14) / (high14 - low14)) * 100;
                    parts.is_squeezing = parts.bb_width < 0.005;
                    parts.momentum_expansion = parts.macd_hist > 0.5 ? 1 : 0;
                    parts.volume_spike = parts.volume_ratio > 1.5 ? 1 : 0;
                    parts.is_bull_regime = parts.ema_gap > 0.001 && parts.adx > 18;
                    parts.is_bear_regime = parts.ema_gap < -0.001 && parts.adx > 18;
                    parts.recent_candles = klines.slice(-3);

                    extractAdvancedBreakoutIndicators(klines, parts);
                }
            } catch (err: any) {
                console.error(`[AUTONOMOUS LOOP] Error gathering indicators for ${symbol}:`, err.message);
                continue;
            }

            // Put histories in state so UI charts display them
            const emaHist = getCoinHistory(state.emaGapHistory, symbol);
            const rsiHist = getCoinHistory(state.rsiHistory, symbol);
            const macdHist = getCoinHistory(state.macdHistHistory, symbol);
            emaHist.push(parts.ema_gap); if (emaHist.length > 20) emaHist.shift();
            rsiHist.push(parts.rsi); if (rsiHist.length > 20) rsiHist.shift();
            macdHist.push(parts.macd_hist); if (macdHist.length > 20) macdHist.shift();

            // Fetch 5m context
            let ctx = { oi: undefined, vwap: undefined, liq: { bias: 0, source: 'none' as const }, btcDom: undefined, regime: 'neutral' as MarketRegime, momentumConfirmed: false, score: 0, blockers: [] as string[], target: undefined, stop: undefined };
            try {
                const klines5m = await fetchKlines(symbol, '5m', 60);
                ctx = await getUnifiedMarketContext(symbol, klines5m || [], parts) as any;
                parts.oi = ctx.oi;
                parts.vwap = ctx.vwap;
                parts.liq = ctx.liq;
                parts.btcDom = ctx.btcDom;
                parts.regime = ctx.regime;
                parts.momentumConfirmed = ctx.momentumConfirmed;
                parts.contextScore = ctx.score;
                parts.contextBlockers = ctx.blockers;
            } catch {}

            const scoreDecision = await calculateScore(parts, symbol);
            const score = scoreDecision.score;
            const blockers = [...(scoreDecision.blockers || [])];
            const rawBlockers = [...(scoreDecision.raw_blockers || scoreDecision.blockers || [])];
            const mtf = scoreDecision.mtf;
            const mlProb = scoreDecision.mlProb;

            const mlShadowOnly = isMlShadowOnly();
            const strategyMatrixCandidates = buildStrategyMatrixCandidates({
                symbol,
                price,
                parts,
                mtf,
                mlProb,
                score,
                blockers,
                ctx,
                mlShadowOnly
            });
            const bestStrategyCandidate = chooseBestStrategyCandidate(strategyMatrixCandidates);

            const locked = getSymbolStrategyParams(symbol);
            let strategyName = locked.name;
            let strategyParams = locked.params;
            const isAuto = settings.trading?.auto_strategy || settings.trading?.active_strategy === 'auto_router_v833';
            if (isAuto && bestStrategyCandidate) {
                strategyName = bestStrategyCandidate.strategy;
                strategyParams = bestStrategyCandidate.params || settings.strategies?.[strategyName] || strategyParams;
                if (settings.trading.active_strategy !== 'auto_router_v833') {
                    settings.trading.active_strategy = strategyName;
                }
            }

            const adaptive = getAdaptiveRiskProfile(strategyName, parts, mtf, score, strategyParams);
            const longTh = strategyParams.long_threshold || CONFIG.BUY_THRESHOLD;
            const shortTh = strategyParams.short_threshold || CONFIG.SELL_THRESHOLD;
            
            let side = bestStrategyCandidate?.strategy === strategyName && bestStrategyCandidate.side !== 'none'
                ? bestStrategyCandidate.side
                : (score >= longTh ? 'long' : score <= shortTh ? 'short' : 'none');

            // Safe Paper Exploration Mode integration
            // Exploration is paper/testnet only and is intentionally small. It verifies
            // the full pipeline without letting soft ML/OI/ADX warnings completely
            // prevent the first paper ledger samples.
            const explorationCfg = getTradeExplorationConfig();
            const isLive = checkIsLive();
            let explorationMode = false;
            let explorationCandidate = false;
            let explorationReason = '';

            if (
                side === 'none'
                && !isLive
                && explorationCfg.enabled
                && !isV4RegimeGateEnabled()
                && enabled
                && !state.open_positions.has(symbol)
                && state.open_positions.size < explorationCfg.maxPositions
                && Math.abs(score) >= explorationCfg.minAbsScore
            ) {
                side = score >= 0 ? 'long' : 'short';
                explorationMode = true;
                explorationCandidate = true;
                explorationReason = 'score_abs_above_exploration_min';
                if (!blockers.includes('paper_exploration_mode')) blockers.push('paper_exploration_mode');
                console.log(`[PAPER EXPLORATION] ${symbol} side=${side} score=${score.toFixed(2)} min=${explorationCfg.minAbsScore}`);
            }

            if (isMeanReversionStrategy(strategyName) && adaptive.gridMode && Math.abs(score) < (strategyParams.grid_max_score_abs || 2.5)) {
                side = side === 'none' ? (score >= 0 ? 'long' : 'short') : side;
            }

            if (side === 'none' && blockers.length === 0) {
                blockers.push('score_below_threshold');
            } else if (side !== 'none' && blockers.includes('score_below_threshold')) {
                const idx = blockers.indexOf('score_below_threshold');
                if (idx > -1) blockers.splice(idx, 1);
            }

            const pos = state.open_positions.get(symbol);
            const classifiedBlockers = classifyTradeBlockers(blockers, { explorationCandidate, mlShadowOnly });
            const hardBlockers = classifiedBlockers.hard_blockers;
            const softWarnings = [...new Set([...(classifiedBlockers.soft_warnings || []), ...safeArr<string>(parts.gate_soft_blockers)])];
            const riskMultiplier = Math.min(getTradeRiskMultiplier(softWarnings, explorationMode), n(parts.gate_size_mult, 1.0));
            let action = 'hold';
            let openAttempted = false;
            let openResult: any = null;

            if (!pos && side !== 'none' && hardBlockers.length === 0 && enabled && price > 0) {
                openAttempted = true;
                if (canOpenNewPosition(getTradingEquity())) {
                    openResult = await openPosition(symbol, side, price, score, {
                        mtf,
                        mlProb,
                        parts,
                        ctx,
                        entry_features: normalizeEntryFeatures(parts, mtf),
                        selected_strategy: strategyName,
                        best_strategy: bestStrategyCandidate?.strategy || strategyName,
                        strategy_matrix_top: strategyMatrixCandidates.slice(0, 8).map(({ params, ...rest }) => rest),
                        exploration_mode: explorationMode,
                        exploration_reason: explorationReason,
                        risk_multiplier: riskMultiplier,
                        max_position_usdt_override: explorationMode ? explorationCfg.maxPositionUsdt : undefined
                    });
                    if (openResult?.ok) {
                        action = adaptive.gridMode ? 'opened_grid' : (explorationMode ? 'opened_exploration' : 'opened');
                    }
                } else {
                    openResult = { ok: false, blocked: true, reason: 'can_not_open_new_position' };
                }
            } else if (pos) {
                pos.active_strategy = pos.locked_strategy || pos.entry_strategy || strategyName || settings.trading?.active_strategy;
                if (!pos.entry_strategy) {
                    pos.entry_strategy = pos.strategy || strategyName || settings.trading?.active_strategy;
                }
                if (!pos.locked_strategy) {
                    pos.locked_strategy = pos.entry_strategy;
                }
                state.open_positions.set(symbol, pos);
                
                const posStrategyName = pos.locked_strategy;
                const posStrategyParams = settings.strategies?.[posStrategyName] || strategyParams;

                const pnlPct = (pos.side === 'long' ? (price - pos.entry) : (pos.entry - price)) / pos.entry * 100;
                if (pnlPct > pos.peak_pnl_pct) {
                    pos.peak_pnl_pct = pnlPct;
                    pos.peak_pnl_price = price;
                    pos.peakpnlprice = price;
                }
                
                const isScalpNode = pos.strategy_kind === 'scalp' || pos.strategykind === 'scalp' || bool(settings?.trading?.scalp_mode, bool(settings?.trading?.scalpmode, false));
                if (isScalpNode) {
                    const scalpExit = shouldExitScalp(pos, price);
                    if (scalpExit.exit) {
                        await closePosition(symbol, price, scalpExit.reason, scalpExit.ratio);
                        action = scalpExit.reason;
                        if (scalpExit.ratio < 1.0) {
                            pos.partial_tp_hit = true;
                            state.open_positions.set(symbol, pos);
                        }
                    }
                }

                if (action === 'hold') {
                    const usePartialTP = posStrategyParams.use_partial_tp && !pos.partial_tp_hit;
                    const tp1Threshold = posStrategyParams.tp1 || CONFIG.TP_PERCENT[0];
                    const tp2Threshold = posStrategyParams.tp2 || CONFIG.TP_PERCENT[1];
                    const slThreshold = posStrategyParams.sl || CONFIG.SL_PERCENT;

                    const isSlHit = pos.sl && pos.sl !== 0
                        ? (pos.side === 'long' ? (price <= pos.sl) : (price >= pos.sl))
                        : (pnlPct <= -slThreshold);
                        
                    const isTp1Hit = pos.tp1 && pos.tp1 !== 0
                        ? (pos.side === 'long' ? (price >= pos.tp1) : (price <= pos.tp1))
                        : (pnlPct >= tp1Threshold);
                        
                    const isTp2Hit = pos.tp2 && pos.tp2 !== 0
                        ? (pos.side === 'long' ? (price >= pos.tp2) : (price <= pos.tp2))
                        : (pnlPct >= tp2Threshold);

                    if (isTp1Hit && usePartialTP) {
                        const partialRatio = posStrategyParams.partial_tp_ratio || 0.5;
                        await closePosition(symbol, price, 'partial_tp', partialRatio);
                        action = 'partial_tp';
                    } else if (isSlHit) {
                        await closePosition(symbol, price, 'stop_loss');
                        action = 'stop_loss';
                    } else if (pos.partial_tp_hit && isTp2Hit) {
                        await closePosition(symbol, price, 'take_profit_2');
                        action = 'take_profit_2';
                    } else if (!posStrategyParams.use_partial_tp && isTp1Hit) {
                        await closePosition(symbol, price, 'take_profit_1');
                        action = 'take_profit_1';
                    } else if (pos.peak_pnl_pct > trailActivationRR && pnlPct < pos.peak_pnl_pct * 0.7) {
                        await closePosition(symbol, price, 'trailing');
                        action = 'trailing';
                    } else if (posStrategyParams.max_hold_minutes && (Date.now() - pos.entry_time) / 60000 > posStrategyParams.max_hold_minutes) {
                        await closePosition(symbol, price, 'time_exit');
                        action = 'time_exit';
                    }
                }

                // Pulldown/reversals checks
                const macdHistArr = getCoinHistory(state.macdHistHistory, symbol);
                const prevMacdHist = macdHistArr.length > 1 ? macdHistArr[macdHistArr.length - 2] : parts.macd_hist;

                let pullbackWarning = false;
                let reversalConfirm = false;

                if (pos.side === 'long') {
                    const checks = checkLongPullbackAndReversal(klines, parts, prevMacdHist);
                    pullbackWarning = checks.pullbackWarning;
                    reversalConfirm = checks.reversalConfirm;
                } else if (pos.side === 'short') {
                    const checks = checkShortPullbackAndReversal(klines, parts, prevMacdHist);
                    pullbackWarning = checks.pullbackWarning;
                    reversalConfirm = checks.reversalConfirm;
                }

                if (reversalConfirm) {
                    const targetSide = pos.side === 'long' ? 'short' : 'long';
                    console.log(`[STATE MACHINE BACKEND] Reversal confirmed for ${symbol}. Flipping position.`);
                    const flipBlockerDecision = buildReversalFlipBlockerDecision(blockers);
                    const rawFlipBlockers = flipBlockerDecision.raw_blockers;
                    const cleanBlockers = flipBlockerDecision.clean_blockers;
                    if (flipBlockerDecision.weak_score_dead_zone_softened) {
                        parts.reversal_flip_size_mult = Math.min(n(parts.reversal_flip_size_mult, 1), 0.5);
                    }
                    parts.reversal_flip_trace = {
                        ts: Date.now(),
                        symbol,
                        source: 'autonomous_backend_state_machine',
                        from_side: pos.side,
                        target_side: targetSide,
                        score: roundDiag(score, 6),
                        raw_blockers: rawFlipBlockers,
                        clean_blockers: cleanBlockers,
                        softened_blockers: flipBlockerDecision.softened_blockers,
                        weak_score_dead_zone_softened: flipBlockerDecision.weak_score_dead_zone_softened,
                        reversal_flip_size_mult: parts.reversal_flip_size_mult ?? 1,
                        trading_enabled: state.trading_enabled,
                        slot_enabled: enabled,
                        flip_open_attempted: false,
                        flip_opened: false,
                    };
                    await closePosition(symbol, price, 'reversal_confirm');
                    if (state.trading_enabled && enabled) {
                        if (cleanBlockers.length === 0) {
                            const flipOpenResult = await openPosition(symbol, targetSide, price, score, { mtf, mlProb, parts, reversal_flip: true });
                            parts.reversal_flip_trace.flip_open_attempted = true;
                            parts.reversal_flip_trace.flip_opened = !!flipOpenResult?.ok;
                            parts.reversal_flip_trace.flip_open_result = flipOpenResult || null;
                        } else {
                            parts.reversal_flip_trace.block_reason = 'clean_blockers_not_empty';
                        }
                    }
                } else if (pullbackWarning) {
                    pos.pullback_warning_active = true;
                    if (!pos.pullback_size_reduced) {
                        pos.pullback_size_reduced = true;
                        await closePosition(symbol, price, 'pullback_warning_reduction', 0.3);
                    }
                    if (pos.side === 'long') {
                        pos.sl = Math.max(pos.sl || 0, pos.entry);
                    } else {
                        pos.sl = pos.sl !== 0 ? Math.min(pos.sl, pos.entry) : pos.entry;
                    }
                    state.open_positions.set(symbol, pos);
                }
            }

            // Save scan results for diagnostics
            const diagKillSwitchDetails = parts.kill_switch_details || scoreDecision.killSwitchDetails || null;
            const diagOpenPreflight = openResult?.open_preflight || null;
            const diagSizingDiagnostics = diagOpenPreflight?.sizing_diagnostics || null;
            const diagSizingTrace = diagOpenPreflight?.sizing_trace || null;
            const diagScoreContributions = parts.score_contributions || scoreDecision.scoreContributions || [];
            const diagShortBlockerTrace = parts.short_blocker_trace || scoreDecision.shortBlockerTrace || null;
            const diagKillDiagnostics = diagKillSwitchDetails?.diagnostics || null;
            const diagTriggeredChecks = diagKillDiagnostics?.triggered_checks || {};
            const diagTriggeredCheckNames = Object.entries(diagTriggeredChecks)
                .filter(([, value]) => value === true)
                .map(([key]) => key);
            const diagIsShortCandidate = side === 'short'
                || score <= n(diagShortBlockerTrace?.thresholds?.short, CONFIG.SELL_THRESHOLD)
                || openResult?.open_preflight?.side === 'short';
            const shortOpenDiagnostics = diagIsShortCandidate || openResult?.reason === 'zero_qty_rounded' || diagOpenPreflight
                ? {
                    symbol,
                    side,
                    is_short_candidate: diagIsShortCandidate,
                    score: roundDiag(score, 6),
                    would_open: side !== 'none' && hardBlockers.length === 0 && enabled && price > 0 && !pos,
                    open_attempted: openAttempted,
                    open_result_ok: openResult?.ok ?? null,
                    open_result_reason: openResult?.reason ?? null,
                    open_preflight_stage: diagOpenPreflight?.stage ?? null,
                    open_preflight_reason: diagOpenPreflight?.reason ?? null,
                    hard_blockers: hardBlockers,
                    soft_warnings: softWarnings,
                    raw_blockers: rawBlockers,
                    kill_level: diagKillSwitchDetails?.level ?? null,
                    kill_hard_block: diagKillSwitchDetails?.hard_block ?? null,
                    kill_size_mult: diagKillSwitchDetails?.size_mult ?? null,
                    kill_reasons: diagKillSwitchDetails?.reasons || [],
                    kill_triggered_checks: diagTriggeredCheckNames,
                    kill_state_kill_switch: diagKillDiagnostics?.state_kill_switch ?? null,
                    kill_state_reason: diagKillDiagnostics?.state_kill_switch_reason ?? null,
                    kill_model_accuracy: diagKillDiagnostics?.model_accuracy ?? null,
                    kill_tf_confidence: diagKillDiagnostics?.tf_confidence ?? null,
                    kill_mtf_score: diagKillDiagnostics?.mtf_score ?? null,
                    qty_before_final_gate: diagSizingTrace?.qty_before_final_gate ?? null,
                    raw_qty_after_final_gate: diagSizingTrace?.raw_qty_after_final_gate ?? null,
                    qty_after_round: diagSizingTrace?.qty_after_round ?? null,
                    notional_after_round: diagSizingTrace?.notional_after_round ?? null,
                    gate_size_mult: diagSizingTrace?.gate_size_mult ?? parts.gate_size_mult ?? null,
                    kill_risk_mult: diagSizingTrace?.kill_risk_mult ?? null,
                    exploration_risk_mult: diagSizingTrace?.exploration_risk_mult ?? null,
                    reversal_flip_size_mult: diagSizingTrace?.reversal_flip_size_mult ?? null,
                    final_gate_mult: diagSizingTrace?.final_gate_mult ?? null,
                    risk_amount_usdt: diagSizingDiagnostics?.risk_amount_usdt ?? null,
                    stop_distance: diagSizingDiagnostics?.stop_distance ?? null,
                    risk_pct: diagSizingDiagnostics?.risk_percent ?? diagSizingDiagnostics?.risk_pct ?? null,
                    exchange_filters: diagSizingDiagnostics?.exchange_filters || diagOpenPreflight?.exchange_filters || null,
                    sizing_diagnostics: diagSizingDiagnostics,
                    sizing_trace: diagSizingTrace,
                    score_contributions: diagScoreContributions,
                    short_blocker_trace: diagShortBlockerTrace,
                    kill_switch_details: diagKillSwitchDetails,
                }
                : null;

            lastScanDiagnostics.push({
                symbol,
                strategy: strategyName,
                best_strategy: bestStrategyCandidate?.strategy || strategyName,
                strategy_candidates: strategyMatrixCandidates.slice(0, 8).map(({ params, ...rest }) => rest),
                score,
                side,
                would_open: side !== 'none' && hardBlockers.length === 0 && enabled && price > 0 && !pos,
                blockers,
                raw_blockers: rawBlockers,
                trade_regime: parts.trade_regime,
                gate_size_mult: parts.gate_size_mult,
                gate_soft_blockers: parts.gate_soft_blockers || [],
                gate_skipped_blockers: parts.gate_skipped_blockers || [],
                hard_blockers: hardBlockers,
                soft_warnings: softWarnings,
                exploration_candidate: explorationCandidate,
                exploration_mode: explorationMode,
                exploration_reason: explorationReason,
                risk_multiplier: riskMultiplier,
                open_attempted: openAttempted,
                open_result: openResult,
                action,
                price_ok: true,
                slot_enabled: enabled,
                kill_switch_details: diagKillSwitchDetails,
                kill_switch_state: diagKillSwitchDetails?.level || null,
                v4_policy: parts.v4_policy || scoreDecision.v4Policy || null,
                score_contributions: diagScoreContributions,
                short_blocker_trace: diagShortBlockerTrace,
                reversal_flip_trace: parts.reversal_flip_trace || null,
                open_preflight_sizing_diagnostics: diagSizingDiagnostics,
                open_preflight_sizing_trace: diagSizingTrace,
                short_open_diagnostics: shortOpenDiagnostics,
                parts: {
                    kill_switch_details: diagKillSwitchDetails,
                    trade_regime: parts.trade_regime || null,
                    gate_size_mult: parts.gate_size_mult || null,
                    score_contributions: diagScoreContributions,
                    short_blocker_trace: diagShortBlockerTrace,
                    reversal_flip_trace: parts.reversal_flip_trace || null,
                    open_preflight_sizing_diagnostics: diagSizingDiagnostics,
                    open_preflight_sizing_trace: diagSizingTrace,
                    short_open_diagnostics: shortOpenDiagnostics
                },
                position_exists: !!pos
            });
        }

        // Cache diagnostic data globally so /api/v833/trade/diagnostics is super fast
        state.last_diagnostics = {
            ts: Date.now(),
            trading_enabled: state.trading_enabled,
            active_slots: symbolsToProcess.filter(x => x.enabled).map(x => x.symbol),
            last_scan: lastScanDiagnostics
        };

    } catch (e: any) {
        console.error("[AUTONOMOUS LOOP CRITICAL ERROR]", e.message);
    } finally {
        autonomousLoopRunning = false;
    }
}

function startAutonomousTradingLoop() {
    if (autonomousLoopTimer) return;
    
    // Initial run immediately in background to populate initial metrics
    runAutonomousTradingLoop().catch(e => console.error("[CRITICAL] Autonomous cycle initial boot error:", e.message));
    
    // Run on a fast and secure 8-second interval headless
    autonomousLoopTimer = setInterval(() => {
        runAutonomousTradingLoop().catch(e => {
            console.error("[CRITICAL] HEADLESS RUN FAILURE:", e.message);
        });
    }, 8000);
}

let backgroundSyncTimer: NodeJS.Timeout | null = null;
let backgroundSyncRunning = false;

async function backgroundSyncLoop() {
    if (backgroundSyncRunning) return;
    if (!canUseBinanceRest()) {
        return;
    }
    backgroundSyncRunning = true;
    try {
        if (checkIsLive()) {
            await syncBinanceBalance(false);
            const symbols = settings.trading?.multi_coin_mode
                ? (state.multi_coin_slots ? state.multi_coin_slots.map((s: any) => s.symbol) : [])
                : [state.symbol || 'BTCUSDT'];

            for (const sym of symbols) {
                await syncBinancePosition(sym, false);
            }
        }
    } finally {
        backgroundSyncRunning = false;
    }
}

function startBackgroundSync() {
    if (backgroundSyncTimer) return;
    // İlk asenkron çalıştırma
    backgroundSyncLoop().catch(e => console.error("[SYNC] Background sync initial error:", e.message));
    
    backgroundSyncTimer = setInterval(() => {
        backgroundSyncLoop().catch((e) => {
            state.last_error = `background_sync_failed:${e?.message || e}`;
        });
    }, 30000);
}

// ---------- VITE MIDDLEWARE ----------
async function startServer() {
    await preloadExchangeInfo();
    await loadModel();
    loadRuntimeState();
    loadAttributionState();
    runRadarScan(); setInterval(runRadarScan, 60000);  // 60 saniyede bir radar taraması
    
    // Periodically save state to disk every 60 seconds as a backup
    setInterval(saveRuntimeState, 60000);
    
    // Background 15-second sync timer
    startBackgroundSync();
    
    // Start automated trade hunter and decision loop (headless 8s scan intervals)
    startAutonomousTradingLoop();

    if (process.env.NODE_ENV !== 'production') {
        const vite = await createViteServer({
            server: {
                middlewareMode: true,
                watch: {
                    ignored: [
                        '**/runtime_state_saved.json',
                        '**/settings_saved.json',
                        '**/*_saved.json',
                        '**/*.json'
                    ]
                }
            },
            appType: 'spa'
        });
        app.use(vite.middlewares);
    }
    else { const distPath = path.join(process.cwd(), 'dist'); app.use(express.static(distPath)); app.get('*', (_, res) => res.sendFile(path.join(distPath, 'index.html'))); }
    http.createServer(app).listen(PORT, '0.0.0.0', () => console.log(`[v8.7.2-final-runtime-cleanup] Server running on port ${PORT}`));
}
startServer();
