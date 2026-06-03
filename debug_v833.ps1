# debug_v833.ps1
# Diagnostics utility for developer healthchecks and integration testing on V8.7.2
# Supports -ExerciseStartStop switch and -StartSymbol to verify end-to-end active slot trading pipelines

param(
    [switch]$ExerciseStartStop,
    [string]$StartSymbol = "ETHUSDT",
    [string]$Symbol = "AUTO"
)

# Intelligent parameter mapping for legacy compatibility
if ($Symbol -and $Symbol -ne "AUTO") {
    $StartSymbol = $Symbol
    $ExerciseStartStop = $true
} elseif ($Symbol -eq "AUTO") {
    $ExerciseStartStop = $true
}

$LocalURL = "http://localhost:3000"

Write-Host "==========================================================" -ForegroundColor Magenta
Write-Host "  Crypto Ultimate Cockpit Diagnostics and Debug tool       " -ForegroundColor Magenta
Write-Host "  Version: v8.7.2-final-runtime-cleanup                    " -ForegroundColor Magenta
Write-Host "==========================================================" -ForegroundColor Magenta

# 1. Check local environment compilation
Write-Host "[*] Checking TypeScript Syntax and Types compile..." -ForegroundColor Gray
npm run lint

if ($LASTEXITCODE -eq 0) {
    Write-Host "[+] Local lint and compilation passes successfully!" -ForegroundColor Green
} else {
    Write-Host "[-] Compilation errors detected. Check your typescript types." -ForegroundColor Red
}

# 2. Inspect Local Node.js server state on Port 3000
Write-Host "`n[*] Verifying local Node.js server status on Port 3000..." -ForegroundColor Gray
try {
    $handshake = Invoke-RestMethod -Uri "$LocalURL/api/v833/version" -Method Get -TimeoutSec 2
    if ($handshake -and $handshake.version) {
        Write-Host "[+] Local Node.js server is ACTIVE and running Version: $($handshake.version)" -ForegroundColor Green
    } else {
        Write-Host "[!] Port 3000 is open but version handshake did not return expected version pattern." -ForegroundColor Yellow
    }
} catch {
    Write-Host "[-] No active Node.js server detected on http://localhost:3000. Start it via 'npm start' or 'npm run dev' first." -ForegroundColor Red
}

# Helper function to perform clean API gets
function Invoke-BotGet {
    param([string]$Path)
    $Url = "$LocalURL$Path"
    try {
        $res = Invoke-RestMethod -Uri $Url -Method Get -TimeoutSec 4
        Write-Host "[+] GET $Path - SUCCESS (ok)" -ForegroundColor Green
        return $res
    } catch {
        Write-Host "[-] GET $Path - FAILED: $_" -ForegroundColor Yellow
        return $null
    }
}


function Test-LedgerInvariant {
    param(
        [object]$LedgerRes,
        [object]$EquityRes
    )

    if (-not $LedgerRes -or -not $LedgerRes.ok) {
        Write-Host "[-] Ledger invariant skipped: ledger endpoint unavailable." -ForegroundColor Yellow
        return
    }

    $stats = $LedgerRes.stats
    if (-not $stats) {
        Write-Host "[-] Ledger invariant failed: stats object missing." -ForegroundColor Red
        return
    }

    $opens = [double]($stats.opens ?? 0)
    $closes = [double]($stats.closes ?? 0)
    $wins = [double]($stats.wins ?? 0)
    $losses = [double]($stats.losses ?? 0)
    $flats = [double]($stats.flats ?? 0)

    if ($closes -eq ($wins + $losses + $flats)) {
        Write-Host "[+] Ledger close invariant OK: closes = wins + losses + flats ($closes)." -ForegroundColor Green
    } else {
        Write-Host "[-] Ledger close invariant BAD: closes=$closes wins=$wins losses=$losses flats=$flats" -ForegroundColor Red
    }

    if ($opens -ge $closes) {
        Write-Host "[+] Ledger open/close invariant OK: opens=$opens closes=$closes." -ForegroundColor Green
    } else {
        Write-Host "[-] Ledger open/close invariant BAD: opens=$opens closes=$closes." -ForegroundColor Red
    }

    if ($EquityRes -and $EquityRes.ok) {
        $equity = [double]($EquityRes.equity ?? 0)
        $initial = [double]($EquityRes.initial_balance ?? 0)
        $pnl = [double]($EquityRes.total_pnl ?? 0)
        $expected = $initial + $pnl
        $delta = [math]::Abs($equity - $expected)
        if ($delta -lt 0.05) {
            Write-Host "[+] Equity invariant OK: equity ~= initial_balance + total_pnl." -ForegroundColor Green
        } else {
            Write-Host "[-] Equity invariant BAD: equity=$equity expected=$expected delta=$delta" -ForegroundColor Red
        }
    }

    if (($LedgerRes.count ?? 0) -gt 0) {
        Write-Host "[+] Ledger contains $($LedgerRes.count) trade events." -ForegroundColor Green
    } else {
        Write-Host "[!] Ledger is currently empty. This is OK before the first trade, but not after an exploration/open test." -ForegroundColor Yellow
    }
}

# 3. Batch interrogate stable query endpoints
Write-Host "`n[*] Interrogating bot runtime endpoint contract matrix..." -ForegroundColor Gray

