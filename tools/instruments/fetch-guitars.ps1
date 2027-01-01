<#
.SYNOPSIS
  Downloads and converts the "guitars" sampled instrument family to OGG Vorbis.
.DESCRIPTION
  Idempotent: existing .ogg files are kept unless -Force is given.
  Writes strudel.json next to the audio and manifest-guitars.json next to this script.
  Requires ffmpeg, curl.exe and tar on PATH.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\instruments\fetch-guitars.ps1
#>
[CmdletBinding()]
param(
    [string]$OutDir,
    [string]$CacheDir,
    [switch]$Force,
    [switch]$KeepCache
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $OutDir) { $OutDir = Join-Path $repoRoot 'public\samples\lib\guitars' }
if (-not $CacheDir) { $CacheDir = Join-Path $PSScriptRoot '.cache\guitars' }
$workDir = Join-Path $CacheDir 'fetch'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$inv = [System.Globalization.CultureInfo]::InvariantCulture

$noteNames = 'c', 'c#', 'd', 'eb', 'e', 'f', 'f#', 'g', 'ab', 'a', 'bb', 'b'
$semitones = @{ c = 0; d = 2; e = 4; f = 5; g = 7; a = 9; b = 11 }

function ConvertTo-Midi([string]$Note) {
    if ($Note -notmatch '^([A-Ga-g])([#b]?)(\d)$') { throw "Bad note name: $Note" }
    $midi = $semitones[$Matches[1].ToLower()] + 12 * ([int]$Matches[3] + 1)
    if ($Matches[2] -eq '#') { $midi++ } elseif ($Matches[2] -eq 'b') { $midi-- }
    $midi
}

function ConvertTo-NoteName([int]$Midi) {
    '{0}{1}' -f $noteNames[$Midi % 12], ([math]::Floor($Midi / 12) - 1)
}

$raw = 'https://raw.githubusercontent.com'
$nylonBase = "$raw/freepats/spanish-classical-guitar/6f4eb1b092acc88f5448cea1a0001bd07b971af8/samples"
$cleanBase = "$raw/freepats/electric-guitar-FSBS-clean/192cf0d9bf2c4ba6ead8e3524ba3f78818e4fe91/samples/bridge"
$dist1Base = "$raw/freepats/electric-guitar-FSBS-dist1/bbae17f0ad16f5edd7ec22178d181f3e3f6696fa/samples/bridge"
$dist2Base = "$raw/freepats/electric-guitar-FSBS-dist2/21261b8bcb02d1cbf52dc02f1b1636df52d4a947/samples/bridge"
$shinyBase = "$raw/sfzinstruments/karoryfer.shinyguitar/57243cca85277dbcc120ce17c6178032f93c80f3/Samples/electric"
$blackBase = "$raw/sfzinstruments/karoryfer.black-and-green-guitars/b3b3249d37dc977a1a297bd2dc053e6d9b6b805c/Samples/black/stac"
$steelName = 'FSS-SteelStringGuitar-SFZ-20200521'
$steelUrl = "https://freepats.zenvoid.org/Guitar/FSS-SteelStringGuitar/$steelName.tar.xz"
$steelDir = Join-Path $workDir "$steelName\samples"

