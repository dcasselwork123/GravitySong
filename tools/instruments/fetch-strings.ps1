<#
Downloads and converts the Strings & Harp sample family to OGG Vorbis and writes strudel.json.
Sources: VSCO 2 Community Edition (CC0) and University of Iowa MIS (free, unrestricted use).
Usage: powershell -ExecutionPolicy Bypass -File tools\instruments\fetch-strings.ps1 [-Force] [-KeepCache]
#>
[CmdletBinding()]
param(
  [string]$OutDir,
  [string]$CacheDir,
  [switch]$Force,
  [switch]$KeepCache
)

$ErrorActionPreference = "Continue"
$repoRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
if (-not $OutDir) { $OutDir = Join-Path $repoRoot "public\samples\lib\strings" }
if (-not $CacheDir) { $CacheDir = Join-Path $repoRoot "tools\instruments\.cache\strings" }

$VscoBase = "https://raw.githubusercontent.com/sgossner/VSCO-2-CE/52ceb8232052f43e60090dbdccc6eff7d0252ac2/Strings/"
$IowaBase = "https://theremin.music.uiowa.edu/sound files/MIS Pitches - 2014/Strings/"

$jobs = New-Object System.Collections.ArrayList

# Offset is the octave shift from the library's file naming to scientific pitch (middle C = c4).
function Add-Notes([string]$Bank, [string]$Kind, [string]$Notes, [int]$Offset, [string[]]$Templates) {
  foreach ($n in $Notes.Split(" ")) {
    if ($n -notmatch '^([A-G][#b]?)(\d)$') { throw "Bad note $n" }
    $key = $Matches[1].ToLower() + ([int]$Matches[2] + $Offset)
    $urls = @($Templates | ForEach-Object { $_.Replace("{n}", $n) })
    [void]$jobs.Add([pscustomobject]@{ Bank = $Bank; Kind = $Kind; Key = $key; Urls = $urls })
  }
}

$violinSolo = $VscoBase + "Solo Violin/Arco Vib/LLVln_ArcoVib_{n}_f.wav"
Add-Notes "violin" "bowed" "G3 A3 C4 E4 G4 A4 C5 E5 G5 A5 C6 E6 G6 A6 C7" 0 $violinSolo

$viola = $IowaBase + "Viola/Viola.arco.ff.sul{s}.{n}.stereo.aif"
Add-Notes "viola" "bowed" "C3 Eb3 Gb3" 0 $viola.Replace("{s}", "C")
Add-Notes "viola" "bowed" "A3 C4" 0 $viola.Replace("{s}", "G")
Add-Notes "viola" "bowed" "Eb4 Gb4" 0 $viola.Replace("{s}", "D")
Add-Notes "viola" "bowed" "A4 C5 Eb5 Gb5 A5 C6 Eb6 Gb6" 0 $viola.Replace("{s}", "A")

$cello = $IowaBase + "Cello/Cello.arco.ff.sul{s}.{n}.stereo.aif"
Add-Notes "cello" "bowed" "C2 Eb2 Gb2" 0 $cello.Replace("{s}", "C")
Add-Notes "cello" "bowed" "A2 C3" 0 $cello.Replace("{s}", "G")
Add-Notes "cello" "bowed" "Eb3 Gb3" 0 $cello.Replace("{s}", "D")
Add-Notes "cello" "bowed" "A3 C4 Eb4 Gb4 A4 C5 Eb5 Gb5 A5" 0 $cello.Replace("{s}", "A")

$bass = $VscoBase + "Solo Contrabass/"
Add-Notes "contrabass" "bowed" "E0" 1 ($bass + "SusNV/BKCtbss_SusNV_{n}_v3_rr1.wav")
Add-Notes "contrabass" "bowed" "F#0 G0 A#0 C1 D1 E1 F#1 G#1 A1 C#2 E2 G#2 B2" 1 ($bass + "SusVib/BKCtbss_SusVib_{n}_v3_rr1.wav")

# Full-orchestra banks: basses, then cellos, then violas and violins layered where both sections recorded the same pitch.
function Add-Orchestra([string]$Bank, [string]$Kind, [string]$BassNotes, [string]$BassT, [string]$CelloNotes, [string]$CelloT, [string]$ViolaT, [string]$ViolinT) {
  Add-Notes $Bank $Kind $BassNotes 1 $BassT
  Add-Notes $Bank $Kind $CelloNotes 1 $CelloT
  Add-Notes $Bank $Kind "D3 F3" 1 $ViolaT
  Add-Notes $Bank $Kind "G2 B2 A3 C4 E4 G4 B4" 1 @($ViolaT, $ViolinT)
  Add-Notes $Bank $Kind "D5" 1 $ViolinT
}

