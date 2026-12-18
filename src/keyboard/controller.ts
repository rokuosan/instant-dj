import type { DJEngine } from "../audio/dj-engine.ts";
import type { DeckId, EqBand, FxId } from "../types/dj.ts";
import { BOUND_KEY_CODES } from "./keymap.ts";

export interface KeyboardHudState {
  readonly heldCodes: ReadonlySet<string>;
  readonly lastAction: string;
  readonly lastActionAt: number;
}

export interface KeyboardControllerCallbacks {
  readonly onToggleHelp: () => void;
  readonly onCloseHelp: () => void;
  readonly isHelpOpen: () => boolean;
  readonly onHudUpdate: (hud: KeyboardHudState) => void;
  readonly onUserInteract: () => void;
}

const FX_LABELS: Record<FxId, string> = {
  echo: "ECHO",
  reverb: "REVERB",
  flanger: "FLANGER",
  crush: "CRUSH",
};

const EQ_LABELS: Record<EqBand, string> = {
  low: "LOW",
  mid: "MID",
  high: "HIGH",
};

/**
 * Physical `event.code`-based keyboard controller for two-handed DJ performance.
 */
export class KeyboardController {
  private readonly engine: DJEngine;
  private readonly callbacks: KeyboardControllerCallbacks;
  private readonly heldCodes = new Set<string>();
  private lastAction = "READY · PRESS Q / P / SPACE";
  private lastActionAt = 0;

  private readonly handleKeyDownBound: (e: KeyboardEvent) => void;
  private readonly handleKeyUpBound: (e: KeyboardEvent) => void;
  private readonly handleBlurBound: () => void;

  constructor(engine: DJEngine, callbacks: KeyboardControllerCallbacks) {
    this.engine = engine;
    this.callbacks = callbacks;

    this.handleKeyDownBound = (e) => this.onKeyDown(e);
    this.handleKeyUpBound = (e) => this.onKeyUp(e);
    this.handleBlurBound = () => this.onBlur();

    window.addEventListener("keydown", this.handleKeyDownBound);
    window.addEventListener("keyup", this.handleKeyUpBound);
    window.addEventListener("blur", this.handleBlurBound);
  }

  /**
   * Smoothly sweep held continuous controls (crossfader & bi-polar filters).
   */
  public tick(dtSeconds: number): void {
    if (this.heldCodes.size === 0) {
      return;
    }

    const xfSpeed = 1.45; // Full -1 -> +1 sweep in ~1.38s
    if (this.heldCodes.has("ArrowLeft") && !this.heldCodes.has("ArrowRight")) {
      this.engine.adjustCrossfader(-xfSpeed * dtSeconds);
    } else if (this.heldCodes.has("ArrowRight") && !this.heldCodes.has("ArrowLeft")) {
      this.engine.adjustCrossfader(xfSpeed * dtSeconds);
    }

    const filterSpeed = 1.35;
    const deckA = this.engine.getDeck("A");
    if (this.heldCodes.has("KeyS") && !this.heldCodes.has("KeyF")) {
      deckA.adjustFilter(-filterSpeed * dtSeconds);
    } else if (this.heldCodes.has("KeyF") && !this.heldCodes.has("KeyS")) {
      deckA.adjustFilter(filterSpeed * dtSeconds);
    }

    const deckB = this.engine.getDeck("B");
    if (this.heldCodes.has("KeyJ") && !this.heldCodes.has("KeyL")) {
      deckB.adjustFilter(-filterSpeed * dtSeconds);
    } else if (this.heldCodes.has("KeyL") && !this.heldCodes.has("KeyJ")) {
      deckB.adjustFilter(filterSpeed * dtSeconds);
    }
  }

  public getHudState(): KeyboardHudState {
    return {
      heldCodes: this.heldCodes,
      lastAction: this.lastAction,
      lastActionAt: this.lastActionAt,
    };
  }

  public emitAction(text: string): void {
    this.lastAction = text;
    this.lastActionAt = performance.now();
    this.callbacks.onHudUpdate(this.getHudState());
  }

  public dispose(): void {
    window.removeEventListener("keydown", this.handleKeyDownBound);
    window.removeEventListener("keyup", this.handleKeyUpBound);
    window.removeEventListener("blur", this.handleBlurBound);
  }

