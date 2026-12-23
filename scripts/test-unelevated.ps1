# Runs the Windows collector's tests as an ordinary user would, from an
# elevated shell. Expects `cargo test` to have built them.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$tests = Get-ChildItem "$root/src-tauri/target/debug/deps/app_monitor_lib-*.exe" |
    Sort-Object LastWriteTime | Select-Object -Last 1
$folder = Join-Path $env:PUBLIC "appdaddy-$PID"
New-Item -ItemType Directory $folder | Out-Null
Copy-Item $tests.FullName "$folder/tests.exe"
@"
@echo off
net session >nul 2>&1 && echo STILL ELEVATED> "$folder\out.txt" && exit
"$folder\tests.exe" collectors::windows > "$folder\out.txt" 2>&1
echo exit code %errorlevel%>> "$folder\out.txt"
"@ | Set-Content -Encoding ascii "$folder/run.cmd"
icacls $folder /grant '*S-1-5-32-545:(OI)(CI)M' | Out-Null

# 0x20000 is the "basic user" level: the administrators group is disabled.
runas /trustlevel:0x20000 "cmd /c $folder\run.cmd"
$output = ''
foreach ($attempt in 1..60) {
    Start-Sleep -Milliseconds 500
    $output = Get-Content "$folder/out.txt" -Raw -ErrorAction SilentlyContinue
    if ($output -match 'exit code|STILL ELEVATED') { break }
}
Write-Host $output
if ($output -notmatch 'exit code 0') { throw 'The unelevated tests did not pass' }