$libraries = @(
    @{ name = 'FreePats Spanish Classical Guitar (2019-06-18)'; license = 'CC0-1.0'
       sourceUrl = 'https://github.com/freepats/spanish-classical-guitar'; instruments = @('nylon_guitar') }
    @{ name = 'FreePats FSS Steel-String Acoustic Guitar (2020-05-21), samples by Gary Campion / FlameStudios'
       license = 'GPL-3.0-or-later with FreePats sound bank exception'
       sourceUrl = $steelUrl; instruments = @('acoustic_guitar', 'twelve_string_guitar')
       notes = 'twelve_string_guitar is assembled from pairs of these recordings (octave and unison courses); it is not a recording of a 12-string instrument.' }
    @{ name = 'FreePats FSBS Electric Guitar Clean #1 (2026-08-07)'; license = 'CC0-1.0'
       sourceUrl = 'https://github.com/freepats/electric-guitar-FSBS-clean'; instruments = @('clean_guitar', 'clean_guitar_soft') }
    @{ name = 'Karoryfer Samples Shinyguitar (archtop, magnetic pickup)'; license = 'CC0-1.0'
       sourceUrl = 'https://github.com/sfzinstruments/karoryfer.shinyguitar'; instruments = @('jazz_guitar', 'jazz_guitar_soft') }
    @{ name = 'FreePats FSBS Electric Guitar Distorted #2 (2022-09-11)'; license = 'CC0-1.0'
       sourceUrl = 'https://github.com/freepats/electric-guitar-FSBS-dist2'; instruments = @('crunch_guitar', 'crunch_guitar_soft') }
    @{ name = 'FreePats FSBS Electric Guitar Distorted #1 (2022-09-11)'; license = 'CC0-1.0'
       sourceUrl = 'https://github.com/freepats/electric-guitar-FSBS-dist1'; instruments = @('distorted_guitar') }
    @{ name = 'Karoryfer Samples Black And Green Guitars (Hofner Club, staccato)'; license = 'CC0-1.0'
       sourceUrl = 'https://github.com/sfzinstruments/karoryfer.black-and-green-guitars'; instruments = @('muted_guitar') }
)

# Peak gate: a -55dB gate leaves 20-45 ms of pick scrape ahead of the pluck, which plays audibly late.
# The 6 ms pre-roll and fade-in keep the transient intact.
$trim = 'silenceremove=start_periods=1:start_duration=0:start_silence=0.006:start_threshold=-20dB:detection=peak:window=0,afade=t=in:d=0.002'

$jobs = New-Object System.Collections.Generic.List[object]
function Add-Job([string]$Bank, [int]$Midi, [string]$Url, [string]$Source, [int]$Channels, [double]$GainDb, [double]$MaxSeconds, [string]$Graph, [string]$Source2) {
    $note = ConvertTo-NoteName $Midi
    # '#' starts a URL fragment, so sharps are spelled "s" in file names.
    $file = '{0}/{1}.ogg' -f $Bank, $note.Replace('#', 's')
    $jobs.Add([pscustomobject]@{
        Bank = $Bank; Midi = $Midi; Note = $note; File = $file; Url = $Url; Source = $Source; Source2 = $Source2
        Channels = $Channels; GainDb = $GainDb; MaxSeconds = $MaxSeconds; Graph = $Graph
    })
}

function Add-RemoteJob([string]$Bank, [int]$Midi, [string]$Base, [string]$FileName, [int]$Channels, [double]$GainDb, [double]$MaxSeconds) {
    $source = Join-Path $workDir ('{0}__{1}' -f $Bank, $FileName.Replace('#', 's'))
    Add-Job $Bank $Midi ('{0}/{1}' -f $Base, $FileName.Replace('#', '%23')) $source $Channels $GainDb $MaxSeconds
}

foreach ($n in ('G1 G#1 A1 A#1 B1 C2 C#2 D2 D#2 E2 F2 G2 A2 B2 C3 D3 E3 F3 F#3 G3 G#3 A3 A#3 B3 C4 C#4 D4 D#4 E4 F4 F#4 ' +
        'G4 A4 A#4 B4 C5 C#5 D5 D#5 E5 F5 F#5 G5 G#5 A5 A#5 B5 C6').Split(' ')) {
    Add-RemoteJob 'nylon_guitar' (ConvertTo-Midi $n) $nylonBase "$n.flac" 1 -1 0
}

