// Dual-mode intent parser: Rich local NLP engine + Full-control Gemini API (gemini-helium)

import { MOOD_PROGRESSIONS, STYLE_PRESETS, parseChordSymbol, inferKeyFromProgression } from "./musicTheory.js";

const SYSTEM_PROMPT = `You are the live-coding music producer brain of Helium Disco Studio.
Translate ANY user creative request—making the song better, worse, cursed, sad, epic, lo-fi, funky, underwater, weird, changing individual drum hits, basslines, synth waveforms, filters, distortion, bitcrush, detune, sidechain, tempo, chords, turning anything on/off—into a JSON object with a "intents" array.

Respond ONLY with valid JSON: { "intents": [ ... ], "summary": "brief description of what changed" }

Available actions:
- { "action": "compose.set_style", "style": "disco"|"funk"|"synthwave"|"house"|"chill"|"trap" }
- { "action": "compose.set_tempo", "bpm": 70..180 }
- { "action": "compose.set_swing", "swing": 0..0.4 }
- { "action": "compose.set_humanize", "amount": 0..1 }
- { "action": "compose.set_transpose", "semitones": -12..12 }
- { "action": "compose.set_progression", "key": "D minor", "chords": [{ "symbol": "Dm7", "bars": 2 }, ...] }
- { "action": "compose.set_drums", "drums": { "kick": [16 bits], "snare": [16 bits], "openHat": [16 bits], "closedHat": [16 bits] } }
- { "action": "compose.set_chord_pattern", "pattern": [16 bits] }
- { "action": "compose.set_bass_pattern", "pattern": [16 entries of null OR { "off": semitoneOffset, "vel": 0.4..1, "len": 0.5..3 }] }
- { "action": "compose.generate_lead", "enabled": boolean, "arpMode": "disco"|"up"|"down"|"random"|"chaos"|"sparse" }
- { "action": "drum.part", "part": "kick"|"snare"|"openHat"|"closedHat", "enabled": boolean }
- { "action": "synth.set_wave", "target": "polyWave"|"bassWave"|"leadWave", "wave": "sawtooth"|"square"|"triangle"|"sine" }
- { "action": "instrument.enable", "inst": "poly_synth"|"organ"|"bass"|"drums"|"lead", "enabled": boolean }
- { "action": "mixer.set_volume", "inst": "poly_synth"|"organ"|"bass"|"drums"|"lead", "volume": 0..1 }
- { "action": "mixer.mute", "inst": "poly_synth"|"organ"|"bass"|"drums"|"lead", "muted": boolean }
- { "action": "mixer.solo", "inst": "poly_synth"|"organ"|"bass"|"drums"|"lead" }
- { "action": "fx.leslie", "enabled": boolean, "speed": "slow"|"fast" }
- { "action": "fx.phaser", "enabled": boolean, "depth": 0..1 }
- { "action": "fx.reverb", "amount": 0..0.9 }
- { "action": "fx.delay", "amount": 0..0.7 }
- { "action": "fx.filter", "cutoff": 140..18000, "resonance": 0.5..14, "filterType": "lowpass"|"highpass" }
- { "action": "fx.drive", "amount": 0..1 }
- { "action": "fx.crush", "amount": 0..1 }
- { "action": "fx.detune", "cents": 0..160 }
- { "action": "fx.sidechain", "amount": 0..1 }
- { "action": "state.reset" }
- { "action": "state.undo" }
- { "action": "lead.clear" }
- { "action": "transport.play" }
- { "action": "transport.stop" }

Be bold and creative—when the user asks for big vibes ("worse", "cursed", "underwater", "stadium anthem", "minimal techno", "broken speaker"), combine multiple DSP + pattern + chord + tempo intents so the difference is unmistakable!`;

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function extractChordsFromText(text) {
  const s = text
    .replace(/\./g, " ")
    .replace(/\bflat\b/gi, "b")
    .replace(/\bsharp\b/gi, "#")
    .replace(/\bmajor\s*7(th)?\b/gi, "maj7")
    .replace(/\bmajor\s*9(th)?\b/gi, "maj9")
    .replace(/\bminor\s*7(th)?\b/gi, "m7")
    .replace(/\bminor\s*9(th)?\b/gi, "m9")
    .replace(/\bminor\b/gi, "m")
    .replace(/\bmajor\b/gi, "")
    .replace(/\bdominant\s*7(th)?\b/gi, "7")
    .replace(/\bdiminished\b/gi, "dim")
    .replace(/\bsuspended\s*4\b/gi, "sus4")
    .replace(/\bsuspended\s*2\b/gi, "sus2")
    .replace(/\s+/g, " ")
    .trim();

  const hasChordCue = /\b(chord|progression|into|then|bar|bars|maj7|maj9|m7|m9|dm|fm|am|em|cm|gm|bm|7|9)\b/i.test(s) ||
    /→|->/.test(text);
  if (!hasChordCue) return [];

  const normalizedForScan = s
    .replace(
      /\b([a-g])(\s*)(#|b)?(\s*)(maj9|maj7|m7b5|m9|m7|m6|dim7|dim|aug|sus4|sus2|add9|7|9|m)\b/gi,
      (_, letter, _sp1, acc, _sp2, q) => `${letter.toUpperCase()}${acc || ""}${q}`
    )
    .replace(
      /\b(into|then|to|chords?|progression)\s+([a-g])(?=\s|$|,|→|-)/gi,
      (_, cue, letter) => `${cue} ${letter.toUpperCase()}`
    );

  const regex = /(?:^|[\s,→>-])([A-G](?:#|b)?)\s*(maj9|maj7|min7|m7b5|m9|m7|m6|m|dim7|dim|aug|sus4|sus2|add9|9|7|6)?(?:\s*[,]?\s*(?:for\s*)?(\d+)\s*bars?)?(?=$|[\s,→>-]|\binto\b|\bthen\b|\bto\b)/g;
  const chords = [];
  let match;

  while ((match = regex.exec(normalizedForScan)) !== null) {
    const rawNote = match[1];
    const quality = match[2] || "";
    const bars = match[3] ? Math.max(1, Math.min(8, parseInt(match[3], 10))) : 1;
    if (rawNote === "A" && !quality && !match[3]) {
      const before = normalizedForScan.slice(Math.max(0, match.index - 10), match.index + 1).toLowerCase();
      if (!/(into|then|to|,|→|>)\s*$/.test(before)) continue;
    }
    const parsed = parseChordSymbol(`${rawNote}${quality}`);
    chords.push({ symbol: parsed.symbol, bars });
  }

  return chords.length >= 2 || (chords.length === 1 && /\bchord|progression\b/i.test(text)) ? chords : [];
}

function detectInstrument(lower) {
  if (/\borgan|hammond|keys|keyboard\b/.test(lower)) return "organ";
  if (/\bbass|bassline|sub\b/.test(lower)) return "bass";
  if (/\bdrum|beat|percussion\b/.test(lower)) return "drums";
  if (/\blead|melody|sparkl|arp|arpeggio|solo synth\b/.test(lower)) return "lead";
  if (/\bchord|pad|poly|synth|harmony\b/.test(lower)) return "poly_synth";
  return null;
}

function isNegated(lower, termRegex) {
  const src = `(?:${termRegex.source})`;
  const before = new RegExp(`\\b(?:no|off|mute|drop|remove|cut|kill|stop|disable|without|turn\\s+off|take\\s+out|get\\s+rid\\s+of)\\b(?:(?!\\b(?:and|but|then|with)\\b)[^,.;]){0,18}${src}`, "i");
  const after = new RegExp(`${src}(?:(?!\\b(?:and|but|then|with)\\b)[^,.;]){0,10}\\b(?:off|muted|out|gone|down\\s+to\\s+zero)\\b`, "i");
  return before.test(lower) || after.test(lower);
}

export function parseLocalIntent(transcript, currentState) {
  const text = String(transcript || "").trim();
  const lower = text.toLowerCase();
  const intents = [];

  // Undo / Redo / Reset
  if (/\bundo|go back|revert|last version\b/.test(lower)) {
    return { source: "local", intents: [{ action: "state.undo" }], summary: "Undid last change" };
  }
  if (/\breset|start over|default|normal|fix it|make it normal|back to clean\b/.test(lower)) {
    return { source: "local", intents: [{ action: "state.reset" }], summary: "Reset studio to clean disco default" };
  }

  // Transport
  if (/^\s*(stop|pause|halt|silence|freeze)\s*$/.test(lower) || /\bpause\s+(the\s+)?(music|song|track|beat)\b|\bstop\s+(playing|the\s+music|the\s+song|everything)\b/.test(lower)) {
    intents.push({ action: "transport.stop" });
  } else if (/^\s*(play|start|go|resume|drop it|unpause)\b/.test(lower)) {
    intents.push({ action: "transport.play" });
  }

  // Turn EVERYTHING on / off
  if (/\b(turn\s+off\s+everything|mute\s+everything|kill\s+everything|all\s+off|drop\s+everything|nothing\s+playing)\b/.test(lower)) {
    for (const inst of ["poly_synth", "organ", "bass", "drums", "lead"]) {
      intents.push({ action: "mixer.mute", inst, muted: true });
    }
    return { source: "local", intents, summary: "Muted all channels" };
  }
  if (/\b(turn\s+(on|up)\s+everything|all\s+on|everything\s+on|unmute\s+all|unsolo|all\s+tracks|bring\s+everything|full\s+band)\b/.test(lower)) {
    for (const inst of ["poly_synth", "organ", "bass", "drums", "lead"]) {
      intents.push({ action: "instrument.enable", inst, enabled: true });
      intents.push({ action: "mixer.mute", inst, muted: false });
    }
    intents.push({ action: "drum.part", part: "kick", enabled: true });
    intents.push({ action: "drum.part", part: "snare", enabled: true });
    intents.push({ action: "drum.part", part: "openHat", enabled: true });
    intents.push({ action: "drum.part", part: "closedHat", enabled: true });
    intents.push({ action: "transport.play" });
  }

  // Dramatic "WORSE / CURSED / BROKEN / UGLY / DRUNK / CHAOS" transformations!
  if (/\b(worse|terrible|bad|ugly|cursed|horrible|awful|ruin|destroy|trash|garbage|cursed|broken|scuffed|haunted|nightmare)\b/.test(lower)) {
    intents.push({ action: "fx.detune", cents: 85 });
    intents.push({ action: "fx.crush", amount: 0.72 });
    intents.push({ action: "fx.drive", amount: 0.65 });
    intents.push({ action: "compose.set_humanize", amount: 0.85 });
    intents.push({ action: "compose.set_swing", swing: 0.34 });
    const weird = pickRandom(MOOD_PROGRESSIONS.weird);
    intents.push({ action: "compose.set_progression", key: weird.key, chords: weird.chords });
    intents.push({ action: "compose.generate_lead", enabled: true, arpMode: "chaos" });
    intents.push({ action: "transport.play" });
  }

  // Dramatic "BETTER / CLEANER / POLISHED / PRETTIER / AMAZING" transformations!
  if (/\b(better|nicer|prettier|cleaner|clean\s+up|polish|studio\s+quality|hit|banger|fire|amazing|good|beautiful|smooth|crisp|lush|rich)\b/.test(lower)) {
    intents.push({ action: "fx.detune", cents: 0 });
    intents.push({ action: "fx.crush", amount: 0 });
    intents.push({ action: "fx.drive", amount: 0.08 });
    intents.push({ action: "compose.set_humanize", amount: 0.08 });
    intents.push({ action: "fx.filter", cutoff: 18000, resonance: 0.9, filterType: "lowpass" });
    intents.push({ action: "fx.sidechain", amount: 0.48 });
    intents.push({ action: "fx.reverb", amount: 0.38 });
    intents.push({ action: "fx.delay", amount: 0.24 });
    intents.push({ action: "instrument.enable", inst: "poly_synth", enabled: true });
    intents.push({ action: "instrument.enable", inst: "bass", enabled: true });
    intents.push({ action: "instrument.enable", inst: "drums", enabled: true });
    intents.push({ action: "compose.generate_lead", enabled: true, arpMode: "disco" });
    intents.push({ action: "transport.play" });
  }

  // Out of tune / Drunk / Tape warble / In tune
  if (/\b(out of tune|detune|warble|wobbly|drunk|sloppy|off beat|untuned|wonky)\b/.test(lower)) {
    intents.push({ action: "fx.detune", cents: /\bdrunk|very|super|way\b/.test(lower) ? 110 : 55 });
    intents.push({ action: "compose.set_humanize", amount: /\bdrunk|sloppy|off beat\b/.test(lower) ? 0.78 : 0.35 });
  } else if (/\b(in tune|tight|quantize|on beat|lock in|straight)\b/.test(lower)) {
    intents.push({ action: "fx.detune", cents: 0 });
    intents.push({ action: "compose.set_humanize", amount: 0 });
    intents.push({ action: "compose.set_swing", swing: 0.02 });
  }

  // Lo-fi / Bitcrush / Crunchy / Vintage / Clean
  if (/\b(lo-?fi|bitcrush|crush|crunchy|8-?bit|pixel|crispy|crusty|degrade|dusty|old tape|cassette|vinyl)\b/.test(lower)) {
    intents.push({ action: "fx.crush", amount: /\b8-?bit|heavy|super|extreme\b/.test(lower) ? 0.75 : 0.45 });
    intents.push({ action: "fx.filter", cutoff: 2600, resonance: 1.5, filterType: "lowpass" });
    intents.push({ action: "fx.detune", cents: 18 });
  }

  // Distortion / Drive / Dirty / Fuzzy / Filthy
  if (/\b(distort|distortion|drive|overdrive|fuzz|fuzzy|dirty|filthy|gritty|aggressive|heavy|crunch|harsh|saturated|loud)\b/.test(lower)) {
    intents.push({ action: "fx.drive", amount: /\bextreme|max|super|filthy|fuzz\b/.test(lower) ? 0.85 : 0.5 });
  } else if (/\b(no\s+distortion|undistort|clean\s+signal|soft\s+tone|no\s+drive|no\s+crush)\b/.test(lower)) {
    intents.push({ action: "fx.drive", amount: 0 });
    intents.push({ action: "fx.crush", amount: 0 });
  }

  // Filter: Underwater / Muffled / Radio / Telephone / Bright
  if (/\b(underwater|muffled|submerged|deep|dark\s+filter|warm\s+filter|muddy|far\s+away)\b/.test(lower)) {
    intents.push({ action: "fx.filter", cutoff: /\bvery|deep|underwater\b/.test(lower) ? 420 : 850, resonance: 2.8, filterType: "lowpass" });
  } else if (/\b(radio|telephone|phone|tinny|thin|am\s+radio)\b/.test(lower)) {
    intents.push({ action: "fx.filter", cutoff: 950, resonance: 2.2, filterType: "highpass" });
    intents.push({ action: "fx.drive", amount: 0.25 });
  } else if (/\b(bright|brighter|open\s+filter|airy|clear|normal\s+filter|sparkly|crisp\s+highs)\b/.test(lower)) {
    intents.push({ action: "fx.filter", cutoff: 18000, resonance: 0.8, filterType: "lowpass" });
  }

  // Sidechain / Pumping / Daft Punk
  if (/\b(sidechain|pump|pumping|ducking|daft\s+punk|french\s+house)\b/.test(lower)) {
    const off = /\b(no|off|stop|remove)\s+(sidechain|pump|pumping)\b/.test(lower);
    intents.push({ action: "fx.sidechain", amount: off ? 0 : 0.78 });
    if (!off) intents.push({ action: "drum.part", part: "kick", enabled: true });
  }

  // Transpose / Pitch Up / Down
  const transMatch = lower.match(/\btranspose\s*(?:up|by|to)?\s*([+-]?\d{1,2})\b/);
  if (transMatch) {
    intents.push({ action: "compose.set_transpose", semitones: Math.max(-12, Math.min(12, parseInt(transMatch[1], 10))) });
  } else if (/\b(pitch\s+up|higher|octave\s+up|brighter\s+key|up\s+an?\s+octave|chipmunk)\b/.test(lower)) {
    const cur = currentState.transpose || 0;
    const step = /\boctave|chipmunk\b/.test(lower) ? 12 : 3;
    intents.push({ action: "compose.set_transpose", semitones: Math.min(12, cur + step) });
  } else if (/\b(pitch\s+down|lower\s+pitch|octave\s+down|down\s+an?\s+octave|deeper|slowed\s+and\s+reverbed)\b/.test(lower)) {
    const cur = currentState.transpose || 0;
    const step = /\boctave\b/.test(lower) ? 12 : 3;
    intents.push({ action: "compose.set_transpose", semitones: Math.max(-12, cur - step) });
    if (/slowed\s+and\s+reverbed/.test(lower)) {
      intents.push({ action: "compose.set_tempo", bpm: Math.max(72, currentState.bpm - 24) });
      intents.push({ action: "fx.reverb", amount: 0.72 });
    }
  }

  // Moods → real progression + vibe changes
  for (const mood of ["sad", "happy", "dark", "jazzy", "epic", "weird"]) {
    const regex = new RegExp(`\\b(${mood}${mood === "happy" ? "|uplifting|joyful|cheerful|sunny" : mood === "sad" ? "|melancholy|cry|emotional|depressing|lonely" : mood === "dark" ? "|moody|sinister|evil|spooky|villain" : mood === "jazzy" ? "|jazz|neo-?soul|sophisticated" : mood === "epic" ? "|cinematic|heroic|stadium|anthem" : "|strange|crazy|alien|bizarre"})\\b`, "i");
    if (regex.test(lower)) {
      const prog = pickRandom(MOOD_PROGRESSIONS[mood]);
      intents.push({ action: "compose.set_progression", key: prog.key, chords: prog.chords });
      if (mood === "sad") {
        intents.push({ action: "compose.set_tempo", bpm: 88 });
        intents.push({ action: "fx.reverb", amount: 0.62 });
        intents.push({ action: "synth.set_wave", target: "polyWave", wave: "triangle" });
      } else if (mood === "dark") {
        intents.push({ action: "fx.filter", cutoff: 1400, resonance: 2.2, filterType: "lowpass" });
        intents.push({ action: "fx.drive", amount: 0.28 });
      } else if (mood === "happy") {
        intents.push({ action: "fx.filter", cutoff: 18000, resonance: 0.8, filterType: "lowpass" });
        intents.push({ action: "fx.detune", cents: 0 });
      } else if (mood === "epic") {
        intents.push({ action: "fx.reverb", amount: 0.58 });
        intents.push({ action: "fx.sidechain", amount: 0.55 });
        intents.push({ action: "instrument.enable", inst: "lead", enabled: true });
      }
      intents.push({ action: "transport.play" });
      break;
    }
  }

  // Style detection (disco, funk, synthwave, house, chill, trap)
  if (/\bdisco|boogie|studio\s*54|70s\b/.test(lower)) {
    intents.push({ action: "compose.set_style", style: "disco" });
  } else if (/\bfunk|groovy|slap\b/.test(lower)) {
    intents.push({ action: "compose.set_style", style: "funk" });
  } else if (/\bsynthwave|retro|80s|outrun|vapor\b/.test(lower)) {
    intents.push({ action: "compose.set_style", style: "synthwave" });
  } else if (/\bhouse|club|techno|rave|four on the floor\b/.test(lower)) {
    intents.push({ action: "compose.set_style", style: "house" });
  } else if (/\bchill|ambient|mellow|calm|slow jam\b/.test(lower)) {
    intents.push({ action: "compose.set_style", style: "chill" });
  } else if (/\btrap|hip-?hop|rap|808\b/.test(lower)) {
    intents.push({ action: "compose.set_style", style: "trap" });
  }

  // Drum groove modifiers: halftime / double time / minimal / chaotic
  if (/\bhalf[\s-]?time\b/.test(lower)) {
    intents.push({
      action: "compose.set_drums",
      drums: {
        kick: [1,0,0,0, 0,0,0,0, 0,0,1,0, 0,0,0,0],
        snare: [0,0,0,0, 0,0,0,0, 1,0,0,0, 0,0,0,0],
        openHat: [0,0,0,0, 0,0,1,0, 0,0,0,0, 0,0,1,0],
        closedHat: [1,0,1,0, 1,0,1,0, 1,0,1,0, 1,0,1,0]
      }
    });
  } else if (/\bdouble[\s-]?time|busy\s+drums|fast\s+hats|crazy\s+drums\b/.test(lower)) {
    intents.push({
      action: "compose.set_drums",
      drums: {
        kick: [1,0,1,0, 1,0,0,1, 1,0,1,0, 1,0,0,1],
        snare: [0,0,0,0, 1,0,0,1, 0,0,0,0, 1,0,1,0],
        openHat: [0,1,0,1, 0,1,0,1, 0,1,0,1, 0,1,0,1],
        closedHat: [1,1,1,1, 1,1,1,1, 1,1,1,1, 1,1,1,1]
      }
    });
  } else if (/\bminimal|sparse|strip\s+back|simple\s+beat\b/.test(lower)) {
    intents.push({
      action: "compose.set_drums",
      drums: {
        kick: [1,0,0,0, 1,0,0,0, 1,0,0,0, 1,0,0,0],
        snare: [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0],
        openHat: [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0],
        closedHat: [0,0,1,0, 0,0,1,0, 0,0,1,0, 0,0,1,0]
      }
    });
  }

  // Individual drum part toggles
  if (/\bkick\b/.test(lower)) {
    intents.push({ action: "drum.part", part: "kick", enabled: !isNegated(lower, /\bkick\b/) });
  }
  if (/\bsnare|clap\b/.test(lower)) {
    intents.push({ action: "drum.part", part: "snare", enabled: !isNegated(lower, /\bsnare|clap\b/) });
  }
  if (/\bhi-?hats?|hats?\b/.test(lower)) {
    const on = !isNegated(lower, /\bhi-?hats?|hats?\b/);
    intents.push({ action: "drum.part", part: "openHat", enabled: on });
    intents.push({ action: "drum.part", part: "closedHat", enabled: on });
  }

  // Synth waveforms
  if (/\bsquare\s+(bass|acid)\b|\bacid\s+bass\b/.test(lower)) {
    intents.push({ action: "synth.set_wave", target: "bassWave", wave: "square" });
    intents.push({ action: "instrument.enable", inst: "bass", enabled: true });
    intents.push({ action: "fx.drive", amount: 0.35 });
  } else if (/\bsine\s+bass|sub\s+bass|smooth\s+bass\b/.test(lower)) {
    intents.push({ action: "synth.set_wave", target: "bassWave", wave: "sine" });
    intents.push({ action: "instrument.enable", inst: "bass", enabled: true });
  } else if (/\btriangle\s+(chord|pad|synth)\b|\bsoft\s+(chord|pad)\b/.test(lower)) {
    intents.push({ action: "synth.set_wave", target: "polyWave", wave: "triangle" });
  } else if (/\bsquare\s+(chord|lead|synth)\b|\bchiptune|gameboy|retro\s+synth\b/.test(lower)) {
    intents.push({ action: "synth.set_wave", target: "leadWave", wave: "square" });
    intents.push({ action: "synth.set_wave", target: "polyWave", wave: "square" });
  }

  // Swing
  if (/\bswing|bouncy|shuffled|shuffle\b/.test(lower)) {
    intents.push({ action: "compose.set_swing", swing: /\bno\s+swing|straight\b/.test(lower) ? 0 : /\bhard|heavy|lot|max\b/.test(lower) ? 0.3 : 0.18 });
  }

  // BPM / Tempo
  const bpmMatch = lower.match(/\b(\d{2,3})\s*bpm\b/) || lower.match(/\b(?:tempo|bpm|speed)\s*(?:to|at|=)?\s*(\d{2,3})\b/);
  if (bpmMatch) {
    intents.push({ action: "compose.set_tempo", bpm: Math.max(70, Math.min(180, parseInt(bpmMatch[1], 10))) });
  } else if (/\b(faster|speed\s*it?\s*up|upbeat|quicker|hype)\b/.test(lower)) {
    intents.push({ action: "compose.set_tempo", bpm: Math.min(180, currentState.bpm + 12) });
  } else if (/\b(slower|slow\s*it?\s*down|laid\s*back|chill\s+out)\b/.test(lower)) {
    intents.push({ action: "compose.set_tempo", bpm: Math.max(70, currentState.bpm - 12) });
  }

  // Explicit chords / Progression
  const chords = extractChordsFromText(text);
  if (chords.length > 0) {
    intents.push({ action: "compose.set_progression", chords, key: inferKeyFromProgression(chords) });
    intents.push({ action: "instrument.enable", inst: "poly_synth", enabled: true });
    intents.push({ action: "transport.play" });
  } else if (/\b(random|new|different)\s+(chords|progression)\b/.test(lower)) {
    const keys = Object.keys(MOOD_PROGRESSIONS);
    const prog = pickRandom(MOOD_PROGRESSIONS[pickRandom(keys)]);
    intents.push({ action: "compose.set_progression", key: prog.key, chords: prog.chords });
    intents.push({ action: "instrument.enable", inst: "poly_synth", enabled: true });
    intents.push({ action: "transport.play" });
  } else if (/\b(chords|harmony|pads?)\b/.test(lower)) {
    const off = isNegated(lower, /\b(chords|harmony|pads?)\b/);
    intents.push({ action: "instrument.enable", inst: "poly_synth", enabled: !off });
    intents.push({ action: "mixer.mute", inst: "poly_synth", muted: off });
    if (!off) intents.push({ action: "transport.play" });
  }

  // Organ + Leslie + Phaser
  if (/\borgan|hammond\b/.test(lower)) {
    const off = isNegated(lower, /\borgan|hammond\b/);
    intents.push({ action: "instrument.enable", inst: "organ", enabled: !off });
    intents.push({ action: "mixer.mute", inst: "organ", muted: off });
    if (!off) intents.push({ action: "transport.play" });
  }

  if (/\bleslie|rotary\b/.test(lower)) {
    const off = isNegated(lower, /\bleslie|rotary\b/);
    const fast = /\bfast|spin|high|quick|wild\b/.test(lower);
    const slow = /\bslow|gentle|chorus\b/.test(lower);
    intents.push({
      action: "fx.leslie",
      enabled: !off,
      speed: fast ? "fast" : slow ? "slow" : currentState.fx.leslieSpeed
    });
    if (!off && !/\borgan\b/.test(lower)) intents.push({ action: "instrument.enable", inst: "organ", enabled: true });
  }

  if (/\bphaser|phase\b/.test(lower)) {
    const off = isNegated(lower, /\bphaser|phase\b/);
    intents.push({ action: "fx.phaser", enabled: !off, depth: /\bheavy|deep|lots|max|trippy|swirl\b/.test(lower) ? 0.92 : 0.65 });
  }

  // Reverb / Delay
  if (/\breverb|space|shimmer|wash|room|cathedral|echoey|wet\b/.test(lower)) {
    const off = isNegated(lower, /\breverb|shimmer\b/) || /\bdry\b/.test(lower);
    const huge = /\bmore|lots|big|huge|massive|cathedral|drenched|soaking|wet\b/.test(lower);
    intents.push({ action: "fx.reverb", amount: off ? 0.05 : huge ? 0.72 : 0.42 });
  }
  if (/\bdelay|echo\b/.test(lower)) {
    const off = isNegated(lower, /\bdelay|echo\b/);
    intents.push({ action: "fx.delay", amount: off ? 0 : /\blots|heavy|dub|spacey|big\b/.test(lower) ? 0.52 : 0.34 });
  }

  // Bass
  if (/\bbass|bassline|low end\b/.test(lower)) {
    const off = isNegated(lower, /\bbass|bassline\b/);
    intents.push({ action: "instrument.enable", inst: "bass", enabled: !off });
    intents.push({ action: "mixer.mute", inst: "bass", muted: off });
    if (!off) intents.push({ action: "transport.play" });
  }

  // Drums
  if (/\bdrums?|beat|percussion\b/.test(lower) && !/\bhalf[\s-]?time|double[\s-]?time|minimal\b/.test(lower)) {
    const off = isNegated(lower, /\bdrums?|beat\b/);
    intents.push({ action: "instrument.enable", inst: "drums", enabled: !off });
    intents.push({ action: "mixer.mute", inst: "drums", muted: off });
    if (/\bboost|louder|more|punchy|harder|up\b/.test(lower) && !off) {
      intents.push({ action: "mixer.set_volume", inst: "drums", volume: 0.96 });
    }
    if (!off) intents.push({ action: "transport.play" });
  }

  // Lead / Arp / Sparkle
  if (/\blead|sparkl|arp|arpeggio|melody|top line\b/.test(lower)) {
    if (/\bclear\b/.test(lower)) {
      intents.push({ action: "lead.clear" });
    } else {
      const off = isNegated(lower, /\b(?:lead|arp|arpeggio|melody)\b/);
      const arpMode =
        /\bchaos|chaotic|crazy|wild|insane\b/.test(lower) ? "chaos" :
        /\brandom|surprise|weird\b/.test(lower) ? "random" :
        /\bup\b/.test(lower) ? "up" :
        /\bdown\b/.test(lower) ? "down" :
        /\bsparse|simple|slow\b/.test(lower) ? "sparse" : "disco";
      intents.push({ action: "compose.generate_lead", enabled: !off, arpMode });
      intents.push({ action: "instrument.enable", inst: "lead", enabled: !off });
      intents.push({ action: "mixer.mute", inst: "lead", muted: off });
      if (!off) intents.push({ action: "transport.play" });
    }
  }

  // Explicit Solo / Louder / Quieter
  const targetInst = detectInstrument(lower);
  if (targetInst) {
    if (/\bsolo|only\b/.test(lower)) {
      intents.push({ action: "mixer.solo", inst: targetInst });
    }
    if (/\blouder|turn up|boost\b/.test(lower)) {
      const cur = currentState.mixer[targetInst]?.volume ?? 0.7;
      intents.push({ action: "mixer.set_volume", inst: targetInst, volume: Math.min(1, +(cur + 0.22).toFixed(2)) });
    } else if (/\bquieter|turn down|softer|lower\b/.test(lower)) {
      const cur = currentState.mixer[targetInst]?.volume ?? 0.7;
      intents.push({ action: "mixer.set_volume", inst: targetInst, volume: Math.max(0.1, +(cur - 0.22).toFixed(2)) });
    }
  }

  if (intents.length === 0) {
    intents.push({
      action: "voice.note",
      message: "Local Instant mode didn't recognize that exact phrase—try 'worse', 'better', 'underwater', 'cursed', 'sad', 'acid bass', 'halftime', 'sidechain', 'mute snare', OR connect a Gemini API key in ⚙ AI Mode for open-ended control!"
    });
  }

  // Deduplicate identical intents preserving order
  const seen = new Set();
  const deduped = [];
  for (const intent of intents) {
    const k = JSON.stringify(intent);
    if (!seen.has(k)) {
      seen.add(k);
      deduped.push(intent);
    }
  }

  return {
    source: "local",
    intents: deduped,
    summary: deduped[0]?.action === "voice.note" ? "No match in Local Instant mode" : `Applied ${deduped.length} action${deduped.length > 1 ? "s" : ""}`
  };
}

export async function parseIntentWithGemini(transcript, currentState, apiKey, model = "gemini-helium") {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [
        {
          role: "user",
          parts: [
            { text: `Current session state:\n${JSON.stringify(currentState)}\n\nUser request:\n"${transcript}"` }
          ]
        }
      ],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.35
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API ${res.status}: ${errText.slice(0, 140)}`);
  }

  const data = await res.json();
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  const parsed = JSON.parse(raw);

  if (!Array.isArray(parsed.intents)) {
    throw new Error("Unexpected Gemini response format");
  }

  return {
    source: "ai",
    model,
    intents: parsed.intents,
    summary: parsed.summary || `Gemini applied ${parsed.intents.length} action(s)`
  };
}
