export interface MidiHit { note: number; step: number }

export interface WeightedMidiEvent {
  note: number;
  startStep: number;
  durationSteps: number;
}

export function midiClip(hits: MidiHit[]): string {
  const steps = Array.from({ length: 16 }, () => new Set<number>());
  for (const { note, step } of hits) {
    if (Number.isInteger(note) && note >= 0 && note <= 127) steps[step]?.add(note);
  }
  if (!steps.some(step => step.size)) return "";
  const pattern = steps.map(step => step.size > 1 ? `[${[...step].join(",")}]` : [...step][0] ?? "~");
  return `note("${pattern.join(" ")}").s("sawtooth").gain(0.24)`;
}

/**
 * Formats non-overlapping weighted MIDI note events over `bars` (1, 2, 4, or 8) bars
 * using Strudel mini-notation weights (`note@len`) so held notes don't retrigger.
 */
export function midiWeightedClip(events: WeightedMidiEvent[], bars = 1): string {
  const safeBars = bars === 2 || bars === 4 || bars === 8 ? bars : 1;
  const totalSteps = safeBars * 16;
  const clean = events
    .filter(
      (e) =>
        Number.isInteger(e.note) &&
        e.note >= 0 &&
        e.note <= 127 &&
        Number.isInteger(e.startStep) &&
        e.startStep >= 0 &&
        e.startStep < totalSteps
    )
    .sort((a, b) => a.startStep - b.startStep);

  if (clean.length === 0) return "";

  const tokens: string[] = [];
  let cursor = 0;

  for (let i = 0; i < clean.length; i++) {
    const ev = clean[i]!;
    if (ev.startStep < cursor) continue;
    while (cursor < ev.startStep) {
      tokens.push("~");
      cursor++;
    }
    const nextStart = i + 1 < clean.length ? clean[i + 1]!.startStep : totalSteps;
    const maxLen = Math.max(1, Math.min(totalSteps, nextStart) - ev.startStep);
    const len = Math.max(1, Math.min(Math.round(ev.durationSteps), maxLen));
    tokens.push(len > 1 ? `${ev.note}@${len}` : `${ev.note}`);
    cursor = ev.startStep + len;
  }

  while (cursor < totalSteps) {
    tokens.push("~");
    cursor++;
  }

  const slowSuffix = safeBars > 1 ? `.slow(${safeBars})` : "";
  return `note("${tokens.join(" ")}").s("sawtooth").gain(0.24)${slowSuffix}`;
}

// M arms one bar after the next downbeat. Keyboard input works without Web MIDI.
export function createMidiInput(position: () => number, status: (msg: string) => void, emit: (clip: string) => void) {
  let timer: number | undefined;
  let access: MIDIAccess | undefined;
  let start = Infinity;
  let hits: MidiHit[] = [];
  function hit(note: number) {
    const phase = position() - start;
    if (phase >= 0 && phase < 1) hits.push({ note, step: Math.round(phase * 16) % 16 });
  }
  function message(event: MIDIMessageEvent) {
    const [command, note, velocity] = event.data ?? [];
    if (command !== undefined && (command & 240) === 144 && velocity && note !== undefined) hit(note);
  }
  function connect() {
    access?.inputs.forEach(port => { port.onmidimessage = message; });
  }
  function cancel() {
    window.clearInterval(timer);
    timer = undefined;
    start = Infinity;
    if (access) {
      access.onstatechange = null;
      access.inputs.forEach(port => { port.onmidimessage = null; });
      access = undefined;
    }
  }
  function arm() {
    cancel();
    hits = [];
    start = Math.ceil(position()) + 1;
    let last = "";
    timer = window.setInterval(() => {
      const phase = position() - start;
      if (phase >= 1) {
        cancel();
        emit(midiClip(hits));
        return;
      }
      const label = phase < -1 ? "MIDI armed" : phase < 0 ? `Count in ${Math.ceil(-4 * phase)}` : "Recording one bar";
      if (last !== label) status(last = label);
    }, 16);
    try {
      navigator.requestMIDIAccess?.().then(midi => {
        if (timer === undefined) return;
        access = midi;
        access.onstatechange = connect;
        connect();
      }).catch(() => status("Use computer keys ASDFJKL for notes"));
    } catch { status("Use computer keys ASDFJKL for notes"); }
  }
  return { arm, hit, cancel };
}
