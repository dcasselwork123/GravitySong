<#
.SYNOPSIS
  Downloads, tunes, levels and converts the real sampled woodwinds into public/samples/lib/woodwinds.
.EXAMPLE
  ./fetch-woodwinds.ps1 [-Force] [-KeepCache] [-OutDir <dir>] [-CacheDir <dir>]
#>
[CmdletBinding()]
param(
  [string]$OutDir,
  [string]$CacheDir,
  [string]$ManifestPath,
  [switch]$Force,
  [switch]$KeepCache
)

$ErrorActionPreference = 'Stop'
$inv = [Globalization.CultureInfo]::InvariantCulture
# PowerShell 5.1 leaves $PSScriptRoot empty inside param() defaults under -File.
if (-not $OutDir) { $OutDir = Join-Path $PSScriptRoot '..\..\public\samples\lib\woodwinds' }
if (-not $CacheDir) { $CacheDir = Join-Path $PSScriptRoot '.cache\woodwinds' }
if (-not $ManifestPath) { $ManifestPath = Join-Path $PSScriptRoot 'manifest-woodwinds.json' }
$OutDir = [IO.Path]::GetFullPath($OutDir)
$CacheDir = [IO.Path]::GetFullPath($CacheDir)
$ManifestPath = [IO.Path]::GetFullPath($ManifestPath)
$mapPath = Join-Path $OutDir 'strudel.json'
$noteNames = 'c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'

$libraries = [ordered]@{
  mtg = @{
    name = 'MTG Solo Saxophones (recordings: Music Technology Group, UPF; SFZ edit: kinwie)'
    license = 'CC-BY-4.0'; url = 'https://github.com/sfzinstruments/MTG.SoloSax'; dir = 'MTG.SoloSax'
    sparse = @('*.txt', 'MTG Solo Saxophones/Samples/*_f_*.flac', 'MTG Solo Saxophones/Samples/*_p_*.flac')
  }
  vsco = @{
    name = 'VSCO 2 Community Edition (Versilian Studios)'
    license = 'CC0-1.0'; url = 'https://github.com/sgossner/VSCO-2-CE'; dir = 'VSCO-2-CE'
    sparse = @('Woodwinds/**')
  }
  vcsl = @{
    name = 'Versilian Community Sample Library (VCSL)'
    license = 'CC0-1.0'; url = 'https://github.com/sgossner/VCSL'; dir = 'VCSL'
    sparse = @('Aerophones/Edge-blown Aerophones/Baroque*Recorder/**', 'Aerophones/Reed Aerophones/Tenor Saxophone/**')
  }
  musyng = @{
    name = 'MusyngKite SoundFont via midi-js-soundfonts'
    license = 'CC-BY-SA-3.0'; url = 'https://github.com/gleitz/midi-js-soundfonts'; dir = 'musyng'
    file = 'https://raw.githubusercontent.com/gleitz/midi-js-soundfonts/gh-pages/MusyngKite/pan_flute-mp3.js'
  }
}