$vc = $VscoBase + "Cello Section/"
$va = $VscoBase + "Viola Section/"
$vn = $VscoBase + "Violin Section/"
Add-Orchestra "strings_ensemble" "bowed" "E0 G0" ($bass + "SusVib/BKCtbss_SusVib_{n}_v3_rr1.wav") `
  "C1 E1 G1 B1 D2 F2 A2" ($vc + "susvib/susvib_{n}_v3_1.wav") ($va + "susvib/ViolaEns_susvib_{n}_v2_1.wav") ($vn + "susVib/VlnEns_susVib_{n}_v2.wav")
Add-Orchestra "strings_tremolo" "bowed" "E0 G0" ($bass + "Trem/BKCtbss_Trem_{n}_v2_rr1.wav") `
  "C1 E1 G1 D2 F2 A2" ($vc + "trem/trem_{n}_v2_1.wav") ($va + "trem/Violas_trem_{n}_v2_rr1.wav") ($vn + "Trem/VlnEns_Trem_{n}_v2.wav")
Add-Orchestra "strings_pizzicato" "plucked" "E0 G0" ($bass + "Pizz/BKCtbss_Pizz_{n}_v3_rr1.wav") `
  "C1 E1 G1 B1 D2 F2 A2" ($vc + "pizzT/pizzT_{n}_v2_RR1.wav") ($va + "pizz/ViolaEns_pizz_{n}_v2_rr1.wav") ($vn + "Pizz/VlnEns_Pizz_{n}_v2_rr1.wav")
Add-Orchestra "strings_spiccato" "plucked" "E0 G0" ($bass + "Spic/BKCtbss_Spic_{n}_v3_rr1.wav") `
  "C1 E1 G1 B1 D2 F2 A2" ($vc + "spic/spic_{n}_v2_RR1.wav") ($va + "spic/Violas_spic_{n}_v2_rr1.wav") ($vn + "Spic/VlnEns_Spic_{n}_v2_rr1.wav")

$harp = $VscoBase + "Harp/KSHarp_{n}_{v}.wav"
Add-Notes "harp" "plucked" "E1" 0 $harp.Replace("{v}", "f")
Add-Notes "harp" "plucked" "G1" 0 $harp.Replace("{v}", "mp")
Add-Notes "harp" "plucked" "B1 D2 F2 A2 C3 E3 G3 B3 D4 F4 A4 C5 E5 G5 B5 D6 F6 A6 B6" 0 $harp.Replace("{v}", "mf")
Add-Notes "harp" "plucked" "D7 F7" 0 $harp.Replace("{v}", "f")

# The contrabass sustain set has no vibrato take of its lowest string.
foreach ($j in $jobs) {
  if ($j.Bank -eq "strings_ensemble" -and $j.Key -eq "e1") { $j.Urls = @($j.Urls | ForEach-Object { $_.Replace("SusVib", "SusNV") }) }
}

# Measured deviation of the original recordings from equal temperament, in cents.
$cents = @{
  cello = @{ "c2" = 22; "eb2" = 19; "gb2" = -18; "a2" = 11; "c3" = 39; "eb3" = 12; "eb4" = -12; "c5" = -18; "gb5" = 93 }
  viola = @{ "eb3" = -13; "gb3" = -12; "eb5" = -23; "gb5" = -18; "a5" = -12; "eb6" = -14; "gb6" = 10 }
  harp  = @{ "e1" = -23; "g1" = -25; "b1" = -16; "b3" = -11; "d4" = -12; "a4" = -13; "c5" = -11; "a6" = -18; "b6" = -10; "f7" = -30 }
}

function Get-CachePath([string]$Url) {
  Join-Path $CacheDir ($Url.Substring($Url.LastIndexOf("/Strings/") + 9) -replace '[/ ]', '_')
}

# '#' would be read as a URL fragment by the browser, so sharps are stored as 's'.
function Get-RelPath($Job) { "$($Job.Bank)/$($Job.Key.Replace('#', 's')).ogg" }

function Get-Volume([string]$File) {
  $text = (& ffmpeg -hide_banner -nostdin -i $File -af volumedetect -f null NUL 2>&1 | ForEach-Object { "$_" }) -join "`n"
  if ($text -notmatch 'mean_volume: (-?[\d.]+) dB') { throw "No volume for $File" }
  $mean = [double]$Matches[1]
  [void]($text -match 'max_volume: (-?[\d.]+) dB')
  [pscustomobject]@{ Mean = $mean; Max = [double]$Matches[1] }
}

