# Configure the current Windows user. Existing unrelated settings are preserved.
$ErrorActionPreference = 'Stop'
$dir = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $HOME '.cargo' }
$legacy = Join-Path $dir 'config'
$path = if (Test-Path -LiteralPath $legacy) { $legacy } else { Join-Path $dir 'config.toml' }
$current = if (Test-Path -LiteralPath $path) { [IO.File]::ReadAllText($path) } else { '' }
$desired = @'
[source.crates-io]
replace-with = "rsproxy-sparse"

[source.rsproxy-sparse]
registry = "sparse+https://rsproxy.cn/index/"
'@
if (-not $current.Contains($desired)) {
    if ($current -match '(?m)^\s*\[source\.(crates-io|rsproxy-sparse)\]') {
        throw "Existing Cargo source found in $path. No changes made."
    }
    [void][IO.Directory]::CreateDirectory($dir)
    if (Test-Path -LiteralPath $path) { Copy-Item -LiteralPath $path -Destination ($path + '.backup-' + (Get-Date -Format 'yyyyMMddHHmmss')) }
    [IO.File]::WriteAllLines($path, [string[]]@($current.TrimEnd(),$desired),[Text.UTF8Encoding]::new($false))
}
[Environment]::SetEnvironmentVariable('RUSTUP_DIST_SERVER','https://rsproxy.cn','User')
[Environment]::SetEnvironmentVariable('RUSTUP_UPDATE_ROOT','https://rsproxy.cn/rustup','User')
npm config set registry https://registry.npmmirror.com --location=user
if ($LASTEXITCODE -ne 0) { throw 'npm user configuration failed' }
Write-Output "Cargo settings updated in $path. Restart the terminal to pick up Rustup settings."
