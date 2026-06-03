# Short-side diagnostics watcher for v8.4.15+
# Captures short candidates, sizing preflight details, and kill-switch details.

param(
  [string]$BaseUrl = "http://127.0.0.1:3000",
  [int]$IntervalSeconds = 2,
  [string]$OutDir = "$env:USERPROFILE\Desktop\short-side-watch"
)

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$Csv = Join-Path $OutDir ("short-side-watch-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".csv")
$JsonDir = Join-Path $OutDir "json"
New-Item -ItemType Directory -Force -Path $JsonDir | Out-Null

function Join-ArrayValue($Value) {
  if ($null -eq $Value) { return "" }
  if ($Value -is [array]) { return ($Value -join ", ") }
  return "$Value"
}

function To-CompactJson($Value, [int]$Depth = 40) {
  if ($null -eq $Value) { return "" }
  return ($Value | ConvertTo-Json -Depth $Depth -Compress)
}

function Get-TrueCheckNames($Checks) {
  if ($null -eq $Checks) { return "" }
  return (($Checks.PSObject.Properties |
    Where-Object { $_.Value -eq $true } |
    ForEach-Object { $_.Name }) -join ", ")
}

while ($true) {
  Clear-Host
  $now = Get-Date -Format "yyyy-MM-dd HH:mm:ss.fff"

  try {
    $diag = Invoke-RestMethod "$BaseUrl/api/v833/trade/diagnostics"
  }
  catch {
    [PSCustomObject]@{
      Time = $now
      Scope = "diagnostics_request_failed"
      Error = $_.Exception.Message
      Csv = $Csv
    } | Format-List
    Start-Sleep -Seconds $IntervalSeconds
    continue
  }

  $rows = @($diag.last_scan) | ForEach-Object {
    $open = $_.open_result
    $pre = $open.open_preflight
    $sd = $pre.sizing_diagnostics
    $st = $pre.sizing_trace
    $ks = $_.kill_switch_details
    if ($null -eq $ks -and $_.parts) { $ks = $_.parts.kill_switch_details }
    if ($null -eq $ks -and $_.v4_policy) { $ks = $_.v4_policy.kill_switch_details }
    $kd = $ks.diagnostics
    $shortDiag = $_.short_open_diagnostics

    [PSCustomObject]@{
      Time = $now
      Symbol = $_.symbol
      Side = $_.side
      Score = $_.score
      WouldOpen = $_.would_open
      OpenAttempted = $_.open_attempted
      Action = $_.action
      Regime = $_.trade_regime
      Hard = Join-ArrayValue $_.hard_blockers
      Soft = Join-ArrayValue $_.soft_warnings
      RawBlockers = Join-ArrayValue $_.raw_blockers

      OpenOk = $open.ok
      OpenReason = $open.reason
      PreflightStage = $pre.stage
      PreflightReason = $pre.reason

      QtyBeforeFinalGate = $st.qty_before_final_gate
      RawQtyAfterFinalGate = $st.raw_qty_after_final_gate
      QtyAfterRound = $st.qty_after_round
      NotionalAfterRound = $st.notional_after_round
      GateSizeMult = $st.gate_size_mult
      KillRiskMult = $st.kill_risk_mult
      ExplorationRiskMult = $st.exploration_risk_mult
      FinalGateMult = $st.final_gate_mult

      RiskAmountUSDT = $sd.risk_amount_usdt
      StopDistance = $sd.stop_distance
      RiskPct = $sd.risk_percent
      ExchangeFiltersJson = To-CompactJson $(if ($null -ne $sd.exchange_filters) { $sd.exchange_filters } else { $pre.exchange_filters })
      SizingDiagnosticsJson = To-CompactJson $sd
      SizingTraceJson = To-CompactJson $st

      KillLevel = $ks.level
      KillHard = $ks.hard_block
      KillReasons = Join-ArrayValue $ks.reasons
      KillTriggeredChecks = Get-TrueCheckNames $kd.triggered_checks
      StateKillSwitch = $kd.state_kill_switch
      StateKillReason = $kd.state_kill_switch_reason
      ModelAccuracy = $kd.model_accuracy
      TFConfidence = $kd.tf_confidence
      MTFScore = $kd.mtf_score
      ApiErrorCount = $kd.api_error_count

      ShortDiagCandidate = $shortDiag.is_short_candidate
      ShortDiagJson = To-CompactJson $shortDiag
      ScoreContributionsJson = To-CompactJson $_.score_contributions
      ShortBlockerTraceJson = To-CompactJson $_.short_blocker_trace
      ReversalFlipTraceJson = To-CompactJson $_.reversal_flip_trace
    }
  }

  $hits = $rows | Where-Object {
    $_.Side -eq "short" -or
    $_.OpenAttempted -eq $true -or
    $_.OpenReason -eq "zero_qty_rounded" -or
    $_.OpenReason -eq "min_notional_not_met" -or
    $_.PreflightStage -eq "final_preflight_sizing" -or
    $_.ShortDiagCandidate -eq $true -or
    "$($_.Hard)" -match "kill_switch|volume_too_low|zero_qty|risk_envelope|score" -or
    "$($_.Soft)" -match "ml_low_short|ml_low|oi_not_confirmed|volume_low"
  }

  if ($hits) {
    $hits | Export-Csv -Path $Csv -NoTypeInformation -Append -Encoding UTF8
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss-fff"
    $diag | ConvertTo-Json -Depth 80 | Set-Content -Path (Join-Path $JsonDir "short-side-hit-$stamp.json") -Encoding UTF8
    $hits | Format-List
  }
  else {
    $rows | Format-Table -AutoSize -Wrap
  }

  Write-Host ""
  Write-Host "CSV: $Csv" -ForegroundColor Cyan
  Write-Host "JSON dir: $JsonDir" -ForegroundColor Cyan
  Start-Sleep -Seconds $IntervalSeconds
}