$rec = 'Aerophones/Edge-blown Aerophones'
$ten = 'Aerophones/Reed Aerophones/Tenor Saxophone'
$banks = @(
  @{ id = 'tenor_sax'; lib = 'mtg'; data = 'ten_f' }
  @{ id = 'tenor_sax_soft'; lib = 'mtg'; data = 'ten_p' }
  @{ id = 'tenor_sax_vibrato'; lib = 'vcsl'; src = "$ten/Vibrato"; match = '^BrettTenor_Vib_Main_([A-G]#?)(\d)_' }
  @{ id = 'tenor_sax_staccato'; lib = 'vcsl'; src = "$ten/Staccato"; match = '^BrettTenor_Staccato_Main_([A-G]#?)(\d)_vl2_' }
  @{ id = 'alto_sax'; lib = 'mtg'; data = 'alt_f' }
  @{ id = 'alto_sax_soft'; lib = 'mtg'; data = 'alt_p' }
  @{ id = 'baritone_sax'; lib = 'mtg'; data = 'bar_f' }
  @{ id = 'baritone_sax_soft'; lib = 'mtg'; data = 'bar_p' }
  @{ id = 'soprano_sax'; lib = 'mtg'; data = 'sop_f' }
  @{ id = 'soprano_sax_soft'; lib = 'mtg'; data = 'sop_p' }
  @{ id = 'flute'; lib = 'vsco'; src = 'Woodwinds/Flute/susvib'; match = '^LDFlute_susvib_([A-G]#?)(\d)_v1_1\.' }
  @{ id = 'flute_expressive'; lib = 'vsco'; src = 'Woodwinds/Flute/expvib'; match = '^LDFlute_expvib_([A-G]#?)(\d)_v1_1\.' }
  @{ id = 'flute_staccato'; lib = 'vsco'; src = 'Woodwinds/Flute/stac'; match = '^LDFlute_stac_([A-G]#?)(\d)_(?:v3|(?<=C6_)v2)_rr1\.' }
  @{ id = 'clarinet'; lib = 'vsco'; src = 'Woodwinds/Clarinet/susLong'; match = '^DCClar_susLong_([A-G]#?)(\d)_v3_' }
  @{ id = 'clarinet_staccato'; lib = 'vsco'; src = 'Woodwinds/Clarinet/stac'; match = '^DCClar_stac_([A-G]#?)(\d)_v3_rr1_' }
  @{ id = 'oboe'; lib = 'vsco'; src = 'Woodwinds/Oboe/Vib'; match = '^Oboe_Vib_([A-G]#?)(\d)_v3_' }
  @{ id = 'oboe_straight'; lib = 'vsco'; src = 'Woodwinds/Oboe/Sus'; match = '^Oboe_Sus_([A-G]#?)(\d)_v3_' }
  @{ id = 'oboe_staccato'; lib = 'vsco'; src = 'Woodwinds/Oboe/Stacc'; match = '^Oboe_Stacc_([A-G]#?)(\d)_v3_rr1_' }
  @{ id = 'bassoon'; lib = 'vsco'; src = 'Woodwinds/Bassoon/sus'; match = '^PSBassoon_([A-G]#?)(\d)_v2_1\.' }
  @{ id = 'bassoon_vibrato'; lib = 'vsco'; src = 'Woodwinds/Bassoon/vib'; match = '^PSBassoon_([A-G]#?)(\d)_v2_1\.' }
  @{ id = 'bassoon_staccato'; lib = 'vsco'; src = 'Woodwinds/Bassoon/stac'; match = '^PSBassoon_([A-G]#?)(\d)_v2_rr1\.' }
  @{ id = 'piccolo'; lib = 'vsco'; src = 'Woodwinds/Piccolo/Sus'; match = '^piccolo_([A-G]#?)(\d)_' }
  @{ id = 'piccolo_staccato'; lib = 'vsco'; src = 'Woodwinds/Piccolo/Stac'; match = '^piccolo_([A-G]#?)(\d)_' }
  @{ id = 'recorder'; lib = 'vcsl'; src = "$rec/Baroque Alto Recorder/SusVib"; match = '^AltRecorder_SusVib_([A-G]#?)(\d)_' }
  @{ id = 'recorder_staccato'; lib = 'vcsl'; src = "$rec/Baroque Alto Recorder/Staccato"; match = '^AltRecorder_Stac_([A-G]#?)(\d)_' }
  @{ id = 'soprano_recorder'; lib = 'vcsl'; src = "$rec/Baroque Soprano Recorder/Sustain"; match = '^SopRecorder_Sus_([A-G]#?)(\d)_' }
  @{ id = 'tenor_recorder'; lib = 'vcsl'; src = "$rec/Baroque Tenor Recorder/SusVib"; match = '^TenRecorder_SusVib_([A-G]#?)(\d)_' }
  @{ id = 'bass_recorder'; lib = 'vcsl'; src = "$rec/Baroque Bass Recorder/SusVib"; match = '^BassRecorder_SusVib_([A-G]#?)(\d)_' }
  @{ id = 'pan_flute'; lib = 'musyng' }
)

function Get-NoteName([int]$midi) { $noteNames[$midi % 12] + ([math]::Floor($midi / 12) - 1) }

function Invoke-Native([string]$exe, [string[]]$arguments) {
  $ErrorActionPreference = 'Continue'
  $lines = & $exe @arguments 2>&1 | ForEach-Object { "$_" }
  if ($LASTEXITCODE -ne 0) { throw "$exe failed ($LASTEXITCODE): $($lines | Select-Object -Last 5)" }
  $lines
}