  private onKeyDown(e: KeyboardEvent): void {
    const target = e.target;
    if (
      target instanceof HTMLInputElement &&
      target.type !== "range" &&
      target.type !== "button" &&
      target.type !== "file"
    ) {
      return;
    }
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
      return;
    }

    if (e.code === "Escape" && this.callbacks.isHelpOpen()) {
      e.preventDefault();
      this.callbacks.onCloseHelp();
      return;
    }

    if (!BOUND_KEY_CODES.has(e.code)) {
      return;
    }

    // Prevent browser scroll on Space / Arrow keys / Quick Find on Slash
    e.preventDefault();

    this.callbacks.onUserInteract();
    void this.engine.ensureResumed();

    const wasHeld = this.heldCodes.has(e.code);
    this.heldCodes.add(e.code);
    if (!wasHeld) {
      this.callbacks.onHudUpdate(this.getHudState());
    }

    if (e.repeat) {
      return;
    }

    this.dispatchDiscrete(e.code, e.shiftKey);
  }

  private onKeyUp(e: KeyboardEvent): void {
    if (this.heldCodes.delete(e.code)) {
      this.callbacks.onHudUpdate(this.getHudState());
    }
  }

  private onBlur(): void {
    if (this.heldCodes.size > 0) {
      this.heldCodes.clear();
      this.callbacks.onHudUpdate(this.getHudState());
    }
  }

  private dispatchDiscrete(code: string, shift: boolean): void {
    switch (code) {
      // --- Deck A ---
      case "KeyQ":
        this.toggleDeckPlay("A");
        break;
      case "KeyA":
        this.engine.getDeck("A").triggerCue();
        this.emitAction("DECK A · CUE");
        break;
      case "Digit1":
        this.handleHotCue("A", 0, shift);
        break;
      case "Digit2":
        this.handleHotCue("A", 1, shift);
        break;
      case "Digit3":
        this.handleHotCue("A", 2, shift);
        break;
      case "Digit4":
        this.handleHotCue("A", 3, shift);
        break;
      case "Digit5":
        this.engine.syncDeck("A");
        this.emitAction("DECK A · SYNC -> B");
        break;
      case "KeyW":
        this.handleFxToggle("A", "echo");
        break;
      case "KeyE":
        this.handleFxToggle("A", "reverb");
        break;
      case "KeyR":
        this.handleFxToggle("A", "flanger");
        break;
      case "KeyT":
        this.handleFxToggle("A", "crush");
        break;
      case "KeyS":
        this.emitAction("DECK A · FILTER LPF");
        break;
      case "KeyD":
        this.engine.getDeck("A").setFilter(0);
        this.emitAction("DECK A · FILTER CENTER");
        break;
      case "KeyF":
        this.emitAction("DECK A · FILTER HPF");
        break;
      case "KeyG":
        this.handleLoopKey("A", shift);
        break;
      case "KeyZ":
        this.handleEqKill("A", "low");
        break;
      case "KeyX":
        this.handleEqKill("A", "mid");
        break;
      case "KeyC":
        this.handleEqKill("A", "high");
        break;
      case "KeyV": {
        const wet = this.engine.getDeck("A").cycleFxWet();
        this.emitAction(`DECK A · FX WET ${Math.round(wet * 100)}%`);
        break;
      }

      // --- Deck B ---
      case "KeyP":
        this.toggleDeckPlay("B");
        break;
      case "Semicolon":
        this.engine.getDeck("B").triggerCue();
        this.emitAction("DECK B · CUE");
        break;
      case "Digit7":
        this.handleHotCue("B", 0, shift);
        break;
      case "Digit8":
        this.handleHotCue("B", 1, shift);
        break;
      case "Digit9":
        this.handleHotCue("B", 2, shift);
        break;
      case "Digit0":
        this.handleHotCue("B", 3, shift);
        break;
      case "Digit6":
        this.engine.syncDeck("B");
        this.emitAction("DECK B · SYNC -> A");
        break;
      case "KeyY":
        this.handleFxToggle("B", "echo");
        break;
      case "KeyU":
        this.handleFxToggle("B", "reverb");
        break;
      case "KeyI":
        this.handleFxToggle("B", "flanger");
        break;
      case "KeyO":
        this.handleFxToggle("B", "crush");
        break;
      case "KeyJ":
        this.emitAction("DECK B · FILTER LPF");
        break;
      case "KeyK":
        this.engine.getDeck("B").setFilter(0);
        this.emitAction("DECK B · FILTER CENTER");
        break;
      case "KeyL":
        this.emitAction("DECK B · FILTER HPF");
        break;
      case "KeyH":
        this.handleLoopKey("B", shift);
        break;
      case "KeyN":
        this.handleEqKill("B", "low");
        break;
      case "KeyM":
        this.handleEqKill("B", "mid");
        break;
      case "Comma":
        this.handleEqKill("B", "high");
        break;
      case "KeyB": {
        const wet = this.engine.getDeck("B").cycleFxWet();
        this.emitAction(`DECK B · FX WET ${Math.round(wet * 100)}%`);
        break;
      }

      // --- Mixer & Transitions ---
      case "ArrowLeft":
        if (shift) {
          this.engine.setCrossfader(-1);
          this.emitAction("CROSSFADER · CUT A");
        } else {
          this.emitAction("CROSSFADER · <- DECK A");
        }
        break;
      case "ArrowRight":
        if (shift) {
          this.engine.setCrossfader(1);
          this.emitAction("CROSSFADER · CUT B");
        } else {
          this.emitAction("CROSSFADER · DECK B ->");
        }
        break;
      case "ArrowDown":
        this.engine.setCrossfader(0);
        this.emitAction("CROSSFADER · CENTER");
        break;
      case "ArrowUp":
        this.engine.dropRelease();
        this.emitAction("DROP RELEASE · ALL FILTERS & EQS RESET");
        break;
      case "Space": {
        const state = this.engine.startAutoTransition();
        if (state.status === "running") {
          this.emitAction(
            `AUTO TRANSITION · ${state.from} -> ${state.to} (${state.style.toUpperCase()})`,
          );
        } else {
          this.emitAction("AUTO TRANSITION · CANCELLED");
        }
        break;
      }
      case "Enter": {
        const style = this.engine.cycleTransitionStyle();
        this.emitAction(`TRANSITION STYLE · ${style.toUpperCase()}`);
        break;
      }
      case "Slash":
        this.callbacks.onToggleHelp();
        this.emitAction("KEYBOARD GUIDE");
        break;
    }
  }

  private toggleDeckPlay(id: DeckId): void {
    const deck = this.engine.getDeck(id);
    deck.togglePlay();
    const playing = deck.getSnapshot().playing;
    this.emitAction(`DECK ${id} · ${playing ? "PLAY" : "PAUSE"}`);
  }

  private handleHotCue(id: DeckId, index: 0 | 1 | 2 | 3, shift: boolean): void {
    const deck = this.engine.getDeck(id);
    if (shift) {
      deck.setHotCue(index);
      this.emitAction(`DECK ${id} · SAVED HOT CUE ${index + 1}`);
    } else {
      deck.triggerHotCue(index);
      this.emitAction(`DECK ${id} · HOT CUE ${index + 1}`);
    }
  }

  private handleFxToggle(id: DeckId, fx: FxId): void {
    const active = this.engine.getDeck(id).toggleFx(fx);
    this.emitAction(`DECK ${id} · ${FX_LABELS[fx]} ${active ? "ON" : "OFF"}`);
  }

  private handleEqKill(id: DeckId, band: EqBand): void {
    const killed = this.engine.getDeck(id).toggleEqKill(band);
    this.emitAction(`DECK ${id} · ${EQ_LABELS[band]} ${killed ? "KILLED" : "ACTIVE"}`);
  }

  private handleLoopKey(id: DeckId, shift: boolean): void {
    const deck = this.engine.getDeck(id);
    if (shift) {
      const beats = deck.cycleLoopBeats();
      this.emitAction(`DECK ${id} · LOOP ${beats}B`);
    } else {
      const active = deck.toggleLoop();
      const beats = deck.getSnapshot().loopBeats;
      this.emitAction(`DECK ${id} · LOOP ${active ? `${beats}B ON` : "OFF"}`);
    }
  }
}