$fenderNotes = 'C2_s1 E2_s1 F2_s1 A2_s2 C3_s2 D3_s3 E3_s3 G3_s4 B3_s5 C#4_s5 E4_s6 G4_s6 B4_s6 C5_s6 D5_s6 F5_s6 G#5_s6 A#5_s6 C#6_s6'.Split(' ')
$fenderSoftNotes = 'C2_s1 E2_s1 F2_s1 A2_s2 C3_s2 D3_s3 E3_s3 G3_s4 B3_s5 C#4_s5 E4_s6 C5_s6 D5_s6'.Split(' ')
foreach ($n in $fenderNotes) {
    $midi = ConvertTo-Midi $n.Split('_')[0]
    Add-RemoteJob 'clean_guitar' $midi $cleanBase "${n}_01.flac" 2 -1 12
    Add-RemoteJob 'crunch_guitar' $midi $dist2Base "${n}_01.flac" 2 -1 12
    Add-RemoteJob 'distorted_guitar' $midi $dist1Base "${n}_01.flac" 2 -1 12
}
foreach ($n in $fenderSoftNotes) {
    $midi = ConvertTo-Midi $n.Split('_')[0]
    Add-RemoteJob 'clean_guitar_soft' $midi $cleanBase "${n}_soft_01.flac" 2 -1 12
    Add-RemoteJob 'crunch_guitar_soft' $midi $dist2Base "${n}_soft_01.flac" 2 -1 12
}

foreach ($n in 'db2 e2 gb2 a2 c3 eb3 gb3 a3 c4 eb4 gb4 a4 c5 eb5 gb5 a5 c6'.Split(' ')) {
    Add-RemoteJob 'jazz_guitar' (ConvertTo-Midi $n) $shinyBase "${n}_vl3_rr1_2.wav" 1 2 0
    Add-RemoteJob 'jazz_guitar_soft' (ConvertTo-Midi $n) $shinyBase "${n}_vl2_rr1_2.wav" 1 2 0
}

# These files are named in written guitar pitch, one octave above sounding pitch.
foreach ($midi in 40..86) {
    $written = '{0}{1}' -f ('c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b')[$midi % 12], [math]::Floor($midi / 12)
    Add-RemoteJob 'muted_guitar' $midi $blackBase "staccato_${written}_rr1.wav" 1 0 0
}

$steelKeys = @(40..83 | Where-Object { $_ -notin 54, 81 })
foreach ($midi in $steelKeys) {
    Add-Job 'acoustic_guitar' $midi '' (Join-Path $steelDir "HV_$midi.wav") 1 -1 0
}

# 12-string courses: octave pairs on the four low strings, unison pairs above. The unison partner
# is a neighbouring fret's recording so the pair chorus instead of phase-cancelling.
foreach ($midi in ($steelKeys | Where-Object { $_ -le 78 })) {
    if ($midi -lt 59) { $target = $midi + 12; $candidates = ($midi + 12), ($midi + 13); $level = 0.42 }
    else { $target = $midi; $candidates = ($midi + 1), ($midi - 1); $level = 0.45 }
    $partner = $candidates | Where-Object { $_ -in $steelKeys } | Select-Object -First 1
    $rate = [int][math]::Round(44100 * [math]::Pow(2, ($target - $partner + 0.05) / 12))
    $graph = "[0:a]$trim,volume=0.5,pan=stereo|c0=c0|c1=0.7*c0[a];" +
        "[1:a]$trim,asetrate=$rate,aresample=44100,volume=$($level.ToString($inv)),adelay=9,pan=stereo|c0=0.7*c0|c1=c0[b];" +
        '[a][b]amix=inputs=2:duration=longest:normalize=0[out]'
    Add-Job 'twelve_string_guitar' $midi '' (Join-Path $steelDir "HV_$midi.wav") 2 0 0 $graph (Join-Path $steelDir "HV_$partner.wav")
}

$pending = @($jobs | Where-Object { $Force -or -not (Test-Path (Join-Path $OutDir $_.File)) })
Write-Host "$($jobs.Count) samples in plan, $($pending.Count) to convert."