function Get-Library($lib) {
  $dir = Join-Path $CacheDir $lib.dir
  if (Test-Path -LiteralPath (Join-Path $dir '.complete')) { return $dir }
  if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force -Confirm:$false }
  Write-Host "Downloading $($lib.name)"
  if ($lib.file) {
    $null = New-Item -ItemType Directory -Force $dir
    $js = Join-Path $dir 'source.js'
    $null = Invoke-Native 'curl.exe' @('-fsSL', '--retry', '3', '-o', $js, $lib.file)
    foreach ($m in [regex]::Matches([IO.File]::ReadAllText($js), '"([A-G]b?\d)":\s*"data:audio/mp3;base64,([^"]+)"')) {
      [IO.File]::WriteAllBytes((Join-Path $dir "$($m.Groups[1].Value).mp3"), [Convert]::FromBase64String($m.Groups[2].Value))
    }
  } else {
    $null = Invoke-Native 'git' @('clone', '-q', '--depth', '1', '--filter=blob:none', '--no-checkout', $lib.url, $dir)
    $null = Invoke-Native 'git' (@('-C', $dir, 'sparse-checkout', 'set', '--no-cone') + $lib.sparse)
    $null = Invoke-Native 'git' @('-C', $dir, 'checkout', '-q')
  }
  $null = New-Item -ItemType File (Join-Path $dir '.complete')
  $dir
}

function Get-BankSources($bank) {
  $dir = Get-Library $libraries[$bank.lib]
  if ($bank.data) {
    $root = Join-Path $dir 'MTG Solo Saxophones'
    foreach ($line in Get-Content -LiteralPath (Join-Path $root "Data/$($bank.data)_rr1.txt")) {
      if ($line -notmatch ' key=(\d+)') { continue }
      $midi = [int]$Matches[1]
      $cents = if ($line -match ' tune=(-?\d+)') { [int]$Matches[1] } else { 0 }
      # Larger offsets are neighbouring notes stretched over a gap, not real recordings of this key.
      if ([math]::Abs($cents) -gt 50 -or $line -notmatch 'sample=(\w+)\.') { continue }
      @{ midi = $midi; cents = $cents; path = Join-Path $root "Samples/$($Matches[1]).flac" }
    }
  } elseif ($bank.src) {
    foreach ($file in Get-ChildItem -LiteralPath (Join-Path $dir $bank.src) -Filter '*.wav' | Sort-Object Name) {
      if ($file.Name -cnotmatch $bank.match) { continue }
      $letter = $Matches[1]; $octave = [int]$Matches[2]
      $pc = [array]::IndexOf(@('C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'), $letter)
      # Versilian filenames use C3 = middle C, one octave below Strudel's C4.
      $midi = $pc + 12 * ($octave + 2)
      # Cracked multiphonic, not a usable B3.
      if ($file.Name -like 'BassRecorder_SusVib_B2_*') { continue }
      # Mislabelled upstream: the recorded pitch is F6.
      if ($file.Name -like 'DCClar_susLong_F#5_*') { $midi = 89 }
      @{ midi = $midi; cents = 0; path = $file.FullName }
    }
  } else {
    for ($midi = 60; $midi -le 96; $midi += 3) {
      $name = Get-NoteName $midi
      @{ midi = $midi; cents = 0; path = Join-Path $dir ($name.Substring(0, 1).ToUpper() + $name.Substring(1) + '.mp3') }
    }
  }
}

