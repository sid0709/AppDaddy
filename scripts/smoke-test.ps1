# Launches the built Windows app, on CI after installing it with the setup
# program, checks that it really works and leaves screenshots behind. Needs administrator rights for the network session.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$inspect = '--remote-debugging-port=9222'
$policy = 'HKLM:\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'

$program = "$root/src-tauri/target/release/AppDaddy.exe"

# WebView2 reads either of these. The machine-wide one is only for CI.
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $inspect
if ($env:CI) {
    New-Item $policy -Force | Out-Null
    New-ItemProperty $policy -Name 'AppDaddy.exe' -Value $inspect -Force | Out-Null

    $setup = Get-Item "$root/src-tauri/target/release/bundle/nsis/*-setup.exe"
    Start-Process $setup.FullName -ArgumentList '/S' -Wait
    $program = "$env:LOCALAPPDATA\AppDaddy\AppDaddy.exe"
    if (-not (Test-Path $program)) { throw "Setup did not install $program" }
    Write-Host 'ok: setup installed the app'
}
$app = Start-Process $program -PassThru

function Wait-Until([string]$What, [int]$Seconds, [scriptblock]$Check) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        if ($app.HasExited) { throw "AppDaddy exited with code $($app.ExitCode)" }
        if (& $Check) { Write-Host "ok: $What"; return }
        Start-Sleep -Milliseconds 500
    }
    throw "Timed out: $What"
}

function Get-WebView {
    Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' AND ParentProcessId=$($app.Id)"
}

function Test-Session {
    [bool](logman query -ets | Select-String -SimpleMatch "AppDaddy-$($app.Id)")
}

try {
    # By title: Tauri also has an invisible helper window, which exists first.
    Wait-Until 'the window opened' 30 { $app.Refresh(); $app.MainWindowTitle -eq 'AppDaddy' }
    Wait-Until 'WebView2 is drawing it' 30 { Get-WebView }
    Wait-Until 'the network session is running' 10 { Test-Session }

    # Enough passes for rates, signatures and charts.
    Start-Sleep -Seconds 12
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $image = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen(0, 0, 0, 0, $image.Size)
    $image.Save("$root/screenshot-desktop.png")

    node "$PSScriptRoot/smoke-ui.mjs" $root
    if ($LASTEXITCODE -ne 0) {
        Write-Host "WebView2 runs as: $((Get-WebView).CommandLine)"
        throw 'The interface check failed'
    }

    [void]$app.CloseMainWindow()
    if (-not $app.WaitForExit(10000)) { throw 'AppDaddy did not close' }
    if (Test-Session) { throw 'The network session outlived the app' }
    Write-Host 'ok: it closed and cleaned up'
} finally {
    if (-not $app.HasExited) { $app.Kill() }
    if ($env:CI) { Remove-ItemProperty $policy -Name 'AppDaddy.exe' }
}
