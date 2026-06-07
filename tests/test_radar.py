import pytest
from crypto_bot.radar.enhanced import compute_radar_score


class TestComputeRadarScore:
    def _make_ticker(self, quote_vol=100_000_000, change_pct=3.0,
                     high=110.0, low=100.0):
        return {
            "quoteVolume": str(quote_vol),
            "priceChangePercent": str(change_pct),
            "highPrice": str(high),
            "lowPrice": str(low),
        }

    def test_high_volume_positive_change_good_volatility(self):
        item = self._make_ticker(quote_vol=200_000_000, change_pct=4.0,
                                  high=108.0, low=100.0)
        score = compute_radar_score(item)
        # volume_score = min(3.0, 200M/100M) = 2.0
        # change_score = min(2.0, 4/5) * 1 = 0.8
        # volatility = 8% → between 4 and 10 → 2.0
        assert score == pytest.approx(4.8)

    def test_low_volume(self):
        item = self._make_ticker(quote_vol=10_000_000, change_pct=1.0,
                                  high=102.0, low=100.0)
        score = compute_radar_score(item)
        # volume_score = min(3.0, 10M/100M) = 0.1
        # change_score = min(2.0, 1/5) * 1 = 0.2
        # volatility = 2% → NOT between 4-10 → -1.0
        assert score == pytest.approx(-0.7)

    def test_negative_change(self):
        item = self._make_ticker(quote_vol=100_000_000, change_pct=-5.0,
                                  high=105.0, low=100.0)
        score = compute_radar_score(item)
        # volume = 1.0, change = min(2.0, 5/5)*(-1) = -1.0
        # volatility = 5% → 2.0
        assert score == pytest.approx(2.0)

    def test_zero_low_price(self):
        item = self._make_ticker(quote_vol=100_000_000, change_pct=1.0,
                                  high=100.0, low=0.0)
        score = compute_radar_score(item)
        # volatility = 0 (low==0 guard) → -1.0
        assert isinstance(score, float)

    def test_extreme_volatility(self):
        item = self._make_ticker(quote_vol=50_000_000, change_pct=0.0,
                                  high=200.0, low=100.0)
        score = compute_radar_score(item)
        # volatility = 100%, above 10 → -1.0
        assert isinstance(score, float)

    def test_volatility_in_sweet_spot(self):
        # 6% volatility is in [4, 10]
        item = self._make_ticker(quote_vol=100_000_000, change_pct=0.0,
                                  high=106.0, low=100.0)
        score = compute_radar_score(item)
        # volume=1.0, change=0, volatility=2.0
        assert score == pytest.approx(3.0)
