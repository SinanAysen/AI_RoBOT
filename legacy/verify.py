from app_state import APP_STATE


def run_verify():
    issues = []
    warnings = []
    ok = True
    if APP_STATE.price <= 0:
        ok = False
        issues.append("price_missing")
    status = APP_STATE.ws_status.get("status") or APP_STATE.ws_status.get("ws_status")
    if status != "live":
        if status == "ws_offline":
            warnings.append("ws_offline")
        else:
            ok = False
            issues.append("ws_not_live")
    if not APP_STATE.ledger:
        ok = False
        issues.append("ledger_missing")
    if set((APP_STATE.score_analysis or {}).keys()) != {"technical", "strategies", "ml", "risk"}:
        ok = False
        issues.append("score_groups_missing")
    if not APP_STATE.router:
        ok = False
        issues.append("router_missing")
    if APP_STATE.router and not APP_STATE.router.get("router_id"):
        ok = False
        issues.append("router_id_missing")
    if APP_STATE.ws_offline_guard_needed():
        warnings.append("ws_reconnect_required")
    APP_STATE.verify = {"ok": ok, "issues": issues, "warnings": warnings, "ws_online": APP_STATE.ws_online}
    return APP_STATE.verify
