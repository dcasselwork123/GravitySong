<#
.SYNOPSIS
  Downloads and converts the "synths-choir" sampled instrument family to OGG Vorbis.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\instruments\fetch-synths-choir.ps1 [-Force] [-KeepCache]
#>
param(
  [string]$RepoRoot,
  [switch]$Force,
  [switch]$KeepCache
)
$ErrorActionPreference = "Stop"
# Windows PowerShell 5.1 leaves $PSScriptRoot empty in param defaults with -File.
if (-not $RepoRoot) { $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path }

foreach ($tool in "python", "ffmpeg", "ffprobe") {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is required on PATH" }
}
python -c "import numpy"
if ($LASTEXITCODE -ne 0) { throw "Python package numpy is required" }

$out = Join-Path $RepoRoot "public\samples\lib\synths-choir"
$cache = Join-Path $RepoRoot "tools\instruments\.cache\synths-choir"
$manifest = Join-Path $PSScriptRoot "manifest-synths-choir.json"
New-Item -ItemType Directory -Force $out, $cache | Out-Null

$code = @'
import json, os, re, struct, subprocess, sys, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np

OUT, CACHE, MANIFEST, FORCE = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] == "1"
SR = 44100
NAMES = ["c", "db", "d", "eb", "e", "f", "gb", "g", "ab", "a", "bb", "b"]
RAW = "https://raw.githubusercontent.com/"
SF2_URL = "https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2"
VCSL = "sgossner/VCSL/7f9e4b50cf48d03092cbcb8091c77bc67cd81409/Electrophones/TX81Z/Clavisynth/"
GLEITZ = "gleitz/midi-js-soundfonts/gh-pages/FluidR3_GM/fx_3_crystal-mp3/"

# bank: (repo, commit, sfz file, options). decay = time constant of a baked percussive envelope.
FREEPATS = {
  "choir_synth": ("synth-pad-choir", "b801f7fc3eee44f575cd480750aea4f6a16a07a9", "SynthPadChoir 20200516.sfz", dict(secs=10)),
  "synth_pad_warm": ("synth-strings-2", "1f4f3ba29bcbbb182fa9843f3e3acb463155e9aa", "SynthStrings2 20200528.sfz", dict(secs=10, af="lowpass=f=1500:p=2")),
  "synth_pad_glass": ("synth-pad-bowed", "1646e448ff4cfa966496af3e07a68d7778c85d58", "SynthPadBowed 20190719.sfz", dict(secs=12)),
  "synth_pad_sweep": ("sweep-pad", "ed3e294fcec8c3ea3ec84471f8c7a75bc09eba04", "SweepPad 20190813.sfz", dict(secs=12)),
  "synth_pad_cinematic": ("synth-soundtrack", "ecfc6372bf5ece4183b81ced3380758d60bcb4d9", "SynthSoundtrack 20200521.sfz", dict(secs=12)),
  "synth_strings": ("synth-strings-1", "c0ecbfd69cc242703c6342fcb3a7ffe8cd493ec7", "SynthStrings1 20200528.sfz", dict(secs=10)),
  "synth_lead": ("synth-square", "6d204b085af42f023770a3add2eeea9f9dbc5f14", "SynthSquare 20200512.sfz", dict(secs=6)),
  "synth_lead_saw": ("synth-bass-lead", "426f32da700c42a4071b5061ee3bb2fc92de0680", "SynthBassLead 20200522.sfz", dict(secs=6)),
  "synth_lead_fifths": ("synth-fifths", "7ee6901252a818c257c387bdf89a0a52cc5cb3fc", "SynthFifths 20200519.sfz", dict(secs=6)),
  "synth_calliope": ("synth-calliope", "b2a14048eeb82c8e6745a94221f1d559e22e2700", "SynthCalliope 20200512.sfz", dict(secs=6)),
  "synth_fantasia": ("new-age", "f277fa2463180f2aee6f481c3d08644533f3ce98", "NewAge 20190730.sfz", dict(secs=10)),
  "synth_arp": ("synth-strings-1", "c0ecbfd69cc242703c6342fcb3a7ffe8cd493ec7", "SynthStrings1 20200528.sfz", dict(secs=1.4, decay=0.22)),
}
SF2_BANKS = {"choir_aahs": (52, dict(secs=9)), "choir_oohs": (53, dict(secs=8))}

