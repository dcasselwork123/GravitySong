<#
.SYNOPSIS
  Downloads and converts the sampled Keys family into public\samples\lib\keys.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\instruments\fetch-keys.ps1 [-Force] [-KeepCache] [-RepoRoot <path>]
#>
[CmdletBinding()]
param(
  [string]$RepoRoot,
  [string[]]$Bank,
  [switch]$Force,
  [switch]$KeepCache,
  [int]$Jobs = 6
)
$ErrorActionPreference = 'Stop'
if (-not $RepoRoot) { $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path }
$OutDir = Join-Path $RepoRoot 'public\samples\lib\keys'
$Cache = Join-Path $RepoRoot 'tools\instruments\.cache\keys\raw'
New-Item -ItemType Directory -Force $OutDir, $Cache | Out-Null
foreach ($exe in 'ffmpeg', 'curl.exe') {
  if (-not (Get-Command $exe -ErrorAction SilentlyContinue)) { throw "$exe is required on PATH" }
}

$Inv = [Globalization.CultureInfo]::InvariantCulture
$Gh = 'https://raw.githubusercontent.com'
$Sal = "$Gh/sfzinstruments/SalamanderGrandPiano/3382bf9496bba2486f5ab0de55a264d1dfc38404/Samples"
$Rho = "$Gh/sfzinstruments/jlearman.jRhodes3d/4508215a0ec6613a2af19d6f4dc7b329e0e7bba0"
$Eps = "$Gh/sfzinstruments/GregSullivan.E-Pianos/8c3e581acda3594b553948ff0222d4f84a698376"
$Kw = "$Gh/freepats/upright-piano-KW/570f6c60ed2eff67accad3b85d5b452e57a3ad28/samples"
$Vcsl = "$Gh/sgossner/VCSL/7f9e4b50cf48d03092cbcb8091c77bc67cd81409"
$Gm = 'https://gleitz.github.io/midi-js-soundfonts'
$CelestaSf2 = 'https://gitlab.com/echoparallax/a-sampled-celesta/-/raw/934c7fd6ab414668dcb7acf391745337bc6c426a/Samples/Celesta%20Tuned%20Denoised%20Mix.sf2'

$Libraries = @(
  @{ name = 'Salamander Grand Piano V3 (Alexander Holm, Yamaha C5)'; license = 'CC-BY-3.0'; sourceUrl = 'https://github.com/sfzinstruments/SalamanderGrandPiano'; instruments = @('grand_piano', 'grand_piano_soft', 'grand_piano_hard') }
  @{ name = 'VCSL - Versilian Community Sample Library (Knight upright, harpsichords, pipe organs)'; license = 'CC0-1.0'; sourceUrl = 'https://github.com/sgossner/VCSL'; instruments = @('upright_piano', 'harpsichord', 'harpsichord_lute', 'pipe_organ', 'pipe_organ_quiet', 'pipe_organ_pedal', 'chamber_organ') }
  @{ name = 'FreePats Upright Piano KW (Kawai upright, soft layer)'; license = 'CC0-1.0'; sourceUrl = 'https://github.com/freepats/upright-piano-KW'; instruments = @('felt_piano') }
  @{ name = 'jRhodes3d (Jeff Learman, 1977 Rhodes Mark I Stage 73)'; license = 'CC-BY-4.0'; sourceUrl = 'https://github.com/sfzinstruments/jlearman.jRhodes3d'; instruments = @('rhodes', 'rhodes_soft', 'rhodes_hard', 'rhodes_tremolo') }
  @{ name = 'Greg Sullivan E-Pianos (Wurlitzer EP200, Hohner Pianet T, Yamaha CP80)'; license = 'CC-BY-3.0'; sourceUrl = 'https://github.com/sfzinstruments/GregSullivan.E-Pianos'; instruments = @('wurlitzer', 'wurlitzer_soft', 'wurlitzer_hard', 'pianet', 'cp80') }
  @{ name = 'A Sampled Celesta (Neil Bickford)'; license = 'CC0-1.0'; sourceUrl = 'https://gitlab.com/echoparallax/a-sampled-celesta'; instruments = @('celesta') }
  @{ name = 'Musyng Kite soundfont via midi-js-soundfonts'; license = 'CC-BY-SA-3.0'; sourceUrl = 'https://github.com/gleitz/midi-js-soundfonts/tree/gh-pages/MusyngKite'; instruments = @('hammond_organ', 'hammond_percussive', 'clavinet', 'music_box') }
  @{ name = 'FatBoy soundfont via midi-js-soundfonts'; license = 'CC-BY-SA-3.0'; sourceUrl = 'https://github.com/gleitz/midi-js-soundfonts/tree/gh-pages/FatBoy'; instruments = @('hammond_full') }
)

