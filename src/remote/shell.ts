import type {
  ConnectionStatus,
  RemoteTabId,
  StudioStatePayload,
  TransportSnapshot,
} from "./protocol";

export interface RemoteShellOptions {
  onTabChange: (tab: RemoteTabId) => void;
  onQuickPlayToggle: () => void;
  onReconnect: () => void;
  initialTab?: RemoteTabId;
}

export interface RemoteShell {
  readonly root: HTMLElement;
  readonly visualsSlot: HTMLElement;
  readonly panes: Record<RemoteTabId, HTMLElement>;
  getActiveTab(): RemoteTabId;
  setActiveTab(tab: RemoteTabId, silent?: boolean): void;
  updateHeader(state: StudioStatePayload): void;
  updateConnection(snap: TransportSnapshot): void;
  showToast(
    message: string,
    level?: "info" | "ok" | "warn" | "error",
    durationMs?: number
  ): void;
  setBanner(message: string | null, level?: "error" | "warn" | "info"): void;
  destroy(): void;
}

interface TabDef {
  id: RemoteTabId;
  icon: string;
  label: string;
}

const TAB_DEFS: readonly TabDef[] = [
  { id: "play", icon: "▶", label: "Play" },
  { id: "ai", icon: "✨", label: "AI" },
  { id: "record", icon: "🎙", label: "Record" },
  { id: "sounds", icon: "🎹", label: "Sounds" },
  { id: "studio", icon: "🎛", label: "Studio" },
];

function applyConnectionPill(
  pill: HTMLButtonElement,
  dot: HTMLSpanElement,
  textEl: HTMLSpanElement,
  status: ConnectionStatus,
  rttMs: number | null
): void {
  pill.classList.remove(
    "pill-connected",
    "pill-offline",
    "pill-reconnecting",
    "pill-disconnected"
  );
  dot.setAttribute("aria-hidden", "true");

  switch (status) {
    case "connected": {
      pill.classList.add("pill-connected");
      const rttSuffix =
        typeof rttMs === "number" && Number.isFinite(rttMs)
          ? ` · ${Math.round(rttMs)}ms`
          : "";
      textEl.textContent = `Connected${rttSuffix}`;
      pill.title = "Connected to studio (tap to reconnect)";
      break;
    }
    case "studio-offline":
      pill.classList.add("pill-offline");
      textEl.textContent = "Studio Offline";
      pill.title = "Server reachable, studio tab offline (tap to reconnect)";
      break;
    case "reconnecting":
      pill.classList.add("pill-reconnecting");
      textEl.textContent = "Reconnecting...";
      pill.title = "Reconnecting (tap to retry now)";
      break;
    case "disconnected":
      pill.classList.add("pill-disconnected");
      textEl.textContent = "Disconnected";
      pill.title = "Disconnected (tap to reconnect)";
      break;
  }
}

