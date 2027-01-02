import { describe, expect, it } from "vitest";
import * as acorn from "acorn";
import { LIVE_SCENE } from "../live/scene";
import {
  compileLayersForPlayback,
  deleteLayer,
  ensureLayerLabels,
  parseLayers,
  renameLayer,
  setLayerVolume,
  toggleLayerMute,
  toggleLayerSolo,
} from "./layers";
import { parseLayerVoiceCommand } from "./layerCommands";
import {
  addRecordedTrackToRig,
  buildBeatboxTrackPattern,
  buildInstrumentTrackPattern,
  buildSungTrackPattern,
  buildVocalTrackPattern,
  upsertMarkedRecordedTrack,
} from "./recordedTracks";
import {
  applyComposerActions,
  compileRigToStrudel,
  defaultRig,
  type StudioRig,
} from "./actions";
import { buildSingScore } from "./singScore";
import { ensureLiteralLayerLabels } from "./literalMode";
import { createBlankSessionState, resetToNewSong } from "../state/reducer";
import { DRUM_KITS } from "../audio/instruments";
import { swapKitSounds } from "./instrumentCommands";

function assertParses(code: string, label = "code"): void {
  expect(code.trim().length, `${label} should be non-empty`).toBeGreaterThan(0);
  expect(() => {
    acorn.parse(code, { ecmaVersion: "latest", allowReturnOutsideFunction: true });
  }, `${label} should parse with acorn:\n${code}`).not.toThrow();
}

const VOCAL_PAT = buildVocalTrackPattern(0, 4, 128).pattern;
const MELODY_PAT = buildInstrumentTrackPattern(
  'note("60 ~ 64 ~ 67 ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~").s("sawtooth").gain(0.24)',
  "sax"
);
const BEATBOX_PAT = buildBeatboxTrackPattern(
  'stack(s("bd ~ ~ ~ bd ~ ~ ~ bd ~ ~ ~ bd ~ ~ ~"), s("~ ~ ~ ~ sd ~ ~ ~ ~ ~ ~ ~ sd ~ ~ ~"), s("hh ~ hh ~ hh ~ hh ~ hh ~ hh ~ hh ~ hh ~")).gain(0.72)'
);
const SUNG_PAT = buildSungTrackPattern(0, 2);

const NORMAL_STACK_SONG = `setcpm(120/4)
stack(
  // @layer drums
  s("bd*4, ~ sd ~ sd, hh*8").gain(0.85),
  // @layer bass
  note("c2 g1 a1 f1").s("sawtooth").lpf(500).gain(0.65)
)`;

