import type { DJEngine } from "../audio/dj-engine.ts";
import { formatTime } from "../audio/math.ts";
import { KEY_BINDINGS, type KeyboardHudState } from "../keyboard/index.ts";
import { AUDIO_ACCEPT_ATTR } from "../tracks/file-loader.ts";
import type { LibraryEntry, PersistBatchResult, TrackLibrary } from "../tracks/library.ts";
import type {
  DeckId,
  DeckState,
  EchoDivision,
  EngineSnapshot,
  EqBand,
  FxId,
  LoadedTrack,
  LoopBeats,
  SamplerPadId,
  TransitionStyle,
} from "../types/dj.ts";
import { RotaryKnob } from "./knob.ts";
import { LIBRARY_DRAG_MIME, LibraryPanel } from "./library-panel.ts";
import { PlatterCanvas } from "./platter-canvas.ts";
import { SpectrumCanvas, VuMeterCanvas } from "./vu-meter-canvas.ts";
import { DualWaveformCanvas, OverviewWaveformCanvas } from "./waveform-canvas.ts";

interface DeckUiRefs {
  readonly panel: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly subtitleEl: HTMLElement;
  readonly keyBadgeEl: HTMLElement;
  readonly camelotEl: HTMLElement;
  readonly bpmEl: HTMLElement;
  readonly pitchReadoutEl: HTMLElement;
  readonly pitchRangeBtn: HTMLButtonElement;
  readonly elapsedEl: HTMLElement;
  readonly remainEl: HTMLElement;
  readonly overviewCanvas: OverviewWaveformCanvas;
  readonly platterCanvas: PlatterCanvas;
  readonly pitchSlider: HTMLInputElement;
  readonly slipBtn: HTMLButtonElement;
  readonly quantizeBtn: HTMLButtonElement;
  readonly brakeBtn: HTMLButtonElement;
  readonly playBtn: HTMLButtonElement;
  readonly cueBtn: HTMLButtonElement;
  readonly setCueBtn: HTMLButtonElement;
  readonly syncBtn: HTMLButtonElement;
  readonly loopBtn: HTMLButtonElement;
  readonly loopInBtn: HTMLButtonElement;
  readonly loopBeatBtns: ReadonlyMap<LoopBeats, HTMLButtonElement>;
  readonly cuePadBtns: readonly HTMLButtonElement[];
  readonly cuePadLabels: readonly HTMLElement[];
  readonly cuePadTimes: readonly HTMLElement[];
  readonly cuePadClearBtns: readonly HTMLButtonElement[];
  readonly fxBtns: ReadonlyMap<FxId, HTMLButtonElement>;
  readonly fxWetKnob: RotaryKnob;
  readonly echoDivBtns: ReadonlyMap<EchoDivision, HTMLButtonElement>;
  readonly trimKnob: RotaryKnob;
  readonly eqKnobs: Record<EqBand, RotaryKnob>;
  readonly eqKillBtns: Record<EqBand, HTMLButtonElement>;
  readonly filterKnob: RotaryKnob;
  readonly volumeSlider: HTMLInputElement;
  readonly vuMeter: VuMeterCanvas;
  readonly pflBtn: HTMLButtonElement;
}

const DECK_ACCENT: Record<DeckId, string> = {
  A: "#00e5ff",
  B: "#ff2e88",
};

const DECK_ACCENT_RGB: Record<DeckId, readonly [number, number, number]> = {
  A: [0, 229, 255],
  B: [255, 46, 136],
};

const DECK_KEYS: Record<
  DeckId,
  {
    play: { code: string; label: string };
    cue: { code: string; label: string };
    sync: { code: string; label: string };
    loop: { code: string; label: string };
    wet: { code: string; label: string };
    cues: readonly { code: string; label: string }[];
    fx: Record<FxId, { code: string; label: string }>;
    eqKill: Record<EqBand, { code: string; label: string }>;
    filter: readonly { code: string; label: string }[];
  }
> = {
  A: {
    play: { code: "KeyQ", label: "Q" },
    cue: { code: "KeyA", label: "A" },
    sync: { code: "Digit5", label: "5" },
    loop: { code: "KeyG", label: "G" },
    wet: { code: "KeyV", label: "V" },
    cues: [
      { code: "Digit1", label: "1" },
      { code: "Digit2", label: "2" },
      { code: "Digit3", label: "3" },
      { code: "Digit4", label: "4" },
    ],
    fx: {
      echo: { code: "KeyW", label: "W" },
      reverb: { code: "KeyE", label: "E" },
      flanger: { code: "KeyR", label: "R" },
      crush: { code: "KeyT", label: "T" },
    },
    eqKill: {
      low: { code: "KeyZ", label: "Z" },
      mid: { code: "KeyX", label: "X" },
      high: { code: "KeyC", label: "C" },
    },
    filter: [
      { code: "KeyS", label: "S" },
      { code: "KeyD", label: "D" },
      { code: "KeyF", label: "F" },
    ],
  },
  B: {
    play: { code: "KeyP", label: "P" },
    cue: { code: "Semicolon", label: ";" },
    sync: { code: "Digit6", label: "6" },
    loop: { code: "KeyH", label: "H" },
    wet: { code: "KeyB", label: "B" },
    cues: [
      { code: "Digit7", label: "7" },
      { code: "Digit8", label: "8" },
      { code: "Digit9", label: "9" },
      { code: "Digit0", label: "0" },
    ],
    fx: {
      echo: { code: "KeyY", label: "Y" },
      reverb: { code: "KeyU", label: "U" },
      flanger: { code: "KeyI", label: "I" },
      crush: { code: "KeyO", label: "O" },
    },
    eqKill: {
      low: { code: "KeyN", label: "N" },
      mid: { code: "KeyM", label: "M" },
      high: { code: "Comma", label: "," },
    },
    filter: [
      { code: "KeyJ", label: "J" },
      { code: "KeyK", label: "K" },
      { code: "KeyL", label: "L" },
    ],
  },
};

function createKeycap(code: string, label: string, extraClass = ""): HTMLElement {
  const kbd = document.createElement("kbd");
  kbd.className = `keycap ${extraClass}`.trim();
  kbd.dataset.keyCode = code;
  kbd.textContent = label;
  return kbd;
}

function formatLoopBeatLabel(beats: LoopBeats): string {
  if (beats === 0.25) return "1/4";
  if (beats === 0.5) return "1/2";
  return String(beats);
}

/**
 * Full Pro Web DJ Console UI binding DOM controls, Canvas visualizers, Library crate,
 * CDJ Cue / Hot Cues, Beatgrid, PFL Split-Cue, Sampler, Mix Recorder, and keyboard badges.
 */
export class ConsoleView {
  private readonly root: HTMLElement;
  private readonly engine: DJEngine;
  private readonly library: TrackLibrary;
  private readonly onInteract: () => void;
  private readonly onActionToast: (text: string) => void;

  private readonly dualWaveform: DualWaveformCanvas;
  private readonly libraryPanel: LibraryPanel;
  private readonly spectrumCanvas: SpectrumCanvas;
  private readonly spectrumBins: Uint8Array<ArrayBuffer>;
  private readonly masterKnob: RotaryKnob;
  private readonly cueMixKnob: RotaryKnob;
  private readonly splitCueBtn: HTMLButtonElement;
  private readonly recBtn: HTMLButtonElement;
  private readonly recLabelEl: HTMLElement;
  private readonly masterVu: VuMeterCanvas;
  private readonly samplerVolSlider: HTMLInputElement;

  private readonly deckRefs: Record<DeckId, DeckUiRefs>;
  private readonly crossfaderSlider: HTMLInputElement;
  private readonly curveSmoothBtn: HTMLButtonElement;
  private readonly curveCutBtn: HTMLButtonElement;
  private readonly transitionStyleBtns: ReadonlyMap<TransitionStyle, HTMLButtonElement>;
  private readonly transitionBeatsBtns: ReadonlyMap<4 | 8 | 16, HTMLButtonElement>;
  private readonly autoTransBtn: HTMLButtonElement;
  private readonly autoTransProgressEl: HTMLElement;
  private readonly autoTransLabelEl: HTMLElement;

  private readonly hudTextEl: HTMLElement;
  private readonly statusBannerEl: HTMLElement;
  private readonly helpModalEl: HTMLElement;
  private readonly keycapEls = new Map<string, HTMLElement[]>();
  private helpOpen = false;
  private tracksReady = false;