export function createRemoteShell(
  root: HTMLElement,
  opts: RemoteShellOptions
): RemoteShell {
  root.innerHTML = "";

  const shellEl = document.createElement("div");
  shellEl.className = "remote-shell";

  // ── Sticky Top Header ─────────────────────────────────────────
  const header = document.createElement("header");
  header.className = "remote-header";

  const infoCol = document.createElement("div");
  infoCol.className = "remote-header-info";

  const topRow = document.createElement("div");
  topRow.className = "remote-header-top-row";

  const connPill = document.createElement("button");
  connPill.type = "button";
  connPill.className = "pill pill-btn pill-reconnecting";
  connPill.setAttribute("aria-live", "polite");

  const connDot = document.createElement("span");
  connDot.className = "pill-dot";
  const connText = document.createElement("span");
  connText.textContent = "Reconnecting...";
  connPill.append(connDot, connText);

  const songTitleEl = document.createElement("div");
  songTitleEl.className = "remote-song-title";
  songTitleEl.textContent = "DISCO STUDIO";

  topRow.append(connPill, songTitleEl);

  const songMetaEl = document.createElement("div");
  songMetaEl.className = "remote-song-meta";
  songMetaEl.textContent = "Ready · C minor · 120 BPM";

  infoCol.append(topRow, songMetaEl);

  const quickPlayBtn = document.createElement("button");
  quickPlayBtn.type = "button";
  quickPlayBtn.className = "remote-quick-play";
  quickPlayBtn.setAttribute("aria-label", "Play or Pause");
  quickPlayBtn.textContent = "▶";

  header.append(infoCol, quickPlayBtn);

  // ── Visualizer Container Slot ─────────────────────────────────
  const visualsSlot = document.createElement("div");
  visualsSlot.id = "remote-visuals-slot";
  visualsSlot.className = "remote-visuals-slot";

  // ── Persistent Error / Status Banner Slot ─────────────────────
  const bannerEl = document.createElement("div");
  bannerEl.className = "status-banner";
  bannerEl.setAttribute("role", "alert");

  const bannerTextEl = document.createElement("span");
  const bannerDismissBtn = document.createElement("button");
  bannerDismissBtn.type = "button";
  bannerDismissBtn.className = "status-banner-dismiss";
  bannerDismissBtn.setAttribute("aria-label", "Dismiss message");
  bannerDismissBtn.textContent = "✕";
  bannerEl.append(bannerTextEl, bannerDismissBtn);

  // ── Main Content & 5 Persistent Tab Panes ─────────────────────
  const mainEl = document.createElement("main");
  mainEl.className = "remote-main";

  const panes = {} as Record<RemoteTabId, HTMLElement>;
  for (const def of TAB_DEFS) {
    const pane = document.createElement("section");
    pane.className = "remote-pane";
    pane.dataset.tab = def.id;
    pane.setAttribute("role", "tabpanel");
    pane.setAttribute("aria-label", def.label);
    panes[def.id] = pane;
    mainEl.appendChild(pane);
  }

  // ── Floating Toast Area ───────────────────────────────────────
  const toastContainer = document.createElement("div");
  toastContainer.className = "toast-container";
  toastContainer.setAttribute("aria-live", "polite");

  // ── Sticky Bottom 5-Tab Navigation Bar ────────────────────────
  const navEl = document.createElement("nav");
  navEl.className = "remote-nav";
  navEl.setAttribute("role", "tablist");
  navEl.setAttribute("aria-label", "Remote sections");

  const tabButtons = new Map<RemoteTabId, HTMLButtonElement>();
  for (const def of TAB_DEFS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "remote-nav-tab";
    btn.dataset.tab = def.id;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", "false");

    const iconSpan = document.createElement("span");
    iconSpan.className = "remote-nav-tab-icon";
    iconSpan.setAttribute("aria-hidden", "true");
    iconSpan.textContent = def.icon;

    const labelSpan = document.createElement("span");
    labelSpan.className = "remote-nav-tab-label";
    labelSpan.textContent = def.label;

    btn.append(iconSpan, labelSpan);
    navEl.appendChild(btn);
    tabButtons.set(def.id, btn);
  }

  shellEl.append(header, visualsSlot, bannerEl, mainEl, toastContainer, navEl);
  root.appendChild(shellEl);

  let activeTab: RemoteTabId = opts.initialTab ?? "play";
  const toastTimers = new Set<number>();

  function setActiveTab(tab: RemoteTabId, silent = false): void {
    activeTab = tab;
    for (const def of TAB_DEFS) {
      const isCurrent = def.id === tab;
      panes[def.id].classList.toggle("active", isCurrent);
      const btn = tabButtons.get(def.id);
      if (btn) {
        btn.classList.toggle("active", isCurrent);
        btn.setAttribute("aria-selected", isCurrent ? "true" : "false");
      }
    }
    mainEl.scrollTop = 0;
    if (!silent) {
      opts.onTabChange(tab);
    }
  }

  function setBanner(
    message: string | null,
    level: "error" | "warn" | "info" = "error"
  ): void {
    bannerEl.classList.remove("visible", "warn", "info");
    if (!message || !message.trim()) {
      bannerTextEl.textContent = "";
      return;
    }
    bannerTextEl.textContent = message;
    if (level === "warn") bannerEl.classList.add("warn");
    if (level === "info") bannerEl.classList.add("info");
    bannerEl.classList.add("visible");
  }

  function showToast(
    message: string,
    level: "info" | "ok" | "warn" | "error" = "info",
    durationMs = 2400
  ): void {
    if (!message.trim()) return;
    // Keep at most 2 stacked toasts so the screen never clogs
    while (toastContainer.children.length >= 2) {
      const first = toastContainer.firstElementChild;
      if (first) first.remove();
    }
    const toast = document.createElement("div");
    toast.className = "toast";
    if (level === "ok") toast.classList.add("toast-ok");
    else if (level === "warn") toast.classList.add("toast-warn");
    else if (level === "error") toast.classList.add("toast-error");
    toast.textContent = message;
    toastContainer.appendChild(toast);

    const timer = window.setTimeout(() => {
      toastTimers.delete(timer);
      toast.remove();
    }, durationMs);
    toastTimers.add(timer);
  }

  function updateHeader(state: StudioStatePayload): void {
    const title = (state.songTitle || state.genre || "DISCO STUDIO").trim();
    songTitleEl.textContent = title;

    const genre = state.genre || "Ready";
    const key = state.key || "C minor";
    const bpmText =
      typeof state.bpm === "number" && Number.isFinite(state.bpm)
        ? `${Math.round(state.bpm)} BPM`
        : "-- BPM";
    const secSuffix = state.activeSection ? ` · ${state.activeSection}` : "";
    songMetaEl.textContent = `${genre} · ${key} · ${bpmText}${secSuffix}`;

    quickPlayBtn.classList.toggle("playing", Boolean(state.isPlaying));
    quickPlayBtn.textContent = state.isPlaying ? "⏸" : "▶";
    quickPlayBtn.setAttribute(
      "aria-label",
      state.isPlaying ? "Pause playback" : "Start playback"
    );
  }

  function updateConnection(snap: TransportSnapshot): void {
    applyConnectionPill(connPill, connDot, connText, snap.status, snap.rttMs);
    if (snap.lastError && snap.status === "disconnected") {
      setBanner(snap.lastError, "error");
    } else if (snap.status === "connected") {
      // Clear stale connection error banner once reconnected
      if (bannerEl.classList.contains("visible") && !bannerEl.classList.contains("info")) {
        setBanner(null);
      }
    }
  }

  // Wire listeners
  const onConnClick = (): void => {
    opts.onReconnect();
  };
  const onQuickPlayClick = (): void => {
    opts.onQuickPlayToggle();
  };
  const onBannerDismiss = (): void => {
    setBanner(null);
  };
  const tabClickHandlers = new Map<HTMLButtonElement, () => void>();

  connPill.addEventListener("click", onConnClick);
  quickPlayBtn.addEventListener("click", onQuickPlayClick);
  bannerDismissBtn.addEventListener("click", onBannerDismiss);

  for (const [id, btn] of tabButtons) {
    const handler = (): void => setActiveTab(id);
    tabClickHandlers.set(btn, handler);
    btn.addEventListener("click", handler);
  }

  // Initialize default active tab silently
  setActiveTab(activeTab, true);

  return {
    root: shellEl,
    visualsSlot,
    panes,
    getActiveTab: () => activeTab,
    setActiveTab,
    updateHeader,
    updateConnection,
    showToast,
    setBanner,
    destroy(): void {
      connPill.removeEventListener("click", onConnClick);
      quickPlayBtn.removeEventListener("click", onQuickPlayClick);
      bannerDismissBtn.removeEventListener("click", onBannerDismiss);
      for (const [btn, handler] of tabClickHandlers) {
        btn.removeEventListener("click", handler);
      }
      for (const timer of toastTimers) {
        window.clearTimeout(timer);
      }
      toastTimers.clear();
      shellEl.remove();
    },
  };
}