# Constant gain per bank (dB), so the recorded balance between notes is preserved.
$BankGain = @{
  grand_piano = 5.5; grand_piano_soft = 6.0; grand_piano_hard = -0.5; upright_piano = 4.0; felt_piano = -5.0
  rhodes = -3.3; rhodes_soft = -6.5; rhodes_hard = 1.0; rhodes_tremolo = -4.7
  wurlitzer = -3.7; wurlitzer_soft = -8.0; wurlitzer_hard = -2.7; pianet = -3.2; cp80 = -3.3
  hammond_organ = 13.3; hammond_percussive = 19.4; hammond_full = 12.2
  pipe_organ = 14.0; pipe_organ_quiet = 13.0; pipe_organ_pedal = 2.5; chamber_organ = 8.5
  clavinet = 18.8; harpsichord = 10.5; harpsichord_lute = 8.0; celesta = -2.6; music_box = 17.5
}

# Per-note trims (dB) that even out room resonances in the single-stop organ recordings.
$NoteGain = @{
  pipe_organ_quiet = @{ 39 = 8; 42 = 14; 45 = -4; 48 = -4; 51 = 3; 54 = -10; 57 = 7; 60 = 5; 63 = -3; 66 = -4; 69 = 5; 72 = 4; 75 = -2; 78 = 2; 81 = 1; 84 = -2; 87 = 4; 90 = 1; 93 = 2; 96 = 9 }
  chamber_organ = @{ 36 = 4; 38 = -7; 40 = -5; 42 = 0; 44 = -7; 46 = -14; 48 = -4; 50 = -6; 52 = -7; 54 = -5; 56 = -3; 58 = 4; 60 = -10; 62 = 0; 64 = 3; 66 = -4; 68 = 6; 70 = 3; 72 = -5; 74 = -10; 76 = -7; 78 = -1; 80 = 4; 82 = 3; 84 = 14 }
}

# Start-trim threshold (dB); organs need more than the default because the blower and room are audible before the pipe speaks.
$TrimThreshold = @{ pipe_organ = -38; pipe_organ_quiet = -36; pipe_organ_pedal = -32; chamber_organ = -36 }