$health = Invoke-BotGet -Path "/api/v833/health"
$version = Invoke-BotGet -Path "/api/v833/version"
$cockpit = Invoke-BotGet -Path "/api/v833/cockpit"
$score_analysis = Invoke-BotGet -Path "/api/v833/score_analysis"
$ws_status = Invoke-BotGet -Path "/api/v833/ws/status"
$ledger = Invoke-BotGet -Path "/api/v833/ledger"
$equity = Invoke-BotGet -Path "/api/v833/equity"
$radar = Invoke-BotGet -Path "/api/v833/radar"
$verify = Invoke-BotGet -Path "/api/v833/verify"
$diagnostics = Invoke-BotGet -Path "/api/v833/trade/diagnostics"

Test-LedgerInvariant -LedgerRes $ledger -EquityRes $equity

# 4. Optional active slot run validation
if ($ExerciseStartStop) {
    Write-Host "`n==========================================================" -ForegroundColor Cyan
    Write-Host "  EXERCISING ACTIVE SLOT START & STOP TRANSITION PIPELINE   " -ForegroundColor Cyan
    Write-Host "  Target Symbol: $StartSymbol" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Cyan

    # Trigger start via POST
    Write-Host "[*] Sending START payload for symbol: $StartSymbol ..." -ForegroundColor Gray
    try {
        $BodyJson = @{ symbol = $StartSymbol } | ConvertTo-Json
        $startRes = Invoke-RestMethod -Uri "$LocalURL/api/v833/start?symbol=$StartSymbol" -Method Post -ContentType "application/json" -Body $BodyJson -TimeoutSec 5
        Write-Host "[+] START execution received successfully." -ForegroundColor Green
        Write-Host "    Response active slots: " -ForegroundColor Gray
        $startRes.active_slots | Format-Custom
    } catch {
        Write-Host "[-] START request failed: $_" -ForegroundColor Red
    }

    # Verify if active slots are populated in trade diagnostics
    Start-Sleep -Seconds 2
    Write-Host "[*] Querying trade diagnostics..." -ForegroundColor Gray
    $diagPost = Invoke-BotGet -Path "/api/v833/trade/diagnostics"
    if ($diagPost -and $diagPost.active_slots -and $diagPost.active_slots.Count -gt 0) {
        Write-Host "[+] Connected active slots successfully retrieved: $($diagPost.active_slots -join ', ')" -ForegroundColor Green
    } else {
        Write-Host "[-] Active slots missing in diagnostics response." -ForegroundColor Red
    }

    # Trigger 1 small paper exploration trade to confirm write operation to ledger
    Write-Host "[*] Injecting Mock Exploration Paper Signal to verify ledger persistence..." -ForegroundColor Gray
    try {
        $SignalJson = @{ symbol = $StartSymbol; side = "long" } | ConvertTo-Json
        $signalRes = Invoke-RestMethod -Uri "$LocalURL/api/ui/debug_test_signal" -Method Post -ContentType "application/json" -Body $SignalJson -TimeoutSec 5
        if ($signalRes -and $signalRes.ok) {
            Write-Host "[+] Debug exploration signal dispatched! Price Used: $($signalRes.test_price)" -ForegroundColor Green
        } else {
            Write-Host "[-] Debug exploration signal BLOCKED: $($signalRes.reason)" -ForegroundColor Red
        }
    } catch {
        Write-Host "[-] Exploration signal failed: $_" -ForegroundColor Red
    }

    # Verify runtime state ledger recording
    Start-Sleep -Seconds 1
    Write-Host "[*] Verifying state and local saved state ledger registration..." -ForegroundColor Gray
    $verifiedState = Invoke-BotGet -Path "/api/v833/ledger"
    $verifiedEquity = Invoke-BotGet -Path "/api/v833/equity"
    Test-LedgerInvariant -LedgerRes $verifiedState -EquityRes $verifiedEquity
    
    # Check physical state file presence and verify write of open positions
    $StateFilePath = "./runtime_state_saved.json"
    if (Test-Path $StateFilePath) {
        try {
            $rawJson = Get-Content -Raw -Path $StateFilePath | ConvertFrom-Json
            if ($rawJson.open_positions -and $rawJson.open_positions.Count -gt 0) {
                Write-Host "[+] SUCCEEDED: Real-time paper ledger recorded open signal correctly on local disk ($StateFilePath)!" -ForegroundColor Green
                Write-Host "    Open Position Symbol: $($rawJson.open_positions[0].symbol), Side: $($rawJson.open_positions[0].side)" -ForegroundColor Green
            } else {
                Write-Host "[!] Note: Paper ledger exists but open_positions array is empty in state file. (Check settings lock keys or validation filters if expected)." -ForegroundColor Yellow
            }
        } catch {
            Write-Host "[-] Failed to read or parse $StateFilePath: $_" -ForegroundColor Red
        }
    } else {
        Write-Host "[-] PHYSICAL DISK WARNING: $StateFilePath not found on machine files system." -ForegroundColor Yellow
    }

    # Trigger safe Stop
    Write-Host "[*] Sending STOP command..." -ForegroundColor Gray
    try {
        $stopRes = Invoke-RestMethod -Uri "$LocalURL/api/v833/stop" -Method Post -TimeoutSec 5
        Write-Host "[+] STOP Execution returned: $($stopRes.message)" -ForegroundColor Green
    } catch {
        Write-Host "[-] STOP request failed." -ForegroundColor Red
    }
}

Write-Host "`n==========================================================" -ForegroundColor Magenta
Write-Host "  Diagnostics cycle evaluated successfully." -ForegroundColor Magenta
Write-Host "==========================================================" -ForegroundColor Magenta
