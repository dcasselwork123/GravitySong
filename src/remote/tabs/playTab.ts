import type {
  RemoteContext,
  RemoteFavoriteItem,
  StudioStatePayload,
} from "../protocol";
import type {
  WebRtcListenController,
  WebRtcListenStatus,
} from "../webrtcListen";
import { mountLayersSection } from "./layersSection";
import { mountSectionsSection } from "./sectionsSection";

export interface MountedPlayTab {
  update(state: StudioStatePayload): void;
  destroy(): void;
}

const MIN_BPM = 60;
const MAX_BPM = 200;
const TAP_RESET_MS = 2200;
const TAP_WINDOW_SIZE = 6;

function clampBpm(bpm: number): number {
  return Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(bpm)));
}

export function mountPlayTab(
  container: HTMLElement,
  ctx: RemoteContext,
  listenController: WebRtcListenController
): MountedPlayTab {
  container.innerHTML = "";

  // ── 1. Transport Card ─────────────────────────────────────────
  const transportCard = document.createElement("div");
  transportCard.className = "card";

  const transportLabel = document.createElement("div");
  transportLabel.className = "section-label";
  transportLabel.textContent = "Transport";

  const playHeroBtn = document.createElement("button");
  playHeroBtn.type = "button";
  playHeroBtn.className = "btn btn-hero btn-primary";
  playHeroBtn.textContent = "▶ Play";

  const secondaryRow = document.createElement("div");
  secondaryRow.className = "grid-2 transport-secondary-row";

  const stopBtn = document.createElement("button");
  stopBtn.type = "button";
  stopBtn.className = "btn btn-danger";
  stopBtn.textContent = "■ Hush";

  const undoBtn = document.createElement("button");
  undoBtn.type = "button";
  undoBtn.className = "btn";
  undoBtn.textContent = "↩ Undo";

  const redoBtn = document.createElement("button");
  redoBtn.type = "button";
  redoBtn.className = "btn";
  redoBtn.textContent = "↪ Redo";

  const newSongBtn = document.createElement("button");
  newSongBtn.type = "button";
  newSongBtn.className = "btn btn-new";
  newSongBtn.textContent = "✦ New";

  secondaryRow.append(stopBtn, undoBtn, redoBtn, newSongBtn);
  transportCard.append(transportLabel, playHeroBtn, secondaryRow);

  // ── 1b. Layer Control Strips (Embedded) ───────────────────────
  const layersHost = document.createElement("div");
  const layersSection = mountLayersSection(layersHost, ctx);

  // ── 2. Tempo Card ─────────────────────────────────────────────
  const tempoCard = document.createElement("div");
  tempoCard.className = "card";

  const tempoHeader = document.createElement("div");
  tempoHeader.className = "card-header";

  const tempoLabel = document.createElement("div");
  tempoLabel.className = "section-label";
  tempoLabel.textContent = "Tempo";

  const tapTempoBtn = document.createElement("button");
  tapTempoBtn.type = "button";
  tapTempoBtn.className = "btn btn-accent";
  tapTempoBtn.textContent = "🥁 Tap Tempo";

  tempoHeader.append(tempoLabel, tapTempoBtn);

  const bpmReadout = document.createElement("div");
  bpmReadout.className = "bpm-readout";

  const bpmValueEl = document.createElement("span");
  bpmValueEl.className = "bpm-value";
  bpmValueEl.textContent = "120";

  const bpmUnitEl = document.createElement("span");
  bpmUnitEl.className = "bpm-unit";
  bpmUnitEl.textContent = "BPM";

  bpmReadout.append(bpmValueEl, bpmUnitEl);

  const nudgeRow = document.createElement("div");
  nudgeRow.className = "grid-4";

  const nudgeDeltas = [-5, -1, 1, 5] as const;
  const nudgeHandlers: Array<{ btn: HTMLButtonElement; fn: () => void }> = [];
  for (const delta of nudgeDeltas) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn";
    btn.textContent = delta > 0 ? `+${delta}` : `${delta}`;
    const fn = (): void => {
      ctx.haptic(8);
      void ctx.transport.sendCommand("bpm-delta", delta).then((ack) => {
        if (ack.status === "error") {
          ctx.showToast(ack.message || "BPM change failed", "error");
        }
      });
    };
    btn.addEventListener("click", fn);
    nudgeHandlers.push({ btn, fn });
    nudgeRow.appendChild(btn);
  }

  const bpmSliderRow = document.createElement("div");
  bpmSliderRow.className = "slider-row";

  const bpmMinLabel = document.createElement("span");
  bpmMinLabel.textContent = `${MIN_BPM}`;

  const bpmSlider = document.createElement("input");
  bpmSlider.type = "range";
  bpmSlider.className = "slider-lg";
  bpmSlider.min = `${MIN_BPM}`;
  bpmSlider.max = `${MAX_BPM}`;
  bpmSlider.step = "1";
  bpmSlider.value = "120";
  bpmSlider.setAttribute("aria-label", "Tempo BPM");

  const bpmMaxLabel = document.createElement("span");
  bpmMaxLabel.textContent = `${MAX_BPM}`;

  bpmSliderRow.append(bpmMinLabel, bpmSlider, bpmMaxLabel);
  tempoCard.append(tempoHeader, bpmReadout, nudgeRow, bpmSliderRow);

  // ── 3. Mixer & Phone Audio Card ───────────────────────────────
  const mixerCard = document.createElement("div");
  mixerCard.className = "card";

  const mixerHeader = document.createElement("div");
  mixerHeader.className = "card-header";

  const mixerLabel = document.createElement("div");
  mixerLabel.className = "section-label";
  mixerLabel.textContent = "Mixer & Phone Audio";

  const pcMuteBtn = document.createElement("button");
  pcMuteBtn.type = "button";
  pcMuteBtn.className = "btn";
  pcMuteBtn.textContent = "🔈 PC Mute";

  mixerHeader.append(mixerLabel, pcMuteBtn);

  const volRow = document.createElement("div");
  volRow.className = "slider-row";

  const volTitle = document.createElement("span");
  volTitle.textContent = "Vol";

  const volSlider = document.createElement("input");
  volSlider.type = "range";
  volSlider.className = "slider-lg";
  volSlider.min = "0";
  volSlider.max = "100";
  volSlider.step = "1";
  volSlider.value = "85";
  volSlider.setAttribute("aria-label", "Master Volume");

  const volValEl = document.createElement("span");
  volValEl.className = "slider-val";
  volValEl.textContent = "85%";

  volRow.append(volTitle, volSlider, volValEl);

  const listenRow = document.createElement("div");
  listenRow.className = "row";

  const listenBtn = document.createElement("button");
  listenBtn.type = "button";
  listenBtn.className = "btn btn-lg";
  listenBtn.style.flex = "1";
  listenBtn.textContent = "🔊 Listen on Phone";

  const airplayBtn = document.createElement("button");
  airplayBtn.type = "button";
  airplayBtn.className = "btn btn-lg";
  airplayBtn.textContent = "📺 AirPlay";
  airplayBtn.title = "AirPlay to Apple TV";

  listenRow.append(listenBtn, airplayBtn);

  const listenStatusEl = document.createElement("div");
  listenStatusEl.className = "listen-status-line";

  const pcMutedBanner = document.createElement("div");
  pcMutedBanner.className = "pc-muted-banner";
  pcMutedBanner.textContent = "📱 PC speakers muted — listening on phone";

  const videoSlot = document.createElement("div");
  const videoEl = listenController.getVideoElement();
  videoSlot.appendChild(videoEl);

  mixerCard.append(
    mixerHeader,
    volRow,
    listenRow,
    listenStatusEl,
    pcMutedBanner,
    videoSlot
  );

  // ── 4. Song Sections Panel (Embedded) ─────────────────────────
  const sectionsHost = document.createElement("div");
  const sectionsPanel = mountSectionsSection(sectionsHost, ctx);

  // ── 5. Favorites & Export Card ────────────────────────────────
  const favExportCard = document.createElement("div");
  favExportCard.className = "card";

  const favHeader = document.createElement("div");
  favHeader.className = "card-header";

  const favLabel = document.createElement("div");
  favLabel.className = "section-label";
  favLabel.textContent = "Favorites & Export";

  const saveFavBtn = document.createElement("button");
  saveFavBtn.type = "button";
  saveFavBtn.className = "btn btn-gold";
  saveFavBtn.textContent = "★ Save Favorite";

  favHeader.append(favLabel, saveFavBtn);

  const favChipsRow = document.createElement("div");
  favChipsRow.className = "chip-scroll";

  const favEmptyHint = document.createElement("div");
  favEmptyHint.className = "muted-hint";
  favEmptyHint.textContent = "No favorites saved yet.";

  const exportRow = document.createElement("div");
  exportRow.className = "grid-3";

  const exportWavBtn = document.createElement("button");
  exportWavBtn.type = "button";
  exportWavBtn.className = "btn btn-danger";
  exportWavBtn.textContent = "● WAV";

  const exportMidiBtn = document.createElement("button");
  exportMidiBtn.type = "button";
  exportMidiBtn.className = "btn btn-accent";
  exportMidiBtn.textContent = "🎹 MIDI";

  const exportStrudelBtn = document.createElement("button");
  exportStrudelBtn.type = "button";
  exportStrudelBtn.className = "btn";
  exportStrudelBtn.textContent = "📄 .strudel";

  exportRow.append(exportWavBtn, exportMidiBtn, exportStrudelBtn);
  favExportCard.append(favHeader, favChipsRow, favEmptyHint, exportRow);

  // Mount all cards in order
  container.append(
    transportCard,
    layersHost,
    tempoCard,
    mixerCard,
    sectionsHost,
    favExportCard
  );

  // ── Internal State & Debouncers ───────────────────────────────
  let tapTimestamps: number[] = [];
  let bpmDebounceTimer: number | null = null;
  let volDebounceTimer: number | null = null;
  let bpmDragging = false;
  let volDragging = false;
  let lastFavKey = "";
  let prevHadSongContent = false;

  function renderListenStatus(status: WebRtcListenStatus): void {
    listenBtn.classList.toggle("active", status.active);
    listenBtn.textContent = status.active
      ? "🔇 Stop Listening"
      : "🔊 Listen on Phone";

    listenStatusEl.textContent = status.airplayWireless
      ? "📺 Playing via AirPlay"
      : status.message;
    listenStatusEl.classList.toggle("clickable", status.phase === "blocked");
    listenStatusEl.classList.toggle("live", status.phase === "live");
  }

  function renderFavorites(items: RemoteFavoriteItem[]): void {
    const key = JSON.stringify(items);
    if (key === lastFavKey) return;
    lastFavKey = key;

    favChipsRow.innerHTML = "";
    if (items.length === 0) {
      favChipsRow.style.display = "none";
      favEmptyHint.style.display = "block";
      return;
    }

    favChipsRow.style.display = "flex";
    favEmptyHint.style.display = "none";

    for (const fav of items) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "btn-chip";
      chip.textContent = `${fav.label} · ${Math.round(fav.bpm)}`;
      chip.addEventListener("click", () => {
        ctx.haptic(10);
        void ctx.transport.sendCommand("load-favorite", fav.id).then((ack) => {
          if (ack.status === "error") {
            ctx.showToast(ack.message || "Could not load favorite", "error");
          } else {
            ctx.showToast(`Loaded: ${fav.label}`, "ok");
          }
        });
      });
      favChipsRow.appendChild(chip);
    }
  }

  // ── Event Listeners ───────────────────────────────────────────
  const onPlayClick = (): void => {
    ctx.haptic(14);
    void ctx.transport.sendCommand("toggle-play").then((ack) => {
      if (ack.status === "error") {
        ctx.showToast(ack.message || "Play/Pause failed", "error");
      }
    });
  };

  const onStopClick = (): void => {
    ctx.haptic(16);
    void ctx.transport.sendCommand("stop").then((ack) => {
      if (ack.status === "error") {
        ctx.showToast(ack.message || "Stop failed", "error");
      } else {
        ctx.showToast("Hushed", "info");
      }
    });
  };

  const onUndoClick = (): void => {
    ctx.haptic(10);
    void ctx.transport.sendCommand("undo").then((ack) => {
      if (ack.status === "error") {
        ctx.showToast(ack.message || "Nothing to undo", "warn");
      } else {
        ctx.showToast("Undid edit", "info");
      }
    });
  };

  const onRedoClick = (): void => {
    ctx.haptic(10);
    void ctx.transport.sendCommand("redo").then((ack) => {
      if (ack.status === "error") {
        ctx.showToast(ack.message || "Nothing to redo", "warn");
      } else {
        ctx.showToast("Redid edit", "info");
      }
    });
  };

  const onNewSongClick = (): void => {
    ctx.haptic(14);
    layersSection.resetForFreshSong();
    void ctx.transport
      .sendCommand("new-song")
      .then((ack) => {
        if (ack.status === "error") {
          ctx.showToast(ack.message || "Could not start new song", "error");
        } else {
          ctx.showToast("Started fresh song", "ok");
        }
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : "Could not start new song";
        ctx.showToast(msg, "error");
      });
  };

  const onTapTempoClick = (): void => {
    ctx.haptic(10);
    const now = performance.now();
    const lastTap = tapTimestamps[tapTimestamps.length - 1];
    if (lastTap !== undefined && now - lastTap > TAP_RESET_MS) {
      tapTimestamps = [];
    }
    tapTimestamps.push(now);
    if (tapTimestamps.length > TAP_WINDOW_SIZE) {
      tapTimestamps.shift();
    }
    if (tapTimestamps.length < 2) {
      ctx.showToast("Keep tapping...", "info");
      return;
    }

    let totalInterval = 0;
    for (let i = 1; i < tapTimestamps.length; i++) {
      const prev = tapTimestamps[i - 1]!;
      const curr = tapTimestamps[i]!;
      totalInterval += curr - prev;
    }
    const avgMs = totalInterval / (tapTimestamps.length - 1);
    if (avgMs <= 0) return;

    const computedBpm = clampBpm(60000 / avgMs);
    bpmValueEl.textContent = `${computedBpm}`;
    bpmSlider.value = `${computedBpm}`;
    void ctx.transport.sendCommand("set-bpm", computedBpm);
  };

  const onBpmSliderDown = (): void => {
    bpmDragging = true;
  };

  const onBpmSliderUp = (): void => {
    bpmDragging = false;
  };

  const onBpmSliderInput = (): void => {
    const val = clampBpm(Number(bpmSlider.value));
    bpmValueEl.textContent = `${val}`;
    if (bpmDebounceTimer !== null) {
      window.clearTimeout(bpmDebounceTimer);
    }
    bpmDebounceTimer = window.setTimeout(() => {
      bpmDebounceTimer = null;
      void ctx.transport.sendCommand("set-bpm", val);
    }, 90);
  };

  const onVolSliderDown = (): void => {
    volDragging = true;
  };

  const onVolSliderUp = (): void => {
    volDragging = false;
  };

  const onVolSliderInput = (): void => {
    const pct = Math.max(0, Math.min(100, Math.round(Number(volSlider.value))));
    volValEl.textContent = `${pct}%`;
    if (volDebounceTimer !== null) {
      window.clearTimeout(volDebounceTimer);
    }
    volDebounceTimer = window.setTimeout(() => {
      volDebounceTimer = null;
      void ctx.transport.sendCommand("volume", pct / 100);
    }, 80);
  };

  const onPcMuteClick = (): void => {
    ctx.haptic(10);
    void ctx.transport.sendCommand("toggle-pc-mute").then((ack) => {
      if (ack.status === "error") {
        ctx.showToast(ack.message || "Mute toggle failed", "error");
      }
    });
  };

  const onListenClick = (): void => {
    ctx.haptic(12);
    listenController.toggle();
  };

  const onAirPlayClick = (): void => {
    ctx.haptic(10);
    const res = listenController.showAirPlayPicker();
    if (!res.ok && res.reason) {
      ctx.showToast(res.reason, "warn");
    }
  };

  const onListenStatusClick = (): void => {
    if (listenController.getStatus().phase === "blocked") {
      listenController.resumeAudio();
    }
  };

  const onSaveFavClick = (): void => {
    ctx.haptic(12);
    void ctx.transport.sendCommand("save-favorite").then((ack) => {
      if (ack.status === "error") {
        ctx.showToast(ack.message || "Save favorite failed", "error");
      } else {
        ctx.showToast("Saved to Favorites ★", "ok");
      }
    });
  };

  const onExportWavClick = (): void => {
    ctx.haptic(14);
    void ctx.transport.sendCommand("toggle-record-wav").then((ack) => {
      if (ack.status === "error") {
        ctx.showToast(ack.message || "WAV export toggle failed", "error");
      } else {
        ctx.showToast(ack.message || "Toggled Master WAV recording", "info");
      }
    });
  };

  const onExportMidiClick = (): void => {
    ctx.haptic(12);
    void ctx.transport.sendCommand("export-midi").then((ack) => {
      if (ack.status === "error") {
        ctx.showToast(ack.message || "MIDI export failed", "error");
      } else {
        ctx.showToast("Exported Multi-Track MIDI (.mid)", "ok");
      }
    });
  };

  const onExportStrudelClick = (): void => {
    ctx.haptic(12);
    void ctx.transport.sendCommand("export-project").then((ack) => {
      if (ack.status === "error") {
        ctx.showToast(ack.message || "Strudel export failed", "error");
      } else {
        ctx.showToast("Exported .strudel script", "ok");
      }
    });
  };

  playHeroBtn.addEventListener("click", onPlayClick);
  stopBtn.addEventListener("click", onStopClick);
  undoBtn.addEventListener("click", onUndoClick);
  redoBtn.addEventListener("click", onRedoClick);
  newSongBtn.addEventListener("click", onNewSongClick);
  tapTempoBtn.addEventListener("click", onTapTempoClick);
  bpmSlider.addEventListener("pointerdown", onBpmSliderDown);
  bpmSlider.addEventListener("pointerup", onBpmSliderUp);
  bpmSlider.addEventListener("pointercancel", onBpmSliderUp);
  bpmSlider.addEventListener("input", onBpmSliderInput);
  volSlider.addEventListener("pointerdown", onVolSliderDown);
  volSlider.addEventListener("pointerup", onVolSliderUp);
  volSlider.addEventListener("pointercancel", onVolSliderUp);
  volSlider.addEventListener("input", onVolSliderInput);
  pcMuteBtn.addEventListener("click", onPcMuteClick);
  listenBtn.addEventListener("click", onListenClick);
  airplayBtn.addEventListener("click", onAirPlayClick);
  listenStatusEl.addEventListener("click", onListenStatusClick);
  saveFavBtn.addEventListener("click", onSaveFavClick);
  exportWavBtn.addEventListener("click", onExportWavClick);
  exportMidiBtn.addEventListener("click", onExportMidiClick);
  exportStrudelBtn.addEventListener("click", onExportStrudelClick);

  const unsubListen = listenController.onStatusChange(renderListenStatus);
  renderListenStatus(listenController.getStatus());

  function update(state: StudioStatePayload): void {
    // Transport
    const playing = Boolean(state.isPlaying);
    playHeroBtn.classList.toggle("playing", playing);
    playHeroBtn.textContent = playing ? "⏸ Pause" : "▶ Play";

    if (typeof state.canUndo === "boolean") {
      undoBtn.disabled = !state.canUndo;
    }
    if (typeof state.canRedo === "boolean") {
      redoBtn.disabled = !state.canRedo;
    }

    // Tempo
    if (
      !bpmDragging &&
      typeof state.bpm === "number" &&
      Number.isFinite(state.bpm) &&
      state.bpm > 0
    ) {
      const clamped = clampBpm(state.bpm);
      bpmValueEl.textContent = `${clamped}`;
      bpmSlider.value = `${clamped}`;
    }

    // Mixer
    if (
      !volDragging &&
      typeof state.masterVolume === "number" &&
      Number.isFinite(state.masterVolume)
    ) {
      const pct = Math.max(0, Math.min(100, Math.round(state.masterVolume * 100)));
      volSlider.value = `${pct}`;
      volValEl.textContent = `${pct}%`;
    }

    const pcMuted = Boolean(state.pcMuted);
    pcMuteBtn.classList.toggle("active", pcMuted);
    pcMuteBtn.textContent = pcMuted ? "🔇 PC Muted" : "🔈 PC Mute";
    pcMutedBanner.classList.toggle("visible", pcMuted);

    // Layers
    const incomingLayers = Array.isArray(state.layers) ? state.layers : [];
    const isFreshBlank =
      state.genre === "blank canvas" && incomingLayers.length === 0;
    if (isFreshBlank && prevHadSongContent) {
      layersSection.resetForFreshSong();
    }
    prevHadSongContent =
      !isFreshBlank &&
      (incomingLayers.length > 0 ||
        (Boolean(state.genre) &&
          state.genre !== "Ready" &&
          state.genre !== "blank canvas"));
    layersSection.update(incomingLayers);

    // Sections
    sectionsPanel.update(state);

    // Favorites & Export
    renderFavorites(Array.isArray(state.favorites) ? state.favorites : []);

    const recWav = Boolean(state.isRecording);
    exportWavBtn.classList.toggle("recording", recWav);
    exportWavBtn.textContent = recWav ? "■ Save WAV" : "● WAV";
  }

  return {
    update,
    destroy(): void {
      if (bpmDebounceTimer !== null) window.clearTimeout(bpmDebounceTimer);
      if (volDebounceTimer !== null) window.clearTimeout(volDebounceTimer);
      unsubListen();
      layersSection.destroy();
      sectionsPanel.destroy();

      playHeroBtn.removeEventListener("click", onPlayClick);
      stopBtn.removeEventListener("click", onStopClick);
      undoBtn.removeEventListener("click", onUndoClick);
      redoBtn.removeEventListener("click", onRedoClick);
      newSongBtn.removeEventListener("click", onNewSongClick);
      tapTempoBtn.removeEventListener("click", onTapTempoClick);
      bpmSlider.removeEventListener("pointerdown", onBpmSliderDown);
      bpmSlider.removeEventListener("pointerup", onBpmSliderUp);
      bpmSlider.removeEventListener("pointercancel", onBpmSliderUp);
      bpmSlider.removeEventListener("input", onBpmSliderInput);
      volSlider.removeEventListener("pointerdown", onVolSliderDown);
      volSlider.removeEventListener("pointerup", onVolSliderUp);
      volSlider.removeEventListener("pointercancel", onVolSliderUp);
      volSlider.removeEventListener("input", onVolSliderInput);
      pcMuteBtn.removeEventListener("click", onPcMuteClick);
      listenBtn.removeEventListener("click", onListenClick);
      airplayBtn.removeEventListener("click", onAirPlayClick);
      listenStatusEl.removeEventListener("click", onListenStatusClick);
      saveFavBtn.removeEventListener("click", onSaveFavClick);
      exportWavBtn.removeEventListener("click", onExportWavClick);
      exportMidiBtn.removeEventListener("click", onExportMidiClick);
      exportStrudelBtn.removeEventListener("click", onExportStrudelClick);

      for (const { btn, fn } of nudgeHandlers) {
        btn.removeEventListener("click", fn);
      }

      container.innerHTML = "";
    },
  };
}