# The soundfont organ renders last ~3 s; "loopStart,loopEnd" (s) are correlation-matched points used to extend them.
$OrganLoops = @{
  hammond_organ = @{ 36 = '1.09889,2.59998'; 39 = '0.76644,2.29998'; 42 = '0.52807,2.44998'; 45 = '0.69776,2.29998'; 48 = '0.74433,2.29998'; 51 = '0.34265,2.29998'; 54 = '0.76794,2.74998'; 57 = '0.68029,2.44998'; 60 = '0.26780,2.29998'; 63 = '1.13660,2.74998'; 66 = '0.58556,2.29998'; 69 = '0.65390,2.29998'; 72 = '0.66222,2.29998'; 75 = '1.19533,2.74998'; 78 = '0.61719,2.29998'; 81 = '0.84474,2.59998'; 84 = '0.99415,2.74998'; 87 = '1.06696,2.74998'; 90 = '0.29351,2.29998'; 93 = '0.87297,2.59998'; 96 = '0.69073,2.44998' }
  hammond_full = @{ 36 = '1.03007,2.74998'; 39 = '0.96395,2.44998'; 42 = '0.68111,2.74998'; 45 = '1.03891,2.59998'; 48 = '1.27508,2.74998'; 51 = '0.99240,2.74998'; 54 = '0.65971,2.59998'; 57 = '0.67379,2.29998'; 60 = '1.18946,2.74998'; 63 = '0.83211,2.74998'; 66 = '0.36048,2.29998'; 69 = '0.62388,2.59998'; 72 = '0.89467,2.59998'; 75 = '0.56397,2.29998'; 78 = '1.25580,2.74998'; 81 = '0.81317,2.44998'; 84 = '0.74660,2.44998'; 87 = '0.29025,2.29998'; 90 = '0.42546,2.29998'; 93 = '1.13050,2.74998'; 96 = '0.58948,2.44998' }
  hammond_percussive = @{ 36 = '0.63327,2.74998'; 39 = '0.78027,2.59998'; 42 = '0.89084,2.44998'; 45 = '0.84909,2.29998'; 48 = '1.13780,2.74998'; 51 = '1.29227,2.74998'; 54 = '0.56950,2.29998'; 57 = '0.95503,2.44998'; 60 = '0.92567,2.74998'; 63 = '1.03256,2.59998'; 66 = '0.80163,2.29998'; 69 = '0.94501,2.59998'; 72 = '0.84943,2.29998'; 75 = '0.97472,2.59998'; 78 = '0.76390,2.29998'; 81 = '0.48930,2.29998'; 84 = '1.18952,2.74998'; 87 = '0.84839,2.29998'; 90 = '0.72458,2.29998'; 93 = '1.14912,2.59998'; 96 = '0.64390,2.29998' }
}

$SharpNames = 'c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'
$FlatNames = 'C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'
function Get-NoteName([int]$Midi) { $SharpNames[$Midi % 12] + ([math]::Floor($Midi / 12) - 1) }
function Get-FlatName([int]$Midi) { $FlatNames[$Midi % 12] + ([math]::Floor($Midi / 12) - 1) }
function ConvertTo-Midi([string]$Name) {
  if ($Name -notmatch '^([A-Ga-g]#?)(-?\d+)$') { throw "Bad note $Name" }
  [array]::IndexOf($SharpNames, $Matches[1].ToLower()) + 12 * ([int]$Matches[2] + 1)
}

$Samples = New-Object System.Collections.Generic.List[object]
function Add-Sample([string]$BankId, [int]$Midi, [string]$Url, [double]$Tune = 0, [double]$MaxSeconds = 14) {
  $note = Get-NoteName $Midi
  $Samples.Add([pscustomobject]@{
      Bank = $BankId; Midi = $Midi; Note = $note; Url = $Url.Replace('#', '%23').Replace(' ', '%20')
      Tune = $Tune; Max = $MaxSeconds
      Rel = "$BankId/$($note.Replace('#', 's')).ogg"
    })
}

# Cents; the Kawai's bass strings were recorded noticeably flat.
$FeltTune = @{ 21 = 16; 24 = 13; 27 = 30; 30 = 34; 33 = 15; 36 = 22 }
for ($m = 21; $m -le 108; $m += 3) {
  $n = (Get-NoteName $m).ToUpper()
  Add-Sample 'grand_piano' $m "$Sal/${n}v9.flac"
  Add-Sample 'grand_piano_soft' $m "$Sal/${n}v4.flac"
  Add-Sample 'grand_piano_hard' $m "$Sal/${n}v14.flac"
  Add-Sample 'felt_piano' $m "$Kw/${n}vL.flac" -Tune ([double]$FeltTune[$m])
}

