[CmdletBinding()]
param([switch]$BuildOnly)

$ErrorActionPreference = 'Stop'

$electronDir = Join-Path $PSScriptRoot 'packages\electron'
$outDir = Join-Path $electronDir 'out'
$incompleteBuild = Join-Path $outDir '.local-build-incomplete'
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
    Write-Host 'Use its existing window or tray icon. Quit it before rebuilding.'
    return
}

Set-Location -LiteralPath $electronDir

if ($BuildOnly) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
    New-Item -ItemType File -Path $incompleteBuild -Force | Out-Null
    & pnpm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'The local Nimbalyst build failed.' }

    & pnpm.cmd run build:extensions
    if ($LASTEXITCODE -ne 0) { throw 'The Nimbalyst extension build failed.' }

    Remove-Item -LiteralPath $incompleteBuild
    Write-Host 'Build complete. Use the Nimbalyst Local shortcut to open it.'
    return
}

if ((Test-Path -LiteralPath $incompleteBuild) -or
    !(Test-Path -LiteralPath (Join-Path $outDir 'main\index.js') -PathType Leaf) -or
    !(Test-Path -LiteralPath (Join-Path $outDir 'renderer\index.html') -PathType Leaf)) {
    throw 'No complete local build is available. Run the Rebuild Nimbalyst Local shortcut first.'
}

# electron-vite preview runs the built checkout with Electron as a development
# app. It does not start the packaged app's automatic updater.
& pnpm.cmd run start --skipBuild
if ($LASTEXITCODE -ne 0) { throw 'The local Nimbalyst app exited with an error.' }
