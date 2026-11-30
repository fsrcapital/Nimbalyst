$ErrorActionPreference = 'Stop'

$electronDir = Join-Path $PSScriptRoot 'packages\electron'
$installedExe = Join-Path $env:LOCALAPPDATA 'Programs\Nimbalyst\Nimbalyst.exe'
$installedRunning = Get-CimInstance Win32_Process -Filter "Name = 'Nimbalyst.exe'" |
    Where-Object { $_.ExecutablePath -eq $installedExe }

if ($installedRunning) {
    $mainProcesses = @($installedRunning | Where-Object { $_.CommandLine -notmatch '--type=' })
    $mainPids = ($mainProcesses | ForEach-Object { $_.ProcessId }) -join ', '
    Write-Host "Nimbalyst Local did not start: the installed app is still running in the background (PID $mainPids)." -ForegroundColor Yellow
    Write-Host 'If your sessions are finished, open the installed Nimbalyst shortcut and choose Quit from its menu or tray icon. Then use this shortcut again.'
    Write-Host 'The local build will use your existing Nimbalyst data.'
    return
}

$localRenderer = Get-CimInstance Win32_Process -Filter "Name = 'electron.exe'" |
    Where-Object { $_.CommandLine -like "*--app-path=*Nimbalyst*packages*electron*" } |
    Select-Object -First 1
if ($localRenderer) {
    Write-Host "Nimbalyst Local is already running (PID $($localRenderer.ParentProcessId))." -ForegroundColor Yellow
    Write-Host 'Use its existing window or tray icon. Quit it before using this shortcut to rebuild.'
    return
}

Set-Location -LiteralPath $electronDir

& npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'The local Nimbalyst build failed.' }

& npm.cmd run build:extensions
if ($LASTEXITCODE -ne 0) { throw 'The Nimbalyst extension build failed.' }

# electron-vite preview runs the built checkout with Electron as a development
# app. It does not start the packaged app's automatic updater.
& npm.cmd run start -- --skipBuild
if ($LASTEXITCODE -ne 0) { throw 'The local Nimbalyst app exited with an error.' }
