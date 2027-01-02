import { describe, expect, it } from "vitest";
import {
  addRecordedTrackToRig,
  buildBeatboxTrackPattern,
  buildInstrumentTrackPattern,
  buildSungTrackPattern,
  buildVocalTrackPattern,
  computeWholeBars,
  extractMarkedRecordedTracks,
  preserveRecordedTracksInResponse,
  removeMarkedRecordedTrack,
  removeRecordedTrackFromRig,
  upsertMarkedRecordedTrack,
} from "./recordedTracks";
import { compileRigToStrudel, defaultRig, tryLocalFastCommand, type StudioRig } from "./actions";
import { parseLayers } from "./layers";
import { createBlankSessionState } from "../state/reducer";
import { analyzeBeatboxBuffer, analyzeHumBuffer } from "../audio/performCapture";

const state = createBlankSessionState();

describe("take -> track conversions", () => {
  it("computes whole-bar loop lengths with minimum 1 bar", () => {
    // At 120 BPM, 1 bar = 2.0s
    expect(computeWholeBars(0.4, 120)).toBe(1);
    expect(computeWholeBars(2.1, 120)).toBe(1);
    expect(computeWholeBars(3.9, 120)).toBe(2);
    expect(computeWholeBars(8.0, 120)).toBe(4);
    // At 60 BPM, 1 bar = 4.0s
    expect(computeWholeBars(7.6, 60)).toBe(2);
  });

  it("builds vocal track pattern with whole-bar loopAt and optional pitch", () => {
    const { pattern, bars } = buildVocalTrackPattern(2, 4.1, 120);
    expect(bars).toBe(2);
    expect(pattern).toContain('s("vocal:2")');
    expect(pattern).toContain(".loopAt(2)");
    expect(pattern).toContain(".gain(0.85)");

    const deeper = buildVocalTrackPattern(0, 1.0, 122, "deeper");
    expect(deeper.bars).toBe(1);
    expect(deeper.pattern).toContain(".speed(0.85)");

    const higher = buildVocalTrackPattern(1, 2.0, 122, "higher");
    expect(higher.pattern).toContain(".speed(1.18)");
  });

  it("converts validated hum/MIDI clips to melody tracks with real sampled instruments", () => {
    const studioClip = 'note("60 ~ ~ ~ 64 ~ ~ ~ 67 ~ ~ ~ ~ ~ ~ ~").s("sawtooth").gain(0.24)';
    const phoneClip = 'note("c4 ~ eb4 ~ g4 ~ ~ ~ bb4 ~ ~ ~ c5 ~ ~ ~").s("sawtooth").lpf(1800).room(0.28).gain(0.68)';

    expect(buildInstrumentTrackPattern(studioClip, "synth")).toContain('.s("synth_lead")');
    expect(buildInstrumentTrackPattern(studioClip, "bass")).toContain('.s("electric_bass")');
    expect(buildInstrumentTrackPattern(phoneClip, "sax")).toContain('.s("tenor_sax")');
    expect(buildInstrumentTrackPattern(phoneClip, "keys")).toContain('.s("grand_piano")');
    expect(buildInstrumentTrackPattern(phoneClip, "gtr")).toContain('.s("clean_guitar")');
    // Also supports any registry instrument directly
    expect(buildInstrumentTrackPattern(phoneClip, "cello")).toContain('.s("cello")');
    expect(buildInstrumentTrackPattern(phoneClip, "rhodes")).toContain('.s("rhodes")');
    expect(buildInstrumentTrackPattern(phoneClip, "marimba")).toContain('.s("marimba")');
  });

  it("rejects invalid or injected instrument and beatbox clips", () => {
    expect(buildInstrumentTrackPattern('note("60"); alert(1)', "synth")).toBe("");
    expect(buildInstrumentTrackPattern('stack(s("bd"), s("sd"), s("hh")).gain(0.72)', "synth")).toBe("");
    expect(buildBeatboxTrackPattern('note("60").s("sawtooth").gain(0.24)')).toBe("");
    expect(buildBeatboxTrackPattern('stack(s("bd"), s("sd"), s("hh")).gain(0.72); evil()')).toBe("");
  });

  it("accepts valid beatbox clip for named beatbox track", () => {
    const clip = 'stack(s("bd ~ ~ ~ bd ~ ~ ~ bd ~ ~ ~ bd ~ ~ ~"), s("~ ~ ~ ~ sd ~ ~ ~ ~ ~ ~ ~ sd ~ ~ ~"), s("hh ~ hh ~ hh ~ hh ~ hh ~ hh ~ hh ~ hh ~")).gain(0.72)';
    expect(buildBeatboxTrackPattern(clip)).toBe(clip);
  });

  it("analyzes offline hum and beatbox buffers cleanly", () => {
    const sr = 16000;
    // 1 second of 440Hz sine (A4 = MIDI 69)
    const humBuf = new Float32Array(sr);
    for (let i = 0; i < sr; i++) {
      humBuf[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sr);
    }
    const humClip = analyzeHumBuffer(humBuf, sr, 120, "A minor");
    expect(humClip).toMatch(/^note\(".*69.*"\)\.s\("sawtooth"\)\.gain\(0\.24\)$/);

    // Short low-frequency thump impulse for beatbox kick
    const bbBuf = new Float32Array(sr);
    for (let i = 0; i < 1600; i++) {
      const env = Math.exp(-i / 350);
      bbBuf[i + 200] = 0.6 * env * Math.sin((2 * Math.PI * 90 * i) / sr);
    }
    const bbClip = analyzeBeatboxBuffer(bbBuf, sr, 120);
    expect(bbClip).toMatch(/^stack\(s\(".*bd.*"\), s\(".*"\), s\(".*"\)\)\.gain\(0\.72\)$/);
  });
});

