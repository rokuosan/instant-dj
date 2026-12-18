/**
 * Dual-channel segmented LED VU meter with peak hold.
 */
export class VuMeterCanvas {
  public readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly segments = 16;

  private width = 26;
  private height = 118;
  private peakL = 0;
  private peakR = 0;

  constructor(height = 118) {
    this.height = height;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "vu-meter-canvas";
    this.canvas.style.height = `${height}px`;

    const context = this.canvas.getContext("2d");
    if (!context) {
      throw new Error("2D canvas context unavailable for VuMeterCanvas");
    }
    this.ctx = context;
    this.resize();
  }

  public render(levelL: number, levelR: number): void {
    this.peakL = levelL >= this.peakL ? levelL : Math.max(0, this.peakL - 0.012);
    this.peakR = levelR >= this.peakR ? levelR : Math.max(0, this.peakR - 0.012);

    const w = this.width;
    const h = this.height;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    const colW = Math.floor((w - 4) / 2);
    const gap = 2;
    const segH = (h - (this.segments - 1) * gap) / this.segments;

    this.drawChannel(ctx, 1, colW, segH, gap, levelL, this.peakL);
    this.drawChannel(ctx, colW + 3, colW, segH, gap, levelR, this.peakR);
  }

  private drawChannel(
    ctx: CanvasRenderingContext2D,
    x: number,
    colW: number,
    segH: number,
    gap: number,
    level: number,
    peak: number,
  ): void {
    const activeSegs = Math.round(level * this.segments);
    const peakSeg = Math.min(this.segments - 1, Math.floor(peak * this.segments));

    for (let i = 0; i < this.segments; i++) {
      const y = this.height - (i + 1) * segH - i * gap;
      const isLit = i < activeSegs || (peak > 0.04 && i === peakSeg);

      let color = "rgba(255,255,255,0.06)";
      if (isLit) {
        if (i >= 13) {
          color = "#ff3b5c";
        } else if (i >= 10) {
          color = "#ffb800";
        } else {
          color = "#2ce59b";
        }
      }

      ctx.fillStyle = color;
      ctx.fillRect(x, y, colW, Math.max(2, segH));
    }
  }

  private resize(): void {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
}

/**
 * Compact header Master frequency spectrum bar visualizer.
 */
export class SpectrumCanvas {
  public readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly width = 180;
  private readonly height = 28;

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "spectrum-canvas";
    const context = this.canvas.getContext("2d");
    if (!context) {
      throw new Error("2D canvas context unavailable for SpectrumCanvas");
    }
    this.ctx = context;

    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  public render(bins: Uint8Array<ArrayBuffer>): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    const barCount = Math.min(32, bins.length);
    const gap = 2;
    const barW = (this.width - (barCount - 1) * gap) / barCount;

    for (let i = 0; i < barCount; i++) {
      const mag = (bins[i] ?? 0) / 255;
      const barH = Math.max(2, mag * (this.height - 2));
      const x = i * (barW + gap);
      const y = this.height - barH;

      const ratio = i / Math.max(1, barCount - 1);
      ctx.fillStyle = ratio < 0.35 ? "#00e5ff" : ratio < 0.7 ? "#9d7bff" : "#ff2e88";
      ctx.fillRect(x, y, barW, barH);
    }
  }
}