  constructor(
    root: HTMLElement,
    engine: DJEngine,
    library: TrackLibrary,
    onInteract: () => void,
    onActionToast: (text: string) => void,
  ) {
    this.root = root;
    this.engine = engine;
    this.library = library;
    this.onInteract = onInteract;
    this.onActionToast = onActionToast;

    this.root.innerHTML = "";
    const shell = document.createElement("div");
    shell.className = "console-shell";

    // --- Header Bar ---
    const header = document.createElement("header");
    header.className = "console-header";

    const brand = document.createElement("div");
    brand.className = "brand-block";
    brand.innerHTML = `
      <span class="brand-logo">INSTANT DJ</span>
      <span class="brand-tag">PRO WEB AUDIO CONSOLE</span>
    `;

    this.hudTextEl = document.createElement("div");
    this.hudTextEl.className = "hud-pill";
    this.hudTextEl.textContent = "READY · PRESS Q / P / SPACE";

    this.spectrumCanvas = new SpectrumCanvas();
    this.spectrumBins = new Uint8Array(new ArrayBuffer(this.engine.getSpectrumBinCount()));

    this.masterKnob = new RotaryKnob({
      label: "MASTER",
      min: 0,
      max: 1,
      defaultValue: 0.9,
      accentColor: "#ffb800",
      size: 42,
      onChange: (v) => {
        this.interact();
        this.engine.setMasterVolume(v);
      },
    });

    this.recBtn = document.createElement("button");
    this.recBtn.type = "button";
    this.recBtn.className = "btn btn-rec";
    this.recBtn.title = "マスター出力を録音して自動ダウンロード (.webm / .m4a)";
    const recDot = document.createElement("span");
    recDot.className = "rec-dot";
    this.recLabelEl = document.createElement("span");
    this.recLabelEl.textContent = "REC";
    this.recBtn.append(recDot, this.recLabelEl);
    this.recBtn.addEventListener("click", () => {
      this.interact();
      const recording = this.engine.toggleRecording();
      this.onActionToast(
        recording ? "REC · 録音を開始しました" : "REC · 録音を停止し、ダウンロードします",
      );
    });

    const addMusicBtn = document.createElement("button");
    addMusicBtn.type = "button";
    addMusicBtn.className = "btn btn-add-music";
    addMusicBtn.textContent = "＋ PCから曲を追加";
    addMusicBtn.title = "PC上の音楽ファイル (MP3 / WAV / FLAC / M4A / OGG など) を選択";
    addMusicBtn.addEventListener("click", () => {
      this.libraryPanel.openFilePicker();
    });

    const helpBtn = document.createElement("button");
    helpBtn.type = "button";
    helpBtn.className = "btn btn-ghost help-trigger";
    helpBtn.append("KEY GUIDE ");
    helpBtn.appendChild(createKeycap("Slash", "?"));
    helpBtn.addEventListener("click", () => this.toggleHelp());

    const headerRight = document.createElement("div");
    headerRight.className = "header-right";
    headerRight.append(
      this.spectrumCanvas.canvas,
      this.masterKnob.element,
      this.recBtn,
      addMusicBtn,
      helpBtn,
    );

    header.append(brand, this.hudTextEl, headerRight);

    // --- Status Banner ---
    this.statusBannerEl = document.createElement("div");
    this.statusBannerEl.className = "status-banner";
    this.statusBannerEl.textContent = "Synthesizing built-in studio tracks…";
    this.statusBannerEl.addEventListener("click", () => this.interact());

    // --- Top Dual Stacked Waveform Stage ---
    const waveformStage = document.createElement("section");
    waveformStage.className = "waveform-stage";
    this.dualWaveform = new DualWaveformCanvas(
      (deckId, seconds) => {
        this.interact();
        this.engine.getDeck(deckId).seek(seconds);
      },
      (deckId, seconds) => {
        this.interact();
        const t = this.engine.getDeck(deckId).setMainCue(seconds);
        this.onActionToast(`DECK ${deckId} · MAIN CUE SET ${formatTime(t)}`);
      },
    );
    waveformStage.appendChild(this.dualWaveform.canvas);

    // --- 3-Column Console Body ---
    const consoleGrid = document.createElement("main");
    consoleGrid.className = "console-grid";

    const deckARefs = this.buildDeckPanel("A");
    const deckBRefs = this.buildDeckPanel("B");
    this.deckRefs = { A: deckARefs, B: deckBRefs };

    const mixerRefs = this.buildMixerPanel(deckARefs, deckBRefs);
    this.crossfaderSlider = mixerRefs.crossfaderSlider;
    this.curveSmoothBtn = mixerRefs.curveSmoothBtn;
    this.curveCutBtn = mixerRefs.curveCutBtn;
    this.transitionStyleBtns = mixerRefs.transitionStyleBtns;
    this.transitionBeatsBtns = mixerRefs.transitionBeatsBtns;
    this.autoTransBtn = mixerRefs.autoTransBtn;
    this.autoTransProgressEl = mixerRefs.autoTransProgressEl;
    this.autoTransLabelEl = mixerRefs.autoTransLabelEl;
    this.masterVu = mixerRefs.masterVu;
    this.cueMixKnob = mixerRefs.cueMixKnob;
    this.splitCueBtn = mixerRefs.splitCueBtn;
    this.samplerVolSlider = mixerRefs.samplerVolSlider;

    consoleGrid.append(deckARefs.panel, mixerRefs.panel, deckBRefs.panel);

    // --- Music Library / Crate Panel ---
    this.libraryPanel = new LibraryPanel(this.library, {
      onLoadToDeck: (entryId, deckId, autoPlay) => {
        void this.loadLibraryEntryToDeck(entryId, deckId, autoPlay);
      },
      onFilesAdded: (added, skippedCount, persistPromise) => {
        this.announceAddedFiles(added, skippedCount, persistPromise);
      },
      onClearedSaved: (removedCount) => {
        if (removedCount > 0) {
          this.onActionToast(`LIBRARY · 保存済みローカル曲 (${removedCount}曲) を削除しました`);
        }
      },
      onInteract: () => this.interact(),
    });

    // --- Bottom Quick Keybar ---
    const keybar = this.buildQuickKeybar();

    // --- Keyboard Guide Modal ---
    this.helpModalEl = this.buildHelpModal();

    shell.append(
      header,
      this.statusBannerEl,
      waveformStage,
      consoleGrid,
      this.libraryPanel.element,
      keybar,
      this.helpModalEl,
    );
    this.root.appendChild(shell);

    const caps = this.root.querySelectorAll<HTMLElement>("[data-key-code]");
    for (const cap of caps) {
      const code = cap.dataset.keyCode;
      if (!code) continue;
      const list = this.keycapEls.get(code) ?? [];
      list.push(cap);
      this.keycapEls.set(code, list);
    }
  }

  public setTracksReady(ready: boolean): void {
    this.tracksReady = ready;
    this.updateBanner();
  }

  public setTrackWaveform(id: DeckId, track: LoadedTrack): void {
    this.dualWaveform.setWaveform(id, track.waveform);
    this.deckRefs[id].overviewCanvas.setWaveform(track.waveform);
  }

  public toggleHelp(): void {
    this.helpOpen = !this.helpOpen;
    this.helpModalEl.classList.toggle("is-open", this.helpOpen);
  }

  public closeHelp(): void {
    this.helpOpen = false;
    this.helpModalEl.classList.remove("is-open");
  }

  public isHelpOpen(): boolean {
    return this.helpOpen;
  }

  public updateHud(hud: KeyboardHudState): void {
    this.hudTextEl.textContent = hud.lastAction;

    for (const [code, els] of this.keycapEls) {
      const active = hud.heldCodes.has(code);
      for (const el of els) {
        el.classList.toggle("is-key-active", active);
      }
    }
  }

  public render(snapshot: EngineSnapshot): void {
    if (snapshot.audioReady && this.tracksReady) {
      this.statusBannerEl.classList.add("is-hidden");
    }

    this.dualWaveform.render(snapshot.decks.A, snapshot.decks.B);

    this.engine.getMasterSpectrum(this.spectrumBins);
    this.spectrumCanvas.render(this.spectrumBins);
    this.masterKnob.setValue(snapshot.mixer.masterVolume);
    this.masterVu.render(snapshot.mixer.masterLevelL, snapshot.mixer.masterLevelR);

    this.recBtn.classList.toggle("is-recording", snapshot.mixer.recording);
    this.recLabelEl.textContent = snapshot.mixer.recording
      ? `REC ${formatTime(snapshot.mixer.recordingSeconds).slice(0, 5)}`
      : "REC";

    this.renderDeck("A", snapshot.decks.A);
    this.renderDeck("B", snapshot.decks.B);
    this.renderMixer(snapshot);
    this.libraryPanel.setActiveDeckTracks(
      snapshot.decks.A.track?.id ?? null,
      snapshot.decks.B.track?.id ?? null,
    );
  }

