<#
.SYNOPSIS
  Downloads and converts the "brass" sampled-instrument family.
.EXAMPLE
  ./tools/instruments/fetch-brass.ps1
  ./tools/instruments/fetch-brass.ps1 -Force -RepoRoot "D:\other\checkout"
#>
param(
  [switch]$Force,
  [switch]$KeepCache,
  [string]$RepoRoot
)

$ErrorActionPreference = "Stop"
# Windows PowerShell 5.1 leaves $PSScriptRoot empty in param defaults with -File.
if (-not $RepoRoot) { $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path }
$Inv = [Globalization.CultureInfo]::InvariantCulture
$OutDir = Join-Path $RepoRoot "public\samples\lib\brass"
$Cache = Join-Path $RepoRoot "tools\instruments\.cache\brass"
$VscoDir = Join-Path $Cache "vsco"
$TmpDir = Join-Path $Cache "tmp"
New-Item -ItemType Directory -Force $OutDir, $VscoDir, $TmpDir | Out-Null

$VscoUrl = "https://raw.githubusercontent.com/sgossner/VSCO-2-CE/master/Brass"
$FluidUrl = "https://gleitz.github.io/midi-js-soundfonts/FluidR3_GM/brass_section-ogg.js"
$SynthUrl = "https://raw.githubusercontent.com/freepats/synth-brass-1/HEAD/samples"

# Notes are "<label>:<layer>[:<cents correction>]". VSCO labels use C3 = MIDI 60,
# one octave below the scientific names Strudel uses; corrections are for takes measured 10+ cents off.
$VscoBanks = [ordered]@{
  trumpet              = @{ File = "Trumpet/sus/Sum_SHTrumpet_sus_{0}_{1}_rr1.wav"
    Notes = "F2:v3 A2:v3 C3:v3 D#3:v3 G3:v3 A#3:v3 D4:v3 F4:v3 A4:v3 C5:v3" }
  trumpet_vibrato      = @{ File = "Trumpet/susvib/Sum_SHTrumpet_susvib_{0}_{1}_rr1.wav"
    Notes = "F2:v2 A2:v2 C3:v2 D#3:v2 F3:v2 G3:v2 A#3:v2 D4:v2 F4:v2 A4:v2 C5:v2" }
  trumpet_staccato     = @{ File = "Trumpet/stac/Sum_SHTrumpet_stac_{0}_{1}_rr1.wav"
    Notes = "F2:v3 A2:v3:-10 C3:v3 D#3:v3 F3:v3 G3:v3:-12 A#3:v3 D4:v3 F4:v3 A4:v3 C5:v3" }
  trumpet_soft         = @{ File = "Trumpet/sus/Sum_SHTrumpet_sus_{0}_{1}_rr1.wav"
    Notes = "F2:v1 A2:v1 C3:v1 D#3:v1 G3:v1 A#3:v1 D4:v1 F4:v1 A4:v1 C5:v1" }
  muted_trumpet        = @{ File = "Trumpet/harmonM-sus/Sum_SHTrumpet_harmonM-sus_{0}_{1}_rr1.wav"
    Notes = "A#2:v3 C3:v3 D#3:v3 G#3:v3 A#3:v3 D4:v3 F4:v3 A4:v3" }
  straight_mute_trumpet = @{ File = "Trumpet/straightM-sus/Sum_SHTrumpet_straightM-sus_{0}_{1}_rr1.wav"
    Notes = "A#2:v3 C3:v3 D3:v3 G3:v3 A#3:v3 D4:v3 F4:v3 A4:v3" }
  trombone             = @{ File = "Tenor Trombone/sus/tenortbn_sus_{0}_{1}_1.wav"
    Notes = "A#0:v2 C#1:v2 D#1:v3 F1:v3 A#1:v3 D2:v3 F2:v3 C3:v3 C#3:v3 D#3:v3 F3:v3" }
  trombone_vibrato     = @{ File = "Tenor Trombone/vib/tenortbn_vib_{0}_{1}_1.wav"
    Notes = "F1:v1 G#1:v1 A#1:v1 C2:v1 D#2:v1 F2:v1 G#2:v1 A#2:v1 C3:v1 D3:v1 D#3:v1" }
  trombone_staccato    = @{ File = "Tenor Trombone/stac/tenortbn_stac_{0}_{1}_rr1.wav"
    Notes = "A#0:v4 F1:v4 A#1:v4 F2:v4 A#2:v4 D3:v4 F3:v4" }
  french_horn          = @{ File = "F Horn/sus/MOHorn_sus_{0}_{1}_1.wav"
    Notes = "A0:v1 C1:v3 D#1:v3 G1:v2 A#1:v3 D2:v4 F2:v3 A2:v3 C3:v4 D4:v1 F4:v1" }
  french_horn_muted    = @{ File = "F Horn/mute/MOHorn_mute_{0}_{1}_1.wav"
    Notes = "A#1:v2 D#2:v2 F2:v2 G#3:v2 C3:v2 D#3:v2 A#3:v2 D4:v1 F4:v1" }
  french_horn_staccato = @{ File = "F Horn/stac/MOHorn_stac_{0}_{1}_rr1.wav"
    Notes = "A0:v1 C1:v2:24 D#1:v2 G1:v2:-13 A#1:v3 D2:v3 F2:v3 A2:v3 C3:v3 D4:v2 F4:v2" }
  tuba                 = @{ File = "Tuba/sus/Tuba3_sus_{0}_{1}_rr1_Mid.wav"
    Notes = "F0:v1 A#0:v3 D#1:v3 F1:v3 A#1:v3 D2:v3 F2:v3 A#2:v3 D3:v1" }
  tuba_staccato        = @{ File = "Tuba/stac/Tuba3_stac_{0}_{1}_rr1_Sum.wav"
    Notes = "A#0:v2:11 D#1:v2 F1:v2 A#1:v2:17 D2:v2 F2:v2 A#2:v2:11 D3:v2" }
}

