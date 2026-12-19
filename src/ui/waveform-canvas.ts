import type { DeckId, DeckState, WaveformData } from "../types/dj.ts";

function rgbColorForBucket(
  low: number,
  mid: number,
  high: number,
  deckAccentRgb: readonly [number, number, number],
): string {
  const total = low + mid + high + 0.001;
  const wLow = low / total;
  const wMid = mid / total;
  const wHigh = high / total;

  const r = Math.min(255, Math.round(wLow * 255 + wMid * deckAccentRgb[0] + wHigh * 235));
  const g = Math.min(255, Math.round(wLow * 78 + wMid * deckAccentRgb[1] + wHigh * 246));
  const b = Math.min(255, Math.round(wLow * 96 + wMid * deckAccentRgb[2] + wHigh * 255));
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Dual stacked zoomed RGB scrolling waveform monitor with beatgrid, Main Cue,
 * Hot Cues, loops, Slip ghost playhead, and phase alignment meter.
 */
export class DualWaveformCanvas {
  public readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly onSeek: (deckId: DeckId, seconds: number) => void;
  private readonly onSetMainCue: (deckId: DeckId, seconds: number) => void;
  private readonly windowSeconds = 9.0;

  private width = 900;
  private height = 148;
  private waveforms: Record<DeckId, WaveformData | null> = { A: null, B: null };
  private latestStates: Record<DeckId, DeckState | null> = { A: null, B: null };
  private dragDeck: DeckId | null = null;
  private dragStartX = 0;
  private dragStartPos = 0;

  constructor(
    onSeek: (deckId: DeckId, seconds: number) => void,
    onSetMainCue: (deckId: DeckId, seconds: number) => void,
  ) {
    this.onSeek = onSeek;
    this.onSetMainCue = onSetMainCue;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "dual-waveform-canvas";
    this.canvas.title = "Drag to scrub · Right-click or Shift+Click to set Main Cue";

    const context = this.canvas.getContext("2d");
    if (!context) {
      throw new Error("2D canvas context unavailable for DualWaveformCanvas");
    }
    this.ctx = context;

    this.bindPointer();
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(this.canvas);
  }

  public setWaveform(id: DeckId, waveform: WaveformData | null): void {
    this.waveforms[id] = waveform;
  }

  public render(deckA: DeckState, deckB: DeckState): void {
    this.latestStates = { A: deckA, B: deckB };
    const w = this.width;
    const h = this.height;
    if (w <= 0 || h <= 0) {
      return;
    }

    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = "#080b12";
    ctx.fillRect(0, 0, w, h);

    const phaseBarH = 18;
    const laneGap = 4;
    const laneH = Math.floor((h - phaseBarH - laneGap) / 2);
    const playheadX = w * 0.5;

    this.drawPhaseBar(ctx, w, phaseBarH, deckA, deckB);
    this.drawLane(
      ctx,
      0,
      phaseBarH,
      w,
      laneH,
      playheadX,
      deckA,
      this.waveforms.A,
      [0, 229, 255],
      "#00e5ff",
    );
    this.drawLane(
      ctx,
      0,
      phaseBarH + laneH + laneGap,
      w,
      laneH,
      playheadX,
      deckB,
      this.waveforms.B,
      [255, 46, 136],
      "#ff2e88",
    );

    ctx.fillStyle = "rgba(255,255,255,0.06)";
    ctx.fillRect(0, phaseBarH + laneH + 1, w, 2);

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(playheadX, phaseBarH);
    ctx.lineTo(playheadX, h);
    ctx.stroke();

    ctx.fillStyle = "rgba(255,255,255,0.18)";
    ctx.fillRect(playheadX - 3, phaseBarH, 6, h - phaseBarH);
  }

  private drawPhaseBar(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    deckA: DeckState,
    deckB: DeckState,
  ): void {
    ctx.fillStyle = "#0d121d";
    ctx.fillRect(0, 0, w, h);

    const centerX = w * 0.5;
    const meterW = Math.min(260, w * 0.34);
    const startX = centerX - meterW * 0.5;

    ctx.fillStyle = "rgba(255,255,255,0.06)";
    ctx.fillRect(startX, 4, meterW, h - 8);

    const phaseA = this.getBeatPhase(deckA);
    const phaseB = this.getBeatPhase(deckB);
    let diff = phaseA - phaseB;
    if (diff > 0.5) diff -= 1;
    if (diff < -0.5) diff += 1;

    const aligned = Math.abs(diff) < 0.06;
    const indicatorX = centerX + diff * meterW;

    ctx.fillStyle = aligned ? "#2ce59b" : "#ffb800";
    ctx.fillRect(indicatorX - 4, 3, 8, h - 6);

    ctx.fillStyle = "rgba(255,255,255,0.45)";
    ctx.fillRect(centerX - 1, 2, 2, h - 4);

    ctx.fillStyle = "#8a98b3";
    ctx.font = "600 9px ui-monospace, SFMono-Regular, monospace";
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    ctx.fillText("PHASE SYNC", startX - 8, h * 0.5 + 0.5);

    ctx.textAlign = "left";
    ctx.fillStyle = aligned ? "#2ce59b" : "#8a98b3";
    ctx.fillText(
      aligned ? "LOCKED" : `${diff >= 0 ? "+" : ""}${Math.round(diff * 100)}%`,
      startX + meterW + 8,
      h * 0.5 + 0.5,
    );
  }

  private drawLane(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    playheadX: number,
    state: DeckState,
    waveform: WaveformData | null,
    accentRgb: readonly [number, number, number],
    accentHex: string,
  ): void {
    const midY = y + h * 0.5;
    const pxPerSec = w / this.windowSeconds;
    const visibleHalf = this.windowSeconds * 0.5;
    const startSec = state.position - visibleHalf;
    const endSec = state.position + visibleHalf;

    ctx.fillStyle = "rgba(255,255,255,0.03)";
    ctx.fillRect(x, y, w, h);

    if (waveform && waveform.duration > 0) {
      const dur = waveform.duration;

      // Active loop highlight
      if (state.loopActive && state.loopEnd > state.loopStart) {
        const lx1 = playheadX + (state.loopStart - state.position) * pxPerSec;
        const lx2 = playheadX + (state.loopEnd - state.position) * pxPerSec;
        const clampedX1 = Math.max(x, lx1);
        const clampedX2 = Math.min(x + w, lx2);
        if (clampedX2 > clampedX1) {
          ctx.fillStyle = "rgba(44, 229, 155, 0.16)";
          ctx.fillRect(clampedX1, y, clampedX2 - clampedX1, h);
        }
      }

      // Beatgrid ticks
      const beatDur = 60 / Math.max(40, state.baseBpm);
      const offset = state.beatOffset;
      const firstBeatIdx = Math.floor((startSec - offset) / beatDur);
      const lastBeatIdx = Math.ceil((endSec - offset) / beatDur);
      for (let b = firstBeatIdx; b <= lastBeatIdx; b++) {
        const beatTime = offset + b * beatDur;
        if (beatTime < 0 || beatTime > dur) continue;
        const bx = playheadX + (beatTime - state.position) * pxPerSec;
        const isDownbeat = ((b % 4) + 4) % 4 === 0;
        ctx.strokeStyle = isDownbeat ? "rgba(255,255,255,0.20)" : "rgba(255,255,255,0.07)";
        ctx.lineWidth = isDownbeat ? 1.4 : 1;
        ctx.beginPath();
        ctx.moveTo(bx, y);
        ctx.lineTo(bx, y + h);
        ctx.stroke();
      }

      // RGB Waveform bars
      const stepPx = 3;
      const maxBarHalfH = h * 0.44;
      for (let px = 0; px < w; px += stepPx) {
        const t = state.position + (px - playheadX) / pxPerSec;
        if (t < 0 || t >= dur) {
          continue;
        }
        const bucketFloat = (t / dur) * waveform.bucketCount;
        const bucketIdx = Math.min(waveform.bucketCount - 1, Math.max(0, Math.floor(bucketFloat)));
        const peak = waveform.peaks[bucketIdx] ?? 0;
        const barH = Math.max(2, peak * maxBarHalfH);

        const low = waveform.low[bucketIdx] ?? 0;
        const mid = waveform.mid[bucketIdx] ?? 0;
        const high = waveform.high[bucketIdx] ?? 0;
        ctx.fillStyle = rgbColorForBucket(low, mid, high, accentRgb);
        ctx.fillRect(px, midY - barH, 2, barH * 2);
      }

      // Main CDJ Cue Marker (Orange "C")
      const mainCueX = playheadX + (state.mainCueTime - state.position) * pxPerSec;
      if (mainCueX >= -12 && mainCueX <= w + 12) {
        ctx.strokeStyle = "#ff8c00";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(mainCueX, y);
        ctx.lineTo(mainCueX, y + h);
        ctx.stroke();

        ctx.fillStyle = "#ff8c00";
        ctx.fillRect(mainCueX - 13, y + h - 14, 13, 12);
        ctx.fillStyle = "#080b12";
        ctx.font = "800 9px ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("C", mainCueX - 6.5, y + h - 7.5);
      }

      // Hot cue markers
      for (const cue of state.cues) {
        if (!cue) continue;
        const cx = playheadX + (cue.time - state.position) * pxPerSec;
        if (cx < -10 || cx > w + 10) continue;
        ctx.strokeStyle = cue.color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cx, y);
        ctx.lineTo(cx, y + h);
        ctx.stroke();

        ctx.fillStyle = cue.color;
        ctx.fillRect(cx, y + 2, 13, 12);
        ctx.fillStyle = "#080b12";
        ctx.font = "700 9px ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(cue.index + 1), cx + 6.5, y + 8.5);
      }

      // Slip mode dashed ghost playhead
      if (state.slipActive && Math.abs(state.slipPosition - state.position) > 0.05) {
        const slipX = playheadX + (state.slipPosition - state.position) * pxPerSec;
        if (slipX >= 0 && slipX <= w) {
          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = "rgba(255, 184, 0, 0.9)";
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(slipX, y);
          ctx.lineTo(slipX, y + h);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    ctx.fillStyle = "rgba(255,255,255,0.08)";
    ctx.fillRect(x, midY, w, 1);

    ctx.fillStyle = accentHex;
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(`DECK ${state.id}`, 8, y + 5);
  }

  private getBeatPhase(state: DeckState): number {
    const beatDur = 60 / Math.max(40, state.baseBpm);
    const raw = (state.position - state.beatOffset) / beatDur;
    return ((raw % 1) + 1) % 1;
  }

  private resolveDeckAndTime(
    clientX: number,
    clientY: number,
  ): { deckId: DeckId; time: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    const relY = clientY - rect.top;
    const deckId: DeckId = relY < (rect.height + 18) * 0.5 ? "A" : "B";
    const state = this.latestStates[deckId];
    if (!state) return null;
    const pxPerSec = this.width / this.windowSeconds;
    const dx = clientX - rect.left - this.width * 0.5;
    const time = Math.max(0, Math.min(state.duration, state.position + dx / pxPerSec));
    return { deckId, time };
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(320, Math.floor(rect.width || 900));
    this.height = Math.max(120, Math.floor(rect.height || 148));
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private bindPointer(): void {
    this.canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const hit = this.resolveDeckAndTime(e.clientX, e.clientY);
      if (hit) {
        this.onSetMainCue(hit.deckId, hit.time);
      }
    });

    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button === 2) return;
      if (e.shiftKey) {
        e.preventDefault();
        const hit = this.resolveDeckAndTime(e.clientX, e.clientY);
        if (hit) {
          this.onSetMainCue(hit.deckId, hit.time);
        }
        return;
      }

      const rect = this.canvas.getBoundingClientRect();
      const relY = e.clientY - rect.top;
      const deckId: DeckId = relY < (rect.height + 18) * 0.5 ? "A" : "B";
      const state = this.latestStates[deckId];
      if (!state) return;

      this.dragDeck = deckId;
      this.dragStartX = e.clientX;
      this.dragStartPos = state.position;
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener("pointermove", (e) => {
      if (!this.dragDeck) return;
      const dx = e.clientX - this.dragStartX;
      const pxPerSec = this.width / this.windowSeconds;
      const nextPos = this.dragStartPos - dx / pxPerSec;
      this.onSeek(this.dragDeck, nextPos);
    });

    const release = (e: PointerEvent): void => {
      if (!this.dragDeck) return;
      this.dragDeck = null;
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    };

    this.canvas.addEventListener("pointerup", release);
    this.canvas.addEventListener("pointercancel", release);
  }
}

/**
 * Full-track overview RGB waveform scrub bar with Main Cue, Hot Cues, loops, and Slip ghost.
 */
export class OverviewWaveformCanvas {
  public readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly accentRgb: readonly [number, number, number];
  private readonly onSeek: (seconds: number) => void;
  private readonly onSetMainCue: (seconds: number) => void;

  private width = 360;
  private height = 42;
  private waveform: WaveformData | null = null;
  private duration = 0;
  private dragging = false;

  constructor(
    accentRgb: readonly [number, number, number],
    onSeek: (seconds: number) => void,
    onSetMainCue: (seconds: number) => void,
  ) {
    this.accentRgb = accentRgb;
    this.onSeek = onSeek;
    this.onSetMainCue = onSetMainCue;

    this.canvas = document.createElement("canvas");
    this.canvas.className = "overview-waveform-canvas";
    this.canvas.title = "Click/drag to seek · Right-click or Shift+Click to set Main Cue";

    const context = this.canvas.getContext("2d");
    if (!context) {
      throw new Error("2D canvas context unavailable for OverviewWaveformCanvas");
    }
    this.ctx = context;

    this.bindPointer();
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(this.canvas);
  }

  public setWaveform(waveform: WaveformData | null): void {
    this.waveform = waveform;
    this.duration = waveform?.duration ?? 0;
  }

  public render(state: DeckState): void {
    const w = this.width;
    const h = this.height;
    if (w <= 0 || h <= 0) {
      return;
    }

    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = "#080b12";
    ctx.fillRect(0, 0, w, h);

    const waveform = this.waveform;
    const dur = state.duration;
    this.duration = dur;

    if (!waveform || dur <= 0) {
      return;
    }

    const playRatio = Math.min(1, Math.max(0, state.position / dur));
    const playX = playRatio * w;

    // Active loop region
    if (state.loopActive && state.loopEnd > state.loopStart) {
      const lx1 = (state.loopStart / dur) * w;
      const lx2 = (state.loopEnd / dur) * w;
      ctx.fillStyle = "rgba(44, 229, 155, 0.22)";
      ctx.fillRect(lx1, 0, Math.max(2, lx2 - lx1), h);
    }

    // Bars
    const step = 2;
    for (let px = 0; px < w; px += step) {
      const bucketIdx = Math.min(
        waveform.bucketCount - 1,
        Math.floor((px / w) * waveform.bucketCount),
      );
      const peak = waveform.peaks[bucketIdx] ?? 0;
      const barH = Math.max(2, peak * (h - 8));
      const low = waveform.low[bucketIdx] ?? 0;
      const mid = waveform.mid[bucketIdx] ?? 0;
      const high = waveform.high[bucketIdx] ?? 0;

      ctx.globalAlpha = px <= playX ? 0.55 : 0.95;
      ctx.fillStyle = rgbColorForBucket(low, mid, high, this.accentRgb);
      ctx.fillRect(px, h - barH - 2, 1.5, barH);
    }
    ctx.globalAlpha = 1;

    // Main Cue marker
    const mainCueX = (state.mainCueTime / dur) * w;
    ctx.fillStyle = "#ff8c00";
    ctx.fillRect(mainCueX - 1, 0, 2.5, h);

    // Hot Cue markers
    for (const cue of state.cues) {
      if (!cue) continue;
      const cx = (cue.time / dur) * w;
      ctx.fillStyle = cue.color;
      ctx.fillRect(cx - 1, 0, 2, h);
    }

    // Slip ghost playhead
    if (state.slipActive && Math.abs(state.slipPosition - state.position) > 0.05) {
      const slipX = (state.slipPosition / dur) * w;
      ctx.fillStyle = "rgba(255, 184, 0, 0.85)";
      ctx.fillRect(slipX - 1, 0, 2, h);
    }

    // Playhead needle
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(playX - 1, 0, 2, h);
  }

  private timeFromPointer(clientX: number): number {
    if (this.duration <= 0) return 0;
    const rect = this.canvas.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    return ratio * this.duration;
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(160, Math.floor(rect.width || 360));
    this.height = Math.max(32, Math.floor(rect.height || 42));
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private bindPointer(): void {
    this.canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (this.duration > 0) {
        this.onSetMainCue(this.timeFromPointer(e.clientX));
      }
    });

    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button === 2) return;
      e.preventDefault();
      if (e.shiftKey) {
        this.onSetMainCue(this.timeFromPointer(e.clientX));
        return;
      }
      this.dragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      this.onSeek(this.timeFromPointer(e.clientX));
    });

    this.canvas.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      this.onSeek(this.timeFromPointer(e.clientX));
    });

    const end = (e: PointerEvent): void => {
      if (!this.dragging) return;
      this.dragging = false;
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    };

    this.canvas.addEventListener("pointerup", end);
    this.canvas.addEventListener("pointercancel", end);
  }
}
