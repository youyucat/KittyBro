param([switch]$DebugBuild)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

if (-not $DebugBuild) {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'frontend build failed' }
    cargo build --release --manifest-path src-tauri/Cargo.toml
    if ($LASTEXITCODE -ne 0) { throw 'release build failed' }
    $source = Join-Path $root 'src-tauri\target\release\kittybro.exe'
    $cliSource = Join-Path $root 'src-tauri\target\release\kittybro-agent.exe'
} else {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'frontend build failed' }
    cargo build --manifest-path src-tauri/Cargo.toml
    if ($LASTEXITCODE -ne 0) { throw 'debug build failed' }
    $source = Join-Path $root 'src-tauri\target\debug\kittybro.exe'
    $cliSource = Join-Path $root 'src-tauri\target\debug\kittybro-agent.exe'
}

$release = Join-Path $root 'release'
New-Item -ItemType Directory -Force -Path $release | Out-Null
$target = Join-Path $release 'KittyBro.exe'
Copy-Item -LiteralPath $source -Destination $target -Force
$cliTarget = Join-Path $release 'kittybro-agent.exe'
Copy-Item -LiteralPath $cliSource -Destination $cliTarget -Force
$embeddedSource = Join-Path $root 'embedded'
$embeddedTarget = Join-Path $release 'embedded'
if (Test-Path -LiteralPath $embeddedTarget) { Remove-Item -LiteralPath $embeddedTarget -Recurse -Force }
Copy-Item -LiteralPath $embeddedSource -Destination $embeddedTarget -Recurse -Force
$info = Get-Item -LiteralPath $target
$hash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
Write-Output "Built: $($info.FullName)"
Write-Output "Size : $($info.Length) bytes"
Write-Output "SHA256: $hash"
Write-Output "Agent CLI: $cliTarget"