function Invoke-Ffmpeg([string[]]$FfArgs) {
  $log = & ffmpeg -y -hide_banner -nostdin -loglevel error @FfArgs 2>&1 | ForEach-Object { "$_" }
  if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed: $($log -join ' ')" }
}

function Format-Db([double]$Value) { $Value.ToString("0.00", [Globalization.CultureInfo]::InvariantCulture) + "dB" }

New-Item -ItemType Directory -Force $OutDir, $CacheDir | Out-Null
$todo = @($jobs | Where-Object { $Force -or -not (Test-Path (Join-Path $OutDir (Get-RelPath $_))) })

$config = New-Object System.Collections.ArrayList
foreach ($url in ($todo | ForEach-Object { $_.Urls } | Sort-Object -Unique)) {
  $path = Get-CachePath $url
  if (-not (Test-Path $path)) {
    [void]$config.Add('url = "' + $url.Replace(" ", "%20").Replace("#", "%23") + '"')
    [void]$config.Add('output = "' + $path.Replace("\", "/") + '"')
  }
}
if ($config.Count) {
  Write-Host "Downloading $($config.Count / 2) source files..."
  $configFile = Join-Path $CacheDir "curl.txt"
  [IO.File]::WriteAllLines($configFile, [string[]]$config)
  & curl.exe --fail --location --silent --show-error --retry 4 --parallel --parallel-max 8 --config $configFile
  if ($LASTEXITCODE -ne 0) { throw "Download failed (curl exit $LASTEXITCODE)" }
}

$temp = Join-Path $CacheDir "tmp"
New-Item -ItemType Directory -Force $temp | Out-Null
foreach ($job in $todo) {
  $target = Join-Path $OutDir (Get-RelPath $job)
  New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
  $threshold = if ($job.Kind -eq "bowed") { "-50dB" } else { "-42dB" }
  $shape = ""
  if ($cents.ContainsKey($job.Bank) -and $cents[$job.Bank].ContainsKey($job.Key)) {
    $rate = [int][Math]::Round(44100 * [Math]::Pow(2, -$cents[$job.Bank][$job.Key] / 1200))
    $shape += ",aresample=44100,asetrate=$rate,aresample=44100"
  }
  # The Iowa takes swell strongly mid-note; levelling keeps repeated and held notes even.
  if ($job.Urls[0].StartsWith($IowaBase)) {
    $threshold = "-32dB"
    $shape += ",acompressor=threshold=-20dB:ratio=6:attack=15:release=250:detection=rms,afade=t=in:d=0.01"
  }

  $parts = @()
  foreach ($url in $job.Urls) {
    $source = Get-CachePath $url
    $part = Join-Path $temp "part$($parts.Count).wav"
    $gain = Format-Db (-1 - (Get-Volume $source).Max)
    $trim = "silenceremove=start_periods=1:start_silence=0.005:start_threshold=$threshold"
    $tail = "areverse,silenceremove=start_periods=1:start_silence=0.05:start_threshold=-60dB,afade=t=in:d=0.05,areverse"
    Invoke-Ffmpeg @("-i", $source, "-ac", "2", "-ar", "44100", "-af", "volume=$gain,$trim$shape,$tail", "-c:a", "pcm_f32le", $part)
    $parts += $part
  }

  $mix = $parts[0]
  if ($parts.Count -gt 1) {
    $mix = Join-Path $temp "mix.wav"
    Invoke-Ffmpeg @("-i", $parts[0], "-i", $parts[1], "-filter_complex", "amix=inputs=2:duration=longest:normalize=0,volume=-7dB", "-c:a", "pcm_f32le", $mix)
  }

  $vol = Get-Volume $mix
  $gainDb = -3 - $vol.Max
  if ($job.Kind -eq "bowed") { $gainDb = [Math]::Min($gainDb, -18 - $vol.Mean) }
  Invoke-Ffmpeg @("-i", $mix, "-map_metadata", "-1", "-af", "volume=$(Format-Db $gainDb)", "-c:a", "libvorbis", "-q:a", "5", $target)
  Write-Host "  $(Get-RelPath $job)"
}

$map = [ordered]@{ "_base" = "/samples/lib/strings/" }
foreach ($job in $jobs) {
  if (-not $map.Contains($job.Bank)) { $map[$job.Bank] = [ordered]@{} }
  $map[$job.Bank][$job.Key] = Get-RelPath $job
}
[IO.File]::WriteAllText((Join-Path $OutDir "strudel.json"), ($map | ConvertTo-Json -Depth 4))

if (-not $KeepCache) { Remove-Item -Recurse -Force $CacheDir }
Write-Host "Done: $($jobs.Count) samples, $($todo.Count) converted."