function Convert-Sample($source, [string]$target) {
  $info = Invoke-Native 'ffprobe' @('-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate,channels', '-of', 'csv=p=0', $source.path)
  $rate, $channels = "$($info | Select-Object -First 1)".Split(',')[0..1] | ForEach-Object { [int]$_ }
  $raw = (Invoke-Native 'ffmpeg' @('-hide_banner', '-nostats', '-i', $source.path, '-af', 'volumedetect', '-f', 'null', '-')) -join "`n"
  if ($raw -notmatch 'max_volume: (-?[\d.]+) dB') { throw "No level for $($source.path)" }
  # Relative threshold: recordings peak anywhere from -4 to -30 dB, so a fixed one would clip quiet attacks.
  # The 35 ms kept before the note speaks preserves its attack but drops long breath and key noise.
  $threshold = ([double]::Parse($Matches[1], $inv) - 20).ToString('0.0', $inv)
  $newRate = [int][math]::Round($rate * [math]::Pow(2, $source.cents / 1200))
  $trim = "asetrate=$newRate,aresample=44100,silenceremove=start_periods=1:start_silence=0.035:start_threshold=${threshold}dB:detection=peak"
  $level = (Invoke-Native 'ffmpeg' @('-hide_banner', '-nostats', '-i', $source.path, '-af', "$trim,atrim=end=1.5,volumedetect", '-f', 'null', '-')) -join "`n"
  if ($level -notmatch 'mean_volume: (-?[\d.]+) dB') { throw "No level for $($source.path)" }
  $mean = [double]::Parse($Matches[1], $inv)
  $whole = (Invoke-Native 'ffmpeg' @('-hide_banner', '-nostats', '-i', $source.path, '-af', "$trim,volumedetect", '-f', 'null', '-')) -join "`n"
  $null = $whole -match 'max_volume: (-?[\d.]+) dB'
  $peak = [double]::Parse($Matches[1], $inv)
  $gain = [math]::Min(-20 - $mean, -1.5 - $peak).ToString('0.00', $inv)
  $filter = "$trim,volume=${gain}dB,afade=t=in:d=0.003,atrim=end=10,areverse,afade=t=in:d=0.08,areverse"
  $partial = "$target.partial"
  $null = Invoke-Native 'ffmpeg' @('-y', '-v', 'error', '-i', $source.path, '-map', '0:a:0', '-map_metadata', '-1', '-af', $filter, '-ac', "$channels", '-ar', '44100', '-c:a', 'libvorbis', '-q:a', '5', '-f', 'ogg', $partial)
  Move-Item -LiteralPath $partial -Destination $target -Force
}

function Write-Json($value, [string]$path) {
  $null = New-Item -ItemType Directory -Force (Split-Path $path)
  $json = (ConvertTo-Json $value -Depth 6) -replace "`r`n", "`n"
  [IO.File]::WriteAllText($path, $json + "`n", (New-Object Text.UTF8Encoding $false))
}

if (-not $Force -and (Test-Path -LiteralPath $mapPath) -and (Test-Path -LiteralPath $ManifestPath)) {
  $existing = Get-Content -LiteralPath $mapPath -Raw | ConvertFrom-Json
  $missing = foreach ($bank in $banks) {
    if (-not $existing.($bank.id)) { $bank.id; continue }
    foreach ($entry in $existing.($bank.id).PSObject.Properties) {
      if (-not (Test-Path -LiteralPath (Join-Path $OutDir $entry.Value))) { $entry.Value }
    }
  }
  if (-not $missing) { Write-Host 'Woodwinds already installed. Use -Force to rebuild.'; return }
}

$map = [ordered]@{ _base = '/samples/lib/woodwinds/' }
foreach ($bank in $banks) {
  $null = New-Item -ItemType Directory -Force (Join-Path $OutDir $bank.id)
  $notes = [ordered]@{}
  foreach ($source in @(Get-BankSources $bank) | Sort-Object { $_.midi }) {
    $note = Get-NoteName $source.midi
    if ($notes.Contains($note)) { throw "Duplicate note $note in $($bank.id)" }
    $relative = "$($bank.id)/$note.ogg"
    $target = Join-Path $OutDir $relative
    if ($Force -or -not (Test-Path -LiteralPath $target)) { Convert-Sample $source $target }
    $notes[$note] = $relative
  }
  if ($notes.Count -eq 0) { throw "No samples found for $($bank.id)" }
  $map[$bank.id] = $notes
  Write-Host ("{0,-20} {1,3} notes" -f $bank.id, $notes.Count)
}
Write-Json $map $mapPath

$total = 0; $count = 0
$summary = foreach ($key in $libraries.Keys) {
  $ids = @($banks | Where-Object { $_.lib -eq $key } | ForEach-Object { $_.id })
  $size = 0
  foreach ($id in $ids) {
    foreach ($file in $map[$id].Values) { $size += (Get-Item -LiteralPath (Join-Path $OutDir $file)).Length; $count++ }
  }
  $total += $size
  [ordered]@{ name = $libraries[$key].name; license = $libraries[$key].license; sourceUrl = $libraries[$key].url; sizeBytes = $size; instruments = $ids }
}
Write-Json ([ordered]@{ family = 'woodwinds'; libraries = @($summary); totalSizeBytes = $total; sampleCount = $count; bankCount = $banks.Count }) $ManifestPath

if (-not $KeepCache -and (Test-Path -LiteralPath $CacheDir)) { Remove-Item -LiteralPath $CacheDir -Recurse -Force -Confirm:$false }
Write-Host ("Done: {0} banks, {1} samples, {2:N1} MB" -f $banks.Count, $count, ($total / 1MB))
