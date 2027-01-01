<#
.SYNOPSIS
  Downloads, tunes, trims and converts the "mallets-world" sampled instruments to OGG Vorbis.
.DESCRIPTION
  Idempotent: only missing files are fetched and converted unless -Force is given.
  Requires git, curl.exe, tar, ffmpeg and Python 3 with numpy on PATH.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\instruments\fetch-mallets-world.ps1
#>
[CmdletBinding()]
param(
  [switch]$Force,
  [switch]$KeepCache,
  [string]$OutDir,
  [string]$CacheDir
)

$ErrorActionPreference = 'Stop'

# Worktrees share the main checkout's gitignored public/samples/lib.
$commonGitDir = git -C $PSScriptRoot rev-parse --path-format=absolute --git-common-dir
if ($LASTEXITCODE -ne 0) { throw 'Not inside the Disco Live Coder git repository.' }
$repoRoot = Split-Path -Parent $commonGitDir
if (-not $OutDir) { $OutDir = Join-Path $repoRoot 'public\samples\lib\mallets-world' }
if (-not $CacheDir) { $CacheDir = Join-Path $repoRoot 'tools\instruments\.cache\mallets-world' }
$manifest = Join-Path $PSScriptRoot 'manifest-mallets-world.json'

New-Item -ItemType Directory -Force $OutDir, $CacheDir | Out-Null

function Assert-Native([string]$what) {
  if ($LASTEXITCODE -ne 0) { throw "$what failed with exit code $LASTEXITCODE" }
}

$converter = @'
import json, math, os, re, struct, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
import numpy as np

SR = 44100
PC = {'c': 0, 'd': 2, 'e': 4, 'f': 5, 'g': 7, 'a': 9, 'b': 11}
NAMES = ['c', 'c#', 'd', 'eb', 'e', 'f', 'f#', 'g', 'ab', 'a', 'bb', 'b']

def midi(n):
    m = re.fullmatch(r'([a-gA-G])([#b]?)(-?\d+)', n)
    return PC[m[1].lower()] + {'#': 1, 'b': -1, '': 0}[m[2]] + 12 * (int(m[3]) + 1)

