"""Unified reversal detection logic.

Previously duplicated across:
  - crypto_bot/patches/v850_ultimate_fix.py (should_reverse)
  - crypto_bot/patches/v860_mtf_neural_entry.py (should_reverse)
"""

REVERSAL_THRESHOLD = 0.7


def should_reverse(current_side: str, new_side: str, current_score: float, new_score: float) -> bool:
    """Determine whether a position should be reversed based on score comparison.

    Returns True when the new signal in the opposite direction is strong enough
    relative to the current position's entry score.
    """
    if current_side == new_side:
        return False
    if current_side == "long" and new_side == "short":
        return new_score > abs(current_score) * REVERSAL_THRESHOLD
    if current_side == "short" and new_side == "long":
        return new_score > abs(current_score) * REVERSAL_THRESHOLD
    return False
