<#
.SYNOPSIS
  Downloads and converts the real drum kits into public\samples\lib\drums\.
.DESCRIPTION
  Every source is pinned to a commit. Banks whose OGG files all exist are skipped unless -Force.
  Files in a bank are ordered main hit first, then round-robins, then softer velocity layers.
#>
param(
  [string]$OutDir,
  [string]$CacheDir,
  [switch]$Force,
  [switch]$KeepCache
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
if (-not $OutDir) { $OutDir = Join-Path $repoRoot "public\samples\lib\drums" }
if (-not $CacheDir) { $CacheDir = Join-Path $repoRoot "tools\instruments\.cache\drums" }
foreach ($tool in "ffmpeg", "curl.exe") {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool was not found on PATH." }
}

$libraries = [ordered]@{
  salamander = @{
    name = "Salamander Drumkit (Alexander Holm)"; license = "CC-BY-SA-3.0"
    repo = "atsushieno/aap-sfz-salamander-drumkit"; sha = "f0982505bbb306490f5f05982c2f7584d2ab1965"
    root = "app/src/main/assets/pack/Samples/"
  }
  clap = @{
    name = "Body Percussion (sfzinstruments)"; license = "CC0-1.0"
    repo = "sfzinstruments/body_percussion"; sha = "4ac9d8966679c648b62fa10a188179e186b97f24"
    root = "Samples/body/"
  }
  fischer = @{
    name = "Roland TR-808 Sample Set 1.0.0 (Michael Fischer, 1994)"; license = "CC0-1.0"
    repo = "tidalcycles/sounds-tr808-fischer"; sha = "85fbecf1bec32553395625ea659e2a56dfd7c0e1"
    root = ""
  }
  tr8 = @{
    name = "MckSamplePacks TR8 (808/909/707/727 voices recorded from a Roland TR-8)"; license = "CC0-1.0"
    repo = "MckAudio/MckSamplePacks"; sha = "5db40e8fe26785c256845a5bb38921b2654a887f"
    root = "TR8/"
  }
  rusty = @{
    name = "Big Rusty Drums (Karoryfer Samples)"; license = "CC0-1.0"
    repo = "sfzinstruments/karoryfer.big-rusty-drums"; sha = "f07ce00df34a46b6b08375be56fe116cf15782bc"
    root = "Samples/"
  }
  virtuosity = @{
    name = "Virtuosity Drums (Versilian Studios & Karoryfer Samples)"; license = "CC0-1.0"
    repo = "sfzinstruments/virtuosity_drums"; sha = "9f04cf9a734527edfbb0a4eee1f674e45bbf71bc"
    root = "Samples/"
  }
}

$banks = New-Object System.Collections.ArrayList

# A "@-12" suffix sets how far below the main hit that layer sits; Salamander files are all peak-normalised.
# {0} in a pattern is replaced by each number; "a|b" patterns are microphone channels mixed together.
function Expand-Names([string]$pattern, [int[]]$numbers) {
  foreach ($n in $numbers) { $pattern -f $n }
}
function Expand-Layers([string]$pattern, [int[]]$velocities, [int[]]$robins) {
  foreach ($v in $velocities) { foreach ($r in $robins) { $pattern -f $v, $r } }
}
function Add-Bank([string]$id, [string]$path, [string]$lib, [string[]]$files, [double[]]$mix = @(1.0), [string]$filter = "", [double]$maxSeconds = 6, [double]$trimDepth = 40) {
  [void]$banks.Add(@{ id = $id; path = $path; lib = $lib; files = $files; mix = $mix; filter = $filter; max = $maxSeconds; trim = $trimDepth })
}

# ---- acoustic ----
Add-Bank "acoustic_bd" "acoustic/bd" salamander ((Expand-Names "kick_OH_FF_{0}.flac" (1..6)) + (Expand-Names "kick_OH_F_{0}.flac@-8" (1..6)) + (Expand-Names "kick_OH_P_{0}.flac@-18" (2..6)))
Add-Bank "acoustic_sd" "acoustic/sd" salamander ((Expand-Names "snare_OH_FF_{0}.flac" (1..6)) + (Expand-Names "snare_OH_F_{0}.flac@-7" (1..6)) + (Expand-Names "snare_OH_MP_{0}.flac@-16" (1..6)) + (Expand-Names "snare_OH_Ghost_{0}.flac@-28" (1..4)))
Add-Bank "acoustic_hh" "acoustic/hh" salamander ((Expand-Names "hihatClosed_OH_F_{0}.flac" (1..10)) + (Expand-Names "hihatClosed_OH_P_{0}.flac@-12" (1..10)))
Add-Bank "acoustic_oh" "acoustic/oh" salamander ((Expand-Names "hihatOpen_OH_FF_{0}.flac" (1..5)) + (Expand-Names "hihatOpen_OH_F_{0}.flac@-6" (1..5)) + (Expand-Names "hihatOpen_OH_P_{0}.flac@-14" (1..5)))
Add-Bank "acoustic_rs" "acoustic/rs" salamander (Expand-Names "snareStick_OH_F_{0}.flac" (1..10))
Add-Bank "acoustic_cr" "acoustic/cr" salamander ((Expand-Names "crash1_OH_FF_{0}.flac" (1..6)) + (Expand-Names "crash2_OH_FF_{0}.flac" (1..4)) + (Expand-Names "crash1_OH_P_{0}.flac@-14" (1..4))) -maxSeconds 9
Add-Bank "acoustic_rd" "acoustic/rd" salamander ((Expand-Names "ride1_OH_MP_{0}.flac" (1..8)) + (Expand-Names "ride1_OH_FF_{0}.flac" (1..4))) -maxSeconds 9
Add-Bank "acoustic_lt" "acoustic/lt" salamander ((Expand-Names "loTom_OH_FF_{0}.flac" (1..6)) + (Expand-Names "loTom_OH_MP_{0}.flac@-10" (1..6)) + (Expand-Names "loTom_OH_PP_{0}.flac@-22" (1..4)))
# Salamander has two toms, so the mid tom is other takes of the 12" rack tom tuned down three semitones.
Add-Bank "acoustic_mt" "acoustic/mt" salamander ((Expand-Names "hiTom_OH_FF_{0}.flac" (7..12)) + (Expand-Names "hiTom_OH_F_{0}.flac@-8" (7..10)) + (Expand-Names "hiTom_OH_P_{0}.flac@-18" (5..8))) -filter "aresample=44100,asetrate=37084,aresample=44100" -trimDepth 26
Add-Bank "acoustic_ht" "acoustic/ht" salamander ((Expand-Names "hiTom_OH_FF_{0}.flac" (1..6)) + (Expand-Names "hiTom_OH_F_{0}.flac@-8" (1..6)) + (Expand-Names "hiTom_OH_P_{0}.flac@-18" (1..4)))
Add-Bank "acoustic_cp" "acoustic/cp" clap ((Expand-Names "handclap_vl2_rr{0}.wav" (1..6)) + (Expand-Names "handclap_vl1_rr{0}.wav" (1..4)))
Add-Bank "acoustic_perc" "acoustic/perc" salamander ((Expand-Names "cowbell_FF_{0}.flac" (1..6)) + (Expand-Names "cowbell_MP_{0}.flac@-10" (1..4)))

# ---- TR-808 (file digits are the front-panel tone/decay/snappy/tuning knob positions) ----
$knobs = "50", "25", "75", "10", "00"
Add-Bank "kit808_bd" "808/bd" fischer $(foreach ($t in "25", "50", "75", "10", "00") { foreach ($d in $knobs) { "bd8/BD$t$d.WAV" } })
Add-Bank "kit808_sd" "808/sd" fischer $(foreach ($t in $knobs) { foreach ($s in $knobs) { "sd8/SD$t$s.WAV" } })
Add-Bank "kit808_hh" "808/hh" fischer @("ch8/CH.WAV", "tr8:HATS/002_808_Closed_HiHat.wav", "tr8:HATS/004_808_Closed_HiHat_Short.wav")
Add-Bank "kit808_oh" "808/oh" fischer $(foreach ($k in $knobs) { "oh8/OH$k.WAV" })
Add-Bank "kit808_cp" "808/cp" fischer @("cp8/CP.WAV", "tr8:PERC/017_808_Hand_Clap.wav", "tr8:PERC/018_808_Hand_Clap_Long.wav")
Add-Bank "kit808_rs" "808/rs" fischer @("rs8/RS.WAV", "tr8:PERC/008_808_Rim_Shot.wav")
Add-Bank "kit808_cr" "808/cr" fischer $(foreach ($t in $knobs) { foreach ($d in $knobs) { "cy8/CY$t$d.WAV" } })
Add-Bank "kit808_lt" "808/lt" fischer $(foreach ($k in $knobs) { "lt8/LT$k.WAV" })
Add-Bank "kit808_mt" "808/mt" fischer $(foreach ($k in $knobs) { "mt8/MT$k.WAV" })
Add-Bank "kit808_ht" "808/ht" fischer $(foreach ($k in $knobs) { "ht8/HT$k.WAV" })
Add-Bank "kit808_perc" "808/perc" fischer @("cb8/CB.WAV", "cl8/CL.WAV", "ma8/MA.WAV", "hc8/HC50.WAV", "mc8/MC50.WAV", "lc8/LC50.WAV")

# ---- TR-909 ----
Add-Bank "kit909_bd" "909/bd" tr8 @("BD/004_909_Bass_Drum_1.wav", "BD/005_909_Bass_Drum_2.wav", "BD/006_909_Bass_Drum_3.wav", "BD/012_909_AttackBD_1.wav", "BD/013_909_AttackBD_2.wav", "BD/014_909_AttackBD_3.wav")
Add-Bank "kit909_sd" "909/sd" tr8 @("SD/005_909_Snare_Drum_1.wav", "SD/006_909_Snare_Drum_2.wav", "SD/007_909_Snare_Drum_3.wav", "SD/011_909_AttackSD_1.wav", "SD/012_909_AttackSD_2.wav")
Add-Bank "kit909_hh" "909/hh" tr8 @("HATS/008_909_Closed_HiHat.wav", "HATS/010_909_Closed_HiHat_Short.wav")
Add-Bank "kit909_oh" "909/oh" tr8 @("HATS/007_909_Open_HiHat.wav", "HATS/009_909_Open_HiHat_Short.wav")
Add-Bank "kit909_cp" "909/cp" tr8 @("PERC/019_909_Hand_Clap.wav", "PERC/020_909_Hand_Clap_Long.wav")
Add-Bank "kit909_rs" "909/rs" tr8 @("PERC/009_909_Rim_Shot.wav")
Add-Bank "kit909_cr" "909/cr" tr8 @("HATS/020_909_Crash_Cymbal.wav", "HATS/021_909_Crash_Cymbal_Short.wav")
Add-Bank "kit909_rd" "909/rd" tr8 @("HATS/026_909_Ride_Cymbal.wav", "HATS/027_909_Ride_Cymbal_Short.wav")
Add-Bank "kit909_lt" "909/lt" tr8 @("TOMS/010_909_Low_Tom.wav", "TOMS/013_909_Low_Tom_Short.wav", "TOMS/016_909_Low_Tom_Long.wav")
Add-Bank "kit909_mt" "909/mt" tr8 @("TOMS/011_909_Mid_Tom.wav", "TOMS/014_909_Mid_Tom_Short.wav", "TOMS/017_909_Mid_Tom_Long.wav")
Add-Bank "kit909_ht" "909/ht" tr8 @("TOMS/012_909_High_Tom.wav", "TOMS/015_909_High_Tom_Short.wav", "TOMS/018_909_High_Tom_Long.wav")
# The 909 has no percussion voices; these are its 707/727 siblings.
Add-Bank "kit909_perc" "909/perc" tr8 @("PERC/036_707_Tambourine.wav", "PERC/028_727_Cabasa.wav", "PERC/014_727_Agogo_Low.wav", "PERC/016_727_Agogo_High.wav")

# ---- jazz brushes ----
$rr4 = 1..4
Add-Bank "jazz_bd" "jazz/bd" rusty (Expand-Layers "kick_24_nodamp/kick/kick/k_nodamp_vl{0}_rr{1}.flac|kick_24_nodamp/kick/oh/k_nodamp_vl{0}_rr{1}.flac" (4, 3, 2) $rr4) @(1.0, 0.5) "lowpass=f=7000"
Add-Bank "jazz_sd" "jazz/sd" rusty (Expand-Layers "snare_14/brush/top/sn_b_vl{0}_rr{1}.flac|snare_14/brush/btm/sn_b_vl{0}_rr{1}.flac|snare_14/brush/oh/sn_b_vl{0}_rr{1}.flac" (6, 4, 2) $rr4) @(1.0, 0.4, 0.8)
Add-Bank "jazz_hh" "jazz/hh" rusty (Expand-Layers "hihat_14/tc_brush/cl/ht_tc_b_vl{0}_rr{1}.flac|hihat_14/tc_brush/oh/ht_tc_b_vl{0}_rr{1}.flac" (4, 3, 2) $rr4) @(1.0, 0.7)
Add-Bank "jazz_oh" "jazz/oh" rusty (Expand-Layers "hihat_14/open_brush/cl/ht_open_b_vl{0}_rr{1}.flac|hihat_14/open_brush/oh/ht_open_b_vl{0}_rr{1}.flac" (3, 2) $rr4) @(1.0, 0.7)
Add-Bank "jazz_rs" "jazz/rs" rusty (Expand-Layers "snare_14/sidestick/top/sn_ss_vl{0}_rr{1}.flac|snare_14/sidestick/oh/sn_ss_vl{0}_rr{1}.flac" (3, 2) $rr4) @(1.0, 0.8)
Add-Bank "jazz_cr" "jazz/cr" rusty (Expand-Layers "crash_17/brush/cl/cr_b_vl{0}_rr{1}.flac|crash_17/brush/oh/cr_b_vl{0}_rr{1}.flac" (4, 2) $rr4) @(0.7, 1.0) -maxSeconds 9
Add-Bank "jazz_rd" "jazz/rd" rusty ((Expand-Layers "ride_22/rd/cl/rd_vl{0}_rr{1}.flac|ride_22/rd/oh/rd_vl{0}_rr{1}.flac" (6, 4) (1..3)) + (Expand-Layers "ride_22/brush/cl/rd_b_vl{0}_rr{1}.flac|ride_22/brush/oh/rd_b_vl{0}_rr{1}.flac" (3) $rr4)) @(0.8, 1.0) -maxSeconds 9
foreach ($tom in @("lt", "18"), @("mt", "15"), @("ht", "14")) {
  $n = $tom[1]
  Add-Bank "jazz_$($tom[0])" "jazz/$($tom[0])" rusty (Expand-Layers "tom_$n/brush/cl/t${n}_b_vl{0}_rr{1}.flac|tom_$n/brush/oh/t${n}_b_vl{0}_rr{1}.flac" (4, 2) $rr4) @(1.0, 0.7)
}
Add-Bank "jazz_perc" "jazz/perc" rusty (Expand-Layers "hihat_14/chik/cl/ht_chik_vl{0}_rr{1}.flac|hihat_14/chik/oh/ht_chik_vl{0}_rr{1}.flac" (4, 2) $rr4) @(1.0, 0.7)
Add-Bank "jazz_swirl" "jazz/swirl" rusty (Expand-Layers "snare_14/bstir/top/sn_stir_dl{0}_rr{1}.wav|snare_14/bstir/oh/sn_stir_dl{0}_rr{1}.wav" (1, 2, 3, 4) (1, 2)) @(1.0, 0.8)

# ---- lo-fi: the library's own lo-fi microphone, then 26 kHz / 12-bit sampler colour ----
$dust = "aresample=26040,aresample=44100,bass=g=2:f=95,acrusher=bits=12:mode=lin:mix=0.6:aa=0.5,lowpass=f=10500"
$snareVels = 34, 32, 30, 28, 24, 22, 20, 18, 12, 10
$tomVels = 15, 14, 13, 12, 9, 7, 5
Add-Bank "lofi_bd" "lofi/bd" virtuosity ((Expand-Layers "kickmic/kick/kickmic_kick_snoff_vl{0}_rr{1}.flac|lofi/kick/lofi_kick_snoff_vl{0}_rr{1}.flac" (4, 3) $rr4) + (Expand-Layers "kickmic/kick/kickmic_kick_snon_vl{0}_rr{1}.flac|lofi/kick/lofi_kick_snon_vl{0}_rr{1}.flac" (4) $rr4)) @(0.6, 2.0) -filter $dust
Add-Bank "lofi_sd" "lofi/sd" virtuosity (Expand-Names "lofi/snare/lofi_snare_center_vl{0}.flac" $snareVels) -filter $dust
Add-Bank "lofi_hh" "lofi/hh" virtuosity (Expand-Layers "lofi/hh/lofi_hh_closed_vl{0}_rr{1}.flac" (4, 3) $rr4) -filter $dust
Add-Bank "lofi_oh" "lofi/oh" virtuosity (Expand-Layers "lofi/hh/lofi_hh_open_vl{0}_rr{1}.flac" (4, 3, 2) (1..3)) -filter $dust
Add-Bank "lofi_cp" "lofi/cp" clap ((Expand-Names "handclap_vl2_rr{0}.wav" (1..6)) + (Expand-Names "fingerclap_vl2_rr{0}.wav" (1..4))) -filter $dust
Add-Bank "lofi_rs" "lofi/rs" virtuosity (Expand-Names "lofi/snare/lofi_snare_crossstick_vl{0}.flac" (15, 14, 13, 12, 9, 7, 5)) -filter $dust
Add-Bank "lofi_cr" "lofi/cr" virtuosity (Expand-Layers "lofi/crash/lofi_crash_crash_vl{0}_rr{1}.flac" (3, 2) $rr4) -filter $dust
Add-Bank "lofi_rd" "lofi/rd" virtuosity (Expand-Layers "lofi/ride/lofi_ride_ride_vl{0}_rr{1}.flac" (3, 2) $rr4) -filter $dust
Add-Bank "lofi_lt" "lofi/lt" virtuosity (Expand-Names "lofi/ltom/lofi_ltom_center_vl{0}.flac" $tomVels) -filter $dust
Add-Bank "lofi_ht" "lofi/ht" virtuosity (Expand-Names "lofi/htom/lofi_htom_center_vl{0}.flac" $tomVels) -filter $dust
Add-Bank "lofi_perc" "lofi/perc" virtuosity ((Expand-Names "perc/mid/shaker/LShaker_Shake1D_rr{0}_Mid.wav" $rr4) + (Expand-Names "perc/mid/tambourine/Tamb1_Shake_rr{0}_Mid.wav" $rr4)) -filter $dust -trimDepth 14

function Get-Sources($bank, [string]$file) {
  $lib = $bank.lib
  $file = $file.Split("@")[0]
  if ($file -match "^(\w+):(.+)$") { $lib = $Matches[1]; $file = $Matches[2] }
  foreach ($part in $file.Split("|")) {
    $info = $libraries[$lib]
    $relative = $info.root + $part
    @{
      lib = $lib
      url = "https://raw.githubusercontent.com/$($info.repo)/$($info.sha)/" + ($relative -replace " ", "%20")
      local = Join-Path $CacheDir (Join-Path "raw\$lib" ($relative -replace "/", "\"))
    }
  }
}
function Get-Peak([string]$file) {
  $lines = & ffmpeg -v error -nostdin -i $file -af "astats=metadata=1,ametadata=print:key=lavfi.astats.Overall.Peak_level:file=-" -f null -
  $last = $lines | Where-Object { $_ -match "Peak_level=" } | Select-Object -Last 1
  if (-not $last) { throw "Could not measure the peak of $file" }
  [double]::Parse($last.Split("=")[1], [Globalization.CultureInfo]::InvariantCulture)
}
function Format-Number([double]$value) { $value.ToString("0.###", [Globalization.CultureInfo]::InvariantCulture) }
function Write-Utf8([string]$path, [string]$text) {
  [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding($false)))
}

New-Item -ItemType Directory -Force $OutDir, $CacheDir | Out-Null

$pending = @($banks | Where-Object {
  $bank = $_
  $missing = @(1..$bank.files.Count | Where-Object { -not (Test-Path (Join-Path $OutDir "$($bank.path)_$_.ogg")) })
  $Force -or $missing.Count -gt 0
})
Write-Host "$($banks.Count) banks defined, $($pending.Count) to build."

$queue = New-Object System.Text.StringBuilder
$seen = @{}
foreach ($bank in $pending) {
  foreach ($file in $bank.files) {
    foreach ($source in Get-Sources $bank $file) {
      if ($seen[$source.local] -or (Test-Path $source.local)) { continue }
      $seen[$source.local] = $true
      [void]$queue.AppendLine("url = `"$($source.url)`"")
      [void]$queue.AppendLine("output = `"$($source.local -replace '\\', '/')`"")
    }
  }
}
if ($seen.Count -gt 0) {
  Write-Host "Downloading $($seen.Count) source files..."
  $config = Join-Path $CacheDir "curl.txt"
  Write-Utf8 $config $queue.ToString()
  & curl.exe --silent --show-error --fail --location --retry 5 --create-dirs --remove-on-error --parallel --parallel-max 12 --config $config
  if ($LASTEXITCODE -ne 0) { throw "Downloads failed; rerun to resume." }
}

$work = Join-Path $CacheDir "work"
New-Item -ItemType Directory -Force $work | Out-Null
foreach ($bank in $pending) {
  New-Item -ItemType Directory -Force (Split-Path (Join-Path $OutDir $bank.path)) | Out-Null
  $peaks = @(); $offsets = @()
  for ($i = 0; $i -lt $bank.files.Count; $i++) {
    $sources = @(Get-Sources $bank $bank.files[$i])
    $inputs = @(); foreach ($source in $sources) { $inputs += "-i"; $inputs += $source.local }
    $post = if ($bank.filter) { "," + $bank.filter } else { "" }
    if ($sources.Count -gt 1) {
      $graph = ""
      for ($m = 0; $m -lt $sources.Count; $m++) { $graph += "[$m`:a]aformat=channel_layouts=stereo,volume=$(Format-Number $bank.mix[$m])[m$m];" }
      for ($m = 0; $m -lt $sources.Count; $m++) { $graph += "[m$m]" }
      $graph += "amix=inputs=$($sources.Count):normalize=0:duration=longest$post[out]"
    } else {
      $graph = "[0:a]anull$post[out]"
    }
    $wav = Join-Path $work "$i.wav"
    & ffmpeg -v error -nostdin -y @inputs -filter_complex $graph -map "[out]" -ar 44100 -c:a pcm_f32le $wav
    if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed on $($bank.id) $($bank.files[$i])" }
    $peaks += Get-Peak $wav
    $offset = if ($bank.files[$i] -match "@(-?\d+)$") { [double]$Matches[1] } else { 0 }
    $offsets += $offset
  }
  # Halving the recorded dB spread keeps soft layers softer yet still audible in a pattern.
  $loudest = ($peaks | Measure-Object -Maximum).Maximum
  for ($i = 0; $i -lt $peaks.Count; $i++) {
    $level = -1 + [Math]::Max(-15, ($peaks[$i] - $loudest + $offsets[$i]) / 2)
    $gain = $level - $peaks[$i]
    $threshold = [Math]::Max(-55, $level - $bank.trim)
    $trim = "silenceremove=start_periods=1:start_silence=0.001:start_threshold=$(Format-Number $threshold)dB:detection=peak:window=0"
    $tail = "areverse,silenceremove=start_periods=1:start_threshold=-72dB:detection=peak:window=0,afade=t=in:d=0.01,areverse"
    $fade = "afade=t=out:st=$(Format-Number ($bank.max - 1)):d=1"
    $chain = "volume=$(Format-Number $gain)dB,$trim,atrim=end=$(Format-Number $bank.max),$fade,$tail"
    $target = Join-Path $OutDir "$($bank.path)_$($i + 1).ogg"
    & ffmpeg -v error -nostdin -y -i (Join-Path $work "$i.wav") -af $chain -map_metadata -1 -c:a libvorbis -q:a 5 $target
    if ($LASTEXITCODE -ne 0) { throw "Encoding failed for $target" }
  }
  Write-Host ("{0,-14} {1,3} samples" -f $bank.id, $peaks.Count)
}

$mapLines = @("  `"_base`": `"/samples/lib/drums/`"")
$stats = [ordered]@{}
foreach ($key in $libraries.Keys) { $stats[$key] = @{ size = 0; banks = @() } }
$total = 0; $count = 0
foreach ($bank in $banks) {
  $entries = @()
  for ($i = 0; $i -lt $bank.files.Count; $i++) {
    $relative = "$($bank.path)_$($i + 1).ogg"
    $size = (Get-Item (Join-Path $OutDir $relative)).Length
    $lib = @(Get-Sources $bank $bank.files[$i])[0].lib
    $stats[$lib].size += $size
    if ($stats[$lib].banks -notcontains $bank.id) { $stats[$lib].banks += $bank.id }
    $total += $size; $count++
    $entries += "`"$relative`""
  }
  $mapLines += "  `"$($bank.id)`": [" + ($entries -join ", ") + "]"
}
Write-Utf8 (Join-Path $OutDir "strudel.json") ("{`n" + ($mapLines -join ",`n") + "`n}`n")

$libraryLines = foreach ($key in $libraries.Keys) {
  $info = $libraries[$key]
  $names = ($stats[$key].banks | ForEach-Object { "`"$_`"" }) -join ", "
  "    {`n      `"name`": `"$($info.name)`",`n      `"license`": `"$($info.license)`",`n      `"sourceUrl`": `"https://github.com/$($info.repo)/tree/$($info.sha)`",`n      `"sizeBytes`": $($stats[$key].size),`n      `"instruments`": [$names]`n    }"
}
$manifest = "{`n  `"family`": `"drums`",`n  `"libraries`": [`n" + ($libraryLines -join ",`n") + "`n  ],`n  `"totalSizeBytes`": $total,`n  `"sampleCount`": $count,`n  `"bankCount`": $($banks.Count)`n}`n"
Write-Utf8 (Join-Path $PSScriptRoot "manifest-drums.json") $manifest

if (-not $KeepCache) {
  foreach ($item in "raw", "work", "curl.txt") {
    $path = Join-Path $CacheDir $item
    if (Test-Path $path) { Remove-Item -Recurse -Force $path }
  }
}
Write-Host ("Done: {0} banks, {1} samples, {2:N1} MB" -f $banks.Count, $count, ($total / 1MB))