  private renderDeck(id: DeckId, state: DeckState): void {
    const refs = this.deckRefs[id];

    refs.titleEl.textContent = state.track?.title ?? "NO TRACK LOADED";
    refs.subtitleEl.textContent = state.track?.subtitle ?? "Drop MP3 / WAV / FLAC here";
    refs.keyBadgeEl.textContent = state.track?.musicalKey ?? "—";
    refs.camelotEl.textContent = state.track?.camelot ?? "—";
    refs.bpmEl.textContent = state.effectiveBpm.toFixed(1);

    const sign = state.pitchPercent > 0.04 ? "+" : "";
    refs.pitchReadoutEl.textContent = `${sign}${state.pitchPercent.toFixed(1)}%`;
    refs.pitchRangeBtn.textContent = `±${state.pitchRange}%`;
    refs.pitchSlider.min = String(-state.pitchRange);
    refs.pitchSlider.max = String(state.pitchRange);
    refs.pitchSlider.value = state.pitchPercent.toFixed(2);

    refs.elapsedEl.textContent = formatTime(state.position);
    refs.remainEl.textContent = `-${formatTime(Math.max(0, state.duration - state.position))}`;

    refs.overviewCanvas.render(state);
    refs.platterCanvas.render(state);
    refs.vuMeter.render(state.levelL, state.levelR);

    refs.playBtn.classList.toggle("is-active", state.playing);
    refs.setCueBtn.title = `現在位置を Main Cue に設定 (現在: ${formatTime(state.mainCueTime)})`;
    refs.syncBtn.classList.toggle("is-active", state.synced);
    refs.loopBtn.classList.toggle("is-active", state.loopActive);
    refs.loopInBtn.classList.toggle("is-active", state.manualLoopIn !== null);
    refs.slipBtn.classList.toggle("is-active", state.slipActive);
    refs.quantizeBtn.classList.toggle("is-active", state.quantize);
    refs.brakeBtn.classList.toggle("is-active", state.braking);
    refs.pflBtn.classList.toggle("is-active", state.pfl);

    for (const [beats, btn] of refs.loopBeatBtns) {
      btn.classList.toggle("is-selected", state.loopBeats === beats);
    }

    for (let i = 0; i < refs.cuePadBtns.length; i++) {
      const btn = refs.cuePadBtns[i];
      const labelEl = refs.cuePadLabels[i];
      const timeEl = refs.cuePadTimes[i];
      const clearBtn = refs.cuePadClearBtns[i];
      const cue = state.cues[i] ?? null;
      if (!btn || !labelEl || !timeEl || !clearBtn) continue;

      if (cue) {
        btn.classList.remove("is-empty");
        btn.style.setProperty("--pad-color", cue.color);
        labelEl.textContent = cue.label;
        timeEl.textContent = formatTime(cue.time).slice(0, 5);
        clearBtn.hidden = false;
      } else {
        btn.classList.add("is-empty");
        btn.style.setProperty("--pad-color", "rgba(255,255,255,0.22)");
        labelEl.textContent = `CUE ${i + 1}`;
        timeEl.textContent = "＋ SET";
        clearBtn.hidden = true;
      }
    }

    for (const [fxId, btn] of refs.fxBtns) {
      btn.classList.toggle("is-active", state.fx.enabled[fxId]);
    }
    refs.fxWetKnob.setValue(state.fx.wet);
    for (const [div, btn] of refs.echoDivBtns) {
      btn.classList.toggle("is-selected", state.fx.echoDivision === div);
    }

    refs.trimKnob.setValue(state.trimDb);
    for (const band of ["high", "mid", "low"] as const) {
      refs.eqKnobs[band].setValue(state.eq[band]);
      refs.eqKnobs[band].setDimmed(state.eqKill[band]);
      refs.eqKillBtns[band].classList.toggle("is-killed", state.eqKill[band]);
    }
    refs.filterKnob.setValue(state.filter);
    refs.volumeSlider.value = state.volume.toFixed(3);
  }

  private renderMixer(snapshot: EngineSnapshot): void {
    const { mixer } = snapshot;
    this.crossfaderSlider.value = mixer.crossfader.toFixed(3);
    this.curveSmoothBtn.classList.toggle("is-selected", mixer.curve === "smooth");
    this.curveCutBtn.classList.toggle("is-selected", mixer.curve === "cut");
    this.cueMixKnob.setValue(mixer.cueMix);
    this.splitCueBtn.classList.toggle("is-active", mixer.splitCue);
    this.samplerVolSlider.value = mixer.samplerVolume.toFixed(2);

    for (const [style, btn] of this.transitionStyleBtns) {
      btn.classList.toggle("is-selected", mixer.transitionStyle === style);
    }
    for (const [beats, btn] of this.transitionBeatsBtns) {
      btn.classList.toggle("is-selected", mixer.transitionBeats === beats);
    }

    const auto = mixer.autoTransition;
    if (auto.status === "running") {
      const pct = Math.min(
        100,
        Math.round((auto.elapsedSeconds / Math.max(0.1, auto.durationSeconds)) * 100),
      );
      this.autoTransBtn.classList.add("is-running");
      this.autoTransProgressEl.style.width = `${pct}%`;
      this.autoTransLabelEl.textContent = `MIXING ${auto.from} → ${auto.to} (${pct}%)`;
    } else {
      this.autoTransBtn.classList.remove("is-running");
      this.autoTransProgressEl.style.width = "0%";
      this.autoTransLabelEl.textContent = "AUTO TRANSITION";
    }
  }