# Ensemble banks stack the solo recordings above in unison, panned across the stage.
$EnsembleBanks = [ordered]@{
  brass_ensemble = @(
    @{ Bank = "tuba"; Lo = 24; Hi = 47; L = 0.55; R = 0.75 }
    @{ Bank = "trombone"; Lo = 32; Hi = 67; L = 0.5; R = 0.9 }
    @{ Bank = "french_horn"; Lo = 32; Hi = 79; L = 0.9; R = 0.5 }
    @{ Bank = "trumpet"; Lo = 52; Hi = 86; L = 0.6; R = 0.8 }
    @{ Bank = "trumpet_vibrato"; Lo = 52; Hi = 86; L = 0.65; R = 0.35 }
  )
  brass_stabs    = @(
    @{ Bank = "tuba_staccato"; Lo = 32; Hi = 47; L = 0.55; R = 0.75 }
    @{ Bank = "trombone_staccato"; Lo = 32; Hi = 67; L = 0.5; R = 0.9 }
    @{ Bank = "french_horn_staccato"; Lo = 32; Hi = 79; L = 0.8; R = 0.4 }
    @{ Bank = "trumpet_staccato"; Lo = 52; Hi = 86; L = 0.9; R = 0.8 }
  )
}

$NoteNames = @("c", "c#", "d", "d#", "e", "f", "f#", "g", "g#", "a", "a#", "b")
function Get-Midi([string]$Label, [int]$OctaveShift = 0) {
  if ($Label -notmatch '^([A-Ga-g])([#b]?)(\d)$') { throw "Bad note label: $Label" }
  $semi = [Array]::IndexOf($NoteNames, $Matches[1].ToLower())
  if ($Matches[2] -eq "#") { $semi++ } elseif ($Matches[2] -eq "b") { $semi-- }
  return $semi + 12 * ([int]$Matches[3] + 1 + $OctaveShift)
}
function Get-NoteName([int]$Midi) { "$($NoteNames[$Midi % 12])$([int][Math]::Floor($Midi / 12) - 1)" }
# '#' starts a URL fragment, so files are named as3.ogg for the note a#3.
function Get-FileStem([int]$Midi) { (Get-NoteName $Midi).Replace("#", "s") }
function Num([double]$Value) { $Value.ToString("0.######", $Inv) }

