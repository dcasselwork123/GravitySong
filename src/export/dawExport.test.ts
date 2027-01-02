import { describe, expect, it } from "vitest";
import { createBlankSessionState, applyLiveCodeResponse } from "../state/reducer";
import type { SavedSection } from "../state/sections";
import {
  encodeStereoWav,
  exportSessionToMidi,
  exportSessionToStrudelFile,
  noteNameToMidi,
} from "./dawExport";

/** Extracts all 0xFF 0x03 (Track Name) meta event strings from an SMF binary. */
function extractMidiTrackNames(midi: Uint8Array): string[] {
  const names: string[] = [];
  let offset = 14; // Skip MThd (4 + 4 + 6)
  while (offset + 8 <= midi.length) {
    const tag = String.fromCharCode(
      midi[offset]!,
      midi[offset + 1]!,
      midi[offset + 2]!,
      midi[offset + 3]!
    );
    const len =
      ((midi[offset + 4]! << 24) >>> 0) |
      (midi[offset + 5]! << 16) |
      (midi[offset + 6]! << 8) |
      midi[offset + 7]!;
    const chunkStart = offset + 8;
    const chunkEnd = Math.min(midi.length, chunkStart + len);

    if (tag === "MTrk") {
      for (let i = chunkStart; i < chunkEnd - 3; i++) {
        if (midi[i] === 0xff && midi[i + 1] === 0x03) {
          let vlq = 0;
          let p = i + 2;
          while (p < chunkEnd) {
            const b = midi[p++]!;
            vlq = (vlq << 7) | (b & 0x7f);
            if ((b & 0x80) === 0) break;
          }
          const textBytes = midi.slice(p, Math.min(chunkEnd, p + vlq));
          names.push(String.fromCharCode(...textBytes));
          break;
        }
      }
    }
    offset = chunkEnd;
  }
  return names;
}

