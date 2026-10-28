$ErrorActionPreference = 'Stop'
$repositoryPath = Split-Path -Parent $PSScriptRoot
$vendorPath = Join-Path $repositoryPath 'vendor'
$archivePath = Join-Path $vendorPath 'clangd-windows-23.1.0.zip'
$expectedHash = '23412a240756a162e7b98a282f36aa2a23a88db5ce16a0cbc4fef7253768c810'
New-Item -ItemType Directory -Path $vendorPath -Force | Out-Null
if (-not (Test-Path -LiteralPath $archivePath)) {
    Invoke-WebRequest -Uri 'https://github.com/clangd/clangd/releases/download/23.1.0/clangd-windows-23.1.0.zip' -OutFile $archivePath
}
if ((Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expectedHash) { throw 'clangd archive SHA-256 mismatch' }
$clangdPath = Join-Path $vendorPath 'clangd_23.1.0'
if (-not (Test-Path -LiteralPath (Join-Path $clangdPath 'bin/clangd.exe'))) { Expand-Archive -LiteralPath $archivePath -DestinationPath $vendorPath -Force }
& (Join-Path $clangdPath 'bin/clangd.exe') --version
