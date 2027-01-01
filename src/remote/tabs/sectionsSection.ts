import type { RemoteSectionSummary } from "../../state/sections";
import type { RemoteContext, StudioStatePayload } from "../protocol";

export interface MountedSectionPanel {
  update(state: StudioStatePayload): void;
  destroy(): void;
}

const QUICK_SECTION_NAMES = [
  "Intro",
  "Verse",
  "Chorus",
  "Bridge",
  "Drop",
  "Outro",
] as const;

export function mountSectionsSection(
  container: HTMLElement,
  ctx: RemoteContext
): MountedSectionPanel {
  const card = document.createElement("div");
  card.className = "card";

  // ── Header Row ────────────────────────────────────────────────
  const header = document.createElement("div");
  header.className = "card-header";

  const titleEl = document.createElement("div");
  titleEl.className = "section-label";
  titleEl.textContent = "Song Sections";

  const newToggleBtn = document.createElement("button");
  newToggleBtn.type = "button";
  newToggleBtn.className = "btn btn-primary";
  newToggleBtn.textContent = "+ New Section";

  header.append(titleEl, newToggleBtn);

  // ── Prev / Next / Play All Row ────────────────────────────────
  const transportRow = document.createElement("div");
  transportRow.className = "grid-3";

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "btn";
  prevBtn.textContent = "◀ Prev";

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "btn";
  nextBtn.textContent = "Next ▶";

  const playAllBtn = document.createElement("button");
  playAllBtn.type = "button";
  playAllBtn.className = "btn";
  playAllBtn.textContent = "🔁 Play All";

  transportRow.append(prevBtn, nextBtn, playAllBtn);

  // ── Saved Sections Grid ───────────────────────────────────────
  const sectionsGrid = document.createElement("div");
  sectionsGrid.className = "sections-grid";

  const emptyHint = document.createElement("div");
  emptyHint.className = "section-empty-hint";
  emptyHint.textContent =
    'No saved sections yet — tap + New Section or say "call this chorus".';

  // ── Inline "+ New Section" Creator Panel ──────────────────────
  const creatorPanel = document.createElement("div");
  creatorPanel.className = "section-creator-panel";

  const quickLabel = document.createElement("div");
  quickLabel.className = "section-label";
  quickLabel.textContent = "Quick Name";

  const quickChipsRow = document.createElement("div");
  quickChipsRow.className = "row-wrap";

  const quickChipHandlers: Array<{ btn: HTMLButtonElement; fn: () => void }> = [];
  for (const quickName of QUICK_SECTION_NAMES) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "btn-chip";
    chip.textContent = quickName;
    const fn = (): void => {
      void createSection(quickName);
    };
    chip.addEventListener("click", fn);
    quickChipHandlers.push({ btn: chip, fn });
    quickChipsRow.appendChild(chip);
  }

  const customForm = document.createElement("form");
  customForm.className = "row";

  const customInput = document.createElement("input");
  customInput.type = "text";
  customInput.className = "field-input";
  customInput.placeholder = "Custom section name...";
  customInput.maxLength = 28;
  customInput.autocomplete = "off";

  const customSubmitBtn = document.createElement("button");
  customSubmitBtn.type = "submit";
  customSubmitBtn.className = "btn btn-primary";
  customSubmitBtn.textContent = "Create";

  customForm.append(customInput, customSubmitBtn);
  creatorPanel.append(quickLabel, quickChipsRow, customForm);

  // ── Active Section Manage Bar (Rename / Delete) ───────────────
  const manageBar = document.createElement("div");
  manageBar.className = "section-manage-bar";
  manageBar.style.display = "none";

  const activeLabel = document.createElement("div");
  activeLabel.className = "section-manage-label";

  const renameToggleBtn = document.createElement("button");
  renameToggleBtn.type = "button";
  renameToggleBtn.className = "btn";
  renameToggleBtn.textContent = "✎ Rename";

  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "btn btn-danger";
  deleteBtn.textContent = "🗑 Delete";

  manageBar.append(activeLabel, renameToggleBtn, deleteBtn);

  // ── Inline Rename Panel ───────────────────────────────────────
  const renameForm = document.createElement("form");
  renameForm.className = "row";
  renameForm.style.display = "none";

  const renameInput = document.createElement("input");
  renameInput.type = "text";
  renameInput.className = "field-input";
  renameInput.placeholder = "New section name...";
  renameInput.maxLength = 28;
  renameInput.autocomplete = "off";

  const renameSaveBtn = document.createElement("button");
  renameSaveBtn.type = "submit";
  renameSaveBtn.className = "btn btn-accent";
  renameSaveBtn.textContent = "Save";

  const renameCancelBtn = document.createElement("button");
  renameCancelBtn.type = "button";
  renameCancelBtn.className = "btn";
  renameCancelBtn.textContent = "Cancel";

  renameForm.append(renameInput, renameSaveBtn, renameCancelBtn);

  card.append(
    header,
    transportRow,
    sectionsGrid,
    emptyHint,
    creatorPanel,
    manageBar,
    renameForm
  );
  container.appendChild(card);

  // ── Internal State ────────────────────────────────────────────
  let currentSections: RemoteSectionSummary[] = [];
  let activeSectionId: string | null = null;
  let queuedSectionId: string | null = null;
  let creatorOpen = false;
  let renameOpen = false;
  let deleteConfirmArmed = false;
  let deleteConfirmTimer: number | null = null;
  let lastRenderKey = "";

  function resetDeleteConfirm(): void {
    deleteConfirmArmed = false;
    if (deleteConfirmTimer !== null) {
      window.clearTimeout(deleteConfirmTimer);
      deleteConfirmTimer = null;
    }
    deleteBtn.textContent = "🗑 Delete";
    deleteBtn.classList.remove("active");
  }

  function setCreatorOpen(open: boolean): void {
    creatorOpen = open;
    creatorPanel.classList.toggle("open", open);
    newToggleBtn.textContent = open ? "✕ Close" : "+ New Section";
    if (open) {
      setRenameOpen(false);
    }
  }

  function setRenameOpen(open: boolean): void {
    renameOpen = open;
    renameForm.style.display = open ? "flex" : "none";
    if (open) {
      setCreatorOpen(false);
      resetDeleteConfirm();
      const active = getActiveSection();
      renameInput.value = active ? active.name : "";
      renameInput.focus();
    }
  }

  function getActiveSection(): RemoteSectionSummary | null {
    if (!activeSectionId) return null;
    return currentSections.find((s) => s.id === activeSectionId) ?? null;
  }

  async function createSection(name?: string): Promise<void> {
    ctx.haptic(12);
    const trimmed = name?.trim();
    setCreatorOpen(false);
    customInput.value = "";
    const ack = await ctx.transport.sendCommand(
      "new-section",
      trimmed || undefined
    );
    if (ack.status === "error") {
      ctx.showToast(ack.message || "Failed to create section", "error");
    } else {
      ctx.showToast(
        trimmed ? `Created section: ${trimmed}` : "Created new section",
        "ok"
      );
    }
  }

  async function gotoSection(sec: RemoteSectionSummary): Promise<void> {
    ctx.haptic(10);
    resetDeleteConfirm();
    const ack = await ctx.transport.sendCommand("goto-section", sec.id);
    if (ack.status === "error") {
      ctx.showToast(ack.message || `Could not jump to ${sec.name}`, "error");
    } else {
      ctx.showToast(`Section: ${sec.name}`, "info");
    }
  }

  function renderSectionButtons(): void {
    const key = JSON.stringify({
      sections: currentSections,
      activeSectionId,
      queuedSectionId,
    });
    if (key === lastRenderKey) return;
    lastRenderKey = key;

    sectionsGrid.innerHTML = "";
    if (currentSections.length === 0) {
      sectionsGrid.style.display = "none";
      emptyHint.style.display = "block";
      manageBar.style.display = "none";
      setRenameOpen(false);
      resetDeleteConfirm();
      return;
    }

    sectionsGrid.style.display = "grid";
    emptyHint.style.display = "none";

    for (const sec of currentSections) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn";
      const isActive = sec.id === activeSectionId;
      const isQueued = sec.id === queuedSectionId;
      if (isActive) btn.classList.add("active");
      if (isQueued) btn.classList.add("queued");
      btn.textContent = isQueued ? `⏳ ${sec.name}` : sec.name;
      btn.addEventListener("click", () => {
        void gotoSection(sec);
      });
      sectionsGrid.appendChild(btn);
    }

    const active = getActiveSection();
    if (active) {
      manageBar.style.display = "flex";
      activeLabel.textContent = `Active: ${active.name}`;
    } else {
      manageBar.style.display = "none";
      setRenameOpen(false);
      resetDeleteConfirm();
    }
  }

  // ── Event Listeners ───────────────────────────────────────────
  const onNewToggle = (): void => {
    ctx.haptic(8);
    setCreatorOpen(!creatorOpen);
  };

  const onCustomSubmit = (e: SubmitEvent): void => {
    e.preventDefault();
    void createSection(customInput.value);
  };

  const onPrevClick = async (): Promise<void> => {
    ctx.haptic(10);
    const ack = await ctx.transport.sendCommand("prev-section");
    if (ack.status === "error") {
      ctx.showToast(ack.message || "No previous section", "warn");
    }
  };

  const onNextClick = async (): Promise<void> => {
    ctx.haptic(10);
    const ack = await ctx.transport.sendCommand("next-section");
    if (ack.status === "error") {
      ctx.showToast(ack.message || "No next section", "warn");
    }
  };

  const onPlayAllClick = async (): Promise<void> => {
    ctx.haptic(12);
    const ack = await ctx.transport.sendCommand("toggle-play-all");
    if (ack.status === "error") {
      ctx.showToast(ack.message || "Need at least 2 sections for Play All", "warn");
    }
  };

  const onRenameToggle = (): void => {
    ctx.haptic(8);
    setRenameOpen(!renameOpen);
  };

  const onRenameCancel = (): void => {
    setRenameOpen(false);
  };

  const onRenameSubmit = async (e: SubmitEvent): Promise<void> => {
    e.preventDefault();
    const active = getActiveSection();
    const nextName = renameInput.value.trim();
    if (!active || !nextName) return;
    ctx.haptic(12);
    setRenameOpen(false);
    const ack = await ctx.transport.sendCommand("rename-section", {
      id: active.id,
      name: nextName,
    });
    if (ack.status === "error") {
      ctx.showToast(ack.message || "Rename failed", "error");
    } else {
      ctx.showToast(`Renamed to ${nextName}`, "ok");
    }
  };

  const onDeleteClick = async (): Promise<void> => {
    const active = getActiveSection();
    if (!active) return;
    if (!deleteConfirmArmed) {
      ctx.haptic(15);
      deleteConfirmArmed = true;
      deleteBtn.textContent = "Confirm?";
      deleteBtn.classList.add("active");
      deleteConfirmTimer = window.setTimeout(() => {
        resetDeleteConfirm();
      }, 3000);
      return;
    }
    ctx.haptic([15, 30, 15]);
    resetDeleteConfirm();
    const ack = await ctx.transport.sendCommand("delete-section", active.id);
    if (ack.status === "error") {
      ctx.showToast(ack.message || "Delete failed", "error");
    } else {
      ctx.showToast(`Deleted ${active.name}`, "warn");
    }
  };

  newToggleBtn.addEventListener("click", onNewToggle);
  customForm.addEventListener("submit", onCustomSubmit);
  prevBtn.addEventListener("click", onPrevClick);
  nextBtn.addEventListener("click", onNextClick);
  playAllBtn.addEventListener("click", onPlayAllClick);
  renameToggleBtn.addEventListener("click", onRenameToggle);
  renameCancelBtn.addEventListener("click", onRenameCancel);
  renameForm.addEventListener("submit", onRenameSubmit);
  deleteBtn.addEventListener("click", onDeleteClick);

  function update(state: StudioStatePayload): void {
    currentSections = Array.isArray(state.savedSections)
      ? state.savedSections
      : [];
    activeSectionId = state.activeSectionId ?? null;
    queuedSectionId = state.queuedSectionId ?? null;

    const hasMultiple = currentSections.length >= 2;
    prevBtn.disabled = !hasMultiple;
    nextBtn.disabled = !hasMultiple;
    playAllBtn.disabled = !hasMultiple;

    const playAllOn = Boolean(state.playAll);
    playAllBtn.classList.toggle("active", playAllOn);
    const barsLabel =
      typeof state.playAllBars === "number" && state.playAllBars > 0
        ? ` (${state.playAllBars}b)`
        : "";
    playAllBtn.textContent = playAllOn
      ? `🔁 Playing${barsLabel}`
      : "🔁 Play All";

    renderSectionButtons();
  }

  // Initial render
  renderSectionButtons();

  return {
    update,
    destroy(): void {
      resetDeleteConfirm();
      newToggleBtn.removeEventListener("click", onNewToggle);
      customForm.removeEventListener("submit", onCustomSubmit);
      prevBtn.removeEventListener("click", onPrevClick);
      nextBtn.removeEventListener("click", onNextClick);
      playAllBtn.removeEventListener("click", onPlayAllClick);
      renameToggleBtn.removeEventListener("click", onRenameToggle);
      renameCancelBtn.removeEventListener("click", onRenameCancel);
      renameForm.removeEventListener("submit", onRenameSubmit);
      deleteBtn.removeEventListener("click", onDeleteClick);
      for (const { btn, fn } of quickChipHandlers) {
        btn.removeEventListener("click", fn);
      }
      card.remove();
    },
  };
}