def name(m):
    return NAMES[m % 12] + str(m // 12 - 1)

STRUCK = 'Idiophones/Struck Idiophones/'
PLUCKED = 'Idiophones/Plucked Idiophones/'
TIMP = 'Membranophones/Struck Membranophones/'
BANKS = {}

def bank(bid, src, notes, **opts):
    BANKS[bid] = dict(src=src, notes=notes, **opts)

# VCSL labels middle C as C3, so sounding pitch is one octave above the file name.
def vcsl(bid, pattern, labels, shift=12, **opts):
    bank(bid, 'vcsl', {name(midi(l.split(':')[0]) + shift): pattern.format(*l.split(':')) for l in labels.split()}, **opts)

MAR = 'F1 C2 G2 B2 F3 C4 G4 B4 F5 C6'
VIB = 'F2 A2 C3 E3 G3 B3 D4 F4 A4 C5 E5'
XYL = 'G3 C4 G4 C5 G5 C6 G6 C7'
BAL = 'C#3 F3 C4 F4 C5 F5'
vcsl('marimba', STRUCK + 'Marimba/Marimba_hit_Outrigger_{}_loud_01.wav', MAR, max=6)
vcsl('marimba_soft', STRUCK + 'Marimba/Marimba_hit_Outrigger_{}_med_01.wav', MAR, max=6)
vcsl('vibraphone', STRUCK + 'Vibraphone/Soft Mallets/Vibes_soft_{}_v2_rr1_Main.wav', VIB, max=9)
vcsl('vibraphone_hard', STRUCK + 'Vibraphone/Hard Mallets/Vibes_hard_{}_v3_rr1_Main.wav', VIB, max=9)
vcsl('vibraphone_bowed', STRUCK + 'Vibraphone/Bowed/Vibes_bowed_{}_rr1_Main.wav', 'A2 E3 G3 D4 A4 E5', max=10, onset=-20)
vcsl('xylophone', STRUCK + 'Xylophone/Hard Mallets/Xylo_Hard_{}_ff_01_far.wav', XYL, max=3)
vcsl('xylophone_soft', STRUCK + 'Xylophone/Soft Mallets/Xylo_Soft_{}_ff_01_far.wav', XYL, max=3)
vcsl('glockenspiel', STRUCK + 'Glockenspiel/glock_medium_{}_01.wav', 'G4 C5 G5 C6 G6 C7', max=7)
vcsl('hand_chimes', STRUCK + 'Hand Chimes/sus_{}_r01_main.wav',
     'C3 D3 E3 F#3 G#3 A#3 C4 D4 E4 F#4 G#4 A4 C5 D5 E5 F#5 G#5 A#5 C6', max=8)
vcsl('balafon', STRUCK + 'Balafon/Traditional Mallet/EthnicXylo_tradM_{}_vl3_rr1_Mid.wav', BAL, max=2)
vcsl('balafon_hard', STRUCK + 'Balafon/Hard Mallet/EthnicXylo_hardM_{}_vl3_rr1_Mid.wav', BAL, max=2)
vcsl('kalimba', PLUCKED + 'Kalimba, Kenya/Mbira6_Normal_MainSpirit_{}_k{}_vl3_rr2.wav',
     'B2:8 C#3:7 D#3:9 F#3:10 G#3:11 B3:12 C#4:2 D#4:13 F#4:14 A4:1', max=6)
vcsl('mbira', PLUCKED + 'Mbira dzaVadzimu Nyamaropa, Zimbabwe, Low B/MBira4_pluck_Main_{}_{}_50_100_rr{}.wav',
     'D#2:12:2 E2:10:3 F#2:8:2 G#2:6:1 A2:4:2 B2:13:3 C#3:2:5 D#3:15:1 E3:9:4 F#3:11:2 G#3:7:2 A3:5:1 '
     'B3:16:2 C#4:17:1 D#4:18:5 E4:19:2 F#4:20:3 G#4:21:3 A4:22:3 B4:23:3 C#5:24:5', max=6, onset=-24)
vcsl('dan_tranh', 'Chordophones/Zithers/Dan Tranh/Normal/{}_f_1.wav',
     'B1 C#2 D#2 F#2 G#2 B2 C#3 D#3 F#3 G#3 B3 C#4 D#4 F#4 G#4 B4', max=7, onset=-22)
# A chime's strike note is a virtual pitch one octave below its 4th mode, so tuning is measured there.
vcsl('tubular_bells', STRUCK + 'Tubular Bells 2/TB_hit_{}_v4_{}.wav',
     'C4:1 D4:2 E4:1 F4:1 G4:1 A4:1 B4:1 C5:1 D5:1 E5:2 F5:1', shift=0, max=12, measure=12, hp=90)

# VCSL's timpani are unlabelled; pitches were identified from the principal (1,1) mode and its fifth.
# Drums 6F, 6I and 7E are left out because their pitch is ambiguous between velocity layers.
DRUMS = dict(e2='7G', g2='7C', ab2='6J', b2='6G', d3='6D',
             eb3='6C', e3='6B', f3='6A', g3='8B', ab3='8C', a3='8D')
DRUMS['f#2'], DRUMS['c#3'], DRUMS['f#3'] = '7D', '6E', '8E'
DRUMS = dict(sorted(DRUMS.items(), key=lambda kv: midi(kv[0])))
for bid, vel in (('timpani', 5), ('timpani_soft', 2)):
    bank(bid, 'vcsl', {n: TIMP + f'Timpani 2/Hit/Timpani{d}_hit_v{vel}_rr1_main.wav' for n, d in DRUMS.items()},
         max=7, hp=45, timpani=True)
bank('timpani_roll', 'vcsl', {n: TIMP + f'Timpani 1/Roll/Timpani{f}_rr1_Sum.wav' for n, f in
     (('f#2', '1_Roll_v5'), ('b2', '2_Roll_v5'), ('d3', '3_Roll_v5'), ('e3', '4_Roll_v5'), ('f#3', '5_Roll_v4'))},
     max=10, hp=45, timpani=True)

def steel(layer):
    out = {}
    for m in range(60, 84):
        n = NAMES[m % 12]
        n = {'c#': 'db', 'f#': 'gb'}.get(n, n).capitalize()
        label = (n if len(n) == 2 else '_' + n) + str(m // 12 - 1)
        prefix = 'jsdb' if m < 72 else 'SteelDrum'
        suffix = '2-1' if layer == 2 and m in (65, 71, 76) else str(layer)
        out[name(m)] = f'flac/{prefix}_{m:03d}_{label}_{suffix}.flac'
    return out
bank('steel_drums', 'steel', steel(3), max=4)
bank('steel_drums_soft', 'steel', steel(2), max=4)

# (sample, key centre, tune in cents, loop start, loop end) from the library's own SFZ.
ACC = [('B3', 47, -34, 36018, 62654), ('D4', 50, -38, 49751, 69153), ('F#4', 54, -23, 46413, 79367),
       ('A4', 57, -32, 60366, 74543), ('C5', 60, -28, 72926, 86200), ('D5', 62, -26, 73008, 86264),
       ('E5', 64, -30, 65908, 83784), ('G5', 67, -29, 78733, 97217), ('A5', 69, -20, 85262, 93453),
       ('C6', 72, -26, 101921, 108876), ('D6', 74, -16, 50588, 59478), ('E6', 76, -22, 86641, 93093),
       ('G6', 79, -10, 58658, 63555)]
bank('accordion', 'accordion', {name(k): f'Button Accordion HN {f}.flac' for f, k, *_ in ACC}, max=8, onset=-20, hp=50,
     cents={name(k): -t for _, k, t, *_ in ACC}, loops={name(k): (a, b) for _, k, _, a, b in ACC})

# Short SoundFont loops are continued with a natural exponential decay (dB per second).
bank('sitar', 'fluid', dict(e3='sitar_e2', g3='sitar_g2', c4='sitar_c3', e4='sitar_e3', c5='sitar_c4',
                            e5='sitar_e4', c6='sitar_c5', g6='sitar_g5'), max=5, decay=12, stereo=True)
bank('banjo', 'fluid', {'d3': 'Banjo 1', 'g3': 'Banjo 2', 'b3': 'Banjo 3', 'd4': 'Banjo 5', 'f#4': 'Banjo 4',
                        'd5': 'Banjo 6'}, max=4, decay=14)
KOTO = {name(m): {'c#': 'Db', 'f#': 'Gb'}.get(NAMES[m % 12], NAMES[m % 12].capitalize()) + str(m // 12 - 1)
        for m in range(36, 88, 3)}
bank('koto', 'gleitz', {n: f'{f}.mp3' for n, f in KOTO.items()}, max=4)

LIBS = {
    'vcsl': dict(name='Versilian Community Sample Library (VCSL)', license='CC0-1.0',
                 sourceUrl='https://github.com/sgossner/VCSL'),
    'steel': dict(name='jSteelDrum v2 (Jeff Learman)', license='CC0 / Unlicense',
                  sourceUrl='https://github.com/sfzinstruments/jlearman.SteelDrum'),
    'accordion': dict(name='FreePats Button Accordion HN', license='CC0-1.0',
                      sourceUrl='https://github.com/freepats/button-accordion-HN'),
    'fluid': dict(name='FluidR3 GM SoundFont (Frank Wen)', license='MIT',
                  sourceUrl='https://deb.debian.org/debian/pool/main/f/fluid-soundfont/fluid-soundfont_3.1.orig.tar.gz'),
    'gleitz': dict(name='MusyngKite SoundFont (midi-js-soundfonts render)', license='CC-BY-SA-3.0',
                   sourceUrl='https://github.com/gleitz/midi-js-soundfonts/tree/gh-pages/MusyngKite/koto-mp3'),
}

def rel(bid, note):
    return f"{bid}/{note.replace('#', 's')}.ogg"

def decode(path):

    info = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels',
                           '-of', 'csv=p=0', path], capture_output=True, text=True, check=True).stdout
    ch = min(2, int(info.strip().strip(',')))
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', str(ch), '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, ch).astype(np.float64)