def note_name(m): return NAMES[m % 12] + str(m // 12 - 1)

def note_midi(s):
  if s.isdigit(): return int(s)
  m = re.fullmatch(r"([A-Ga-g])([#b]?)(-?\d)", s)
  return (int(m[3]) + 1) * 12 + NAMES.index(m[1].lower()) + {"#": 1, "b": -1, "": 0}[m[2]]

def fetch(url):
  path = os.path.join(CACHE, re.sub(r"[^\w.-]", "_", url.split("://")[1]))
  if not os.path.exists(path):
    for attempt in range(4):
      try:
        urllib.request.urlretrieve(url, path + ".part")
        break
      except OSError:
        if attempt == 3: raise
    os.replace(path + ".part", path)
  return path

def raw(path): return fetch(RAW + urllib.parse.quote(path))

def run(args, data=None):
  return subprocess.run(["ffmpeg", "-v", "error", "-y"] + args, input=data, stdout=subprocess.PIPE, check=True).stdout

def decode(path):
  info = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=channels,sample_rate", "-of", "json", path]))["streams"][0]
  x = np.frombuffer(run(["-i", path, "-f", "f32le", "-"]), np.float32).reshape(-1, info["channels"])
  return x, int(info["sample_rate"])

def pipe(x, rate, extra):
  ch = str(x.shape[1])
  raw_out = run(["-f", "f32le", "-ar", str(rate), "-ac", ch, "-i", "-"] + extra + ["-ar", str(SR), "-f", "f32le", "-"], x.astype(np.float32).tobytes())
  return np.frombuffer(raw_out, np.float32).reshape(-1, x.shape[1])

def resample(x, rate, cents=0):
  rate = round(rate * 2 ** (cents / 1200))
  return x if rate == SR else pipe(x, rate, [])

def unroll(x, start, end, frames):
  parts, n = [x[:end]], end
  while n < frames:
    parts.append(x[start:end])
    n += end - start
  return np.concatenate(parts)[:frames]

def finish(x, bank, midi, secs, af=None, decay=None):
  path = os.path.join(OUT, bank, note_name(midi) + ".ogg")
  if af: x = pipe(x, SR, ["-af", af])
  # -60 dB relative to peak keeps soft choir/pad onsets intact.
  level = np.abs(x).max(axis=1)
  first = max(0, int(np.argmax(level > level.max() * 1e-3)) - 32)
  x = x[first:first + int(secs * SR)].astype(np.float64)
  if decay: x *= np.exp(-np.arange(len(x)) / SR / decay)[:, None]
  x[:32] *= np.linspace(0, 1, 32)[:, None]
  fade = min(int(0.6 * SR), len(x) // 4)
  x[-fade:] *= (0.5 + 0.5 * np.cos(np.linspace(0, np.pi, fade)))[:, None]
  win = int(0.1 * SR)
  total = np.concatenate([[0], np.cumsum((x ** 2).mean(axis=1))])
  rms = np.sqrt((total[win:] - total[:-win]).max() / win)
  x *= min(10 ** (-14 / 20) / rms, 10 ** (-1.5 / 20) / np.abs(x).max())
  os.makedirs(os.path.dirname(path), exist_ok=True)
  run(["-f", "f32le", "-ar", str(SR), "-ac", str(x.shape[1]), "-i", "-", "-c:a", "libvorbis", "-q:a", "5", "-f", "ogg", path + ".part"], x.astype(np.float32).tobytes())
  os.replace(path + ".part", path)

def sfz_regions(text):
  text = re.sub(r"//.*", "", text)
  for block in text.split("<region>")[1:]:
    yield dict(re.findall(r"(\w+)=(.+?)(?=\s+\w+=|\s*$)", block.split("<group>")[0], re.M))

def build_freepats(bank):
  repo, sha, sfz, opt = FREEPATS[bank]
  base = f"freepats/{repo}/{sha}/"
  notes = {}
  with open(raw(base + sfz), encoding="utf-8") as f:
    for r in sfz_regions(f.read()): notes.setdefault(note_midi(r["pitch_keycenter"]), []).append(r)
  def one(midi):
    chans = []
    for r in sorted(notes[midi], key=lambda r: float(r.get("pan", 0))):
      x, sr = decode(raw(base + r["sample"].replace("\\", "/")))
      x = unroll(x, int(r["loop_start"]), int(r["loop_end"]) + 1, int((opt["secs"] + 1) * sr))
      chans.append(resample(x, sr, float(r.get("tune", 0))))
    n = min(map(len, chans))
    finish(np.concatenate([c[:n] for c in chans], axis=1), bank, midi, **opt)
  return one, list(notes)

def sf2_chunks(data, a, b, out):
  while a < b:
    k, n = data[a:a + 4].decode("latin1"), struct.unpack("<I", data[a + 4:a + 8])[0]
    if k in ("RIFF", "LIST"): sf2_chunks(data, a + 12, a + 8 + n, out)
    else: out[k] = memoryview(data)[a + 8:a + 8 + n]
    a += 8 + n + (n & 1)
  return out

def build_sf2(bank):
  prog, opt = SF2_BANKS[bank]
  with open(fetch(SF2_URL), "rb") as f: data = f.read()
  c = sf2_chunks(data, 0, len(data), {})
  table = lambda k, f: list(struct.iter_unpack(f, c[k]))
  phdr, pbag, pgen = table("phdr", "<20sHHHIII"), table("pbag", "<HH"), table("pgen", "<Hh")
  inst, ibag, igen = table("inst", "<20sH"), table("ibag", "<HH"), table("igen", "<Hh")
  shdr = table("shdr", "<20sIIIIIBbHH")
  zones = lambda bag, gen, a, b: [dict(gen[bag[i][0]:bag[i + 1][0]]) for i in range(a, b)]
  p = next(i for i, h in enumerate(phdr) if h[1] == prog and h[2] == 0)
  notes = {}
  # SF2 generator ids: 41 instrument, 53 sampleID, 58 overridingRootKey, 17 pan.
  for pz in zones(pbag, pgen, phdr[p][3], phdr[p + 1][3]):
    if 41 not in pz: continue
    for z in zones(ibag, igen, inst[pz[41]][1], inst[pz[41] + 1][1]):
      if 53 not in z: continue
      h = shdr[z[53]]
      notes.setdefault(z.get(58, h[6]), []).append((z.get(17, 0), h))
  def one(midi):
    chans = []
    for _, (_, start, end, ls, le, sr, _, cents, _, _) in sorted(notes[midi], key=lambda t: t[0]):
      x = np.frombuffer(c["smpl"][start * 2:end * 2], "<i2").astype(np.float32)[:, None] / 32768
      chans.append(resample(unroll(x, ls - start, le - start, int((opt["secs"] + 1) * sr)), sr, cents))
    n = min(map(len, chans))
    finish(np.concatenate([x[:n] for x in chans], axis=1), bank, midi, **opt)
  return one, list(notes)

def build_pluck(bank):
  # VCSL labels this patch two octaves low: "C0" sounds at MIDI 36.
  notes = {36 + 12 * o + s: f"{n}{o}" for o in range(7) for s, n in ((0, "C"), (4, "E"), (8, "G#")) if o < 6 or n == "C"}
  def one(midi):
    x, sr = decode(raw(VCSL + f"Clavisynth_{notes[midi]}_vl3.wav"))
    finish(resample(x, sr), bank, midi, secs=4)
  return one, list(notes)

def build_bell(bank):
  def one(midi):
    n = note_name(midi)
    x, sr = decode(raw(GLEITZ + n[0].upper() + n[1:] + ".mp3"))
    finish(resample(x, sr), bank, midi, secs=3.1)
  return one, list(range(36, 97, 3))

BUILDERS = {**{b: build_sf2 for b in SF2_BANKS}, **{b: build_freepats for b in FREEPATS}, "synth_pluck": build_pluck, "synth_bell": build_bell}

done = {}
if os.path.exists(os.path.join(OUT, "strudel.json")):
  with open(os.path.join(OUT, "strudel.json")) as f: done = json.load(f)
mapping = {"_base": "/samples/lib/synths-choir/"}
for bank, build in BUILDERS.items():
  if not FORCE and bank in done and all(os.path.exists(os.path.join(OUT, f)) for f in done[bank].values()):
    mapping[bank] = done[bank]
    print("skip", bank)
    continue
  one, midis = build(bank)
  midis.sort()
  todo = [m for m in midis if FORCE or not os.path.exists(os.path.join(OUT, bank, note_name(m) + ".ogg"))]
  with ThreadPoolExecutor(8) as pool: list(pool.map(one, todo))
  mapping[bank] = {note_name(m): f"{bank}/{note_name(m)}.ogg" for m in midis}
  print("built", bank, len(todo), "of", len(midis), flush=True)

banks = [b for b in mapping if b != "_base"]
def broken(f):
  p = os.path.join(OUT, f)
  return not os.path.exists(p) or os.path.getsize(p) <= 1024 or subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-i", p, "-f", "null", "-"], capture_output=True).returncode != 0
bad = [f for b in banks for f in mapping[b].values() if broken(f)]
if bad: sys.exit("verification failed: " + ", ".join(bad))
with open(os.path.join(OUT, "strudel.json"), "w") as f: json.dump(mapping, f, indent=2)

def size(bs): return sum(os.path.getsize(os.path.join(OUT, f)) for b in bs for f in mapping[b].values())
def lib(name, license, url, bs, credit):
  return dict(name=name, license=license, sourceUrl=url, attribution=credit, sizeBytes=size(bs), instruments=bs)
libs = [lib("MuseScore_General SoundFont (FluidR3 choir recordings)", "MIT", SF2_URL, list(SF2_BANKS),
  "Copyright (c) 2000-2002, 2008 Frank Wen; mono version copyright (c) 2014-17 Michael Cowgill; MuseScore_General adaptation copyright (c) 2018-19 S. Christian Collins")]
repos = {}
for b, entry in FREEPATS.items(): repos.setdefault(entry[0], []).append(b)
libs += [lib("FreePats " + r, "CC0-1.0", "https://github.com/freepats/" + r, bs, "FreePats project") for r, bs in repos.items()]
libs.append(lib("VCSL - Yamaha TX81Z Clavisynth", "CC0-1.0", "https://github.com/sgossner/VCSL/tree/master/Electrophones/TX81Z/Clavisynth", ["synth_pluck"], "Versilian Studios"))
libs.append(lib("FluidR3_GM fx_3_crystal (midi-js-soundfonts render)", "CC-BY-3.0", "https://github.com/gleitz/midi-js-soundfonts/tree/gh-pages/FluidR3_GM/fx_3_crystal-mp3", ["synth_bell"], "Frank Wen (FluidR3); rendered by Benjamin Gleitzman"))
count = sum(len(mapping[b]) for b in banks)
with open(MANIFEST, "w") as f:
  json.dump(dict(family="synths-choir", libraries=libs, totalSizeBytes=size(banks), sampleCount=count, bankCount=len(banks)), f, indent=2)
  f.write("\n")
with open(os.path.join(OUT, "LICENSES.txt"), "w") as f:
  for l in libs: f.write("{name}\n  License: {license}\n  Source: {sourceUrl}\n  Credit: {attribution}\n\n".format(**l))
print(f"verified {count} samples in {len(banks)} banks, {size(banks) / 1e6:.1f} MB")
'@

$py = Join-Path $cache "build.py"
Set-Content -Path $py -Value $code -Encoding utf8
python $py $out $cache $manifest ([int][bool]$Force)
if ($LASTEXITCODE -ne 0) { throw "Build failed" }
if (-not $KeepCache) { Remove-Item -Recurse -Force $cache -Confirm:$false }
