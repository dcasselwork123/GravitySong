import "./remote.css";
import { createLightVisuals } from "./lightVisuals";
import {
  createDefaultStudioState,
  type PhoneVisualMode,
  type RemoteContext,
  type RemoteTabId,
  type StudioStatePayload,
} from "./protocol";
import { createRemoteShell } from "./shell";
import { mountAiTab } from "./tabs/aiTab";
import { mountPlayTab } from "./tabs/playTab";
import { mountRecordTab } from "./tabs/recordTab";
import { mountSoundsTab } from "./tabs/soundsTab";
import { mountStudioTab } from "./tabs/studioTab";
import { createRemoteTransport } from "./transport";
import { createWebRtcListenController } from "./webrtcListen";

const VISUAL_MODE_KEY = "disco:remote:visualMode";

function loadVisualMode(): PhoneVisualMode {
  try {
    const saved = window.localStorage.getItem(VISUAL_MODE_KEY);
    if (saved === "light" || saved === "minimal") return saved;
  } catch {
    // ignore storage errors
  }
  return "light";
}

function saveVisualMode(mode: PhoneVisualMode): void {
  try {
    window.localStorage.setItem(VISUAL_MODE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

function triggerHaptic(pattern: number | number[] = 10): void {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore
  }
}

function bootPhoneRemote(): void {
  const root = document.getElementById("remote-root");
  if (!root) return;

  let currentState: StudioStatePayload = createDefaultStudioState();
  let visualMode: PhoneVisualMode = loadVisualMode();

  const transport = createRemoteTransport();
  const listenController = createWebRtcListenController(transport);

  const shell = createRemoteShell(root, {
    onTabChange: () => {
      triggerHaptic(8);
    },
    onQuickPlayToggle: () => {
      triggerHaptic(14);
      void transport
        .sendCommand("toggle-play")
        .then((ack) => {
          if (ack.status === "error") {
            shell.showToast(ack.message || "Play/Pause failed", "error");
          }
        })
        .catch((err) => {
          shell.showToast(err instanceof Error ? err.message : "Studio unreachable", "error");
        });
    },
    onReconnect: () => {
      triggerHaptic(10);
      shell.showToast("Reconnecting to Studio...", "info");
      transport.reconnectNow();
    },
    initialTab: "play",
  });

  const visuals = createLightVisuals(shell.visualsSlot, {
    initialMode: visualMode,
    initialSize: "compact",
    onModeChange: (nextMode) => {
      visualMode = nextMode;
      saveVisualMode(nextMode);
    },
  });

  listenController.onStatusChange((status) => {
    visuals.attachAnalyser(status.active ? listenController.getAnalyserNode() : null);
  });

  const ctx: RemoteContext = {
    transport,
    getState: () => currentState,
    setTab: (tab: RemoteTabId) => {
      shell.setActiveTab(tab);
    },
    showToast: (message, level = "info") => {
      shell.showToast(message, level);
    },
    haptic: triggerHaptic,
    getVisualMode: () => visualMode,
    setVisualMode: (mode: PhoneVisualMode) => {
      visualMode = mode;
      saveVisualMode(mode);
      visuals.setMode(mode);
    },
  };

  const playTab = mountPlayTab(shell.panes.play, ctx, listenController);
  const aiTab = mountAiTab(shell.panes.ai, ctx);
  const recordTab = mountRecordTab(shell.panes.record, ctx);
  const soundsTab = mountSoundsTab(shell.panes.sounds, ctx);
  const studioTab = mountStudioTab(shell.panes.studio, ctx);

  function applyState(next: StudioStatePayload): void {
    currentState = { ...currentState, ...next };
    shell.updateHeader(currentState);
    visuals.updateState(currentState);
    playTab.update(currentState);
    aiTab.update(currentState);
    recordTab.update(currentState);
    soundsTab.update(currentState);
    studioTab.update(currentState);
  }

  transport.onState((incoming) => {
    applyState(incoming);
  });

  transport.onTelemetry((ev) => {
    visuals.pushTelemetry(ev);
  });

  transport.onHudStatus((ev) => {
    studioTab.pushHudStatus(ev);
    if (ev.level === "error") {
      shell.showToast(ev.message, "error");
    } else if (ev.level === "warn") {
      shell.showToast(ev.message, "warn");
    }
  });

  transport.onAck((ack) => {
    studioTab.pushAck(ack);
  });

  transport.onConnection((snap) => {
    shell.updateConnection(snap);
    studioTab.updateConnection(snap);
  });

  applyState(currentState);
  shell.updateConnection(transport.getSnapshot());
  studioTab.updateConnection(transport.getSnapshot());
  transport.connect();

  window.addEventListener("beforeunload", () => {
    listenController.stop(true);
    visuals.destroy();
    playTab.destroy();
    aiTab.destroy();
    recordTab.destroy();
    soundsTab.destroy();
    studioTab.destroy();
    transport.disconnect();
  });
}

bootPhoneRemote();