# VCSL labels octaves one lower than scientific pitch (its C4 is MIDI 72).
foreach ($m in @(for ($k = 21; $k -le 107; $k += 2) { $k }) + 108) {
  $n = (Get-NoteName ($m - 12)).ToUpper()
  Add-Sample 'upright_piano' $m "$Vcsl/Chordophones/Zithers/Upright Piano, Knight/Sustains/Player_vl2_rr1_$n.wav"
}
foreach ($n in 'D0 G#0 A#0 C1 D1 E1 F#1 G#1 A#1 C2 D2 E2 F#2 G#2 A#2 C3 D3 E3 F#3 G#3 A#3 C4 D4 E4 F#4 G#4 A#4 C5'.Split(' ')) {
  Add-Sample 'harpsichord' ((ConvertTo-Midi $n) + 12) "$Vcsl/Chordophones/Zithers/Harpsichord, French/Sustains/Harpsi2_Normal_${n}_rr1_Main.wav"
}
foreach ($n in 'A#0 C1 D1 E1 F#1 G#1 A#1 D2 E2 F#2 G#2 A#2 C3 D3 E3 F#3 G#3 A#3 C4 D4 E4 F#4 G#4 A#4 C5 D5 E5'.Split(' ')) {
  Add-Sample 'harpsichord_lute' ((ConvertTo-Midi $n) + 12) "$Vcsl/Chordophones/Zithers/Harpsichord, English/Sustains/Lute/ZuckermannKitHarpsi_Lute_Sus_${n}_rr1.wav"
}
$Organs = "$Vcsl/Aerophones/Edge-blown Aerophones"
foreach ($n in 'C1 D#1 F#1 A1 C2 D#2 F#2 A2 C3 D#3 F#3 A3 C4 D#4 F#4 A4 C5 D#5 F#5 A5 C6'.Split(' ')) {
  $m = (ConvertTo-Midi $n) + 12
  Add-Sample 'pipe_organ' $m "$Organs/Pipe Organ/Loud/Rode_Man3Open_$n.wav"
  if ($n -ne 'C1') { Add-Sample 'pipe_organ_quiet' $m "$Organs/Pipe Organ/Quiet/NT5_Man3Quiet_${n}_rr1.wav" }
}
foreach ($n in 'C1 D#1 F#1 A1 C2 D#2 F#2 A2 C3 D#3 F#3'.Split(' ')) {
  Add-Sample 'pipe_organ_pedal' ((ConvertTo-Midi $n) + 12) "$Organs/Pipe Organ/Loud Pedal/Rode_Pedal_$n.wav"
}
for ($m = 36; $m -le 84; $m += 2) {
  $n = (Get-NoteName ($m - 12)).ToUpper()
  Add-Sample 'chamber_organ' $m "$Organs/Renaissance Organ/8'/RenOrgan_8foot_Room_${n}_rr1.wav"
}

# jRhodes3d velocity layers run from 1 (hardest) to 5 (softest).
foreach ($m in 29, 35, 40, 45, 50, 55, 59, 62, 65, 71, 76, 81, 86, 91, 96) {
  $stem = 'A_{0:d3}__{1}' -f $m, (Get-NoteName $m).ToUpper()
  Add-Sample 'rhodes' $m "$Rho/jRhodes3d-st/${stem}_4-ST.flac"
  Add-Sample 'rhodes_soft' $m "$Rho/jRhodes3d-st/${stem}_5-ST.flac"
  Add-Sample 'rhodes_hard' $m "$Rho/jRhodes3d-st/${stem}_2-ST.flac"
  Add-Sample 'rhodes_tremolo' $m "$Rho/jRhodes3d-sv/${stem}_4-SV.flac"
}

