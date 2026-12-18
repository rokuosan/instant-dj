import type { DeckState } from "../types/dj.ts";

export interface PlatterCallbacks {
  readonly onScrubSeconds: (deltaSeconds: number) => void;
  readonly onNudgeDelta: (rateDelta: number) => void;
  readonly onInteract: () => void;
}

/**
 * High-DPI Canvas motorized vinyl platter with groove sheen, strobe rim, and scratch/bend drag.
 */
export class PlatterCanvas {
  public readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly accent: string;
  private readonly callbacks: PlatterCallbacks;

  private cssSize = 180;
  private dragging = false;
  private lastX = 0;
  private visualScratchOffset = 0;

  constructor(accent: string, callbacks: PlatterCallbacks) {
    this.accent = accent;
    this.callbacks = callbacks;

    this.canvas = document.createElement("canvas");
    this.canvas.className = "platter-canvas";
    this.canvas.title = "Drag vinyl to scratch / nudge";

    const context = this.canvas.getContext("2d");
    if (!context) {
      throw new Error("2D canvas context unavailable for PlatterCanvas");
    }
    this.ctx = context;

    this.bindPointer();
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(this.canvas);
  }

  public render(state: DeckState): void {
    const size = this.cssSize;
    if (size <= 0) {
      return;
    }

    const ctx = this.ctx;
    const cx = size * 0.5;
    const cy = size * 0.5;
    const outerR = size * 0.46;

    ctx.clearRect(0, 0, size, size);

    // Outer ambient level glow
    const rms = Math.max(state.levelL, state.levelR);
    const glowAlpha = state.playing ? 0.16 + rms * 0.32 : 0.08;
    const halo = ctx.createRadialGradient(cx, cy, outerR * 0.72, cx, cy, outerR * 1.08);
    halo.addColorStop(0, "transparent");
    halo.addColorStop(0.82, this.withAlpha(this.accent, glowAlpha));
    halo.addColorStop(1, "transparent");
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR * 1.08, 0, Math.PI * 2);
    ctx.fill();

    // Metallic platter rim & strobe dots
    ctx.fillStyle = "#161b26";
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = state.playing ? this.withAlpha(this.accent, 0.72) : "rgba(255,255,255,0.14)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR - 1, 0, Math.PI * 2);
    ctx.stroke();

    const angle = state.platterAngle + this.visualScratchOffset;
    const dotCount = 36;
    for (let i = 0; i < dotCount; i++) {
      const a = angle * 0.6 + (i / dotCount) * Math.PI * 2;
      const dx = cx + Math.cos(a) * (outerR - 5.5);
      const dy = cy + Math.sin(a) * (outerR - 5.5);
      ctx.fillStyle = i % 3 === 0 ? this.withAlpha(this.accent, 0.85) : "rgba(255,255,255,0.28)";
      ctx.beginPath();
      ctx.arc(dx, dy, i % 3 === 0 ? 1.6 : 1.1, 0, Math.PI * 2);
      ctx.fill();
    }

    // Vinyl disc body
    const vinylR = outerR - 10;
    ctx.fillStyle = "#0b0d13";
    ctx.beginPath();
    ctx.arc(cx, cy, vinylR, 0, Math.PI * 2);
    ctx.fill();

    // Concentric vinyl micro-grooves
    for (let r = vinylR * 0.44; r < vinylR - 2; r += 4.5) {
      ctx.strokeStyle = r % 9 < 4.5 ? "rgba(255,255,255,0.035)" : "rgba(255,255,255,0.015)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Rotating vinyl specular sheen
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);

    const sheen = ctx.createConicGradient(0, 0, 0);
    sheen.addColorStop(0, "rgba(255,255,255,0.08)");
    sheen.addColorStop(0.15, "rgba(255,255,255,0.0)");
    sheen.addColorStop(0.5, "rgba(255,255,255,0.07)");
    sheen.addColorStop(0.65, "rgba(255,255,255,0.0)");
    sheen.addColorStop(1, "rgba(255,255,255,0.08)");
    ctx.fillStyle = sheen;
    ctx.beginPath();
    ctx.arc(0, 0, vinylR, 0, Math.PI * 2);
    ctx.fill();

    // Crisp rotating position marker line on vinyl
    ctx.strokeStyle = this.accent;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(vinylR * 0.4, 0);
    ctx.lineTo(vinylR - 4, 0);
    ctx.stroke();
    ctx.restore();

    // Center label
    const labelR = vinylR * 0.38;
    const labelGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, labelR);
    labelGrad.addColorStop(0, "#1c2334");
    labelGrad.addColorStop(1, "#0f1420");
    ctx.fillStyle = labelGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, labelR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = this.withAlpha(this.accent, 0.8);
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(cx, cy, labelR, 0, Math.PI * 2);
    ctx.stroke();

    // Rotating needle indicator on center label
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.fillStyle = this.accent;
    ctx.beginPath();
    ctx.arc(labelR - 5, 0, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Center BPM readout
    ctx.fillStyle = "#e8eef8";
    ctx.font = "700 12px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(state.effectiveBpm.toFixed(1), cx, cy - 5);

    ctx.fillStyle = state.playing ? this.accent : "#7e8aa3";
    ctx.font = "600 9px system-ui, sans-serif";
    ctx.fillText(state.playing ? "PLAY" : "CUE", cx, cy + 8);
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const side = Math.max(120, Math.min(rect.width || 180, rect.height || 180));
    this.cssSize = side;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(side * dpr);
    this.canvas.height = Math.round(side * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private bindPointer(): void {
    this.canvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.callbacks.onInteract();
      this.dragging = true;
      this.lastX = e.clientX;
      this.canvas.setPointerCapture(e.pointerId);
      this.canvas.classList.add("is-scratching");
    });

    this.canvas.addEventListener("pointermove", (e) => {
      if (!this.dragging) {
        return;
      }
      const dx = e.clientX - this.lastX;
      this.lastX = e.clientX;
      this.visualScratchOffset += dx * 0.03;
      this.callbacks.onScrubSeconds(dx * 0.012);
      this.callbacks.onNudgeDelta(dx * 0.015);
    });

    const release = (e: PointerEvent): void => {
      if (!this.dragging) {
        return;
      }
      this.dragging = false;
      this.callbacks.onNudgeDelta(0);
      this.canvas.classList.remove("is-scratching");
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    };

    this.canvas.addEventListener("pointerup", release);
    this.canvas.addEventListener("pointercancel", release);
  }

  private withAlpha(hex: string, alpha: number): string {
    const clean = hex.replace("#", "");
    const r = Number.parseInt(clean.slice(0, 2), 16) || 0;
    const g = Number.parseInt(clean.slice(2, 4), 16) || 229;
    const b = Number.parseInt(clean.slice(4, 6), 16) || 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  }
}
