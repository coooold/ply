#Requires -Version 7.0
param([switch]$ProjectsOnly)
# The full workflow calls Codex. Project-only checks use local fixtures without CLI requests.
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'This test requires Windows and WebView2.' }
Set-Location (Split-Path $PSScriptRoot -Parent)
$identifier = 'app.ply2.smoke' + [guid]::NewGuid().ToString('N').Substring(0,12)
$dir = New-Item -ItemType Directory -Path (Join-Path $PWD ".cache/$identifier") -Force
$config = Join-Path $dir.FullName 'tauri.test.json'
$exe = Join-Path $dir.FullName 'isolated.exe'
@{identifier = $identifier} | ConvertTo-Json | Set-Content -LiteralPath $config -Encoding utf8
& node node_modules/@tauri-apps/cli/tauri.js build --config $config
if ($LASTEXITCODE -ne 0) { throw 'Isolated Tauri build failed' }
Copy-Item -LiteralPath src-tauri/target/release/ply2.exe -Destination $exe
& ./tests/windows-real.ps1 -Exe $exe -TestAppId $identifier -ProjectsOnly:$ProjectsOnly