describe("marked-block insertion, extraction, and removal", () => {
  it("marks recorded tracks in rig mode compileRigToStrudel and extracts them back", () => {
    let rig = defaultRig();
    rig.tracks.drums = 's("bd*4").gain(0.9)';
    const { pattern: vocalPat } = buildVocalTrackPattern(0, 4, 120);
    rig = addRecordedTrackToRig(rig, "vocal", vocalPat);

    const compiled = compileRigToStrudel(rig);
    expect(compiled).toContain("// @layer vocal take 1");
    expect(compiled).toContain("// disco-rec:vocal begin");
    expect(compiled).toContain("// disco-rec:vocal end");
    expect(compiled).toContain(vocalPat);

    const detected = extractMarkedRecordedTracks(compiled);
    expect(detected.vocal).toBe(vocalPat);

    const layers = parseLayers(compiled);
    expect(layers.find((l) => l.name === "vocal take 1")).toMatchObject({
      isRecorded: true,
      recordedKind: "vocal",
      code: vocalPat,
    });
  });

  it("inserts, updates, and removes marked blocks in customCode mode without breaking existing code", () => {
    const custom = `setcpm(124/4)\narrange([4, s("bd*4")], [4, stack(s("bd*4"), note("a2").s("sawtooth"))])`;
    const vocal1 = buildVocalTrackPattern(0, 2, 124).pattern;
    const vocal2 = buildVocalTrackPattern(1, 4, 124).pattern;

    const inserted = upsertMarkedRecordedTrack(custom, "vocal", vocal1, 124);
    expect(inserted).toContain("// @layer vocal take 1\n// disco-rec:vocal begin");
    expect(inserted).toContain(`all(p => stack(p, ${vocal1}))`);
    expect(inserted).toContain("arrange(");
    expect(extractMarkedRecordedTracks(inserted).vocal).toBe(vocal1);

    const updated = upsertMarkedRecordedTrack(inserted, "vocal", vocal2, 124);
    expect(updated).not.toContain("vocal:0");
    expect(updated).toContain("// @layer vocal take 1\n// disco-rec:vocal begin");
    expect(updated).toContain(`all(p => stack(p, ${vocal2}))`);
    expect(extractMarkedRecordedTracks(updated).vocal).toBe(vocal2);

    const removed = removeMarkedRecordedTrack(updated, "vocal");
    expect(removed).not.toContain("disco-rec:vocal");
    expect(removed).not.toContain("@layer vocal take 1");
    expect(removed).toContain("arrange(");
    expect(extractMarkedRecordedTracks(removed)).toEqual({});
  });

  it("preserves recorded tracks if a full-code AI response drops them, unless user asked to remove", () => {
    const vocalPat = buildVocalTrackPattern(0, 4, 120).pattern;
    let rig: StudioRig = { ...defaultRig(), bpm: 120, tracks: { drums: 's("bd*4")' } };
    rig = addRecordedTrackToRig(rig, "vocal", vocalPat);
    const prevCode = compileRigToStrudel(rig);

    const aiResp = {
      transcript: "make the bass funkier",
      intent: { action: "compose.update" },
      strudelCode: 'setcpm(120/4)\nstack(s("bd*4"), note("d2 f2 g2 a2").s("sawtooth"))',
      bpm: 120,
    };

    const preserved = preserveRecordedTracksInResponse(prevCode, rig, aiResp, "make the bass funkier");
    expect(preserved.strudelCode).toContain("// disco-rec:vocal begin");
    expect(preserved.strudelCode).toContain('s("vocal:0")');

    const droppedOnRequest = preserveRecordedTracksInResponse(prevCode, rig, aiResp, "remove the vocal and make bass funkier");
    expect(droppedOnRequest.strudelCode).not.toContain("vocal:0");
  });
});

