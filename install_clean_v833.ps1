# install_clean_v833.ps1
# Clean installation and deployment pipeline for V8.7.2 (PowerShell Only)

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Crypto Ultimate Cockpit Clean Installation Pipeline     " -ForegroundColor Cyan
Write-Host "  Version: v8.7.2-final-runtime-cleanup                    " -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. Clean up local directories & old node builds
Write-Host "[1/3] Cleaning up old distributable products..." -ForegroundColor Gray
if (Test-Path "dist") {
    Remove-Item -Recurse -Force "dist"
}
if (Test-Path "node_modules") {
    Write-Host "[!] Note: You can manually delete node_modules if you want absolute fresh cache" -ForegroundColor Yellow
}

# 2. Check and trigger local dependencies
Write-Host "[2/3] Running standard dependency installations..." -ForegroundColor Green
npm install --no-audit --no-fund

if ($LASTEXITCODE -ne 0) {
    Write-Host "[!] Native install failed. Retrying with legacy peer deps." -ForegroundColor Yellow
    npm install --legacy-peer-deps
}

# 3. Compile local distributions
Write-Host "[3/3] Starting asset optimization & compilation..." -ForegroundColor Green
npm run build

if ($LASTEXITCODE -ne 0) {
    Write-Host "[!] Build failed! Please review syntax errors." -ForegroundColor Red
    exit
}

Write-Host "`n==========================================================" -ForegroundColor Green
Write-Host "  INSTALLATION AND COMPILATION COMPLETED SUCCESSFULLY!    " -ForegroundColor Green
Write-Host "  The production-ready app is fully compiled in ./dist    " -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Green

Write-Host "`n[*] Startup Instructions:" -ForegroundColor Cyan
Write-Host "    - Production Mode : Run 'npm start' to launch CJS Bundle server." -ForegroundColor White
Write-Host "    - Development Mode: Run 'npm run dev' to launch hot-reloading server." -ForegroundColor White
Write-Host "    - Port Configured : Port 3000 (0.0.0.0)" -ForegroundColor White

Write-Host "`nWould you like to start the production server ('npm start') right now in a new window? [Y/N]" -ForegroundColor Yellow
$choice = Read-Host
if ($choice -match "(y|Y)") {
    Write-Host "[*] Launching 'npm start' in a separate window..." -ForegroundColor Green
    Start-Process powershell -ArgumentList "npm start" -WorkingDirectory $PSScriptRoot
    Write-Host "[+] Server process spawned! Access your cockpit at: http://localhost:3000" -ForegroundColor Green
} else {
    Write-Host "[*] Setup completed. Run 'npm start' manually whenever you are ready." -ForegroundColor Gray
}
