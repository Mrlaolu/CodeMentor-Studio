$ErrorActionPreference = 'Stop'
$repositoryPath = Split-Path -Parent $PSScriptRoot
$packageInfo = Get-Content -LiteralPath (Join-Path $repositoryPath 'package.json') -Raw | ConvertFrom-Json
$installerPath = Join-Path (Join-Path $repositoryPath $packageInfo.build.directories.output) ('CodeMentor-Studio-' + $packageInfo.version + '-Setup.exe')
$tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$installRoot = [IO.Path]::GetFullPath((Join-Path $tempBase ('codementor-install-' + [guid]::NewGuid().ToString('N'))))
if (-not $installRoot.StartsWith($tempBase, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe installation test directory' }
$installedExecutable = Join-Path $installRoot 'CodeMentor Studio.exe'
$uninstallerPath = Join-Path $installRoot 'Uninstall CodeMentor Studio.exe'
$installExit = $null
$uninstallExit = $null
try {
    $installation = Start-Process -FilePath $installerPath -ArgumentList @('/S', ('/D=' + $installRoot)) -WindowStyle Hidden -PassThru -Wait
    $installExit = $installation.ExitCode
    if ($installExit -ne 0 -or -not (Test-Path -LiteralPath $installedExecutable)) { throw "Installer failed: $installExit" }
    & node (Join-Path $PSScriptRoot 'smoke-package.mjs') $installedExecutable
    if ($LASTEXITCODE -ne 0) { throw 'Installed application smoke test failed' }
} finally {
    if (Test-Path -LiteralPath $uninstallerPath) {
        $uninstallation = Start-Process -FilePath $uninstallerPath -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
        $uninstallExit = $uninstallation.ExitCode
    }
}
if ($uninstallExit -ne 0 -or (Test-Path -LiteralPath $installedExecutable)) { throw "Uninstall verification failed: $uninstallExit" }
$report = @{ installationExitCode = $installExit; uninstallExitCode = $uninstallExit; installedApplicationPassed = $true; installedExecutableRemoved = $true; testDirectory = $installRoot; installerSha256 = (Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash.ToLowerInvariant(); date = [DateTime]::UtcNow.ToString('o') }
$report | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $repositoryPath 'artifacts/install-smoke.json') -Encoding utf8
if (Test-Path -LiteralPath $installRoot) {
    $cleanupRoot = [IO.Path]::GetFullPath($installRoot)
    if (-not $cleanupRoot.StartsWith($tempBase, [StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $cleanupRoot) -notmatch '^codementor-install-[a-f0-9]{32}$') { throw 'Unsafe cleanup directory' }
    Remove-Item -LiteralPath $cleanupRoot -Recurse -Force
}
$report | ConvertTo-Json