describe("follow-up local edits on recorded tracks (rig mode & customCode mode)", () => {
  function setupModes(): Array<{ label: string; rig: StudioRig }> {
    const vocalPat = buildVocalTrackPattern(0, 4, 122).pattern;
    const melodyPat = buildInstrumentTrackPattern(
      'note("60 ~ 64 ~ 67 ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~").s("sawtooth").gain(0.24)',
      "synth"
    );
    const beatboxPat = buildBeatboxTrackPattern(
      'stack(s("bd ~ ~ ~ bd ~ ~ ~ bd ~ ~ ~ bd ~ ~ ~"), s("~ ~ ~ ~ sd ~ ~ ~ ~ ~ ~ ~ sd ~ ~ ~"), s("hh ~ hh ~ hh ~ hh ~ hh ~ hh ~ hh ~ hh ~")).gain(0.72)'
    );

    let rigMode: StudioRig = {
      ...defaultRig(),
      tracks: { drums: 's("bd*4").gain(0.9)' },
    };
    rigMode = addRecordedTrackToRig(rigMode, "vocal", vocalPat);
    rigMode = addRecordedTrackToRig(rigMode, "melody", melodyPat);
    rigMode = addRecordedTrackToRig(rigMode, "beatbox", beatboxPat);

    let customMode: StudioRig = {
      ...defaultRig(),
      tracks: {},
      customCode: 'setcpm(122/4)\nstack(s("bd*4").gain(0.9))',
    };
    customMode = addRecordedTrackToRig(customMode, "vocal", vocalPat);
    customMode = addRecordedTrackToRig(customMode, "melody", melodyPat);
    customMode = addRecordedTrackToRig(customMode, "beatbox", beatboxPat);

    return [
      { label: "rig mode", rig: rigMode },
      { label: "customCode mode", rig: customMode },
    ];
  }

  for (const { label, rig } of setupModes()) {
    it(`handles "remove the vocal" locally in ${label}`, () => {
      const res = tryLocalFastCommand("remove the vocal", state, rig);
      expect(res).not.toBeNull();
      expect(res!.newRig.tracks.vocal).toBeUndefined();
      expect(res!.response.strudelCode).not.toContain("vocal:0");
      expect(res!.response.strudelCode).toContain("bd*4");
    });

    it(`handles "make the vocal quieter" locally in ${label}`, () => {
      const res = tryLocalFastCommand("make the vocal quieter", state, rig);
      expect(res).not.toBeNull();
      const gainMatch = res!.response.strudelCode.match(/vocal:0"\)[\s\S]*?\.gain\(([0-9.]+)\)/);
      expect(gainMatch).not.toBeNull();
      expect(parseFloat(gainMatch![1]!)).toBeLessThan(0.85);
    });

    it(`handles "add reverb to the vocal" locally in ${label}`, () => {
      const res = tryLocalFastCommand("add reverb to the vocal", state, rig);
      expect(res).not.toBeNull();
      const roomMatch = res!.response.strudelCode.match(/vocal:0"\)[\s\S]*?\.room\(([0-9.]+)\)/);
      expect(roomMatch).not.toBeNull();
      expect(parseFloat(roomMatch![1]!)).toBeGreaterThan(0.35);
    });

    it(`handles "make the melody a sax", "make it a sax", "make it a cello", and "change melody to guitar" locally in ${label}`, () => {
      const res1 = tryLocalFastCommand("make the melody a sax", state, rig);
      expect(res1).not.toBeNull();
      expect(res1!.response.strudelCode).toContain('.s("tenor_sax")');
      expect(res1!.newRig.tracks.melody).toContain('.s("tenor_sax")');

      const res2 = tryLocalFastCommand("make it a sax", state, rig);
      expect(res2).not.toBeNull();
      expect(res2!.response.strudelCode).toContain('.s("tenor_sax")');

      const res3 = tryLocalFastCommand("change melody to guitar", state, rig);
      expect(res3).not.toBeNull();
      expect(res3!.response.strudelCode).toContain('.s("clean_guitar")');

      const res4 = tryLocalFastCommand("make it a cello", state, rig);
      expect(res4).not.toBeNull();
      expect(res4!.response.strudelCode).toContain('.s("cello")');
    });

    it(`handles "remove the beatbox" locally without deleting main drums in ${label}`, () => {
      const res = tryLocalFastCommand("remove the beatbox", state, rig);
      expect(res).not.toBeNull();
      expect(res!.newRig.tracks.beatbox).toBeUndefined();
      expect(res!.response.strudelCode).not.toContain("disco-rec:beatbox");
      expect(res!.response.strudelCode).toContain("bd*4");
    });
  }

  it("removeRecordedTrackFromRig cleanly removes from both modes", () => {
    let rig: StudioRig = { ...defaultRig(), customCode: 'setcpm(120/4)\ns("bd*4")' };
    rig = addRecordedTrackToRig(rig, "vocal", buildVocalTrackPattern(0, 2, 120).pattern);
    expect(rig.customCode).toContain("disco-rec:vocal");
    rig = removeRecordedTrackFromRig(rig, "vocal");
    expect(rig.customCode).not.toContain("disco-rec:vocal");
    expect(rig.tracks.vocal).toBeUndefined();
  });

  it("supports sung-N tracks with disco-rec:sung-N markers and local follow-up edits", () => {
    const sungPat = buildSungTrackPattern(0, 2);
    expect(sungPat).toBe('s("sung:0").loopAt(2).gain(0.95).room(0.2)');

    let rig: StudioRig = { ...defaultRig(), tracks: { drums: 's("bd*4").gain(0.9)' } };
    rig = addRecordedTrackToRig(rig, "sung-1", sungPat);

    const compiled = compileRigToStrudel(rig);
    expect(compiled).toContain("// @layer vocals");
    expect(compiled).toContain("// disco-rec:sung-1 begin");
    expect(compiled).toContain("// disco-rec:sung-1 end");
    expect(extractMarkedRecordedTracks(compiled)["sung-1"]).toBe(sungPat);
    expect(parseLayers(compiled).some((l) => l.name === "vocals" && l.isRecorded)).toBe(true);

    const quieter = tryLocalFastCommand("make the vocal quieter", state, rig);
    expect(quieter).not.toBeNull();
    expect(quieter!.response.strudelCode).toContain('s("sung:0")');
    const gainMatch = quieter!.response.strudelCode.match(/sung:0"\)[\s\S]*?\.gain\(([0-9.]+)\)/);
    expect(gainMatch).not.toBeNull();
    expect(parseFloat(gainMatch![1]!)).toBeLessThan(0.95);

    const removed = tryLocalFastCommand("remove the singing", state, rig);
    expect(removed).not.toBeNull();
    expect(removed!.newRig.tracks["sung-1"]).toBeUndefined();
    expect(removed!.response.strudelCode).not.toContain("sung:0");
  });
});
