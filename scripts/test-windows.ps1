#Requires -Version 7.0
param([switch]$ProjectsOnly,[switch]$AutoDelivery,[switch]$MergeBranch)
# The full workflow calls Codex. Project-only checks use local fixtures without CLI requests.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if (!$IsWindows) { throw 'This test requires Windows and WebView2.' }
Set-Location (Split-Path $PSScriptRoot -Parent)
$identifier = 'app.ply2.smoke' + [guid]::NewGuid().ToString('N').Substring(0,12)
$relativeDir = ".cache/isolated/$identifier"
$dir = New-Item -ItemType Directory -Path (Join-Path $PWD $relativeDir) -Force
$config = Join-Path $dir.FullName 'tauri.test.json'
$exe = Join-Path $dir.FullName 'isolated.exe'
$build = if ($env:PLY2_TAURI_DIST) {
    @{ beforeBuildCommand = $null; frontendDist = $env:PLY2_TAURI_DIST }
} else {
    @{ beforeBuildCommand = "npm run build -- --outdir $relativeDir/dist"; frontendDist = "../$relativeDir/dist" }
}
@{
    identifier = $identifier
    build = $build
} | ConvertTo-Json | Set-Content -LiteralPath $config -Encoding utf8
$previousTarget = $env:CARGO_TARGET_DIR
$target = Join-Path $PWD '.cache/isolated/smoke-target'
try {
    $env:CARGO_TARGET_DIR = $target
    # Serialize build and copy so a concurrent smoke cannot replace the executable between them.
    $buildLock = [IO.File]::Open((Join-Path $PWD '.cache/isolated/smoke-build.lock'), 'OpenOrCreate', 'Write', 'None')
    try {
        & node node_modules/@tauri-apps/cli/tauri.js build --config $config
        if ($LASTEXITCODE -ne 0) { throw 'Isolated Tauri build failed' }
        Copy-Item -LiteralPath (Join-Path $target 'release/ply2.exe') -Destination $exe
    } finally {
        $buildLock.Dispose()
    }
} finally {
    $env:CARGO_TARGET_DIR = $previousTarget
}
& ./tests/windows-real.ps1 -Exe $exe -TestAppId $identifier -ProjectsOnly:$ProjectsOnly -AutoDelivery:$AutoDelivery -MergeBranch:$MergeBranch