# "file:midi:cents" - tuning offsets come from the library's own SFZ mappings.
$Wurli = [ordered]@{
  wurlitzer      = 'a1f:33:-5 c2f:36:-7 f2f:41:-6 b2f:47:-8 e3f:52:-4 ab3f:56:-11 db4f:61:-2 ab4f:68:0 db5f:73:3 g5f:79:-7 db6f:85:0 ab6f:92:0'
  wurlitzer_soft = 'a1mp:33:-5 e2mp:40:-4 a2mp:45:-2 eb3mp:51:-9 ab3mp:56:-8 db4mp:61:4 gb4mp:66:7 b4mp:71:-5 db5mp:73:3 g5mp:79:-8 db6mp:85:6 ab6mp:92:2'
  wurlitzer_hard = 'a1ff:33:-5 c2ff:36:-7 f2ff:41:-6 b2ff:47:-8 e3ff:52:-2 ab3ff:56:-8 db4ff:61:2 e4ff:64:-3 g4ff:67:3 db5ff:73:-1 g5ff:79:-7 db6f:85:0 ab6f:92:0'
}
foreach ($b in $Wurli.Keys) {
  foreach ($e in $Wurli[$b].Split(' ')) {
    $f, $m, $c = $e.Split(':')
    Add-Sample $b ([int]$m) "$Eps/Wurlitzer EP200/Samples/$f.flac" -Tune ([double]$c)
  }
}
foreach ($e in '29:0 33:-5 37:0 41:-1 45:0 49:0 53:-3 57:0 61:0 65:-3 69:-1 73:0 77:0 81:-2 85:-4 88:0'.Split(' ')) {
  $m, $c = $e.Split(':')
  Add-Sample 'pianet' ([int]$m) "$Eps/Pianet T/Samples/${m}_$((Get-NoteName $m).ToUpper())_FF.flac" -Tune ([double]$c)
}
foreach ($m in 27, 35, 42, 46, 50, 53, 57, 60, 63, 65, 68, 72, 76, 80, 82, 85, 88, 91, 95, 97, 102, 107) {
  Add-Sample 'cp80' $m ("$Eps/CP80/Samples/{0:d3}-{1}-F.flac" -f $m, (Get-NoteName $m).ToUpper())
}

# The source has no F5 (77) and is tuned to roughly A=442.
foreach ($m in 60..108 | Where-Object { $_ -ne 77 }) { Add-Sample 'celesta' $m "sf2:$((Get-NoteName $m).ToUpper())" -Tune -9 -MaxSeconds 10 }

for ($m = 36; $m -le 96; $m += 3) {
  $n = Get-FlatName $m
  Add-Sample 'hammond_organ' $m "$Gm/MusyngKite/rock_organ-mp3/$n.mp3"
  Add-Sample 'hammond_percussive' $m "$Gm/MusyngKite/percussive_organ-mp3/$n.mp3"
  Add-Sample 'hammond_full' $m "$Gm/FatBoy/rock_organ-mp3/$n.mp3" -Tune $(if ($m -ge 84) { -20 } else { 0 })
}
for ($m = 29; $m -le 89; $m += 2) { Add-Sample 'clavinet' $m "$Gm/MusyngKite/clavinet-mp3/$(Get-FlatName $m).mp3" }
for ($m = 60; $m -le 96; $m += 2) { Add-Sample 'music_box' $m "$Gm/MusyngKite/music_box-mp3/$(Get-FlatName $m).mp3" }

