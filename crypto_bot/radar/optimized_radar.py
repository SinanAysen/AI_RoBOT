# crypto_bot/radar/optimized_radar.py
import time
import math
from typing import Dict, List, Any
from app_state import APP_STATE

def compute_radar_score(item: Dict[str, Any]) -> float:
    """Optimize edilmiş radar skorlama fonksiyonu"""
    volume = float(item.get("quoteVolume", 0))
    change = float(item.get("priceChangePercent", 0))
    high = float(item.get("highPrice", 0))
    low = float(item.get("lowPrice", 0))
    last = float(item.get("lastPrice", 0))
    funding = float(item.get("lastFundingRate", 0)) if "lastFundingRate" in item else 0
    trade_count = int(item.get("count", 0)) if "count" in item else 0

    # 1. Hacim skoru (logaritmik)
    if volume >= 500_000_000:
        volume_score = 5.0
    elif volume >= 200_000_000:
        volume_score = 3.5
    elif volume >= 80_000_000:
        volume_score = 2.0
    elif volume >= 30_000_000:
        volume_score = 0.5
    else:
        volume_score = -1.0

    # 2. Momentum (24h değişim)
    if change >= 15:
        momentum_score = 3.0
    elif change >= 8:
        momentum_score = 2.0
    elif change >= 3:
        momentum_score = 0.5
    elif change <= -15:
        momentum_score = -2.0
    elif change <= -8:
        momentum_score = -1.0
    elif change <= -3:
        momentum_score = -0.5
    else:
        momentum_score = 0

    # 3. Volatilite (ATR% olarak)
    atr_pct = (high - low) / low * 100 if low > 0 else 0
    if 3.5 <= atr_pct <= 9.0:
        volatility_score = 2.0
    elif 1.5 <= atr_pct < 3.5:
        volatility_score = 0.5
    elif atr_pct > 12:
        volatility_score = -2.0
    else:
        volatility_score = -0.5

    # 4. Spread proxy (yüksek hacimli coinlerde spread düşüktür)
    spread_score = volume_score * 0.3 if volume_score > 0 else -1.0

    # 5. Funding rate cezası
    if abs(funding) > 0.001:
        funding_score = -1.5
    elif abs(funding) > 0.0005:
        funding_score = -0.5
    else:
        funding_score = 0.5

    # 6. Likidite (trade sayısı)
    if trade_count > 500_000:
        liquidity_score = 1.0
    elif trade_count > 200_000:
        liquidity_score = 0.5
    else:
        liquidity_score = 0

    # Toplam skor
    final_score = (volume_score * 1.0) + (momentum_score * 0.8) + (volatility_score * 0.6) + \
                  (spread_score * 0.4) + (funding_score * 0.5) + (liquidity_score * 0.3)
    
    return round(final_score, 2)

# Radar eşikleri
RADAR_MIN_SCORE = 2.5
RADAR_TOP_N = 12
RADAR_CACHE_SEC = 45

async def refresh_optimized_radar():
    """Optimize edilmiş radar yenileme – Binance 24h ticker kullanır"""
    import aiohttp
    async with aiohttp.ClientSession() as session:
        async with session.get("https://fapi.binance.com/fapi/v1/ticker/24hr") as resp:
            data = await resp.json()
            if not isinstance(data, list):
                return
            scored = []
            for item in data:
                if not item["symbol"].endswith("USDT"):
                    continue
                score = compute_radar_score(item)
                if score >= RADAR_MIN_SCORE:
                    scored.append({
                        "symbol": item["symbol"],
                        "price": float(item["lastPrice"]),
                        "change24h_pct": float(item["priceChangePercent"]),
                        "volume_24h_usdt": float(item["quoteVolume"]),
                        "volatility_pct": ((float(item["highPrice"]) - float(item["lowPrice"])) / float(item["lowPrice"])) * 100,
                        "funding_rate": float(item.get("lastFundingRate", 0)),
                        "score": score,
                        "decision": "trade" if score >= 3.0 else "wait"
                    })
            scored.sort(key=lambda x: x["score"], reverse=True)
            APP_STATE.radar_symbols = scored[:RADAR_TOP_N]
            APP_STATE.radar_last_refresh_at = time.time()
