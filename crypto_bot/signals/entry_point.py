# crypto_bot/signals/entry_point.py
from typing import Optional, Tuple
import numpy as np

def calculate_limit_entry(symbol: str, side: str, current_price: float, structure: dict) -> Tuple[float, str]:
    """
    Destek/direnç seviyelerine göre limit emir fiyatı belirler.
    Long: nearest_support + 0.1% buffer
    Short: nearest_resistance - 0.1% buffer
    """
    if side == "long":
        support = structure.get("nearest_support", {})
        price = support.get("price", current_price)
        if price and price < current_price:
            # Desteğin biraz üzerinden gir (0.1% buffer)
            entry = price * 1.001
            reason = f"limit_buy_near_support_{price:.2f}"
        else:
            entry = current_price
            reason = "market_order_no_support"
    else:
        resistance = structure.get("nearest_resistance", {})
        price = resistance.get("price", current_price)
        if price and price > current_price:
            entry = price * 0.999
            reason = f"limit_sell_near_resistance_{price:.2f}"
        else:
            entry = current_price
            reason = "market_order_no_resistance"
    
    # Fiyatı ondalık basamaklarına göre yuvarla (Binance tick size için)
    tick_size = 0.01 if "USDT" in symbol else 0.00001
    entry = round(entry / tick_size) * tick_size
    return entry, reason