foreach ($s in $Samples) {
  $s | Add-Member Out (Join-Path $OutDir $s.Rel.Replace('/', '\'))
  if ($s.Url.StartsWith('sf2:')) { $s | Add-Member Raw (Join-Path $Cache "celesta_$($s.Midi).wav") }
  else {
    $leaf = [uri]::UnescapeDataString(($s.Url -split '/')[-1]) -replace '[^\w.-]', '_'
    $s | Add-Member Raw (Join-Path $Cache "$($s.Bank)_$leaf")
  }
}
$Todo = @($Samples | Where-Object {
    (-not $Bank -or $Bank -contains $_.Bank) -and ($Force -or -not (Test-Path $_.Out) -or (Get-Item $_.Out).Length -le 1024)
  })
Write-Host "$($Samples.Count) samples defined, $($Todo.Count) to build"

function Invoke-Download($Pairs) {
  if (-not $Pairs) { return }
  $cfg = Join-Path $Cache 'curl.cfg'
  $lines = foreach ($p in $Pairs) { "url = `"$($p.Url)`""; "output = `"$($p.Raw.Replace('\', '/')).part`"" }
  [IO.File]::WriteAllLines($cfg, [string[]]$lines)
  & curl.exe --silent --show-error --fail --location --parallel --parallel-max 8 --retry 4 --config $cfg
  if ($LASTEXITCODE -ne 0) { throw "Download failed (curl exit $LASTEXITCODE); re-run to retry." }
  foreach ($p in $Pairs) { Move-Item -LiteralPath "$($p.Raw).part" $p.Raw -Force }
}

function Expand-Celesta([string]$Sf2, $Wanted) {
  $bytes = [IO.File]::ReadAllBytes($Sf2)
  $ascii = [Text.Encoding]::GetEncoding(28591)
  $pos = 12; $smpl = 0; $shdr = 0; $shdrLen = 0
  while ($pos -lt $bytes.Length - 8) {
    $id = $ascii.GetString($bytes, $pos, 4); $len = [BitConverter]::ToUInt32($bytes, $pos + 4)
    if ($id -eq 'LIST') { $pos += 12; continue }
    if ($id -eq 'smpl') { $smpl = $pos + 8 }
    if ($id -eq 'shdr') { $shdr = $pos + 8; $shdrLen = $len }
    $pos += 8 + $len + ($len % 2)
  }
  $regions = @{}
  for ($p = $shdr; $p -lt $shdr + $shdrLen; $p += 46) {
    $name = $ascii.GetString($bytes, $p, 20).Split([char]0)[0]
    $regions[$name] = [BitConverter]::ToUInt32($bytes, $p + 20), [BitConverter]::ToUInt32($bytes, $p + 24), [BitConverter]::ToUInt32($bytes, $p + 36)
  }
  foreach ($s in $Wanted) {
    $note = [uri]::UnescapeDataString($s.Url.Substring(4)); $tmp = @()
    foreach ($side in 'L', 'R') {
      $start, $end, $rate = $regions["$note rr1$side"]
      $file = Join-Path $Cache "celesta_$side.pcm"; $tmp += $file
      $fs = [IO.File]::Create($file)
      $fs.Write($bytes, $smpl + 2 * $start, 2 * ($end - $start)); $fs.Close()
    }
    & ffmpeg -v error -y -f s16le -ar $rate -ac 1 -i $tmp[0] -f s16le -ar $rate -ac 1 -i $tmp[1] -filter_complex 'join=inputs=2:channel_layout=stereo' $s.Raw
    if ($LASTEXITCODE -ne 0) { throw "SF2 extraction failed for $note" }
    Remove-Item $tmp
  }
}

$web = @($Todo | Where-Object { -not $_.Url.StartsWith('sf2:') -and -not (Test-Path -LiteralPath $_.Raw) })
Write-Host "Downloading $($web.Count) source files"
Invoke-Download $web
$cel = @($Todo | Where-Object { $_.Url.StartsWith('sf2:') -and -not (Test-Path -LiteralPath $_.Raw) })
if ($cel) {
  $sf2 = Join-Path $Cache 'celesta.sf2'
  if (-not (Test-Path $sf2)) { Invoke-Download @([pscustomobject]@{ Url = $CelestaSf2; Raw = $sf2 }) }
  Expand-Celesta $sf2 $cel
}

function Get-Filter($s) {
  $gain = $BankGain[$s.Bank]
  if ($NoteGain.ContainsKey($s.Bank)) { $gain += $NoteGain[$s.Bank][$s.Midi] }
  $threshold = -55
  if ($TrimThreshold.ContainsKey($s.Bank)) { $threshold = $TrimThreshold[$s.Bank] }
  $f = "volume=$($gain.ToString($Inv))dB,silenceremove=start_periods=1:start_silence=0.005:start_threshold=${threshold}dB,aresample=44100"
  if ($s.Tune) { $f += ',asetrate={0},aresample=44100' -f [math]::Round(44100 * [math]::Pow(2, $s.Tune / 1200)) }
  if ($OrganLoops.ContainsKey($s.Bank)) {
    $ls, $le = $OrganLoops[$s.Bank][$s.Midi].Split(',')
    $f += ",asplit=4[a][b][c][d];[a]atrim=0:$le[a0];"
    foreach ($x in 'b', 'c', 'd') { $f += "[$x]atrim=${ls}:$le,asetpts=PTS-STARTPTS[${x}0];" }
    $f += '[a0][b0]acrossfade=d=0.25:c1=tri:c2=tri[ab];[ab][c0]acrossfade=d=0.25:c1=tri:c2=tri[abc];[abc][d0]acrossfade=d=0.25:c1=tri:c2=tri'
  }
  "$f,afade=t=out:st=$(($s.Max - 2).ToString($Inv)):d=2"
}

$running = New-Object System.Collections.ArrayList
function Wait-Conversion([int]$Limit) {
  while ($running.Count -gt $Limit) {
    foreach ($r in @($running)) {
      if (-not $r.Proc.HasExited) { continue }
      $running.Remove($r)
      if ($r.Proc.ExitCode -ne 0) { throw "ffmpeg failed for $($r.Sample.Rel)" }
      Move-Item -LiteralPath $r.Tmp $r.Sample.Out -Force
    }
    Start-Sleep -Milliseconds 20
  }
}
foreach ($s in $Todo) {
  New-Item -ItemType Directory -Force (Split-Path $s.Out) | Out-Null
  $tmp = $s.Out -replace '\.ogg$', '.tmp.ogg'
  $psi = New-Object Diagnostics.ProcessStartInfo 'ffmpeg'
  $psi.Arguments = "-v error -nostdin -y -i `"$($s.Raw)`" -map_metadata -1 -vn -filter_complex `"$(Get-Filter $s)`" -t $($s.Max) -ac 2 -ar 44100 -c:a libvorbis -q:a 5 `"$tmp`""
  $psi.UseShellExecute = $false
  $proc = [Diagnostics.Process]::Start($psi)
  [void]$proc.Handle
  [void]$running.Add([pscustomobject]@{ Proc = $proc; Sample = $s; Tmp = $tmp })
  Wait-Conversion ($Jobs - 1)
}
Wait-Conversion 0

$missing = @($Samples | Where-Object { -not (Test-Path $_.Out) })
if ($missing) { Write-Warning "$($missing.Count) samples not built yet; maps not written. Re-run without -Bank."; return }

$map = [ordered]@{ _base = '/samples/lib/keys/' }
foreach ($g in $Samples | Group-Object Bank) {
  $notes = [ordered]@{}
  foreach ($s in $g.Group | Sort-Object Midi) { $notes[$s.Note] = $s.Rel }
  $map[$g.Name] = $notes
}
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $OutDir 'strudel.json'), ($map | ConvertTo-Json -Depth 5), $utf8)

$size = @{}
foreach ($s in $Samples) { $size[$s.Bank] += (Get-Item $s.Out).Length }
$manifest = [ordered]@{
  family = 'keys'
  libraries = @($Libraries | ForEach-Object {
      $lib = $_
      [ordered]@{
        name = $lib.name; license = $lib.license; sourceUrl = $lib.sourceUrl
        sizeBytes = [long]($lib.instruments | ForEach-Object { $size[$_] } | Measure-Object -Sum).Sum
        instruments = $lib.instruments
      }
    })
  totalSizeBytes = [long]($size.Values | Measure-Object -Sum).Sum
  sampleCount = $Samples.Count
  bankCount = $size.Count
}
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'manifest-keys.json'), ($manifest | ConvertTo-Json -Depth 5), $utf8)
if (-not $KeepCache) { Remove-Item -Recurse -Force $Cache }
Write-Host ("Done: {0} banks, {1} samples, {2:n1} MB" -f $size.Count, $Samples.Count, ($manifest.totalSizeBytes / 1MB))
