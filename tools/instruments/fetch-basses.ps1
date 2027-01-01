<#
.SYNOPSIS
  Downloads and converts the "basses" instrument family to OGG Vorbis and writes strudel.json.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\instruments\fetch-basses.ps1 [-Force] [-OutDir <path>]
#>
param(
  [string]$OutDir,
  [string]$CacheDir,
  [switch]$Force
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
if (-not $OutDir) { $OutDir = Join-Path $repo 'public\samples\lib\basses' }
if (-not $CacheDir) { $CacheDir = Join-Path $repo 'tools\instruments\.cache\basses' }
$work = Join-Path $CacheDir 'src'

$sources = @{
  'meatbass' = 'https://raw.githubusercontent.com/sfzinstruments/karoryfer.meatbass/ac9e859564bda286ab5ec672d00ff1aa2fef2895/'
  'ergo' = 'https://raw.githubusercontent.com/sfzinstruments/karoryfer.ergo/c3232f03608e07e4e274c8ad9a1a4c32885f75c4/'
  'pastabass' = 'https://raw.githubusercontent.com/sfzinstruments/karoryfer.pastabass/90135cd026db5d4fa0fe538240b4203f085f5244/'
  'growlybass' = 'https://raw.githubusercontent.com/sfzinstruments/karoryfer.growlybass/4f483268fc66b5a6d5781d421c0d11b8d08d3fc6/'
  'lately-bass' = 'https://raw.githubusercontent.com/freepats/lately-bass/e27530dec05161ec3b661e86f4feb2065e0675aa/'
  'gleitz' = 'https://raw.githubusercontent.com/gleitz/midi-js-soundfonts/044fab8e1456bfafc5776e86dfd6bb8697149aef/'
  'freesound' = 'https://cdn.freesound.org/previews/'
  'tr808' = 'https://raw.githubusercontent.com/tidalcycles/sounds-tr808-fischer/85fbecf1bec32553395625ea659e2a56dfd7c0e1/'
}

# bank | note | source | path | tuning cents | gain dB | start s | length s | decay compensation dB/s
# Tuning and gain were measured per file; filenames in some libraries are an octave off.
$table = @'
upright_bass|a0|meatbass|Samples/pizz/a0_vl3_rr1.wav|-7|0.4|0|4.9|0
upright_bass|c1|meatbass|Samples/pizz/c1_vl3_rr1.wav|29|-2.7|0|5.02|0
upright_bass|eb1|meatbass|Samples/pizz/eb1_vl3_rr1.wav|11|0.2|0|1.72|0
upright_bass|f#1|meatbass|Samples/pizz/gb1_vl3_rr1.wav|-3|3.4|0|1.93|0
upright_bass|a1|meatbass|Samples/pizz/a1_vl3_rr1.wav|4|0.3|0|2.52|0
upright_bass|c2|meatbass|Samples/pizz/c2_vl3_rr1.wav|9|-3.1|0|1.71|0
upright_bass|eb2|meatbass|Samples/pizz/eb2_vl3_rr1.wav|0|-0.1|0|2.51|0
upright_bass|f#2|meatbass|Samples/pizz/gb2_vl3_rr1.wav|-4|2.6|0|1.43|0
upright_bass|a2|meatbass|Samples/pizz/a2_vl3_rr1.wav|11|2.4|0|1.1|0
upright_bass|c3|meatbass|Samples/pizz/c3_vl3_rr1.wav|0|2.0|0|1.55|0
upright_bass|eb3|meatbass|Samples/pizz/eb3_vl3_rr1.wav|13|3.9|0|2.08|0
upright_bass|f#3|meatbass|Samples/pizz/gb3_vl3_rr1.wav|3|4.9|0|1.01|0
upright_bass|a3|meatbass|Samples/pizz/a3_vl3_rr1.wav|13|2.4|0|0.98|0
upright_bass|c4|meatbass|Samples/pizz/c4_vl3_rr1.wav|11|2.8|0|0.68|0
electric_upright_bass|f#0|ergo|ergo/pizz/Gb0_1_f.wav|18|1.6|0|6|0
electric_upright_bass|a0|ergo|ergo/pizz/A0_1_f.wav|13|3.7|0|6|0
electric_upright_bass|c1|ergo|ergo/pizz/C1_1_f.wav|9|2.8|0|4.33|0
electric_upright_bass|eb1|ergo|ergo/pizz/Eb1_1_f.wav|0|4.4|0|3.41|0
electric_upright_bass|f#1|ergo|ergo/pizz/Gb1_1_f.wav|3|1.4|0|2.81|0
electric_upright_bass|a1|ergo|ergo/pizz/A1_1_f.wav|-4|3.9|0|3.83|0
electric_upright_bass|c2|ergo|ergo/pizz/C2_1_f.wav|-4|2.3|0|2.99|0
electric_upright_bass|eb2|ergo|ergo/pizz/Eb2_1_f.wav|0|3.4|0|3.1|0
electric_upright_bass|f#2|ergo|ergo/pizz/Gb2_1_f.wav|3|2.9|0|2.46|0
electric_upright_bass|a2|ergo|ergo/pizz/A2_1_f.wav|0|0.9|0|2.15|0
electric_upright_bass|c3|ergo|ergo/pizz/C3_1_f.wav|4|0.7|0|1.0|0
electric_upright_bass|eb3|ergo|ergo/pizz/Eb3_1_f.wav|0|3.1|0|1.26|0
electric_upright_bass|f#3|ergo|ergo/pizz/Gb3_1_f.wav|-3|3.0|0|0.79|0
electric_bass|e1|pastabass|samples/fetuccine/e2_vl3_rr1.wav|-16|9.0|0|6|0
electric_bass|g1|pastabass|samples/fetuccine/g2_vl3_rr1.wav|5|4.9|0|6|0
electric_bass|bb1|pastabass|samples/fetuccine/bb2_vl3_rr1.wav|7|2.1|0|6|0
electric_bass|c#2|pastabass|samples/fetuccine/db3_vl3_rr1.wav|-4|-0.7|0|4.77|0
electric_bass|e2|pastabass|samples/fetuccine/e3_vl3_rr1.wav|3|-0.7|0|5.55|0
electric_bass|g2|pastabass|samples/fetuccine/g3_vl3_rr1.wav|-3|1.9|0|6|0
electric_bass|bb2|pastabass|samples/fetuccine/bb3_vl3_rr1.wav|-3|1.0|0|5.26|0
electric_bass|c#3|pastabass|samples/fetuccine/db4_vl3_rr1.wav|0|1.6|0|4.02|0
electric_bass|e3|pastabass|samples/fetuccine/e4_vl3_rr1.wav|-6|1.2|0|3.31|0
electric_bass|g3|pastabass|samples/fetuccine/g4_vl3_rr1.wav|0|-0.8|0|5.65|0
electric_bass|bb3|pastabass|samples/fetuccine/bb4_vl3_rr1.wav|3|-3.1|0|5.55|0
electric_bass|c#4|pastabass|samples/fetuccine/db5_vl3_rr1.wav|0|-2.7|0|5.6|0
electric_bass|e4|pastabass|samples/fetuccine/e5_vl3_rr1.wav|0|-1.7|0|2.78|0
electric_bass|g4|pastabass|samples/fetuccine/g5_vl3_rr1.wav|0|-2.4|0|4.15|0
electric_bass|bb4|pastabass|samples/fetuccine/bb5_vl3_rr1.wav|0|-2.9|0|3.48|0
electric_bass|c#5|pastabass|samples/fetuccine/db6_vl3_rr1.wav|0|-0.9|0|2.29|0
picked_bass|c#1|growlybass|sustain/db2_f_rr1.wav|-8|0.3|0|5.72|0
picked_bass|e1|growlybass|sustain/e2_f_rr1.wav|-22|3.1|0|5.89|0
picked_bass|f#1|growlybass|sustain/gb2_f_rr1.wav|-4|3.4|0|5.28|0
picked_bass|a1|growlybass|sustain/a2_f_rr1.wav|3|2.0|0|4.01|0
picked_bass|c2|growlybass|sustain/c3_f_rr1.wav|0|0.3|0|3.84|0
picked_bass|eb2|growlybass|sustain/eb3_f_rr1.wav|-3|0.9|0|3.78|0
picked_bass|f#2|growlybass|sustain/gb3_f_rr1.wav|0|3.4|0|3.9|0
picked_bass|a2|growlybass|sustain/a3_f_rr1.wav|0|0.5|0|5.04|0
picked_bass|c3|growlybass|sustain/c4_f_rr1.wav|-6|1.8|0|4.36|0
picked_bass|eb3|growlybass|sustain/eb4_f_rr1.wav|-3|2.9|0|5.85|0
picked_bass|f#3|growlybass|sustain/gb4_f_rr1.wav|8|4.2|0|5.79|0
picked_bass|a3|growlybass|sustain/a4_f_rr1.wav|0|0.9|0|5.87|0
picked_bass|c4|growlybass|sustain/c5_f_rr1.wav|-6|0.6|0|5.1|0
picked_bass|eb4|growlybass|sustain/eb5_f_rr1.wav|-9|-1.6|0|3.66|0
muted_bass|c#1|pastabass|samples/tagliatelle/db2_vl3_rr1.wav|-9|1.1|0|4.47|0
muted_bass|e1|pastabass|samples/tagliatelle/e2_vl3_rr1.wav|-7|0.7|0|5.01|0
muted_bass|g1|pastabass|samples/tagliatelle/g2_vl3_rr1.wav|-7|-0.6|0|4.79|0
muted_bass|bb1|pastabass|samples/tagliatelle/bb2_vl3_rr1.wav|0|-3.1|0|3.35|0
muted_bass|c#2|pastabass|samples/tagliatelle/db3_vl3_rr1.wav|6|-4.2|0|5.32|0
muted_bass|e2|pastabass|samples/tagliatelle/e3_vl3_rr1.wav|3|0.2|0|5.18|0
muted_bass|g2|pastabass|samples/tagliatelle/g3_vl3_rr1.wav|0|-0.1|0|4.08|0
muted_bass|bb2|pastabass|samples/tagliatelle/bb3_vl3_rr1.wav|0|-2.2|0|2.46|0
muted_bass|c#3|pastabass|samples/tagliatelle/db4_vl3_rr1.wav|0|-0.3|0|0.81|0
muted_bass|e3|pastabass|samples/tagliatelle/e4_vl3_rr1.wav|4|-1.9|0|1.48|0
muted_bass|g3|pastabass|samples/tagliatelle/g4_vl3_rr1.wav|0|-2.0|0|1.29|0
muted_bass|bb3|pastabass|samples/tagliatelle/bb4_vl3_rr1.wav|0|-0.9|0|0.81|0
muted_bass|c#4|pastabass|samples/tagliatelle/db5_vl3_rr1.wav|0|-3.7|0|1.0|0
muted_bass|e4|pastabass|samples/tagliatelle/e5_vl3_rr1.wav|0|-1.7|0|0.97|0
muted_bass|g4|pastabass|samples/tagliatelle/g5_vl3_rr1.wav|0|-2.4|0|0.56|0
muted_bass|bb4|pastabass|samples/tagliatelle/bb5_vl3_rr1.wav|-3|-4.4|0|1.27|0
muted_bass|c#5|pastabass|samples/tagliatelle/db6_vl3_rr1.wav|-11|0.1|0|0.51|0
slap_bass|c1|gleitz|MusyngKite/slap_bass_1-mp3/C1.mp3|0|22.5|0|3.27|0
slap_bass|d1|gleitz|MusyngKite/slap_bass_1-mp3/D1.mp3|0|22.6|0|3.28|0
slap_bass|e1|gleitz|MusyngKite/slap_bass_1-mp3/E1.mp3|0|22.8|0|3.28|0
slap_bass|f#1|gleitz|MusyngKite/slap_bass_1-mp3/Gb1.mp3|0|22.9|0|3.28|0
slap_bass|ab1|gleitz|MusyngKite/slap_bass_1-mp3/Ab1.mp3|0|23.1|0|3.28|0
slap_bass|bb1|gleitz|MusyngKite/slap_bass_1-mp3/Bb1.mp3|0|23.2|0|3.28|0
slap_bass|c2|gleitz|MusyngKite/slap_bass_1-mp3/C2.mp3|0|23.3|0|3.28|0
slap_bass|d2|gleitz|MusyngKite/slap_bass_1-mp3/D2.mp3|0|23.4|0|3.28|0
slap_bass|e2|gleitz|MusyngKite/slap_bass_1-mp3/E2.mp3|0|21.3|0|3.28|0
slap_bass|f#2|gleitz|MusyngKite/slap_bass_1-mp3/Gb2.mp3|0|21.3|0|3.27|0
slap_bass|ab2|gleitz|MusyngKite/slap_bass_1-mp3/Ab2.mp3|0|21.2|0|3.28|0
slap_bass|bb2|gleitz|MusyngKite/slap_bass_1-mp3/Bb2.mp3|0|21.3|0|3.27|0
slap_bass|c3|gleitz|MusyngKite/slap_bass_1-mp3/C3.mp3|0|21.5|0|3.28|0
slap_bass|d3|gleitz|MusyngKite/slap_bass_1-mp3/D3.mp3|0|21.6|0|3.28|0
slap_bass|e3|gleitz|MusyngKite/slap_bass_1-mp3/E3.mp3|0|21.2|0|3.27|0
slap_bass|f#3|gleitz|MusyngKite/slap_bass_1-mp3/Gb3.mp3|0|21.3|0|3.28|0
slap_bass|ab3|gleitz|MusyngKite/slap_bass_1-mp3/Ab3.mp3|0|21.6|0|3.27|0
slap_bass|bb3|gleitz|MusyngKite/slap_bass_1-mp3/Bb3.mp3|0|22.3|0|3.28|0
slap_bass|c4|gleitz|MusyngKite/slap_bass_1-mp3/C4.mp3|0|22.9|0|3.28|0
slap_bass|d4|gleitz|MusyngKite/slap_bass_1-mp3/D4.mp3|0|24.3|0|3.28|0
slap_bass|e4|gleitz|MusyngKite/slap_bass_1-mp3/E4.mp3|0|25.6|0|3.28|0
slap_bass|f#4|gleitz|MusyngKite/slap_bass_1-mp3/Gb4.mp3|0|25.6|0|3.28|0
slap_bass_2|c1|gleitz|MusyngKite/slap_bass_2-mp3/C1.mp3|-17|10.9|0|3.27|0
slap_bass_2|d1|gleitz|MusyngKite/slap_bass_2-mp3/D1.mp3|-17|10.9|0|3.28|0
slap_bass_2|e1|gleitz|MusyngKite/slap_bass_2-mp3/E1.mp3|-17|10.9|0|3.28|0
slap_bass_2|f#1|gleitz|MusyngKite/slap_bass_2-mp3/Gb1.mp3|-9|11.1|0|3.28|0
slap_bass_2|ab1|gleitz|MusyngKite/slap_bass_2-mp3/Ab1.mp3|-13|13.7|0|3.28|0
slap_bass_2|bb1|gleitz|MusyngKite/slap_bass_2-mp3/Bb1.mp3|-20|14.1|0|3.28|0
slap_bass_2|c2|gleitz|MusyngKite/slap_bass_2-mp3/C2.mp3|-21|13.0|0|3.27|0
slap_bass_2|d2|gleitz|MusyngKite/slap_bass_2-mp3/D2.mp3|-17|14.6|0|3.28|0
slap_bass_2|e2|gleitz|MusyngKite/slap_bass_2-mp3/E2.mp3|-15|16.1|0|3.28|0
slap_bass_2|f#2|gleitz|MusyngKite/slap_bass_2-mp3/Gb2.mp3|-11|11.1|0|3.28|0
slap_bass_2|ab2|gleitz|MusyngKite/slap_bass_2-mp3/Ab2.mp3|-15|12.8|0|3.28|0
slap_bass_2|bb2|gleitz|MusyngKite/slap_bass_2-mp3/Bb2.mp3|-12|17.0|0|1.78|0
slap_bass_2|c3|gleitz|MusyngKite/slap_bass_2-mp3/C3.mp3|-3|15.8|0|2.56|0
slap_bass_2|d3|gleitz|MusyngKite/slap_bass_2-mp3/D3.mp3|4|15.7|0|2.7|0
slap_bass_2|e3|gleitz|MusyngKite/slap_bass_2-mp3/E3.mp3|4|15.9|0|2.59|0
slap_bass_2|f#3|gleitz|MusyngKite/slap_bass_2-mp3/Gb3.mp3|6|14.6|0|2.79|0
slap_bass_2|ab3|gleitz|MusyngKite/slap_bass_2-mp3/Ab3.mp3|0|16.8|0|2.37|0
slap_bass_2|bb3|gleitz|MusyngKite/slap_bass_2-mp3/Bb3.mp3|0|16.5|0|3.0|0
slap_bass_2|c4|gleitz|MusyngKite/slap_bass_2-mp3/C4.mp3|0|16.5|0|3.01|0
slap_bass_2|d4|gleitz|MusyngKite/slap_bass_2-mp3/D4.mp3|0|16.7|0|3.04|0
slap_bass_2|e4|gleitz|MusyngKite/slap_bass_2-mp3/E4.mp3|0|16.5|0|3.02|0
slap_bass_2|f#4|gleitz|MusyngKite/slap_bass_2-mp3/Gb4.mp3|0|16.6|0|3.04|0
fretless_bass|c1|gleitz|MusyngKite/fretless_bass-mp3/C1.mp3|0|10.0|0|3.27|0
fretless_bass|d1|gleitz|MusyngKite/fretless_bass-mp3/D1.mp3|0|10.0|0|3.27|0
fretless_bass|e1|gleitz|MusyngKite/fretless_bass-mp3/E1.mp3|0|10.1|0|3.27|0
fretless_bass|f#1|gleitz|MusyngKite/fretless_bass-mp3/Gb1.mp3|0|10.1|0|3.27|0
fretless_bass|ab1|gleitz|MusyngKite/fretless_bass-mp3/Ab1.mp3|0|10.2|0|3.27|0
fretless_bass|bb1|gleitz|MusyngKite/fretless_bass-mp3/Bb1.mp3|0|10.3|0|3.27|0
fretless_bass|c2|gleitz|MusyngKite/fretless_bass-mp3/C2.mp3|0|10.4|0|3.27|0
fretless_bass|d2|gleitz|MusyngKite/fretless_bass-mp3/D2.mp3|0|10.5|0|3.27|0
fretless_bass|e2|gleitz|MusyngKite/fretless_bass-mp3/E2.mp3|0|10.8|0|3.27|0
fretless_bass|f#2|gleitz|MusyngKite/fretless_bass-mp3/Gb2.mp3|0|10.8|0|3.28|0
fretless_bass|ab2|gleitz|MusyngKite/fretless_bass-mp3/Ab2.mp3|0|10.7|0|3.28|0
fretless_bass|bb2|gleitz|MusyngKite/fretless_bass-mp3/Bb2.mp3|0|10.6|0|3.28|0
fretless_bass|c3|gleitz|MusyngKite/fretless_bass-mp3/C3.mp3|0|10.7|0|3.28|0
fretless_bass|d3|gleitz|MusyngKite/fretless_bass-mp3/D3.mp3|0|10.8|0|3.28|0
fretless_bass|e3|gleitz|MusyngKite/fretless_bass-mp3/E3.mp3|0|10.8|0|3.28|0
fretless_bass|f#3|gleitz|MusyngKite/fretless_bass-mp3/Gb3.mp3|0|10.8|0|3.28|0
fretless_bass|ab3|gleitz|MusyngKite/fretless_bass-mp3/Ab3.mp3|0|10.8|0|3.28|0
fretless_bass|bb3|gleitz|MusyngKite/fretless_bass-mp3/Bb3.mp3|0|10.8|0|3.28|0
fretless_bass|c4|gleitz|MusyngKite/fretless_bass-mp3/C4.mp3|0|10.8|0|3.28|0
fretless_bass|d4|gleitz|MusyngKite/fretless_bass-mp3/D4.mp3|0|10.8|0|3.28|0
fretless_bass|e4|gleitz|MusyngKite/fretless_bass-mp3/E4.mp3|0|10.5|0|3.28|0
fretless_bass|f#4|gleitz|MusyngKite/fretless_bass-mp3/Gb4.mp3|0|10.4|0|3.28|0
bass_808|c1|tr808|bd8/BD5075.WAV|-723|1.5|0|6|0
bass_808|e1|tr808|bd8/BD5075.WAV|-323|1.5|0|6|4.9
bass_808|ab1|tr808|bd8/BD5075.WAV|77|1.5|0|6|11.4
bass_808|c2|tr808|bd8/BD5075.WAV|477|1.5|0|6|19.5
bass_808|e2|tr808|bd8/BD5075.WAV|877|1.5|0|6|29.8
bass_808|ab2|tr808|bd8/BD5075.WAV|1277|1.5|0|6|42.7
bass_808|c3|tr808|bd8/BD5075.WAV|1677|1.5|0|6|59.0
synth_bass|c1|freesound|299/299875_2050105-hq.mp3|-5|-9.6|0|2.16|0
synth_bass|f1|freesound|299/299876_2050105-hq.mp3|-5|-9.8|0|2.16|0
synth_bass|bb1|freesound|299/299877_2050105-hq.mp3|-5|-10.0|0|2.16|0
synth_bass|eb2|freesound|299/299878_2050105-hq.mp3|-6|-10.3|0|2.16|0
synth_bass|ab2|freesound|299/299879_2050105-hq.mp3|-5|-10.5|0|2.16|0
synth_bass|c#3|freesound|299/299880_2050105-hq.mp3|-6|-10.7|0|2.18|0
synth_bass|f#3|freesound|299/299881_2050105-hq.mp3|-6|-10.8|0|2.16|0
synth_bass|b3|freesound|299/299882_2050105-hq.mp3|-6|-11.0|0|2.17|0
synth_bass|e4|freesound|299/299883_2050105-hq.mp3|-8|-11.1|0|2.16|0
synth_bass|a4|freesound|299/299884_2050105-hq.mp3|-7|-11.0|0|2.17|0
synth_bass|c5|freesound|299/299885_2050105-hq.mp3|-8|-10.9|0|2.16|0
juno_bass|c1|freesound|302/302614_2050105-hq.mp3|16|2.7|0|2.24|0
juno_bass|eb1|freesound|302/302620_2050105-hq.mp3|15|2.8|0|2.13|0
juno_bass|f#1|freesound|302/302626_2050105-hq.mp3|14|2.8|0|1.92|0
juno_bass|a1|freesound|302/302632_2050105-hq.mp3|13|3.2|0|1.9|0
juno_bass|c2|freesound|302/302638_2050105-hq.mp3|12|2.8|0|1.91|0
juno_bass|eb2|freesound|302/302644_2050105-hq.mp3|11|2.5|0|1.63|0
juno_bass|f#2|freesound|302/302650_2050105-hq.mp3|10|2.4|0|1.67|0
juno_bass|a2|freesound|302/302656_2050105-hq.mp3|9|2.7|0|1.64|0
juno_bass|c3|freesound|302/302662_2050105-hq.mp3|9|2.5|0|1.42|0
juno_bass|eb3|freesound|302/302668_2050105-hq.mp3|8|3.2|0|1.49|0
juno_bass|f#3|freesound|302/302674_2050105-hq.mp3|7|2.6|0|1.44|0
juno_bass|a3|freesound|302/302680_2050105-hq.mp3|6|3.3|0|1.18|0
juno_bass|c4|freesound|302/302686_2050105-hq.mp3|6|3.4|0|1.24|0
lately_bass|c1|lately-bass|samples/C1.wav|-3|-8.0|0|3.39|0
lately_bass|f#1|lately-bass|samples/F%231.wav|-3|-8.6|0|3.43|0
lately_bass|c2|lately-bass|samples/C2.wav|-3|-8.5|0|2.96|0
lately_bass|f#2|lately-bass|samples/F%232.wav|-3|-8.5|0|3.0|0
lately_bass|c3|lately-bass|samples/C3.wav|-3|-8.1|0|2.58|0
lately_bass|f#3|lately-bass|samples/F%233.wav|-3|-8.2|0|2.59|0
lately_bass|c4|lately-bass|samples/C4.wav|-3|-7.8|0|2.29|0
lately_bass|f#4|lately-bass|samples/F%234.wav|-3|-7.6|0|2.28|0
lately_bass|c5|lately-bass|samples/C5.wav|-3|-6.3|0|1.85|0
lately_bass|f#5|lately-bass|samples/F%235.wav|-3|-5.5|0|1.85|0
lately_bass|c6|lately-bass|samples/C6.wav|-3|-4.7|0|1.56|0
acid_bass|c1|freesound|467/467920_371166-hq.mp3|-7|1.4|74.241|0.62|0
acid_bass|c2|freesound|467/467920_371166-hq.mp3|3|0.8|8.99|0.62|0
acid_bass|c3|freesound|467/467920_371166-hq.mp3|16|-2.6|75.738|0.62|0
acid_bass|c4|freesound|467/467920_371166-hq.mp3|16|-4.2|93.742|0.62|0
'@

$inv = [Globalization.CultureInfo]::InvariantCulture
$banks = [ordered]@{}
New-Item -ItemType Directory -Force $OutDir, $work | Out-Null
try {
  foreach ($line in ($table -split "`r?`n" | Where-Object { $_ })) {
    $bank, $note, $src, $path, $cents, $gain, $start, $length, $slope = $line.Split('|')
    $file = "$bank/$($note.Replace('#', 's')).ogg"
    if (-not $banks.Contains($bank)) { $banks[$bank] = [ordered]@{} }
    $banks[$bank][$note] = $file

    $out = Join-Path $OutDir $file
    if (-not $Force -and (Test-Path $out) -and (Get-Item $out).Length -gt 1024) { continue }
    New-Item -ItemType Directory -Force (Split-Path $out) | Out-Null

    $raw = Join-Path $work ("$src/$path" -replace '[\/%:]', '_')
    if (-not (Test-Path $raw)) {
      & curl.exe -sSfL --retry 4 -o $raw ($sources[$src] + $path)
      if ($LASTEXITCODE) { throw "Download failed: $($sources[$src])$path" }
    }

    $rate = [math]::Round(44100 * [math]::Pow(2, [double]::Parse($cents, $inv) / 1200))
    $filters = @("atrim=start=${start}:duration=$length", 'asetpts=PTS-STARTPTS', "volume=${gain}dB")
    $filters += 'silenceremove=start_periods=1:start_silence=0.005:start_threshold=-50dB'
    $filters += 'aresample=44100', "asetrate=$rate", 'aresample=44100', 'asetpts=N/SR/TB'
    if ($slope -ne '0') { $filters += "volume='pow(10,$slope*t/20)':eval=frame" }
    $filters += 'areverse', 'afade=t=in:d=0.03', 'areverse'
    & ffmpeg -nostdin -v error -y -i $raw -map_metadata -1 -vn -af ($filters -join ',') -ac 1 -ar 44100 -c:a libvorbis -q:a 6 $out
    if ($LASTEXITCODE) { throw "Conversion failed: $file" }
    Write-Host "converted $file"
  }
} finally {
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}

$map = [ordered]@{ _base = '/samples/lib/basses/' }
foreach ($b in $banks.Keys) { $map[$b] = $banks[$b] }
[IO.File]::WriteAllText((Join-Path $OutDir 'strudel.json'), ($map | ConvertTo-Json -Depth 4))
Write-Host "basses: $($banks.Count) banks ready in $OutDir"
