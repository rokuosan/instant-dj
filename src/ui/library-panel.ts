import { formatTime } from "../audio/math.ts";
import { AUDIO_ACCEPT_ATTR } from "../tracks/file-loader.ts";
import { formatFileSize } from "../tracks/file-loader.ts";
import type { LibraryEntry, PersistBatchResult, TrackLibrary } from "../tracks/library.ts";
import type { DeckId } from "../types/dj.ts";

export const LIBRARY_DRAG_MIME = "application/x-instant-dj-track-id";

export interface LibraryPanelCallbacks {
  readonly onLoadToDeck: (entryId: string, deckId: DeckId, autoPlay: boolean) => void;
  readonly onFilesAdded: (
    added: readonly LibraryEntry[],
    skippedCount: number,
    persistPromise: Promise<PersistBatchResult>,
  ) => void;
  readonly onClearedSaved?: (removedCount: number) => void;
  readonly onInteract: () => void;
}

/**
 * Collapsible Music Library / Crate panel for selecting PC audio files and folders,
 * searching tracks, and loading or dragging songs onto Deck A / Deck B.
 */
export class LibraryPanel {
  public readonly element: HTMLElement;

  private readonly library: TrackLibrary;
  private readonly callbacks: LibraryPanelCallbacks;
  private readonly countEl: HTMLElement;
  private readonly savedPillEl: HTMLElement;
  private readonly clearSavedBtn: HTMLButtonElement;
  private readonly searchInput: HTMLInputElement;
  private readonly autoPlayCheckbox: HTMLInputElement;
  private readonly fileInput: HTMLInputElement;
  private readonly folderInput: HTMLInputElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly bodyEl: HTMLElement;
  private readonly listEl: HTMLElement;

  private collapsed = false;
  private activeDeckAId: string | null = null;
  private activeDeckBId: string | null = null;