describe("script songs — boot LIVE_SCENE", () => {
  it("parses boot LIVE_SCENE into per-instrument strips with no phantom single 'drums' strip", () => {
    const code = LIVE_SCENE.strudelCode!;
    assertParses(code, "raw LIVE_SCENE");

    const layers = parseLayers(code);
    expect(layers.map((l) => l.name)).toEqual([
      "kick",
      "clap",
      "hat",
      "open hat",
      "perc",
      "bass",
      "sub",
      "chord",
      "stab",
      "impact",
      "lift",
      "vocal hook",
      "vocal response",
    ]);
    expect(layers.map((l) => l.name)).not.toContain("drums");
  });

  it("ensureLayerLabels on LIVE_SCENE produces acorn-parseable code, never wraps consts in stack(), and is idempotent", () => {
    const raw = LIVE_SCENE.strudelCode!;
    const once = ensureLayerLabels(raw);
    assertParses(once, "LIVE_SCENE after ensureLayerLabels");

    expect(once).toContain("// @layer kick\nconst kick =");
    expect(once).toContain("// @layer open hat\nconst openHat =");
    expect(once).toContain("// @layer vocal hook\nconst vocalHook =");
    expect(once).toContain("// @layer vocal response\nconst vocalResponse =");
    expect(once).toContain("arrange(");
    expect(once).not.toMatch(/stack\(\s*\n\s*\/\/\s*@layer\s+drums/);

    const twice = ensureLayerLabels(once);
    expect(twice).toBe(once);
    expect(parseLayers(once).map((l) => l.name)).toEqual(parseLayers(raw).map((l) => l.name));
  });

  it("compileLayersForPlayback returns LIVE_SCENE unchanged when all gains are unity", () => {
    const labeled = ensureLayerLabels(LIVE_SCENE.strudelCode!);
    expect(compileLayersForPlayback(labeled)).toBe(labeled);
  });

  it("supports volume, mute, solo, rename, and delete in place on LIVE_SCENE with valid JS", () => {
    const labeled = ensureLayerLabels(LIVE_SCENE.strudelCode!);

    // Volume
    const volBass = setLayerVolume(labeled, "bass", 0.6);
    assertParses(volBass, "LIVE_SCENE after setLayerVolume");
    expect(volBass).toContain("// @layer bass [vol:0.60]");
    expect(parseLayers(volBass).find((l) => l.id === "bass")?.volume).toBe(0.6);
    const compiledVol = compileLayersForPlayback(volBass);
    assertParses(compiledVol, "compiled volume LIVE_SCENE");
    expect(compiledVol).toContain(".postgain(0.600)");

    // Mute
    const mutedKick = toggleLayerMute(labeled, "kick", true);
    assertParses(mutedKick, "LIVE_SCENE after toggleLayerMute");
    expect(mutedKick).toContain("// @layer kick [muted]");
    const compiledMute = compileLayersForPlayback(mutedKick);
    assertParses(compiledMute, "compiled mute LIVE_SCENE");
    expect(compiledMute).toContain("const kick = silence;");
    // Other consts remain intact
    expect(compiledMute).toContain('const clap = s("~ cp ~ cp")');

    // Solo
    const soloChord = toggleLayerSolo(labeled, "chord", true);
    assertParses(soloChord, "LIVE_SCENE after toggleLayerSolo");
    expect(soloChord).toContain("// @layer chord [solo]");
    const compiledSolo = compileLayersForPlayback(soloChord);
    assertParses(compiledSolo, "compiled solo LIVE_SCENE");
    expect(compiledSolo).toContain("const kick = silence;");
    expect(compiledSolo).toContain("const bass = silence;");
    expect(compiledSolo).toContain('const chord = note("<[g3,bb3,d4,f4,a4]');

    // Rename
    const renamed = renameLayer(labeled, "open hat", "crispy hat");
    assertParses(renamed, "LIVE_SCENE after renameLayer");
    expect(renamed).toContain("// @layer crispy hat\nconst openHat =");
    expect(parseLayers(renamed).some((l) => l.name === "crispy hat")).toBe(true);
    expect(ensureLayerLabels(renamed)).toBe(renamed);

    // Delete const layer -> replaced with silence (no ReferenceError), removed from parseLayers
    const deletedKick = deleteLayer(labeled, "kick");
    assertParses(deletedKick, "LIVE_SCENE after deleteLayer(kick)");
    expect(deletedKick).toContain("const kick = silence;");
    expect(deletedKick).not.toContain("// @layer kick");
    expect(parseLayers(deletedKick).some((l) => l.id === "kick")).toBe(false);
    expect(ensureLayerLabels(deletedKick)).toBe(deletedKick);
  });

  it("supports voice commands by name ('mute the bass', 'cut the kick', 'solo the chord') on LIVE_SCENE", () => {
    const labeled = ensureLayerLabels(LIVE_SCENE.strudelCode!);
    const layers = parseLayers(labeled);

    const muteBass = parseLayerVoiceCommand("mute the bass", layers);
    expect(muteBass).toMatchObject({ kind: "mute", layerId: "bass", muted: true });
    const afterMute = toggleLayerMute(labeled, muteBass!.kind === "mute" ? muteBass!.layerId : "", true);
    assertParses(afterMute, "voice mute the bass");
    assertParses(compileLayersForPlayback(afterMute), "compiled voice mute the bass");

    const cutKick = parseLayerVoiceCommand("cut the kick", layers);
    expect(cutKick).toMatchObject({ kind: "mute", layerId: "kick", muted: true });
    const afterCut = toggleLayerMute(labeled, cutKick!.kind === "mute" ? cutKick!.layerId : "", true);
    assertParses(afterCut, "voice cut the kick");
    expect(compileLayersForPlayback(afterCut)).toContain("const kick = silence;");

    const soloChord = parseLayerVoiceCommand("solo the chord", layers);
    expect(soloChord).toMatchObject({ kind: "solo", layerId: "chord", solo: true });
    const afterSolo = toggleLayerSolo(labeled, soloChord!.kind === "solo" ? soloChord!.layerId : "", true);
    assertParses(afterSolo, "voice solo the chord");
    assertParses(compileLayersForPlayback(afterSolo), "compiled voice solo the chord");
  });

  it("preserves bare arrange(...) script songs without consts through ensureLayerLabels", () => {
    const bareArrange = `setcpm(124/4)\narrange([4, s("bd*4")], [4, stack(s("bd*4"), note("a2").s("sawtooth"))])`;
    const labeled = ensureLayerLabels(bareArrange);
    expect(labeled).toBe(bareArrange);
    assertParses(labeled, "bare arrange");
    expect(parseLayers(labeled)).toEqual([]);
  });
});

describe("Bug 1 regression — recorded takes over LIVE_SCENE and all song shapes", () => {
  it("vocal take then beatbox/drum take then instrument take over boot LIVE_SCENE all parse and remain controllable", () => {
    // Boot
    let code = ensureLayerLabels(LIVE_SCENE.strudelCode!);
    assertParses(code, "boot LIVE_SCENE");

    // 1. Vocal take
    let rig: StudioRig = { ...defaultRig(), bpm: 128, customCode: code };
    rig = addRecordedTrackToRig(rig, "vocal", VOCAL_PAT);
    code = ensureLayerLabels(compileRigToStrudel(rig));
    assertParses(code, "LIVE_SCENE + vocal take");
    expect(ensureLayerLabels(code)).toBe(code);

    // 2. Beatbox / drums take (the exact Bug 1 crash scenario)
    rig = { ...rig, customCode: code };
    rig = addRecordedTrackToRig(rig, "beatbox", BEATBOX_PAT);
    code = ensureLayerLabels(compileRigToStrudel(rig));
    assertParses(code, "LIVE_SCENE + vocal + beatbox");
    expect(ensureLayerLabels(code)).toBe(code);

    // 3. Instrument / melody take
    rig = { ...rig, customCode: code };
    rig = addRecordedTrackToRig(rig, "melody", MELODY_PAT);
    code = ensureLayerLabels(compileRigToStrudel(rig));
    assertParses(code, "LIVE_SCENE + vocal + beatbox + melody");
    expect(ensureLayerLabels(code)).toBe(code);

    const layers = parseLayers(code);
    expect(layers.some((l) => l.name === "vocal take 1" && l.isRecorded)).toBe(true);
    expect(layers.some((l) => l.name === "drum take 1" && l.isRecorded)).toBe(true);
    expect(layers.some((l) => l.name === "instrument take 1" && l.isRecorded)).toBe(true);
    expect(layers.some((l) => l.name === "kick")).toBe(true);
    expect(layers.some((l) => l.name === "bass")).toBe(true);

    // Volume + mute + delete on recorded overlays
    const quieterVocal = setLayerVolume(code, "vocal take 1", 0.5);
    assertParses(quieterVocal, "LIVE_SCENE + quieter vocal overlay");
    const compiledQuieter = compileLayersForPlayback(quieterVocal);
    assertParses(compiledQuieter, "compiled quieter vocal overlay");
    expect(compiledQuieter).toContain(".postgain(0.500)");

    const mutedDrum = toggleLayerMute(quieterVocal, "drum take 1", true);
    assertParses(mutedDrum, "LIVE_SCENE + muted drum overlay");
    const compiledMutedDrum = compileLayersForPlayback(mutedDrum);
    assertParses(compiledMutedDrum, "compiled muted drum overlay");
    expect(compiledMutedDrum).toContain("all(p => stack(p, silence))");

    const deletedVocal = deleteLayer(mutedDrum, "vocal take 1");
    assertParses(deletedVocal, "LIVE_SCENE after deleting vocal overlay");
    expect(deletedVocal).not.toContain("disco-rec:vocal");
    expect(parseLayers(deletedVocal).some((l) => l.name === "vocal take 1")).toBe(false);
    expect(parseLayers(deletedVocal).some((l) => l.name === "drum take 1")).toBe(true);
  });

  it("all insertion paths produce acorn-parseable code across (a) LIVE_SCENE, (b) LIVE_SCENE+vocal, (c) blank/New song, (d) normal stack song", () => {
    const liveBoot = ensureLayerLabels(LIVE_SCENE.strudelCode!);
    const livePlusVocal = ensureLayerLabels(upsertMarkedRecordedTrack(liveBoot, "vocal", VOCAL_PAT, 128));
    const blankState = resetToNewSong(createBlankSessionState());
    expect(blankState.strudelCode).toBe("");
    expect(parseLayers(blankState.strudelCode)).toEqual([]);

    const songShapes: Array<{ label: string; code: string; bpm: number }> = [
      { label: "boot LIVE_SCENE", code: liveBoot, bpm: 128 },
      { label: "LIVE_SCENE + vocal", code: livePlusVocal, bpm: 128 },
      { label: "blank/New song", code: blankState.strudelCode, bpm: 80 },
      { label: "normal stack song", code: NORMAL_STACK_SONG, bpm: 120 },
    ];

    for (const shape of songShapes) {
      // 1. Vocal take
      const withVocal = ensureLayerLabels(
        upsertMarkedRecordedTrack(shape.code, "vocal", VOCAL_PAT, shape.bpm)
      );
      assertParses(withVocal, `${shape.label} + vocal`);
      expect(ensureLayerLabels(withVocal)).toBe(withVocal);

      // 2. Instrument take
      const withMelody = ensureLayerLabels(
        upsertMarkedRecordedTrack(shape.code, "melody", MELODY_PAT, shape.bpm)
      );
      assertParses(withMelody, `${shape.label} + melody`);
      expect(ensureLayerLabels(withMelody)).toBe(withMelody);

      // 3. Beatbox/drum take
      const withBeatbox = ensureLayerLabels(
        upsertMarkedRecordedTrack(shape.code, "beatbox", BEATBOX_PAT, shape.bpm)
      );
      assertParses(withBeatbox, `${shape.label} + beatbox`);
      expect(ensureLayerLabels(withBeatbox)).toBe(withBeatbox);

      // 4. Sing (SoulX-Singer via buildSingScore + buildSungTrackPattern + sung-1)
      const score = buildSingScore({
        lyrics: "midnight lights on the floor",
        bpm: shape.bpm,
        key: "G minor",
      });
      const sungPat = buildSungTrackPattern(0, score.bars);
      const withSing = ensureLayerLabels(
        upsertMarkedRecordedTrack(shape.code, "sung-1", sungPat, shape.bpm)
      );
      assertParses(withSing, `${shape.label} + sing`);
      expect(ensureLayerLabels(withSing)).toBe(withSing);

      // 5. Literal mode labeling (including mixer preservation)
      if (shape.code.trim()) {
        const prevWithVol = setLayerVolume(
          shape.code,
          parseLayers(shape.code)[0]!.id,
          0.7
        );
        const litLabeled = ensureLiteralLayerLabels(shape.code, prevWithVol, "literal");
        assertParses(litLabeled, `${shape.label} + literal mode`);
        expect(ensureLayerLabels(litLabeled)).toBe(litLabeled);
      }

      // 6. Drum kit swap (if drums exist)
      if (shape.code.trim()) {
        const kit = DRUM_KITS[0]!;
        const swapped = ensureLayerLabels(swapKitSounds(shape.code, kit));
        assertParses(swapped, `${shape.label} + drum kit swap`);
      }
    }

    // 7. Instrument picker addition on blank song via applyComposerActions
    const pickerRes = applyComposerActions(
      [{ action: "add_track", track: "tenor_sax", patch: "tenor_sax" }],
      blankState,
      defaultRig()
    );
    expect(pickerRes.needsFullCode).toBe(false);
    const pickerLabeled = ensureLayerLabels(pickerRes.response.strudelCode);
    assertParses(pickerLabeled, "blank song + instrument picker");
    expect(ensureLayerLabels(pickerLabeled)).toBe(pickerLabeled);

    // 8. AI add_layer result on normal stack song and script song passing through ensureLayerLabels
    const aiStackAdd = `${NORMAL_STACK_SONG.replace(/\)\s*$/, ',\n  note("g4 b4 d5").s("tenor_sax").gain(0.45)\n)')}`;
    const aiStackLabeled = ensureLayerLabels(aiStackAdd);
    assertParses(aiStackLabeled, "AI add_layer on stack song");
    expect(ensureLayerLabels(aiStackLabeled)).toBe(aiStackLabeled);

    const aiScriptAdd = liveBoot.replace(
      "arrange(",
      `const sax = note("g4 bb4 c5 d5").s("tenor_sax").room(0.4).gain(0.45);\narrange(`
    );
    const aiScriptLabeled = ensureLayerLabels(aiScriptAdd);
    assertParses(aiScriptLabeled, "AI add_layer on script song");
    expect(parseLayers(aiScriptLabeled).some((l) => l.name === "sax")).toBe(true);
    expect(ensureLayerLabels(aiScriptLabeled)).toBe(aiScriptLabeled);
  });

  it("normal stack song with recorded overlay exposes both overlay and stack layers", () => {
    const withVocal = ensureLayerLabels(
      upsertMarkedRecordedTrack(NORMAL_STACK_SONG, "vocal", VOCAL_PAT, 120)
    );
    assertParses(withVocal, "stack song + vocal overlay");
    const layers = parseLayers(withVocal);
    expect(layers.map((l) => l.name)).toEqual(["vocal take 1", "drums", "bass"]);

    const mutedBass = toggleLayerMute(withVocal, "bass", true);
    assertParses(mutedBass, "stack song + vocal overlay, muted bass");
    const compiled = compileLayersForPlayback(mutedBass);
    assertParses(compiled, "compiled stack song + vocal overlay, muted bass");
    expect(compiled).toContain("silence");
  });

  it("uses SUNG_PAT cleanly on LIVE_SCENE", () => {
    const withSung = ensureLayerLabels(
      upsertMarkedRecordedTrack(LIVE_SCENE.strudelCode!, "sung-1", SUNG_PAT, 128)
    );
    assertParses(withSung, "LIVE_SCENE + sung-1");
    expect(parseLayers(withSung).some((l) => l.name === "vocals" && l.isRecorded)).toBe(true);
  });
});