describe("DAW Export Suite", () => {
  it("converts musical note names to accurate MIDI note numbers", () => {
    expect(noteNameToMidi("c4")).toBe(60);
    expect(noteNameToMidi("a4")).toBe(69);
    expect(noteNameToMidi("d2")).toBe(38);
    expect(noteNameToMidi("f#3")).toBe(54);
    expect(noteNameToMidi("bb3")).toBe(58);
    expect(noteNameToMidi("~")).toBeNull();
  });

  it("exports a valid Multi-Track Standard MIDI File (SMF Format 1) with drums, chords, and markers", () => {
    const state = applyLiveCodeResponse(createBlankSessionState(), {
      songTitle: "Midnight Chrome Disco",
      transcript: "Full disco track",
      intent: { action: "compose.set_progression", genre: "nu-disco", bpm: 122 },
      genre: "nu-disco",
      key: "D minor",
      bpm: 122,
      sections: [
        { name: "INTRO", bars: 4 },
        { name: "DROP", bars: 8 },
      ],
      strudelCode: `setcpm(122/4)
stack(
  s("bd*4"),
  s("~ [sd,cp] ~ [sd,cp]"),
  note("d2 ~ d3 d2").s("sawtooth"),
  note("<[d3,f3,a3,c4] [g3,b3,d4,f4]>").s("triangle")
)`,
    });

    const midi = exportSessionToMidi(state);
    // Verify MThd header
    expect(String.fromCharCode(midi[0]!, midi[1]!, midi[2]!, midi[3]!)).toBe("MThd");
    // Format 1
    expect((midi[8]! << 8) | midi[9]!).toBe(1);
    // Track count: 1 conductor + 1 drums + 2 melodic (bass + chords) = 4 tracks
    expect((midi[10]! << 8) | midi[11]!).toBe(4);
    // Verify MTrk header follows
    expect(String.fromCharCode(midi[14]!, midi[15]!, midi[16]!, midi[17]!)).toBe("MTrk");
  });

  it("encodes valid 16-bit Stereo RIFF/WAVE audio headers", () => {
    const left = new Float32Array([0, 0.5, -0.5, 1.0]);
    const right = new Float32Array([0, -0.5, 0.5, -1.0]);
    const wav = encodeStereoWav([left], [right], 48000);
    expect(String.fromCharCode(wav[0]!, wav[1]!, wav[2]!, wav[3]!)).toBe("RIFF");
    expect(String.fromCharCode(wav[8]!, wav[9]!, wav[10]!, wav[11]!)).toBe("WAVE");
    expect(wav.byteLength).toBe(44 + 4 * 4); // 44 header + 4 stereo 16-bit frames
  });

  it("exports an editable Strudel file with arrangement metadata", () => {
    const state = applyLiveCodeResponse(createBlankSessionState(), {
      songTitle: "Sunset Groove",
      transcript: "Test",
      intent: { action: "compose.set_genre" },
      genre: "house",
      key: "A minor",
      bpm: 124,
      sections: [
        { name: "INTRO", bars: 4 },
        { name: "DROP", bars: 8 },
      ],
      strudelCode: `setcpm(124/4)\ns("bd*4")`,
    });
    const text = exportSessionToStrudelFile(state);
    expect(text).toContain("Sunset Groove");
    expect(text).toContain("INTRO (4 bars) -> DROP (8 bars)");
    expect(text).toContain('s("bd*4")');
  });

  it("uses // @layer labels as MIDI track names and strips mixer tags cleanly", () => {
    const state = applyLiveCodeResponse(createBlankSessionState(), {
      songTitle: "Morning Sun",
      transcript: "Chill C major beat",
      intent: { action: "compose.set_progression", genre: "chill", bpm: 80 },
      genre: "chill",
      key: "C major",
      bpm: 80,
      strudelCode: `setcpm(80/4)
stack(
  // @layer punchy kick [vol:0.90]
  s("bd*4"),
  // @layer crisp snare [muted]
  s("~ sd ~ sd"),
  // @layer warm sub
  note("c2 ~ g1 ~").s("sawtooth"),
  // @layer velvet keys [solo]
  note("<[c3,e3,g3] [f3,a3,c4]>").s("rhodes")
)`,
    });

    const midi = exportSessionToMidi(state);
    const trackNames = extractMidiTrackNames(midi);
    // 1 conductor + 4 labeled layers
    expect((midi[10]! << 8) | midi[11]!).toBe(5);
    expect(trackNames).toEqual([
      "Morning Sun (chill - C major)",
      "punchy kick",
      "crisp snare",
      "warm sub",
      "velvet keys",
    ]);
  });

  it("resolves const declarations referenced by // @layer labeled stack entries in MIDI export", () => {
    const state = applyLiveCodeResponse(createBlankSessionState(), {
      songTitle: "Const Layers",
      transcript: "Test const resolution",
      intent: { action: "compose.set_progression" },
      strudelCode: `setcpm(80/4)
const kickPat = s("bd*4");
const bassPat = note("c2 g1 a1 f1").s("bass");
stack(
  // @layer main kick
  kickPat,
  // @layer sub bass
  bassPat
)`,
    });

    const midi = exportSessionToMidi(state);
    const trackNames = extractMidiTrackNames(midi);
    expect(trackNames).toEqual([
      "Const Layers (blank canvas - C major)",
      "main kick",
      "sub bass",
    ]);
  });

  it("preserves full // @layer comments intact in .strudel project export and saved sections", () => {
    const base = createBlankSessionState();
    expect(base.bpm).toBe(80);
    expect(base.key).toBe("C major");

    const labeledCode = `setcpm(80/4)
stack(
  // @layer warm rhodes [vol:0.85]
  note("<[c3,e3,g3] [f3,a3,c4]>").s("rhodes"),
  // @layer deep bass [muted]
  note("c2 ~ g1 ~").s("bass")
)`;
    const state = applyLiveCodeResponse(base, {
      songTitle: "Canvas Sketch",
      transcript: "Add warm rhodes and deep bass",
      intent: { action: "compose.add_track" },
      strudelCode: labeledCode,
    });

    const savedSections: SavedSection[] = [
      {
        id: "sec-1",
        name: "chorus",
        updatedAt: 1,
        snapshot: {
          songTitle: state.songTitle,
          genre: state.genre,
          key: state.key,
          bpm: state.bpm,
          strudelCode: labeledCode,
          visuals: state.visuals,
          visualCode: state.visualCode,
          lyrics: state.lyrics,
          sampleUrls: state.sampleUrls,
          rig: {
            style: state.genre,
            key: state.key,
            bpm: state.bpm,
            chords: [],
            archetype: state.visuals.archetype,
            tracks: {},
          },
        },
      },
    ];

    const text = exportSessionToStrudelFile(state, savedSections);
    expect(text).toContain("Key: C major | BPM: 80");
    expect(text).toContain("  // @layer warm rhodes [vol:0.85]");
    expect(text).toContain("  // @layer deep bass [muted]");
    expect(text).toContain("//   // @layer warm rhodes [vol:0.85]");
    expect(text).toContain("//   // @layer deep bass [muted]");
  });
});
