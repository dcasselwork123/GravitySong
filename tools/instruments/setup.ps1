#Requires -Version 5.1
<#
.SYNOPSIS
  Master setup script for Disco Live Coder's Real Sampled Instruments library.
.DESCRIPTION
  Discovers and runs all tools/instruments/fetch-*.ps1 scripts in order,
  reports total disk usage under public/samples/lib/, and validates every
  public/samples/lib/<family>/strudel.json sample map on disk.
#>
[CmdletBinding()]
param(
  [switch]$ValidateOnly
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Resolve-Path (Join-Path $scriptDir "..\..")
$libRoot = Join-Path $repoRoot "public\samples\lib"

Write-Host "=== Disco Live Coder: Real Sampled Instruments Setup ===" -ForegroundColor Cyan
Write-Host "Repo root : $repoRoot"
Write-Host "Sample lib: $libRoot"
Write-Host ""

$failedScripts = @()

if (-not $ValidateOnly) {
  $fetchScripts = Get-ChildItem -Path $scriptDir -Filter "fetch-*.ps1" -File | Sort-Object Name
  if ($fetchScripts.Count -eq 0) {
    Write-Warning "No fetch-*.ps1 scripts found in $scriptDir."
  } else {
    Write-Host "Found $($fetchScripts.Count) family fetch script(s):" -ForegroundColor Yellow
    foreach ($script in $fetchScripts) {
      Write-Host ""
      Write-Host ">>> Running $($script.Name) ..." -ForegroundColor Cyan
      try {
        & $script.FullName
        if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
          Write-Warning "$($script.Name) exited with code $LASTEXITCODE"
          $failedScripts += $script.Name
        } else {
          Write-Host "<<< Completed $($script.Name)" -ForegroundColor Green
        }
      } catch {
        Write-Warning "$($script.Name) threw an error: $_"
        $failedScripts += $script.Name
      }
    }
  }
}

Write-Host ""
Write-Host "=== Disk Usage & strudel.json Validation ===" -ForegroundColor Cyan

if (-not (Test-Path $libRoot)) {
  Write-Warning "Sample library directory does not exist yet: $libRoot"
  if ($failedScripts.Count -gt 0) { exit 1 }
  exit 0
}

$allAudioFiles = Get-ChildItem -Path $libRoot -Recurse -File -Include *.ogg,*.wav,*.mp3,*.flac
$totalBytes = ($allAudioFiles | Measure-Object -Property Length -Sum).Sum
if (-not $totalBytes) { $totalBytes = 0 }
$totalMb = [Math]::Round($totalBytes / 1MB, 2)
Write-Host "Total audio files : $($allAudioFiles.Count)"
Write-Host "Total disk usage  : $totalMb MB"

$manifests = Get-ChildItem -Path $libRoot -Recurse -Filter "strudel.json" -File | Sort-Object FullName
if ($manifests.Count -eq 0) {
  Write-Warning "No strudel.json manifests found under $libRoot"
  exit 1
}

$totalBanks = 0
$totalEntries = 0
$missingFiles = @()
$smallFiles = @()

function Collect-SamplePaths {
  param($Value)
  $paths = @()
  if ($null -eq $Value) { return $paths }
  if ($Value -is [string]) {
    $paths += $Value
  } elseif ($Value -is [System.Collections.IEnumerable] -and -not ($Value -is [string])) {
    foreach ($item in $Value) {
      $paths += Collect-SamplePaths $item
    }
  } elseif ($Value -is [PSCustomObject]) {
    foreach ($prop in $Value.PSObject.Properties) {
      $paths += Collect-SamplePaths $prop.Value
    }
  }
  return $paths
}

foreach ($manifestFile in $manifests) {
  $familyName = Split-Path -Leaf $manifestFile.DirectoryName
  $json = Get-Content -Path $manifestFile.FullName -Raw | ConvertFrom-Json
  $baseUrl = $json._base
  $baseDir = $manifestFile.DirectoryName
  if ($baseUrl -and $baseUrl.StartsWith("/")) {
    $relBase = $baseUrl.TrimStart("/").Replace("/", "\")
    $candidate = Join-Path (Join-Path $repoRoot "public") $relBase
    if (Test-Path $candidate) { $baseDir = $candidate }
  }

  $familyBanks = 0
  $familyFiles = 0
  foreach ($prop in $json.PSObject.Properties) {
    if ($prop.Name -eq "_base") { continue }
    $familyBanks++
    $totalBanks++
    $relPaths = Collect-SamplePaths $prop.Value
    foreach ($rel in $relPaths) {
      $familyFiles++
      $totalEntries++
      $fullPath = Join-Path $baseDir ($rel.Replace("/", "\"))
      if (-not (Test-Path $fullPath)) {
        $missingFiles += "$familyName/$($prop.Name): $rel"
      } else {
        $len = (Get-Item $fullPath).Length
        if ($len -le 1024) {
          $smallFiles += "$familyName/$($prop.Name): $rel ($len bytes)"
        }
      }
    }
  }
  Write-Host ("  [{0}] {1} banks, {2} mapped files" -f $familyName, $familyBanks, $familyFiles)
}

Write-Host ""
Write-Host "Validated $($manifests.Count) family manifest(s), $totalBanks banks, $totalEntries mapped files." -ForegroundColor Green

if ($missingFiles.Count -gt 0) {
  Write-Host "ERROR: $($missingFiles.Count) missing audio file(s):" -ForegroundColor Red
  $missingFiles | Select-Object -First 20 | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
}
if ($smallFiles.Count -gt 0) {
  Write-Host "ERROR: $($smallFiles.Count) audio file(s) <= 1024 bytes:" -ForegroundColor Red
  $smallFiles | Select-Object -First 20 | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
}
if ($failedScripts.Count -gt 0) {
  Write-Host "ERROR: Failed fetch scripts: $($failedScripts -join ', ')" -ForegroundColor Red
}

if ($missingFiles.Count -gt 0 -or $smallFiles.Count -gt 0 -or $failedScripts.Count -gt 0) {
  exit 1
}

Write-Host "All sampled instrument checks passed!" -ForegroundColor Green
exit 0