function Save-Url([string]$Url, [string]$Path) {
  if ((Test-Path $Path) -and (Get-Item $Path).Length -gt 1024) { return }
  & curl.exe -sSL --fail --retry 3 -o $Path $Url
  if ($LASTEXITCODE -ne 0) { throw "Download failed: $Url" }
}
function Invoke-Ffmpeg([string[]]$Arguments) {
  & ffmpeg -nostdin -y -v error @Arguments
  if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed: $($Arguments -join ' ')" }
}
function Get-PeakDb([string]$Path) {
  $lines = & ffmpeg -nostdin -v error -i $Path -af "astats=metadata=1:measure_perchannel=none,ametadata=print:key=lavfi.astats.Overall.Peak_level:file=-" -f null -
  $last = $lines | Where-Object { $_ -like "*Peak_level=*" } | Select-Object -Last 1
  if (-not $last) { throw "Could not measure peak: $Path" }
  return [double]::Parse($last.Split("=")[1], $Inv)
}
function Get-CleanFilter([string]$Path, [double]$Cents, [double]$MaxSeconds) {
  $gain = Num (-3 - (Get-PeakDb $Path))
  $rate = [int][Math]::Round(44100 * [Math]::Pow(2, $Cents / 1200))
  $fade = Num ($MaxSeconds - 0.5)
  "aresample=44100,volume=${gain}dB,asetrate=$rate,aresample=44100," +
  "silenceremove=start_periods=1:start_silence=0.005:start_threshold=-50dB,asetpts=N/SR/TB," +
  "atrim=end=$(Num $MaxSeconds),afade=t=out:st=${fade}:d=0.5"
}
function Test-Needed([string]$Path) { $Force -or -not (Test-Path $Path) -or (Get-Item $Path).Length -le 1024 }
function Convert-Sample([string]$Source, [string]$Target, [double]$Cents = 0, [double]$MaxSeconds = 8) {
  Invoke-Ffmpeg @("-i", $Source, "-af", (Get-CleanFilter $Source $Cents $MaxSeconds), "-ac", "2", "-ar", "44100", "-c:a", "libvorbis", "-q:a", "6", $Target)
}

$Map = [ordered]@{ _base = "/samples/lib/brass/" }
function Add-Note([string]$Bank, [int]$Midi) { $Map[$Bank][(Get-NoteName $Midi)] = "$Bank/$(Get-FileStem $Midi).ogg" }
function New-Bank([string]$Bank) {
  New-Item -ItemType Directory -Force (Join-Path $OutDir $Bank) | Out-Null
  $Map[$Bank] = [ordered]@{}
}
function Get-Target([string]$Bank, [int]$Midi) { Join-Path $OutDir "$Bank\$(Get-FileStem $Midi).ogg" }

$Sources = @{}
foreach ($bank in $VscoBanks.Keys) {
  $spec = $VscoBanks[$bank]
  $Sources[$bank] = @($spec.Notes.Split(" ") | ForEach-Object {
      $label, $layer, $cents = $_.Split(":")
      $rel = $spec.File -f $label, $layer
      [pscustomobject]@{
        Midi  = Get-Midi $label 1
        Cents = if ($cents) { [double]::Parse($cents, $Inv) } else { 0 }
        Url   = "$VscoUrl/" + $rel.Replace(" ", "%20").Replace("#", "%23")
        Path  = Join-Path $VscoDir (Split-Path $rel -Leaf)
      }
    } | Sort-Object Midi)
}

foreach ($bank in $VscoBanks.Keys) {
  Write-Host "[brass] $bank"
  New-Bank $bank
  foreach ($s in $Sources[$bank]) {
    $target = Get-Target $bank $s.Midi
    if (Test-Needed $target) {
      Save-Url $s.Url $s.Path
      Convert-Sample $s.Path $target $s.Cents
    }
    Add-Note $bank $s.Midi
  }
}

foreach ($bank in $EnsembleBanks.Keys) {
  Write-Host "[brass] $bank"
  New-Bank $bank
  for ($midi = 36; $midi -le 84; $midi += 3) {
    $target = Get-Target $bank $midi
    if (Test-Needed $target) {
      $inputs = @(); $chains = @(); $labels = ""; $i = 0
      foreach ($voice in $EnsembleBanks[$bank]) {
        if ($midi -lt $voice.Lo -or $midi -gt $voice.Hi) { continue }
        $s = $Sources[$voice.Bank] | Sort-Object { [Math]::Abs($_.Midi - $midi) } | Select-Object -First 1
        if ([Math]::Abs($s.Midi - $midi) -gt 4) { continue }
        Save-Url $s.Url $s.Path
        $clean = Get-CleanFilter $s.Path ($s.Cents + 100 * ($midi - $s.Midi)) 6
        $inputs += @("-i", $s.Path)
        $chains += "[${i}:a]$clean,aformat=channel_layouts=stereo,pan=stereo|c0=$(Num $voice.L)*c0|c1=$(Num $voice.R)*c1[v$i]"
        $labels += "[v$i]"; $i++
      }
      $duration = if ($bank -eq "brass_stabs") { "longest" } else { "shortest" }
      $graph = ($chains -join ";") + ";${labels}amix=inputs=${i}:normalize=0:duration=$duration[out]"
      $mix = Join-Path $TmpDir "$bank-$midi.wav"
      Invoke-Ffmpeg ($inputs + @("-filter_complex", $graph, "-map", "[out]", "-ar", "44100", "-c:a", "pcm_f32le", $mix))
      $seconds = [double]::Parse((& ffprobe -v error -show_entries format=duration -of csv=p=0 $mix), $Inv)
      Convert-Sample $mix $target 0 $seconds
      Remove-Item $mix -Force
    }
    Add-Note $bank $midi
  }
}