if ($pending.Count) {
    New-Item -ItemType Directory -Force $workDir, $OutDir | Out-Null

    $downloads = @($pending | Where-Object { $_.Url -and -not (Test-Path $_.Source) })
    if ($downloads.Count) {
        $config = foreach ($job in $downloads) {
            'url = "{0}"' -f $job.Url
            'output = "{0}"' -f ($job.Source.Replace('\', '/') + '.part')
        }
        $configFile = Join-Path $workDir 'downloads.txt'
        [IO.File]::WriteAllLines($configFile, [string[]]$config, $utf8)
        curl.exe --parallel --parallel-max 8 --fail --location --silent --show-error --retry 4 --config $configFile
        if ($LASTEXITCODE) { throw "Download failed (curl exit $LASTEXITCODE)" }
        foreach ($job in $downloads) { Move-Item -Force "$($job.Source).part" $job.Source }
    }

    if (($pending | Where-Object { -not $_.Url }) -and -not (Test-Path $steelDir)) {
        $archive = Join-Path $workDir "$steelName.tar.xz"
        curl.exe --fail --location --silent --show-error --retry 4 --output $archive $steelUrl
        if ($LASTEXITCODE) { throw "Download failed: $steelUrl" }
        & "$env:SystemRoot\System32\tar.exe" -xf $archive -C $workDir
        if ($LASTEXITCODE) { throw "Could not extract $archive" }
    }

    foreach ($job in $pending) {
        $target = Join-Path $OutDir $job.File
        New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
        $temp = "$target.tmp"
        $ffArgs = @('-nostdin', '-v', 'error', '-y', '-i', $job.Source)
        if ($job.Graph) {
            $ffArgs += @('-i', $job.Source2, '-filter_complex', $job.Graph, '-map', '[out]')
        }
        else {
            $filter = '{0},volume={1}dB' -f $trim, $job.GainDb.ToString($inv)
            if ($job.MaxSeconds) {
                $filter += ',atrim=end={0},afade=t=out:st={1}:d=3' -f $job.MaxSeconds.ToString($inv), ($job.MaxSeconds - 3).ToString($inv)
            }
            $ffArgs += @('-af', $filter)
        }
        $ffArgs += @('-map_metadata', '-1', '-vn', '-ac', $job.Channels, '-ar', '44100', '-c:a', 'libvorbis', '-q:a', '5', '-f', 'ogg', $temp)
        & ffmpeg $ffArgs
        if ($LASTEXITCODE) { throw "ffmpeg failed for $($job.File)" }
        Move-Item -Force $temp $target
    }
}

$map = [ordered]@{ _base = '/samples/lib/guitars/' }
foreach ($group in ($jobs | Group-Object Bank)) {
    $notes = [ordered]@{}
    foreach ($job in ($group.Group | Sort-Object Midi)) { $notes[$job.Note] = $job.File }
    $map[$group.Name] = $notes
}
[IO.File]::WriteAllText((Join-Path $OutDir 'strudel.json'), ($map | ConvertTo-Json -Depth 5) + "`n", $utf8)

$bankBytes = @{}
foreach ($job in $jobs) { $bankBytes[$job.Bank] += (Get-Item (Join-Path $OutDir $job.File)).Length }
$total = ($bankBytes.Values | Measure-Object -Sum).Sum
$manifest = [ordered]@{
    family = 'guitars'
    libraries = @(foreach ($lib in $libraries) {
        $entry = [ordered]@{
            name = $lib.name; license = $lib.license; sourceUrl = $lib.sourceUrl
            sizeBytes = [long]($lib.instruments | ForEach-Object { $bankBytes[$_] } | Measure-Object -Sum).Sum
            instruments = $lib.instruments
        }
        if ($lib.notes) { $entry.notes = $lib.notes }
        $entry
    })
    totalSizeBytes = [long]$total
    sampleCount = $jobs.Count
    bankCount = $bankBytes.Count
}
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'manifest-guitars.json'), ($manifest | ConvertTo-Json -Depth 5) + "`n", $utf8)

if (-not $KeepCache -and (Test-Path $workDir)) { Remove-Item -Recurse -Force -Confirm:$false $workDir }
Write-Host ('Done: {0} banks, {1} samples, {2:N1} MB' -f $bankBytes.Count, $jobs.Count, ($total / 1MB))
