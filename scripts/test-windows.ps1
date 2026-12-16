#Requires -Version 7.0
param([switch]$ProjectsOnly,[switch]$AutoDelivery,[switch]$MergeBranch)
# The full workflow calls Codex. Project-only checks use local fixtures without CLI requests.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if (!$IsWindows) { throw 'This test requires Windows and WebView2.' }
Set-Location (Split-Path $PSScriptRoot -Parent)
$identifier = 'app.ply.smoke' + [guid]::NewGuid().ToString('N').Substring(0,12)
$relativeDir = ".cache/isolated/$identifier"
$dir = New-Item -ItemType Directory -Path (Join-Path $PWD $relativeDir) -Force
$config = Join-Path $dir.FullName 'tauri.test.json'
$exe = Join-Path $dir.FullName 'isolated.exe'
$build = if ($env:PLY_TAURI_DIST) {
    @{ beforeBuildCommand = $null; frontendDist = $env:PLY_TAURI_DIST }
} else {
    @{ beforeBuildCommand = "npm run build -- --outdir $relativeDir/dist"; frontendDist = "../$relativeDir/dist" }
}
$testConfig = Get-Content src-tauri/tauri.test.json -Raw | ConvertFrom-Json -AsHashtable
$testConfig.identifier = $identifier
$testConfig.build = $build
$testConfig | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $config -Encoding utf8
$previousTarget = $env:CARGO_TARGET_DIR
$previousBuildDir = $env:CARGO_BUILD_BUILD_DIR
$target = if ($env:PLY_SMOKE_TARGET) { $env:PLY_SMOKE_TARGET } else {
    Join-Path $PWD '.cache/isolated/smoke-target'
}
try {
    $env:CARGO_TARGET_DIR = $target
    $env:CARGO_BUILD_BUILD_DIR = $target
    # Serialize build and copy so a concurrent smoke cannot replace the executable between them.
    $buildLock = [IO.File]::Open((Join-Path $PWD '.cache/isolated/smoke-build.lock'), 'OpenOrCreate', 'Write', 'None')
    try {
        if ($env:PLY_SMOKE_TARGET -and (Test-Path -LiteralPath $target)) {
            # Local crate fingerprints can overlap between snapshots sharing this target.
            & cargo clean --locked --manifest-path src-tauri/Cargo.toml -p ply -p ply-store
            if ($LASTEXITCODE -ne 0) { throw 'Isolated Cargo workspace cleanup failed' }
        }
        & node node_modules/@tauri-apps/cli/tauri.js build --config $config
        if ($LASTEXITCODE -ne 0) { throw 'Isolated Tauri build failed' }
        Copy-Item -LiteralPath (Join-Path $target 'release/ply.exe') -Destination $exe
    } finally {
        $buildLock.Dispose()
    }
} finally {
    $env:CARGO_TARGET_DIR = $previousTarget
    $env:CARGO_BUILD_BUILD_DIR = $previousBuildDir
}
& ./tests/windows-real.ps1 -Exe $exe -TestAppId $identifier -ProjectsOnly:$ProjectsOnly -AutoDelivery:$AutoDelivery -MergeBranch:$MergeBranch