Write-Host "[brass] brass_section"
New-Bank "brass_section"
$fluid = $null
for ($midi = 36; $midi -le 84; $midi += 2) {
  $target = Get-Target "brass_section" $midi
  if (Test-Needed $target) {
    if ($null -eq $fluid) {
      $js = Join-Path $Cache "fluid-brass_section.js"
      Save-Url $FluidUrl $js
      $fluid = @{}
      foreach ($m in [regex]::Matches([IO.File]::ReadAllText($js), '"([A-G]b?\d)": "data:audio/ogg;base64,([^"]+)"')) {
        $fluid[(Get-Midi $m.Groups[1].Value)] = $m.Groups[2].Value
      }
    }
    $raw = Join-Path $TmpDir "fluid-$midi.ogg"
    [IO.File]::WriteAllBytes($raw, [Convert]::FromBase64String($fluid[$midi]))
    Convert-Sample $raw $target 0 3.1
    Remove-Item $raw -Force
  }
  Add-Note "brass_section" $midi
}

Write-Host "[brass] synth_brass"
New-Bank "synth_brass"
foreach ($label in "F#1 C2 F#2 C3 F#3 C4 F#4 C5 F#5 C6 F#6".Split(" ")) {
  $midi = Get-Midi $label
  $target = Get-Target "synth_brass" $midi
  if (Test-Needed $target) {
    $raw = Join-Path $TmpDir "synth-$midi.flac"
    Save-Url "$SynthUrl/$($label.Replace('#', '%23')).flac" $raw
    Convert-Sample $raw $target
  }
  Add-Note "synth_brass" $midi
}

$Utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $OutDir "strudel.json"), ($Map | ConvertTo-Json -Depth 5), $Utf8)

function Get-BankStats([string[]]$Banks) {
  $files = $Banks | ForEach-Object { Get-ChildItem (Join-Path $OutDir $_) -Filter *.ogg }
  [pscustomobject]@{ Bytes = ($files | Measure-Object Length -Sum).Sum; Count = @($files).Count }
}
$vscoNames = @($VscoBanks.Keys) + @($EnsembleBanks.Keys)
$allNames = $vscoNames + @("brass_section", "synth_brass")
$total = Get-BankStats $allNames
$manifest = [ordered]@{
  family         = "brass"
  libraries      = @(
    [ordered]@{
      name = "VS Chamber Orchestra: Community Edition (VSCO 2 CE), Versilian Studios"; license = "CC0-1.0"
      sourceUrl = "https://github.com/sgossner/VSCO-2-CE"; sizeBytes = (Get-BankStats $vscoNames).Bytes; instruments = $vscoNames
      notes = "brass_ensemble and brass_stabs are unison mixes of these solo recordings, pitch-shifted by up to 4 semitones."
    }
    [ordered]@{
      name = "FluidR3_GM brass_section (pre-rendered by gleitz/midi-js-soundfonts)"; license = "CC-BY-3.0"
      sourceUrl = $FluidUrl; sizeBytes = (Get-BankStats "brass_section").Bytes; instruments = @("brass_section")
      notes = "Attribution required: Fluid R3 GM SoundFont by Frank Wen. License as stated by the midi-js-soundfonts README."
    }
    [ordered]@{
      name = "FreePats Synth Brass 1"; license = "CC0-1.0"
      sourceUrl = "https://github.com/freepats/synth-brass-1"; sizeBytes = (Get-BankStats "synth_brass").Bytes; instruments = @("synth_brass")
      notes = "Recorded from the ZynAddSubFX / Yoshimi software synthesizers; not an acoustic instrument."
    }
  )
  totalSizeBytes = $total.Bytes
  sampleCount    = $total.Count
  bankCount      = $allNames.Count
}
[IO.File]::WriteAllText((Join-Path $PSScriptRoot "manifest-brass.json"), ($manifest | ConvertTo-Json -Depth 5) + "`n", $Utf8)

if (-not $KeepCache) { Remove-Item $Cache -Recurse -Force -Confirm:$false }
Write-Host ("[brass] {0} banks, {1} samples, {2:N1} MB" -f $allNames.Count, $total.Count, ($total.Bytes / 1MB))