  private buildDeckPanel(id: DeckId): DeckUiRefs {
    const accent = DECK_ACCENT[id];
    const keys = DECK_KEYS[id];
    const panel = document.createElement("section");
    panel.className = `deck-panel deck-${id.toLowerCase()}`;
    panel.style.setProperty("--deck-accent", accent);

    // 1. Track Info Header + File Import
    const header = document.createElement("div");
    header.className = "deck-header";

    const idBadge = document.createElement("span");
    idBadge.className = "deck-id-badge";
    idBadge.textContent = `DECK ${id}`;

    const trackMeta = document.createElement("div");
    trackMeta.className = "deck-track-meta";
    const titleEl = document.createElement("div");
    titleEl.className = "deck-title";
    titleEl.textContent = "LOADING…";
    const subtitleEl = document.createElement("div");
    subtitleEl.className = "deck-subtitle";
    trackMeta.append(titleEl, subtitleEl);

    const keyPill = document.createElement("div");
    keyPill.className = "deck-key-pill";
    const keyBadgeEl = document.createElement("span");
    keyBadgeEl.textContent = "—";
    const camelotEl = document.createElement("span");
    camelotEl.className = "deck-camelot";
    camelotEl.textContent = "—";
    keyPill.append(keyBadgeEl, camelotEl);

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = AUDIO_ACCEPT_ATTR;
    fileInput.multiple = true;
    fileInput.hidden = true;
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files.length > 0) {
        void this.importTrackFilesForDeck(id, Array.from(fileInput.files));
      }
      fileInput.value = "";
    });

    const loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.className = "btn btn-xs btn-load-track";
    loadBtn.textContent = "曲を選ぶ";
    loadBtn.title = "PC上の音楽ファイル (MP3 / WAV / FLAC / M4A / OGG など) を読み込む";
    loadBtn.addEventListener("click", () => {
      this.interact();
      fileInput.click();
    });

    header.append(idBadge, trackMeta, keyPill, loadBtn, fileInput);

    // Drag & Drop support
    panel.addEventListener("dragover", (e) => {
      const types = e.dataTransfer?.types;
      if (types?.includes("Files") || types?.includes(LIBRARY_DRAG_MIME)) {
        e.preventDefault();
        panel.classList.add("is-dragover");
      }
    });
    panel.addEventListener("dragleave", (e) => {
      if (!panel.contains(e.relatedTarget instanceof Node ? e.relatedTarget : null)) {
        panel.classList.remove("is-dragover");
      }
    });
    panel.addEventListener("drop", (e) => {
      panel.classList.remove("is-dragover");
      const entryId = e.dataTransfer?.getData(LIBRARY_DRAG_MIME);
      if (entryId) {
        e.preventDefault();
        void this.loadLibraryEntryToDeck(entryId, id, this.libraryPanel.isAutoPlayEnabled());
        return;
      }
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        void this.importTrackFilesForDeck(id, Array.from(e.dataTransfer.files));
      }
    });

    // 2. Time & BPM Readout Strip
    const telemetry = document.createElement("div");
    telemetry.className = "deck-telemetry";
    const elapsedEl = document.createElement("span");
    elapsedEl.className = "time-readout";
    elapsedEl.textContent = "00:00.00";
    const remainEl = document.createElement("span");
    remainEl.className = "time-readout time-remain";
    remainEl.textContent = "-00:00.00";

    const bpmWrap = document.createElement("div");
    bpmWrap.className = "bpm-readout-wrap";
    const bpmEl = document.createElement("span");
    bpmEl.className = "bpm-readout";
    bpmEl.textContent = "124.0";
    const bpmUnit = document.createElement("span");
    bpmUnit.className = "bpm-unit";
    bpmUnit.textContent = "BPM";
    const pitchReadoutEl = document.createElement("span");
    pitchReadoutEl.className = "pitch-readout";
    pitchReadoutEl.textContent = "0.0%";
    bpmWrap.append(bpmEl, bpmUnit, pitchReadoutEl);
    telemetry.append(elapsedEl, bpmWrap, remainEl);

    // Beatgrid & BPM calibration strip
    const gridBar = document.createElement("div");
    gridBar.className = "mini-tool-row";
    const tapBtn = this.createMiniBtn("TAP", "曲に合わせて3回以上クリックしてBPM設定", () => {
      const bpm = this.engine.getDeck(id).tapBpm();
      if (bpm !== null) {
        this.onActionToast(`DECK ${id} · TAP BPM ${bpm.toFixed(1)}`);
      }
    });
    const halfBpmBtn = this.createMiniBtn("÷2", "BPM を半分にする", () => {
      const next = this.engine.getDeck(id).multiplyBaseBpm(0.5);
      this.onActionToast(`DECK ${id} · BPM ${next.toFixed(1)}`);
    });
    const dblBpmBtn = this.createMiniBtn("×2", "BPM を2倍にする", () => {
      const next = this.engine.getDeck(id).multiplyBaseBpm(2);
      this.onActionToast(`DECK ${id} · BPM ${next.toFixed(1)}`);
    });
    const setGridBtn = this.createMiniBtn("GRID 1", "現在位置をビートグリッドの先頭に設定", () => {
      const t = this.engine.getDeck(id).setBeatGridHere();
      this.onActionToast(`DECK ${id} · BEATGRID SET ${formatTime(t)}`);
    });
    const gridLeftBtn = this.createMiniBtn("◂", "ビートグリッドを -10ms 移動", () => {
      this.engine.getDeck(id).nudgeBeatGrid(-0.01);
    });
    const gridRightBtn = this.createMiniBtn("▸", "ビートグリッドを +10ms 移動", () => {
      this.engine.getDeck(id).nudgeBeatGrid(0.01);
    });
    gridBar.append(
      Object.assign(document.createElement("span"), {
        className: "micro-label",
        textContent: "GRID",
      }),
      tapBtn,
      halfBpmBtn,
      dblBpmBtn,
      gridLeftBtn,
      setGridBtn,
      gridRightBtn,
    );

    // 3. Overview Scrub Waveform
    const overviewCanvas = new OverviewWaveformCanvas(
      DECK_ACCENT_RGB[id],
      (seconds) => {
        this.interact();
        this.engine.getDeck(id).seek(seconds);
      },
      (seconds) => {
        this.interact();
        const t = this.engine.getDeck(id).setMainCue(seconds);
        this.onActionToast(`DECK ${id} · MAIN CUE SET ${formatTime(t)}`);
      },
    );

    // 4. Motorized Platter + Pitch Fader
    const platterRow = document.createElement("div");
    platterRow.className = "platter-row";

    const platterCanvas = new PlatterCanvas(accent, {
      onInteract: () => this.interact(),
      onScrubSeconds: (delta) => this.engine.getDeck(id).nudgeSeconds(delta),
      onNudgeDelta: (rateDelta) => this.engine.getDeck(id).setNudgeRateDelta(rateDelta),
    });

    const pitchStrip = document.createElement("div");
    pitchStrip.className = "pitch-strip";
    const pitchRangeBtn = document.createElement("button");
    pitchRangeBtn.type = "button";
    pitchRangeBtn.className = "btn btn-xs btn-ghost";
    pitchRangeBtn.textContent = "±16%";
    pitchRangeBtn.title = "テンポレンジ切替 (±8% / ±16% / ±50%)";
    pitchRangeBtn.addEventListener("click", () => {
      this.interact();
      const range = this.engine.getDeck(id).cyclePitchRange();
      this.onActionToast(`DECK ${id} · PITCH RANGE ±${range}%`);
    });

    const pitchSlider = document.createElement("input");
    pitchSlider.type = "range";
    pitchSlider.className = "vertical-fader pitch-fader";
    pitchSlider.min = "-16";
    pitchSlider.max = "16";
    pitchSlider.step = "0.05";
    pitchSlider.value = "0";
    pitchSlider.title = "Tempo Pitch · Double-click to reset";
    pitchSlider.addEventListener("input", () => {
      this.interact();
      this.engine.getDeck(id).setPitchPercent(Number(pitchSlider.value));
    });
    pitchSlider.addEventListener("dblclick", () => {
      this.interact();
      this.engine.getDeck(id).setPitchPercent(0);
    });

    const pitchResetBtn = document.createElement("button");
    pitchResetBtn.type = "button";
    pitchResetBtn.className = "btn btn-xs btn-ghost";
    pitchResetBtn.textContent = "0%";
    pitchResetBtn.addEventListener("click", () => {
      this.interact();
      this.engine.getDeck(id).setPitchPercent(0);
      this.onActionToast(`DECK ${id} · TEMPO RESET 0%`);
    });

    pitchStrip.append(pitchRangeBtn, pitchSlider, pitchResetBtn);
    if (id === "A") {
      platterRow.append(pitchStrip, platterCanvas.canvas);
    } else {
      platterRow.append(platterCanvas.canvas, pitchStrip);
    }

    // 4b. Pro Performance Row (Bend, Brake, Slip, Quantize + Beat Jump)
    const perfRow = document.createElement("div");
    perfRow.className = "mini-tool-row perf-row";

    const bendDownBtn = this.createMomentaryBtn(
      "BEND -",
      () => {
        this.engine.getDeck(id).setNudgeRateDelta(-0.06);
      },
      () => {
        this.engine.getDeck(id).setNudgeRateDelta(0);
      },
    );
    const bendUpBtn = this.createMomentaryBtn(
      "BEND +",
      () => {
        this.engine.getDeck(id).setNudgeRateDelta(0.06);
      },
      () => {
        this.engine.getDeck(id).setNudgeRateDelta(0);
      },
    );
    const brakeBtn = this.createMiniBtn("BRAKE", "アナログターンテーブル風ブレーキ停止", () => {
      this.engine.getDeck(id).triggerBrake();
      this.onActionToast(`DECK ${id} · VINYL BRAKE`);
    });
    const slipBtn = this.createMiniBtn("SLIP", "Slip モード (ループ中も裏で進行)", () => {
      const on = this.engine.getDeck(id).toggleSlip();
      this.onActionToast(`DECK ${id} · SLIP ${on ? "ON" : "OFF"}`);
    });
    const quantizeBtn = this.createMiniBtn("QNTZ", "Quantize (Cue/Loopを拍へ吸着)", () => {
      const on = this.engine.getDeck(id).toggleQuantize();
      this.onActionToast(`DECK ${id} · QUANTIZE ${on ? "ON" : "OFF"}`);
    });
    perfRow.append(bendDownBtn, bendUpBtn, brakeBtn, slipBtn, quantizeBtn);

    const jumpRow = document.createElement("div");
    jumpRow.className = "mini-tool-row jump-row";
    jumpRow.appendChild(
      Object.assign(document.createElement("span"), {
        className: "micro-label",
        textContent: "JUMP",
      }),
    );
    for (const beats of [-4, -1, 1, 4] as const) {
      const label = beats > 0 ? `+${beats}B` : `${beats}B`;
      jumpRow.appendChild(
        this.createMiniBtn(label, `${label} ビートジャンプ`, () => {
          this.engine.getDeck(id).beatJump(beats);
        }),
      );
    }

    // 5. Transport Row (PLAY, CDJ CUE, SET CUE, SYNC, LOOP)
    const transportRow = document.createElement("div");
    transportRow.className = "transport-row transport-row-5";

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "btn btn-transport btn-play";
    playBtn.append("PLAY ", createKeycap(keys.play.code, keys.play.label, "keycap-xs"));
    playBtn.addEventListener("click", () => {
      this.interact();
      this.engine.getDeck(id).togglePlay();
      const playing = this.engine.getDeck(id).getSnapshot().playing;
      this.onActionToast(`DECK ${id} · ${playing ? "PLAY" : "PAUSE"}`);
    });

    const cueBtn = document.createElement("button");
    cueBtn.type = "button";
    cueBtn.className = "btn btn-transport btn-cue";
    cueBtn.title = "CDJ Cue: 停止中に別位置で押すと設定 / Cue上で長押しするとプレビュー再生";
    cueBtn.append("CUE ", createKeycap(keys.cue.code, keys.cue.label, "keycap-xs"));
    cueBtn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.interact();
      cueBtn.setPointerCapture(e.pointerId);
      const action = this.engine.getDeck(id).cuePress();
      if (action === "set") {
        this.onActionToast(
          `DECK ${id} · MAIN CUE SET ${formatTime(this.engine.getDeck(id).getSnapshot().mainCueTime)}`,
        );
      } else if (action === "preview") {
        this.onActionToast(`DECK ${id} · CUE PREVIEW`);
      } else {
        this.onActionToast(`DECK ${id} · RETURN TO CUE`);
      }
    });
    const endCue = (): void => {
      this.engine.getDeck(id).cueRelease();
    };
    cueBtn.addEventListener("pointerup", endCue);
    cueBtn.addEventListener("pointercancel", endCue);

    const setCueBtn = document.createElement("button");
    setCueBtn.type = "button";
    setCueBtn.className = "btn btn-transport btn-set-cue";
    setCueBtn.textContent = "SET CUE";
    setCueBtn.addEventListener("click", () => {
      this.interact();
      const t = this.engine.getDeck(id).setMainCue();
      this.onActionToast(`DECK ${id} · MAIN CUE SET ${formatTime(t)}`);
    });

    const syncBtn = document.createElement("button");
    syncBtn.type = "button";
    syncBtn.className = "btn btn-transport btn-sync";
    syncBtn.append("SYNC ", createKeycap(keys.sync.code, keys.sync.label, "keycap-xs"));
    syncBtn.addEventListener("click", () => {
      this.interact();
      this.engine.syncDeck(id);
      this.onActionToast(`DECK ${id} · SYNCED`);
    });

    const loopBtn = document.createElement("button");
    loopBtn.type = "button";
    loopBtn.className = "btn btn-transport btn-loop";
    loopBtn.append("LOOP ", createKeycap(keys.loop.code, keys.loop.label, "keycap-xs"));
    loopBtn.addEventListener("click", () => {
      this.interact();
      const active = this.engine.getDeck(id).toggleLoop();
      this.onActionToast(`DECK ${id} · LOOP ${active ? "ON" : "OFF"}`);
    });

    transportRow.append(playBtn, cueBtn, setCueBtn, syncBtn, loopBtn);

    // Loop controls: IN / OUT / ÷2 / ×2 + beat pills
    const loopBeatsRow = document.createElement("div");
    loopBeatsRow.className = "pill-row loop-row";
    const loopInBtn = this.createMiniBtn("IN", "手動ループ開始位置を設定", () => {
      const t = this.engine.getDeck(id).setLoopIn();
      this.onActionToast(`DECK ${id} · LOOP IN ${formatTime(t)}`);
    });
    const loopOutBtn = this.createMiniBtn("OUT", "手動ループ終了位置を設定して開始", () => {
      const ok = this.engine.getDeck(id).setLoopOut();
      if (ok) {
        this.onActionToast(`DECK ${id} · MANUAL LOOP ON`);
      }
    });
    const loopHalfBtn = this.createMiniBtn("÷2", "ループ長を半分にする", () => {
      const b = this.engine.getDeck(id).halveLoop();
      this.onActionToast(`DECK ${id} · LOOP ${formatLoopBeatLabel(b)}B`);
    });
    const loopDblBtn = this.createMiniBtn("×2", "ループ長を2倍にする", () => {
      const b = this.engine.getDeck(id).doubleLoop();
      this.onActionToast(`DECK ${id} · LOOP ${formatLoopBeatLabel(b)}B`);
    });
    loopBeatsRow.append(loopInBtn, loopOutBtn, loopHalfBtn, loopDblBtn);

    const loopBeatBtns = new Map<LoopBeats, HTMLButtonElement>();
    for (const beats of [0.25, 0.5, 1, 2, 4, 8, 16] as const) {
      const bBtn = document.createElement("button");
      bBtn.type = "button";
      bBtn.className = "pill-btn";
      bBtn.textContent = formatLoopBeatLabel(beats);
      bBtn.addEventListener("click", () => {
        this.interact();
        this.engine.getDeck(id).setLoopBeats(beats);
      });
      loopBeatBtns.set(beats, bBtn);
      loopBeatsRow.appendChild(bBtn);
    }

    // 6. User-Selectable Hot Cue Performance Pads
    const cueGrid = document.createElement("div");
    cueGrid.className = "cue-grid";
    const cuePadBtns: HTMLButtonElement[] = [];
    const cuePadLabels: HTMLElement[] = [];
    const cuePadTimes: HTMLElement[] = [];
    const cuePadClearBtns: HTMLButtonElement[] = [];

    for (const idx of [0, 1, 2, 3] as const) {
      const padWrap = document.createElement("div");
      padWrap.className = "cue-pad-wrap";

      const pad = document.createElement("button");
      pad.type = "button";
      pad.className = "cue-pad is-empty";
      pad.title = "空なら現在位置を設定 / 設定済みならジャンプ再生 (Shiftで上書き / Altで削除)";
      const keyInfo = keys.cues[idx]!;
      const top = document.createElement("div");
      top.className = "cue-pad-top";
      const labelSpan = document.createElement("span");
      labelSpan.textContent = `CUE ${idx + 1}`;
      top.append(labelSpan, createKeycap(keyInfo.code, keyInfo.label, "keycap-xs"));

      const timeSpan = document.createElement("div");
      timeSpan.className = "cue-pad-time";
      timeSpan.textContent = "＋ SET";

      pad.append(top, timeSpan);
      pad.addEventListener("click", (e) => {
        this.interact();
        if (e.altKey) {
          this.engine.getDeck(id).clearHotCue(idx);
          this.onActionToast(`DECK ${id} · CLEARED HOT CUE ${idx + 1}`);
        } else if (e.shiftKey) {
          const cue = this.engine.getDeck(id).setHotCue(idx);
          this.onActionToast(
            `DECK ${id} · SAVED HOT CUE ${idx + 1} (${formatTime(cue?.time ?? 0).slice(0, 5)})`,
          );
        } else {
          const res = this.engine.getDeck(id).triggerHotCue(idx);
          this.onActionToast(
            res === "set"
              ? `DECK ${id} · SET HOT CUE ${idx + 1}`
              : `DECK ${id} · HOT CUE ${idx + 1}`,
          );
        }
      });

      const miniActions = document.createElement("div");
      miniActions.className = "cue-mini-actions";

      const setBtn = document.createElement("button");
      setBtn.type = "button";
      setBtn.className = "cue-mini-btn";
      setBtn.textContent = "SET";
      setBtn.title = `現在位置を Hot Cue ${idx + 1} に上書き保存`;
      setBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.interact();
        const cue = this.engine.getDeck(id).setHotCue(idx);
        this.onActionToast(
          `DECK ${id} · SAVED HOT CUE ${idx + 1} (${formatTime(cue?.time ?? 0).slice(0, 5)})`,
        );
      });

      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "cue-mini-btn is-danger";
      clearBtn.textContent = "×";
      clearBtn.title = `Hot Cue ${idx + 1} を削除`;
      clearBtn.hidden = true;
      clearBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.interact();
        this.engine.getDeck(id).clearHotCue(idx);
        this.onActionToast(`DECK ${id} · CLEARED HOT CUE ${idx + 1}`);
      });

      miniActions.append(setBtn, clearBtn);
      padWrap.append(pad, miniActions);

      cuePadBtns.push(pad);
      cuePadLabels.push(labelSpan);
      cuePadTimes.push(timeSpan);
      cuePadClearBtns.push(clearBtn);
      cueGrid.appendChild(padWrap);
    }

    // 7. Per-Deck FX Rack
    const fxSection = document.createElement("div");
    fxSection.className = "fx-rack";
    const fxHeader = document.createElement("div");
    fxHeader.className = "section-title-row";
    fxHeader.innerHTML = `<span class="micro-label">FX UNIT · DECK ${id}</span>`;

    const echoDivWrap = document.createElement("div");
    echoDivWrap.className = "echo-div-wrap";
    const echoDivBtns = new Map<EchoDivision, HTMLButtonElement>();
    const divLabels: Array<[EchoDivision, string]> = [
      [0.25, "1/4"],
      [0.5, "1/2"],
      [0.75, "3/4"],
      [1, "1/1"],
    ];
    for (const [div, label] of divLabels) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pill-btn";
      btn.textContent = label;
      btn.title = "Echo Beat Sync Division";
      btn.addEventListener("click", () => {
        this.interact();
        this.engine.getDeck(id).setEchoDivision(div);
      });
      echoDivBtns.set(div, btn);
      echoDivWrap.appendChild(btn);
    }
    fxHeader.appendChild(echoDivWrap);

    const fxRow = document.createElement("div");
    fxRow.className = "fx-controls-row";

    const fxGrid = document.createElement("div");
    fxGrid.className = "fx-grid";
    const fxBtns = new Map<FxId, HTMLButtonElement>();
    const fxList: Array<[FxId, string]> = [
      ["echo", "ECHO"],
      ["reverb", "REVERB"],
      ["flanger", "FLANGER"],
      ["crush", "CRUSH"],
    ];
    for (const [fxId, fxName] of fxList) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn fx-btn";
      const kInfo = keys.fx[fxId];
      btn.append(fxName, createKeycap(kInfo.code, kInfo.label, "keycap-xs"));
      btn.addEventListener("click", () => {
        this.interact();
        const active = this.engine.getDeck(id).toggleFx(fxId);
        this.onActionToast(`DECK ${id} · ${fxName} ${active ? "ON" : "OFF"}`);
      });
      fxBtns.set(fxId, btn);
      fxGrid.appendChild(btn);
    }

    const fxWetKnob = new RotaryKnob({
      label: "FX WET",
      min: 0,
      max: 1,
      defaultValue: 0.65,
      accentColor: "#ffb800",
      size: 46,
      keyBadges: [keys.wet],
      onChange: (v) => {
        this.interact();
        this.engine.getDeck(id).setFxWet(v);
      },
    });

    fxRow.append(fxGrid, fxWetKnob.element);
    fxSection.append(fxHeader, fxRow);

    // Mixer Strip Controls
    const trimKnob = new RotaryKnob({
      label: "TRIM",
      min: -12,
      max: 12,
      defaultValue: 0,
      bipolar: true,
      accentColor: "#2ce59b",
      size: 42,
      formatValue: (v) => `${v >= 0 ? "+" : ""}${Math.round(v)}dB`,
      onChange: (v) => {
        this.interact();
        this.engine.getDeck(id).setTrimDb(v);
      },
    });

    const eqKnobs: Record<EqBand, RotaryKnob> = {
      high: new RotaryKnob({
        label: "HI",
        min: -1,
        max: 1,
        defaultValue: 0,
        bipolar: true,
        accentColor: accent,
        size: 42,
        formatValue: (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`,
        onChange: (v) => {
          this.interact();
          this.engine.getDeck(id).setEq("high", v);
        },
      }),
      mid: new RotaryKnob({
        label: "MID",
        min: -1,
        max: 1,
        defaultValue: 0,
        bipolar: true,
        accentColor: accent,
        size: 42,
        formatValue: (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`,
        onChange: (v) => {
          this.interact();
          this.engine.getDeck(id).setEq("mid", v);
        },
      }),
      low: new RotaryKnob({
        label: "LOW",
        min: -1,
        max: 1,
        defaultValue: 0,
        bipolar: true,
        accentColor: accent,
        size: 42,
        formatValue: (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`,
        onChange: (v) => {
          this.interact();
          this.engine.getDeck(id).setEq("low", v);
        },
      }),
    };

    const eqKillBtns: Record<EqBand, HTMLButtonElement> = {
      high: this.createKillBtn(id, "high", keys.eqKill.high),
      mid: this.createKillBtn(id, "mid", keys.eqKill.mid),
      low: this.createKillBtn(id, "low", keys.eqKill.low),
    };

    const filterKnob = new RotaryKnob({
      label: "FILTER",
      min: -1,
      max: 1,
      defaultValue: 0,
      bipolar: true,
      accentColor: "#ffb800",
      size: 46,
      keyBadges: keys.filter,
      formatValue: (v) => {
        if (Math.abs(v) < 0.03) return "CTR";
        return v < 0 ? `LPF ${Math.round(-v * 100)}` : `HPF ${Math.round(v * 100)}`;
      },
      onChange: (v) => {
        this.interact();
        this.engine.getDeck(id).setFilter(v);
      },
    });

    const pflBtn = document.createElement("button");
    pflBtn.type = "button";
    pflBtn.className = "btn btn-xs btn-pfl";
    pflBtn.textContent = `PFL ${id}`;
    pflBtn.title = `Deck ${id} をヘッドホン試聴 (Pre-Fader Listen)`;
    pflBtn.addEventListener("click", () => {
      this.interact();
      const on = this.engine.toggleDeckPfl(id);
      this.onActionToast(`HEADPHONES · PFL ${id} ${on ? "ON" : "OFF"}`);
    });

    const volumeSlider = document.createElement("input");
    volumeSlider.type = "range";
    volumeSlider.className = "vertical-fader channel-fader";
    volumeSlider.min = "0";
    volumeSlider.max = "1";
    volumeSlider.step = "0.01";
    volumeSlider.value = "0.88";
    volumeSlider.title = `Deck ${id} Channel Volume`;
    volumeSlider.addEventListener("input", () => {
      this.interact();
      this.engine.getDeck(id).setVolume(Number(volumeSlider.value));
    });

    const vuMeter = new VuMeterCanvas(104);

    panel.append(
      header,
      telemetry,
      gridBar,
      overviewCanvas.canvas,
      platterRow,
      perfRow,
      jumpRow,
      transportRow,
      loopBeatsRow,
      cueGrid,
      fxSection,
    );

    return {
      panel,
      titleEl,
      subtitleEl,
      keyBadgeEl,
      camelotEl,
      bpmEl,
      pitchReadoutEl,
      pitchRangeBtn,
      elapsedEl,
      remainEl,
      overviewCanvas,
      platterCanvas,
      pitchSlider,
      slipBtn,
      quantizeBtn,
      brakeBtn,
      playBtn,
      cueBtn,
      setCueBtn,
      syncBtn,
      loopBtn,
      loopInBtn,
      loopBeatBtns,
      cuePadBtns,
      cuePadLabels,
      cuePadTimes,
      cuePadClearBtns,
      fxBtns,
      fxWetKnob,
      echoDivBtns,
      trimKnob,
      eqKnobs,
      eqKillBtns,
      filterKnob,
      volumeSlider,
      vuMeter,
      pflBtn,
    };
  }

  private createMiniBtn(label: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pill-btn";
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener("click", () => {
      this.interact();
      onClick();
    });
    return btn;
  }

  private createMomentaryBtn(
    label: string,
    onDown: () => void,
    onUp: () => void,
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pill-btn";
    btn.textContent = label;
    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.interact();
      btn.setPointerCapture(e.pointerId);
      btn.classList.add("is-selected");
      onDown();
    });
    const end = (): void => {
      btn.classList.remove("is-selected");
      onUp();
    };
    btn.addEventListener("pointerup", end);
    btn.addEventListener("pointercancel", end);
    return btn;
  }

  private createKillBtn(
    id: DeckId,
    band: EqBand,
    key: { code: string; label: string },
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-kill";
    btn.append("KILL ", createKeycap(key.code, key.label, "keycap-xs"));
    btn.addEventListener("click", () => {
      this.interact();
      const killed = this.engine.getDeck(id).toggleEqKill(band);
      this.onActionToast(`DECK ${id} · ${band.toUpperCase()} ${killed ? "KILLED" : "ACTIVE"}`);
    });
    return btn;
  }

  private buildMixerPanel(
    deckA: DeckUiRefs,
    deckB: DeckUiRefs,
  ): {
    panel: HTMLElement;
    crossfaderSlider: HTMLInputElement;
    curveSmoothBtn: HTMLButtonElement;
    curveCutBtn: HTMLButtonElement;
    transitionStyleBtns: ReadonlyMap<TransitionStyle, HTMLButtonElement>;
    transitionBeatsBtns: ReadonlyMap<4 | 8 | 16, HTMLButtonElement>;
    autoTransBtn: HTMLButtonElement;
    autoTransProgressEl: HTMLElement;
    autoTransLabelEl: HTMLElement;
    masterVu: VuMeterCanvas;
    cueMixKnob: RotaryKnob;
    splitCueBtn: HTMLButtonElement;
    samplerVolSlider: HTMLInputElement;
  } {
    const panel = document.createElement("section");
    panel.className = "mixer-panel";

    const mixerTitle = document.createElement("div");
    mixerTitle.className = "mixer-header";
    mixerTitle.innerHTML = `<span class="micro-label">2-CH ISOLATOR MIXER</span>`;
    const dropBtn = document.createElement("button");
    dropBtn.type = "button";
    dropBtn.className = "btn btn-xs btn-amber";
    dropBtn.append("DROP ", createKeycap("ArrowUp", "↑", "keycap-xs"));
    dropBtn.title = "Reset all filters & unkill all EQs immediately";
    dropBtn.addEventListener("click", () => {
      this.interact();
      this.engine.dropRelease();
      this.onActionToast("DROP RELEASE · ALL FILTERS & EQS RESET");
    });
    mixerTitle.appendChild(dropBtn);

    const stripsRow = document.createElement("div");
    stripsRow.className = "mixer-strips";

    const buildChannelStrip = (refs: DeckUiRefs, label: string): HTMLElement => {
      const col = document.createElement("div");
      col.className = "channel-strip";

      const chTitle = document.createElement("div");
      chTitle.className = "channel-label";
      chTitle.textContent = label;
      col.append(chTitle, refs.trimKnob.element);

      for (const band of ["high", "mid", "low"] as const) {
        const eqUnit = document.createElement("div");
        eqUnit.className = "eq-unit";
        eqUnit.append(refs.eqKnobs[band].element, refs.eqKillBtns[band]);
        col.appendChild(eqUnit);
      }

      col.appendChild(refs.filterKnob.element);
      return col;
    };

    const stripA = buildChannelStrip(deckA, "CH A");
    const stripB = buildChannelStrip(deckB, "CH B");

    const faderStage = document.createElement("div");
    faderStage.className = "mixer-fader-stage";

    // Headphone PFL / Split-Cue monitoring strip
    const cueMonitor = document.createElement("div");
    cueMonitor.className = "cue-monitor-box";
    const cueMixKnob = new RotaryKnob({
      label: "CUE MIX",
      min: 0,
      max: 1,
      defaultValue: 0.5,
      accentColor: "#2ce59b",
      size: 40,
      formatValue: (v) => (v < 0.2 ? "MST" : v > 0.8 ? "CUE" : `${Math.round(v * 100)}%`),
      onChange: (v) => {
        this.interact();
        this.engine.setCueMix(v);
      },
    });
    const pflBtnRow = document.createElement("div");
    pflBtnRow.className = "pfl-btn-row";
    pflBtnRow.append(deckA.pflBtn, deckB.pflBtn);
    const splitCueBtn = document.createElement("button");
    splitCueBtn.type = "button";
    splitCueBtn.className = "btn btn-xs btn-ghost btn-split";
    splitCueBtn.textContent = "SPLIT L/R";
    splitCueBtn.title = "左=CUE / 右=MASTER のモノラル分割試聴";
    splitCueBtn.addEventListener("click", () => {
      this.interact();
      const on = this.engine.toggleSplitCue();
      this.onActionToast(`HEADPHONES · SPLIT CUE ${on ? "ON (L=CUE / R=MST)" : "OFF"}`);
    });
    cueMonitor.append(pflBtnRow, cueMixKnob.element, splitCueBtn);

    const masterVu = new VuMeterCanvas(104);
    const faderCluster = document.createElement("div");
    faderCluster.className = "fader-cluster";

    const chAFaderWrap = document.createElement("div");
    chAFaderWrap.className = "fader-col";
    chAFaderWrap.append(
      deckA.volumeSlider,
      Object.assign(document.createElement("span"), { className: "micro-label", textContent: "A" }),
    );

    const vuWrap = document.createElement("div");
    vuWrap.className = "vu-trio";
    vuWrap.append(deckA.vuMeter.canvas, masterVu.canvas, deckB.vuMeter.canvas);

    const chBFaderWrap = document.createElement("div");
    chBFaderWrap.className = "fader-col";
    chBFaderWrap.append(
      deckB.volumeSlider,
      Object.assign(document.createElement("span"), { className: "micro-label", textContent: "B" }),
    );

    faderCluster.append(chAFaderWrap, vuWrap, chBFaderWrap);
    faderStage.append(cueMonitor, faderCluster);

    const topMixerGrid = document.createElement("div");
    topMixerGrid.className = "mixer-top-grid";
    topMixerGrid.append(stripA, faderStage, stripB);
    stripsRow.appendChild(topMixerGrid);

    // Auto-Transition Unit
    const transBox = document.createElement("div");
    transBox.className = "transition-unit";

    const transHead = document.createElement("div");
    transHead.className = "section-title-row";
    const transLabel = document.createElement("span");
    transLabel.className = "micro-label";
    transLabel.append("TRANSITION ", createKeycap("Enter", "Enter", "keycap-xs"));

    const beatsWrap = document.createElement("div");
    beatsWrap.className = "echo-div-wrap";
    const transitionBeatsBtns = new Map<4 | 8 | 16, HTMLButtonElement>();
    for (const beats of [4, 8, 16] as const) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pill-btn";
      btn.textContent = `${beats}B`;
      btn.addEventListener("click", () => {
        this.interact();
        this.engine.setTransitionBeats(beats);
      });
      transitionBeatsBtns.set(beats, btn);
      beatsWrap.appendChild(btn);
    }
    transHead.append(transLabel, beatsWrap);

    const styleRow = document.createElement("div");
    styleRow.className = "style-row";
    const transitionStyleBtns = new Map<TransitionStyle, HTMLButtonElement>();
    const styles: Array<[TransitionStyle, string]> = [
      ["blend", "BLEND"],
      ["filter", "FILTER"],
      ["echo", "ECHO OUT"],
      ["bass-swap", "BASS SWAP"],
    ];
    for (const [style, text] of styles) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pill-btn";
      btn.textContent = text;
      btn.addEventListener("click", () => {
        this.interact();
        this.engine.setTransitionStyle(style);
        this.onActionToast(`TRANSITION STYLE · ${text}`);
      });
      transitionStyleBtns.set(style, btn);
      styleRow.appendChild(btn);
    }

    const autoTransBtn = document.createElement("button");
    autoTransBtn.type = "button";
    autoTransBtn.className = "btn btn-auto-trans";
    const autoTransProgressEl = document.createElement("div");
    autoTransProgressEl.className = "auto-trans-progress";
    const autoTransContent = document.createElement("div");
    autoTransContent.className = "auto-trans-content";
    const autoTransLabelEl = document.createElement("span");
    autoTransLabelEl.textContent = "AUTO TRANSITION";
    autoTransContent.append(autoTransLabelEl, createKeycap("Space", "Space"));
    autoTransBtn.append(autoTransProgressEl, autoTransContent);
    autoTransBtn.addEventListener("click", () => {
      this.interact();
      const state = this.engine.startAutoTransition();
      if (state.status === "running") {
        this.onActionToast(`AUTO TRANSITION · ${state.from} -> ${state.to}`);
      }
    });

    transBox.append(transHead, styleRow, autoTransBtn);

    // Crossfader Section
    const xfBox = document.createElement("div");
    xfBox.className = "crossfader-box";

    const xfHead = document.createElement("div");
    xfHead.className = "section-title-row";
    const xfKeys = document.createElement("div");
    xfKeys.className = "xf-keys";
    xfKeys.append(
      createKeycap("ArrowLeft", "←", "keycap-xs"),
      createKeycap("ArrowDown", "↓", "keycap-xs"),
      createKeycap("ArrowRight", "→", "keycap-xs"),
    );

    const curveWrap = document.createElement("div");
    curveWrap.className = "echo-div-wrap";
    const curveSmoothBtn = document.createElement("button");
    curveSmoothBtn.type = "button";
    curveSmoothBtn.className = "pill-btn";
    curveSmoothBtn.textContent = "SMOOTH";
    curveSmoothBtn.addEventListener("click", () => {
      this.interact();
      this.engine.setCrossfaderCurve("smooth");
    });

    const curveCutBtn = document.createElement("button");
    curveCutBtn.type = "button";
    curveCutBtn.className = "pill-btn";
    curveCutBtn.textContent = "CUT";
    curveCutBtn.addEventListener("click", () => {
      this.interact();
      this.engine.setCrossfaderCurve("cut");
    });
    curveWrap.append(curveSmoothBtn, curveCutBtn);
    xfHead.append(xfKeys, curveWrap);

    const xfRail = document.createElement("div");
    xfRail.className = "xf-rail";
    const xfTagA = document.createElement("span");
    xfTagA.className = "xf-side xf-side-a";
    xfTagA.textContent = "A";
    const crossfaderSlider = document.createElement("input");
    crossfaderSlider.type = "range";
    crossfaderSlider.className = "crossfader-slider";
    crossfaderSlider.min = "-1";
    crossfaderSlider.max = "1";
    crossfaderSlider.step = "0.005";
    crossfaderSlider.value = "-1";
    crossfaderSlider.addEventListener("input", () => {
      this.interact();
      this.engine.setCrossfader(Number(crossfaderSlider.value), true);
    });
    crossfaderSlider.addEventListener("dblclick", () => {
      this.interact();
      this.engine.setCrossfader(0, true);
    });
    const xfTagB = document.createElement("span");
    xfTagB.className = "xf-side xf-side-b";
    xfTagB.textContent = "B";

    xfRail.append(xfTagA, crossfaderSlider, xfTagB);
    xfBox.append(xfHead, xfRail);

    // 4-Pad FX Sampler Deck
    const samplerBox = document.createElement("div");
    samplerBox.className = "sampler-box";
    const samplerHead = document.createElement("div");
    samplerHead.className = "section-title-row";
    samplerHead.innerHTML = `<span class="micro-label">SAMPLER FX</span>`;
    const samplerVolSlider = document.createElement("input");
    samplerVolSlider.type = "range";
    samplerVolSlider.className = "sampler-vol-slider";
    samplerVolSlider.min = "0";
    samplerVolSlider.max = "1";
    samplerVolSlider.step = "0.01";
    samplerVolSlider.value = "0.72";
    samplerVolSlider.title = "Sampler Volume";
    samplerVolSlider.addEventListener("input", () => {
      this.interact();
      this.engine.setSamplerVolume(Number(samplerVolSlider.value));
    });
    samplerHead.appendChild(samplerVolSlider);

    const samplerGrid = document.createElement("div");
    samplerGrid.className = "sampler-grid";
    const pads: Array<[SamplerPadId, string, string, string]> = [
      ["airhorn", "AIRHORN", "F1", "F1"],
      ["siren", "SIREN", "F2", "F2"],
      ["impact", "IMPACT", "F3", "F3"],
      ["riser", "RISER", "F4", "F4"],
    ];
    for (const [padId, name, code, label] of pads) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sampler";
      btn.append(name, createKeycap(code, label, "keycap-xs"));
      btn.addEventListener("click", () => {
        this.interact();
        const ok = this.engine.triggerSampler(padId);
        this.onActionToast(ok ? `SAMPLER · ${name}` : "SAMPLER · INITIALIZING…");
      });
      samplerGrid.appendChild(btn);
    }
    samplerBox.append(samplerHead, samplerGrid);

    panel.append(mixerTitle, stripsRow, transBox, xfBox, samplerBox);

    return {
      panel,
      crossfaderSlider,
      curveSmoothBtn,
      curveCutBtn,
      transitionStyleBtns,
      transitionBeatsBtns,
      autoTransBtn,
      autoTransProgressEl,
      autoTransLabelEl,
      masterVu,
      cueMixKnob,
      splitCueBtn,
      samplerVolSlider,
    };
  }

  private buildQuickKeybar(): HTMLElement {
    const bar = document.createElement("footer");
    bar.className = "quick-keybar";
    bar.innerHTML = `
      <span class="keybar-group"><strong class="txt-cyan">DECK A:</strong> <kbd class="keycap keycap-xs" data-key-code="KeyQ">Q</kbd> Play · <kbd class="keycap keycap-xs" data-key-code="KeyA">A</kbd> Cue · <kbd class="keycap keycap-xs" data-key-code="KeyW">W</kbd><kbd class="keycap keycap-xs" data-key-code="KeyE">E</kbd><kbd class="keycap keycap-xs" data-key-code="KeyR">R</kbd><kbd class="keycap keycap-xs" data-key-code="KeyT">T</kbd> FX · <kbd class="keycap keycap-xs" data-key-code="KeyZ">Z</kbd><kbd class="keycap keycap-xs" data-key-code="KeyX">X</kbd><kbd class="keycap keycap-xs" data-key-code="KeyC">C</kbd> Kill</span>
      <span class="keybar-group"><strong class="txt-amber">MIX:</strong> <kbd class="keycap keycap-xs" data-key-code="ArrowLeft">←</kbd><kbd class="keycap keycap-xs" data-key-code="ArrowDown">↓</kbd><kbd class="keycap keycap-xs" data-key-code="ArrowRight">→</kbd> XF · <kbd class="keycap keycap-xs" data-key-code="Space">Space</kbd> Mix · <kbd class="keycap keycap-xs" data-key-code="F1">F1</kbd>-<kbd class="keycap keycap-xs" data-key-code="F4">F4</kbd> Sampler</span>
      <span class="keybar-group"><strong class="txt-magenta">DECK B:</strong> <kbd class="keycap keycap-xs" data-key-code="KeyP">P</kbd> Play · <kbd class="keycap keycap-xs" data-key-code="Semicolon">;</kbd> Cue · <kbd class="keycap keycap-xs" data-key-code="KeyY">Y</kbd><kbd class="keycap keycap-xs" data-key-code="KeyU">U</kbd><kbd class="keycap keycap-xs" data-key-code="KeyI">I</kbd><kbd class="keycap keycap-xs" data-key-code="KeyO">O</kbd> FX · <kbd class="keycap keycap-xs" data-key-code="KeyN">N</kbd><kbd class="keycap keycap-xs" data-key-code="KeyM">M</kbd><kbd class="keycap keycap-xs" data-key-code="Comma">,</kbd> Kill</span>
    `;
    return bar;
  }

  private buildHelpModal(): HTMLElement {
    const backdrop = document.createElement("div");
    backdrop.className = "help-modal-backdrop";
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        this.closeHelp();
      }
    });

    const card = document.createElement("div");
    card.className = "help-modal-card";

    const head = document.createElement("div");
    head.className = "help-modal-header";
    head.innerHTML = `<div><h2>INSTANT DJ — KEYBOARD GUIDE</h2><p>物理キー位置バインド対応 (JIS / US / 日本語IME 共通) · 波形を右クリック / Shift+クリックで Main Cue 設定</p></div>`;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn btn-ghost";
    closeBtn.textContent = "CLOSE (Esc)";
    closeBtn.addEventListener("click", () => this.closeHelp());
    head.appendChild(closeBtn);

    const grid = document.createElement("div");
    grid.className = "help-modal-grid";

    const groups: Array<{ key: "deckA" | "mixer" | "deckB"; title: string; accentClass: string }> =
      [
        { key: "deckA", title: "DECK A (Left Hand)", accentClass: "txt-cyan" },
        { key: "mixer", title: "MIXER, SAMPLER & TRANSITIONS", accentClass: "txt-amber" },
        { key: "deckB", title: "DECK B (Right Hand)", accentClass: "txt-magenta" },
      ];

    for (const g of groups) {
      const col = document.createElement("div");
      col.className = "help-col";
      const h3 = document.createElement("h3");
      h3.className = g.accentClass;
      h3.textContent = g.title;
      col.appendChild(h3);

      const list = document.createElement("div");
      list.className = "help-list";
      for (const b of KEY_BINDINGS.filter((item) => item.group === g.key)) {
        const row = document.createElement("div");
        row.className = "help-row";
        const kbd = document.createElement("kbd");
        kbd.className = "keycap";
        kbd.textContent = b.label;
        const desc = document.createElement("span");
        desc.textContent = b.descriptionJa;
        row.append(kbd, desc);
        list.appendChild(row);
      }
      col.appendChild(list);
      grid.appendChild(col);
    }

    card.append(head, grid);
    backdrop.appendChild(card);
    return backdrop;
  }

  private async importTrackFilesForDeck(id: DeckId, files: readonly File[]): Promise<void> {
    this.interact();
    const { added, entries, skippedCount, persistPromise } = this.library.addLocalFiles(files);
    const first = entries[0];
    if (!first) {
      this.announceAddedFiles(added, skippedCount, persistPromise);
      return;
    }
    await this.loadLibraryEntryToDeck(first.id, id, this.libraryPanel.isAutoPlayEnabled());
    if (added.length > 0) {
      const result = await persistPromise;
      const saveNote = result.quotaExceeded
        ? " · 保存容量上限のため一部は一時読込"
        : result.savedCount > 0
          ? " · ブラウザに保存済"
          : "";
      if (added.length > 1 || skippedCount > 0 || saveNote) {
        this.onActionToast(
          `DECK ${id} · ${first.title}${added.length > 1 ? ` (+${added.length - 1}曲追加)` : ""}${skippedCount > 0 ? ` / 非対応${skippedCount}件スキップ` : ""}${saveNote}`,
        );
      }
    } else if (skippedCount > 0) {
      this.onActionToast(`DECK ${id} · ${first.title} (非対応${skippedCount}件スキップ)`);
    }
  }

  private async loadLibraryEntryToDeck(
    entryId: string,
    id: DeckId,
    autoPlay: boolean,
  ): Promise<void> {
    this.interact();
    const entry = this.library.getById(entryId);
    if (!entry) {
      return;
    }

    const panel = this.deckRefs[id].panel;
    panel.classList.add("is-loading");
    this.onActionToast(`DECK ${id} · 読み込み中 ${entry.title}…`);

    const snap = this.engine.getSnapshot();
    const protectedIds = new Set<string>();
    if (snap.decks.A.track?.id) protectedIds.add(snap.decks.A.track.id);
    if (snap.decks.B.track?.id) protectedIds.add(snap.decks.B.track.id);
    protectedIds.add(entryId);

    try {
      const track = await this.library.resolveTrack(entryId, this.engine.ctx, protectedIds);
      this.engine.loadTrack(id, track);
      this.setTrackWaveform(id, track);
      if (autoPlay) {
        this.engine.getDeck(id).play();
      }
      this.onActionToast(
        `DECK ${id} · ${track.metadata.title} (${track.metadata.bpm.toFixed(1)} BPM)${autoPlay ? " · PLAY" : ""}`,
      );
    } catch {
      this.onActionToast(`DECK ${id} · 読み込み失敗: ${entry.title}`);
    } finally {
      panel.classList.remove("is-loading");
    }
  }

  private announceAddedFiles(
    added: readonly LibraryEntry[],
    skippedCount: number,
    persistPromise: Promise<PersistBatchResult>,
  ): void {
    if (added.length > 0) {
      const extra = skippedCount > 0 ? ` (非対応 ${skippedCount}件スキップ)` : "";
      this.onActionToast(`LIBRARY · ${added.length}曲を追加しました${extra}`);
      void persistPromise.then((result) => {
        if (result.quotaExceeded) {
          this.onActionToast(
            `保存容量上限のため一部は一時読込のみ (${result.savedCount}/${added.length}曲保存)`,
          );
        } else if (result.savedCount > 0) {
          this.onActionToast(
            `LIBRARY · ${result.savedCount}曲をブラウザに保存しました (リロード後も復元)`,
          );
        }
      });
    } else if (skippedCount > 0) {
      this.onActionToast(`非対応ファイルのためスキップしました (${skippedCount}件)`);
    } else {
      this.onActionToast("LIBRARY · 選択した曲はすでに追加済みです");
    }
  }

  private interact(): void {
    this.onInteract();
    void this.engine.ensureResumed();
  }

  private updateBanner(): void {
    if (this.tracksReady) {
      this.statusBannerEl.textContent =
        "Tracks Ready! Press Q/P (Play) · A/; (CDJ Cue) · Space (Auto Mix) · F1-F4 (Sampler) · ? (Guide)";
    }
  }
}