  constructor(library: TrackLibrary, callbacks: LibraryPanelCallbacks) {
    this.library = library;
    this.callbacks = callbacks;

    this.element = document.createElement("section");
    this.element.className = "library-panel";

    // Toolbar
    const toolbar = document.createElement("div");
    toolbar.className = "library-toolbar";

    const titleGroup = document.createElement("div");
    titleGroup.className = "library-title-group";
    const titleLabel = document.createElement("span");
    titleLabel.className = "micro-label library-heading";
    titleLabel.textContent = "MUSIC LIBRARY";
    this.countEl = document.createElement("span");
    this.countEl.className = "library-count-pill";
    this.savedPillEl = document.createElement("span");
    this.savedPillEl.className = "library-saved-pill";
    this.savedPillEl.hidden = true;
    this.savedPillEl.title =
      "取り込んだ曲はブラウザ内の IndexedDB に保存され、リロード後も自動で復元されます（サーバーには送信されません）";
    titleGroup.append(titleLabel, this.countEl, this.savedPillEl);

    const controlsGroup = document.createElement("div");
    controlsGroup.className = "library-controls";

    this.searchInput = document.createElement("input");
    this.searchInput.type = "search";
    this.searchInput.className = "library-search";
    this.searchInput.placeholder = "曲名で検索…";
    this.searchInput.setAttribute("aria-label", "ライブラリ検索");
    this.searchInput.addEventListener("input", () => this.renderList());

    const autoPlayLabel = document.createElement("label");
    autoPlayLabel.className = "library-toggle";
    autoPlayLabel.title = "デッキに読み込んだら自動で再生を開始する";
    this.autoPlayCheckbox = document.createElement("input");
    this.autoPlayCheckbox.type = "checkbox";
    const autoPlayText = document.createElement("span");
    autoPlayText.textContent = "読込後すぐ再生";
    autoPlayLabel.append(this.autoPlayCheckbox, autoPlayText);

    // Multi-file picker
    this.fileInput = document.createElement("input");
    this.fileInput.type = "file";
    this.fileInput.accept = AUDIO_ACCEPT_ATTR;
    this.fileInput.multiple = true;
    this.fileInput.hidden = true;
    this.fileInput.addEventListener("change", () => {
      if (this.fileInput.files && this.fileInput.files.length > 0) {
        this.handleIncomingFiles(this.fileInput.files);
      }
      this.fileInput.value = "";
    });

    const addFilesBtn = document.createElement("button");
    addFilesBtn.type = "button";
    addFilesBtn.className = "btn btn-xs btn-library-primary";
    addFilesBtn.textContent = "＋ ファイル選択";
    addFilesBtn.title = "PC上の音声ファイルを複数選択してライブラリに追加";
    addFilesBtn.addEventListener("click", () => {
      this.callbacks.onInteract();
      this.fileInput.click();
    });

    // Folder picker
    this.folderInput = document.createElement("input");
    this.folderInput.type = "file";
    this.folderInput.multiple = true;
    this.folderInput.hidden = true;
    this.folderInput.setAttribute("webkitdirectory", "");
    this.folderInput.addEventListener("change", () => {
      if (this.folderInput.files && this.folderInput.files.length > 0) {
        this.handleIncomingFiles(this.folderInput.files);
      }
      this.folderInput.value = "";
    });

    const addFolderBtn = document.createElement("button");
    addFolderBtn.type = "button";
    addFolderBtn.className = "btn btn-xs btn-ghost";
    addFolderBtn.textContent = "フォルダ追加";
    addFolderBtn.title = "フォルダ内の音声ファイルをまとめてライブラリに追加";
    addFolderBtn.addEventListener("click", () => {
      this.callbacks.onInteract();
      this.folderInput.click();
    });

    this.clearSavedBtn = document.createElement("button");
    this.clearSavedBtn.type = "button";
    this.clearSavedBtn.className = "btn btn-xs btn-ghost btn-clear-saved";
    this.clearSavedBtn.textContent = "保存曲クリア";
    this.clearSavedBtn.hidden = true;
    this.clearSavedBtn.title = "ブラウザに保存したローカル曲をすべて削除";
    this.clearSavedBtn.addEventListener("click", () => {
      if (!window.confirm("ブラウザに保存したローカル曲をすべて削除しますか？")) {
        return;
      }
      this.callbacks.onInteract();
      void this.library.clearLocalEntries().then((removed) => {
        this.callbacks.onClearedSaved?.(removed);
      });
    });

    this.toggleBtn = document.createElement("button");
    this.toggleBtn.type = "button";
    this.toggleBtn.className = "btn btn-xs btn-ghost";
    this.toggleBtn.textContent = "折りたたむ";
    this.toggleBtn.addEventListener("click", () => this.toggleCollapsed());

    controlsGroup.append(
      this.searchInput,
      autoPlayLabel,
      addFilesBtn,
      addFolderBtn,
      this.clearSavedBtn,
      this.toggleBtn,
      this.fileInput,
      this.folderInput,
    );
    toolbar.append(titleGroup, controlsGroup);

    // Body & list
    this.bodyEl = document.createElement("div");
    this.bodyEl.className = "library-body";

    this.listEl = document.createElement("div");
    this.listEl.className = "library-list";

    this.bodyEl.appendChild(this.listEl);
    this.element.append(toolbar, this.bodyEl);

    // Drag & drop OS files directly onto library panel
    this.element.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
        this.element.classList.add("is-dragover");
      }
    });
    this.element.addEventListener("dragleave", (e) => {
      if (!this.element.contains(e.relatedTarget instanceof Node ? e.relatedTarget : null)) {
        this.element.classList.remove("is-dragover");
      }
    });
    this.element.addEventListener("drop", (e) => {
      this.element.classList.remove("is-dragover");
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        this.handleIncomingFiles(e.dataTransfer.files);
      }
    });

    this.library.subscribe(() => this.renderList());
    this.renderList();
  }

  public openFilePicker(): void {
    this.callbacks.onInteract();
    this.fileInput.click();
  }

  public isAutoPlayEnabled(): boolean {
    return this.autoPlayCheckbox.checked;
  }

  public setActiveDeckTracks(deckATrackId: string | null, deckBTrackId: string | null): void {
    if (this.activeDeckAId === deckATrackId && this.activeDeckBId === deckBTrackId) {
      return;
    }
    this.activeDeckAId = deckATrackId;
    this.activeDeckBId = deckBTrackId;
    this.renderList();
  }

  private toggleCollapsed(): void {
    this.collapsed = !this.collapsed;
    this.element.classList.toggle("is-collapsed", this.collapsed);
    this.toggleBtn.textContent = this.collapsed ? "展開" : "折りたたむ";
  }

  private handleIncomingFiles(fileList: FileList): void {
    this.callbacks.onInteract();
    const { added, skippedCount, persistPromise } = this.library.addLocalFiles(
      Array.from(fileList),
    );
    this.callbacks.onFilesAdded(added, skippedCount, persistPromise);
  }

  private renderList(): void {
    const allCount = this.library.getEntries().length;
    const entries = this.library.getEntries(this.searchInput.value);
    this.countEl.textContent =
      entries.length === allCount ? `${allCount} TRACKS` : `${entries.length} / ${allCount} TRACKS`;

    const stats = this.library.getStorageStats();
    this.savedPillEl.hidden = stats.savedCount === 0;
    if (stats.savedCount > 0) {
      this.savedPillEl.textContent = `保存済み ${stats.savedCount}曲 · ${formatFileSize(stats.savedBytes)}`;
    }
    this.clearSavedBtn.hidden = stats.localCount === 0;

    this.listEl.innerHTML = "";

    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "library-empty";
      empty.textContent = this.searchInput.value.trim()
        ? "検索条件に一致する曲が見つかりません。"
        : "「＋ ファイル選択」やドラッグ＆ドロップで PC から音楽を追加できます。";
      this.listEl.appendChild(empty);
      return;
    }

    for (const entry of entries) {
      this.listEl.appendChild(this.createRow(entry));
    }
  }

  private createRow(entry: LibraryEntry): HTMLElement {
    const row = document.createElement("div");
    row.className = "library-row";
    row.draggable = true;
    const isOnA = this.activeDeckAId === entry.id;
    const isOnB = this.activeDeckBId === entry.id;
    if (isOnA || isOnB) {
      row.classList.add("is-loaded");
    }
    if (entry.kind === "local" && entry.status === "decoding") {
      row.classList.add("is-decoding");
    }
    if (entry.kind === "local" && entry.status === "error") {
      row.classList.add("is-error");
    }

    row.addEventListener("dragstart", (e) => {
      if (e.dataTransfer) {
        e.dataTransfer.setData(LIBRARY_DRAG_MIME, entry.id);
        e.dataTransfer.effectAllowed = "copy";
      }
    });

    // Deck active badges
    const deckBadges = document.createElement("div");
    deckBadges.className = "library-deck-badges";
    if (isOnA) {
      const badgeA = document.createElement("span");
      badgeA.className = "library-deck-pill is-a";
      badgeA.textContent = "A";
      deckBadges.appendChild(badgeA);
    }
    if (isOnB) {
      const badgeB = document.createElement("span");
      badgeB.className = "library-deck-pill is-b";
      badgeB.textContent = "B";
      deckBadges.appendChild(badgeB);
    }

    // Format badge
    const formatPill = document.createElement("span");
    formatPill.className =
      entry.kind === "builtin" ? "library-format-pill is-builtin" : "library-format-pill";
    formatPill.textContent = entry.kind === "builtin" ? "BUILT-IN" : entry.format;

    // Title + subtitle
    const info = document.createElement("div");
    info.className = "library-track-info";
    const titleEl = document.createElement("div");
    titleEl.className = "library-track-title";
    titleEl.textContent = entry.title;

    const subEl = document.createElement("div");
    subEl.className = "library-track-subtitle";
    if (entry.kind === "local" && entry.status === "decoding") {
      subEl.textContent = "読み込み・波形解析中…";
    } else if (entry.kind === "local" && entry.status === "error") {
      subEl.textContent = entry.errorMessage ?? "読み込みエラー";
    } else {
      subEl.textContent = entry.subtitle;
    }

    if (entry.kind === "local") {
      const saveTag = document.createElement("span");
      saveTag.className = entry.saved ? "library-save-tag is-saved" : "library-save-tag is-temp";
      saveTag.textContent = entry.saved ? "保存済" : "一時";
      saveTag.title = entry.saved
        ? "ブラウザ (IndexedDB) に保存済み"
        : "このタブでのみ有効（保存中または容量上限）";
      subEl.append(" ", saveTag);
    }
    info.append(titleEl, subEl);

    // BPM
    const bpmEl = document.createElement("span");
    bpmEl.className = "library-meta-num";
    bpmEl.textContent = entry.bpm !== null ? `${entry.bpm.toFixed(1)} BPM` : "AUTO";

    // Duration
    const durEl = document.createElement("span");
    durEl.className = "library-meta-num library-meta-dur";
    durEl.textContent = entry.duration !== null ? formatTime(entry.duration).slice(0, 5) : "—";

    // Actions
    const actions = document.createElement("div");
    actions.className = "library-row-actions";

    const loadABtn = document.createElement("button");
    loadABtn.type = "button";
    loadABtn.className = "btn btn-xs btn-load-deck btn-load-a";
    loadABtn.textContent = "→ A";
    loadABtn.title = `${entry.title} を Deck A に読み込む`;
    loadABtn.addEventListener("click", () => {
      this.callbacks.onInteract();
      this.callbacks.onLoadToDeck(entry.id, "A", this.autoPlayCheckbox.checked);
    });

    const loadBBtn = document.createElement("button");
    loadBBtn.type = "button";
    loadBBtn.className = "btn btn-xs btn-load-deck btn-load-b";
    loadBBtn.textContent = "→ B";
    loadBBtn.title = `${entry.title} を Deck B に読み込む`;
    loadBBtn.addEventListener("click", () => {
      this.callbacks.onInteract();
      this.callbacks.onLoadToDeck(entry.id, "B", this.autoPlayCheckbox.checked);
    });

    actions.append(loadABtn, loadBBtn);

    if (entry.kind === "local") {
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "btn btn-xs btn-ghost btn-remove-track";
      removeBtn.textContent = "×";
      removeBtn.title = "ライブラリから削除";
      removeBtn.addEventListener("click", () => {
        this.library.removeLocalEntry(entry.id);
      });
      actions.appendChild(removeBtn);
    }

    row.append(deckBadges, formatPill, info, bpmEl, durEl, actions);
    return row;
  }
}
