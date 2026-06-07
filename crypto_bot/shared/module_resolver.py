"""Unified dynamic module/function resolver.

Previously duplicated across:
  - crypto_bot/patches/v850_ultimate_fix.py (get_global_func, inline sys.modules lookups)
  - crypto_bot/patches/v860_mtf_neural_entry.py (inline sys.modules lookups)
  - crypto_bot/signals/mtf.py (inline sys.modules lookups)
"""
import sys
from typing import Any, Optional, List


# Default module search order used across the codebase
DEFAULT_MODULES = ["crypto_ultimate_v6", "_combined_test", "crypto_bot.signals.consensus"]


def get_func(name: str, search_modules: Optional[List[str]] = None) -> Optional[Any]:
    """Look up a function by name across loaded modules.

    Parameters
    ----------
    name : function name to find
    search_modules : ordered list of module names to search (defaults to DEFAULT_MODULES)
    """
    modules = search_modules or DEFAULT_MODULES
    for mod_name in modules:
        mod = sys.modules.get(mod_name)
        if mod is not None and hasattr(mod, name):
            return getattr(mod, name)
    return None


def get_module_attr(attr_name: str, module_names: Optional[List[str]] = None, default: Any = None) -> Any:
    """Retrieve an attribute from the first module that has it."""
    modules = module_names or DEFAULT_MODULES
    for mod_name in modules:
        mod = sys.modules.get(mod_name)
        if mod is not None and hasattr(mod, attr_name):
            return getattr(mod, attr_name)
    return default
