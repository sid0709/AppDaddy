# Launches the built Windows app, checks that it really works and leaves
# screenshots behind. Needs administrator rights for the network session.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222'
$app = Start-Process "$root/src-tauri/target/release/AppDaddy.exe" -PassThru

function Wait-Until([string]$What, [int]$Seconds, [scriptblock]$Check) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        if ($app.HasExited) { throw "AppDaddy exited with code $($app.ExitCode)" }
        if (& $Check) { Write-Host "ok: $What"; return }
        Start-Sleep -Milliseconds 500
    }
    throw "Timed out: $What"
}

function Test-Session {
    [bool](logman query -ets | Select-String -SimpleMatch "AppDaddy-$($app.Id)")
}

try {
    Wait-Until 'the window opened' 30 { $app.Refresh(); $app.MainWindowHandle -ne 0 }
    Wait-Until 'WebView2 is drawing it' 30 {
        Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' AND ParentProcessId=$($app.Id)"
    }
    Wait-Until 'the network session is running' 10 { Test-Session }

    node "$PSScriptRoot/smoke-ui.mjs" $root
    if ($LASTEXITCODE -ne 0) { throw 'The interface check failed' }
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $image = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen(0, 0, 0, 0, $image.Size)
    $image.Save("$root/screenshot-desktop.png")

    [void]$app.CloseMainWindow()
    if (-not $app.WaitForExit(10000)) { throw 'AppDaddy did not close' }
    if (Test-Session) { throw 'The network session outlived the app' }
    Write-Host 'ok: it closed and cleaned up'
} finally {
    if (-not $app.HasExited) { $app.Kill() }
}