_sf2 = {}
def sf2(path):
    if not _sf2:
        data = open(path, 'rb').read(); chunks = {}
        def walk(a, b):
            while a < b - 7:
                cid, n = data[a:a + 4], struct.unpack_from('<I', data, a + 4)[0]
                if cid in (b'RIFF', b'LIST'): walk(a + 12, a + 8 + n)
                else: chunks[cid] = (a + 8, n)
                a += 8 + n + (n & 1)
        walk(0, len(data))
        o, n = chunks[b'shdr']; smpl = chunks[b'smpl'][0]
        for k in range(n // 46):
            h = struct.unpack_from('<20sIIIIIBbHH', data, o + k * 46)
            _sf2[h[0].split(b'\0')[0].decode('latin1')] = (
                np.frombuffer(data, '<i2', h[2] - h[1], smpl + 2 * h[1]) / 32768.0, h[3] - h[1], h[4] - h[1], h[5])
    return _sf2

def tile(x, a, b, seconds):
    need = int(seconds * SR)
    reps = max(0, math.ceil((need - b) / (b - a)))
    return np.concatenate([x[:b]] + [x[a:b]] * reps)

def source(cache, b, note):
    f = b['notes'][note]
    if b['src'] == 'fluid':
        bankdata = sf2(os.path.join(cache, 'fluid-soundfont-3.1', 'FluidR3_GM.sf2'))
        chans = [bankdata[f + s] for s in ('(L)', '(R)')] if b.get('stereo') else [bankdata[f]]
        assert all(c[3] == SR for c in chans)
        cols = [tile(c[0], c[1], c[2], b['max']) for c in chans]
        n = min(map(len, cols)); x = np.stack([c[:n] for c in cols], 1)
        t = np.maximum(0, np.arange(n) - min(c[1] for c in chans)) / SR
        return x * (10 ** (-b['decay'] * t / 20))[:, None]
    x = decode(os.path.join(cache, b['src'], f))
    if 'loops' in b:
        a, e = b['loops'][note]
        x = tile(x, a, e + 1, b['max'])
    return x

def onset_index(x, db):
    env = np.abs(x).max(1)
    return int(np.argmax(env > env.max() * 10 ** (db / 20)))

def spectrum(x):
    m = x.mean(1); s = onset_index(x, -20) + 1500
    seg = m[s:s + SR]; seg = seg * np.hanning(len(seg))
    return np.abs(np.fft.rfft(seg, 1 << 19))

def near(S, m, width=65):
    f = lambda c: int(440 * 2 ** ((m + c / 100 - 69) / 12) * (1 << 19) / SR)
    lo, hi = f(-width), f(width); k = lo + int(S[lo:hi + 1].argmax())
    return S[k], 1200 * math.log2(k * SR / (1 << 19) / (440 * 2 ** ((m - 69) / 12)))

def cents_off(x, b, note):
    if 'cents' in b: return b['cents'][note]
    S = spectrum(x); m = midi(note) + b.get('measure', 0)
    a0, c0 = near(S, m, 85 if b.get('timpani') else 65)
    if b.get('timpani'):
        a1, c1 = near(S, m + 7, 85)
        return c0 if a0 > 2 * a1 else (a0 * c0 + a1 * (c1 - 2)) / (a0 + a1)
    if a0 < S.max() * 0.05:
        a1, c1 = near(S, m + 12)
        if a1 > a0: return c1
    return c0

def highpass(x, fc):
    n = len(x); pad = 1 << (n + SR - 1).bit_length()
    f = np.fft.rfftfreq(pad, 1 / SR); r = (f / fc) ** 2
    return np.fft.irfft(np.fft.rfft(x, pad, axis=0) * (r / np.sqrt(1 + r * r))[:, None], pad, axis=0)[:n]

def prepare(cache, b, note):
    x = source(cache, b, note)
    c = cents_off(x, b, note)
    x = highpass(x, b.get('hp', 0.6 * 440 * 2 ** ((midi(note) - 69) / 12)))
    if abs(c) > 2:
        pos = np.arange(0, len(x) - 1, 2 ** (-c / 1200))
        up = 4; n = len(x); F = np.fft.rfft(x, axis=0)
        fine = np.fft.irfft(F, n * up, axis=0) * up
        x = np.stack([np.interp(pos * up, np.arange(n * up), fine[:, k]) for k in range(x.shape[1])], 1)
    start = max(0, onset_index(x, b.get('onset', -34)) - int(0.002 * SR))
    x = x[start:start + int(b['max'] * SR)].copy()
    env = np.abs(x).max(1); last = len(env) - int(np.argmax(env[::-1] > env.max() * 10 ** (-62 / 20)))
    x = x[:max(last, SR // 4)]
    fi = int(0.0015 * SR); fo = min(len(x) // 3, int(0.6 * SR))
    x[:fi] *= np.linspace(0, 1, fi)[:, None]
    x[-fo:] *= (np.cos(np.linspace(0, math.pi, fo)) * 0.5 + 0.5)[:, None]
    return x, c

def convert(cache, out, bid, b):
    with ThreadPoolExecutor(6) as ex:
        done = dict(zip(b['notes'], ex.map(lambda n: prepare(cache, b, n), b['notes'])))
    rms = {n: math.sqrt((x[:int(0.4 * SR)] ** 2).mean()) for n, (x, _) in done.items()}
    peak = {n: np.abs(x).max() for n, (x, _) in done.items()}
    # Even loudness across the bank, never letting any single sample exceed -1 dBFS.
    target = float(np.median([0.89 * rms[n] / peak[n] for n in done]))
    for n, (x, c) in done.items():
        y = x * min(target / rms[n], 0.89 / peak[n])
        dst = os.path.join(out, rel(bid, n)); os.makedirs(os.path.dirname(dst), exist_ok=True)
        subprocess.run(['ffmpeg', '-y', '-v', 'error', '-f', 'f32le', '-ar', str(SR), '-ac', str(y.shape[1]), '-i', '-',
                        '-c:a', 'libvorbis', '-q:a', '6', dst], input=y.astype(np.float32).tobytes(), check=True)
    print(f"{bid:18} {len(done):3} notes  tuned by " + ' '.join(f'{n}:{-c:+.0f}' for n, (_, c) in done.items()), flush=True)

def complete(out, bid, b):
    paths = [os.path.join(out, rel(bid, n)) for n in b['notes']]
    return all(os.path.exists(p) and os.path.getsize(p) > 1024 for p in paths)

def main():
    mode, cache, out, manifest, force = sys.argv[1:6]
    todo = {k: b for k, b in BANKS.items() if force == '1' or not complete(out, k, b)}
    if mode == 'plan':
        need = {}
        for b in todo.values():
            need.setdefault(b['src'], set()).update([*b['notes'].values()])
        for src, files in need.items():
            with open(os.path.join(cache, f'need-{src}.txt'), 'w', newline='\n') as fh:
                fh.writelines(f'{"/" if src == "vcsl" else ""}{f}\n' for f in sorted(files))
        print('\n'.join(need))
        return
    for bid, b in todo.items(): convert(cache, out, bid, b)
    smap = {'_base': '/samples/lib/mallets-world/'}
    for bid, b in BANKS.items():
        smap[bid] = {n: rel(bid, n) for n in sorted(b['notes'], key=midi)}
    with open(os.path.join(out, 'strudel.json'), 'w', newline='\n') as fh: json.dump(smap, fh, indent=2)
    files = [(bid, p) for bid, m in smap.items() if bid != '_base' for p in m.values()]
    def check(item):
        path = os.path.join(out, item[1]); size = os.path.getsize(path)
        r = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'null', '-'], capture_output=True)
        assert size > 1024 and r.returncode == 0 and not r.stderr, path
        return size
    with ThreadPoolExecutor(8) as ex: sizes = list(ex.map(check, files))
    libs = []
    for src, meta in LIBS.items():
        ids = [k for k, b in BANKS.items() if b['src'] == src]
        libs.append({**meta, 'sizeBytes': sum(s for s, (k, _) in zip(sizes, files) if k in ids), 'instruments': ids})
    with open(manifest, 'w', newline='\n') as fh:
        json.dump(dict(family='mallets-world', libraries=libs, totalSizeBytes=sum(sizes), sampleCount=len(files),
                       bankCount=len(BANKS)), fh, indent=2); fh.write('\n')
    print(f'OK: {len(BANKS)} banks, {len(files)} samples decoded cleanly, {sum(sizes) / 1e6:.1f} MB')

main()
'@

$convertPy = Join-Path $CacheDir 'convert.py'
Set-Content -Path $convertPy -Value $converter -Encoding utf8
$forceArg = if ($Force) { '1' } else { '0' }

$needed = @(python $convertPy plan $CacheDir $OutDir $manifest $forceArg)
Assert-Native 'Planning'

function Get-PinnedRepo([string]$dir, [string]$url, [string]$commit, [string]$sparseFile) {
  $path = Join-Path $CacheDir $dir
  if (-not (Test-Path (Join-Path $path '.git'))) {
    git clone -q --filter=blob:none --no-checkout $url $path
    Assert-Native "Cloning $url"
  }
  if ($sparseFile) {
    git -C $path config core.sparseCheckout true
    git -C $path config core.sparseCheckoutCone false
    New-Item -ItemType Directory -Force (Join-Path $path '.git\info') | Out-Null
    Copy-Item $sparseFile (Join-Path $path '.git\info\sparse-checkout') -Force
  }
  git -C $path -c advice.detachedHead=false checkout -q -f $commit
  Assert-Native "Checking out $url"
  if ($sparseFile) {
    git -C $path read-tree -mu HEAD
    Assert-Native "Sparse checkout of $url"
  }
}

switch ($needed) {
  'vcsl' {
    Write-Host 'Fetching VCSL (CC0)...'
    Get-PinnedRepo 'vcsl' 'https://github.com/sgossner/VCSL.git' '7f9e4b50cf48d03092cbcb8091c77bc67cd81409' (Join-Path $CacheDir 'need-vcsl.txt')
  }
  'steel' {
    Write-Host 'Fetching jSteelDrum (CC0/Unlicense)...'
    Get-PinnedRepo 'steel' 'https://github.com/sfzinstruments/jlearman.SteelDrum.git' 'dc15a36ad69a43b0d240fcbd0cc78fbc61b2b47e'
  }
  'accordion' {
    Write-Host 'Fetching FreePats accordion (CC0)...'
    Get-PinnedRepo 'accordion' 'https://github.com/freepats/button-accordion-HN.git' 'd70d16456fd99305d1c24c612b205ab38846eb0f'
  }
  'fluid' {
    Write-Host 'Fetching FluidR3 GM (MIT)...'
    $tar = Join-Path $CacheDir 'fluid.tar.gz'
    $sha = '2621acaa1c78e4abdb24bdd163230cc577e61276936d6aa6e3180582142f0343'
    if (-not (Test-Path $tar) -or (Get-FileHash $tar -Algorithm SHA256).Hash -ne $sha) {
      curl.exe -fsSL --retry 3 -o $tar 'https://deb.debian.org/debian/pool/main/f/fluid-soundfont/fluid-soundfont_3.1.orig.tar.gz'
      Assert-Native 'Downloading FluidR3'
      if ((Get-FileHash $tar -Algorithm SHA256).Hash -ne $sha) { throw 'FluidR3 checksum mismatch.' }
    }
    & "$env:SystemRoot\System32\tar.exe" -xzf $tar -C $CacheDir
    Assert-Native 'Extracting FluidR3'
  }
  'gleitz' {
    Write-Host 'Fetching MusyngKite koto (CC-BY-SA 3.0)...'
    $dir = Join-Path $CacheDir 'gleitz'
    New-Item -ItemType Directory -Force $dir | Out-Null
    foreach ($file in Get-Content (Join-Path $CacheDir 'need-gleitz.txt')) {
      $dst = Join-Path $dir $file
      if (-not (Test-Path $dst)) {
        curl.exe -fsSL --retry 3 -o $dst "https://raw.githubusercontent.com/gleitz/midi-js-soundfonts/gh-pages/MusyngKite/koto-mp3/$file"
        Assert-Native "Downloading $file"
      }
    }
  }
}

python $convertPy build $CacheDir $OutDir $manifest $forceArg
Assert-Native 'Conversion'

if (-not $KeepCache) { Remove-Item -Recurse -Force -Confirm:$false $CacheDir }
