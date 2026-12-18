import { clamp } from "../audio/math.ts";

export interface KnobOptions {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly defaultValue: number;
  readonly bipolar?: boolean;
  readonly accentColor: string;
  readonly size?: number;
  readonly keyBadges?: readonly { code: string; label: string }[];
  readonly formatValue?: (v: number) => string;
  readonly onChange: (value: number) => void;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const START_ANGLE = -135;
const END_ANGLE = 135;

function polarToCartesian(
  cx: number,
  cy: number,
  r: number,
  angleDeg: number,
): { x: number; y: number } {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number,
): string {
  const clampedStart = Math.min(startAngle, endAngle);
  const clampedEnd = Math.max(startAngle, endAngle);
  if (Math.abs(clampedEnd - clampedStart) < 0.5) {
    return "";
  }
  const start = polarToCartesian(cx, cy, r, clampedEnd);
  const end = polarToCartesian(cx, cy, r, clampedStart);
  const largeArc = clampedEnd - clampedStart <= 180 ? "0" : "1";
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/**
 * Hardware-style SVG rotary knob with pointer drag, Shift fine-tune, wheel, and double-click reset.
 */
export class RotaryKnob {
  public readonly element: HTMLElement;

  private readonly options: KnobOptions;
  private readonly valueArc: SVGPathElement;
  private readonly pointerLine: SVGLineElement;
  private readonly valueEl: HTMLElement;
  private readonly dialEl: HTMLElement;
  private value: number;
  private dragging = false;
  private dragStartY = 0;
  private dragStartVal = 0;

  constructor(options: KnobOptions) {
    this.options = options;
    this.value = options.defaultValue;
    const size = options.size ?? 54;
    const cx = 32;
    const cy = 32;
    const trackRadius = 24;

    this.element = document.createElement("div");
    this.element.className = "dj-knob";

    const header = document.createElement("div");
    header.className = "dj-knob-header";
    const labelEl = document.createElement("span");
    labelEl.className = "dj-knob-label";
    labelEl.textContent = options.label;
    header.appendChild(labelEl);

    if (options.keyBadges && options.keyBadges.length > 0) {
      const badgeWrap = document.createElement("span");
      badgeWrap.className = "dj-knob-keys";
      for (const kb of options.keyBadges) {
        const kbd = document.createElement("kbd");
        kbd.className = "keycap keycap-xs";
        kbd.dataset.keyCode = kb.code;
        kbd.textContent = kb.label;
        badgeWrap.appendChild(kbd);
      }
      header.appendChild(badgeWrap);
    }

    this.dialEl = document.createElement("div");
    this.dialEl.className = "dj-knob-dial";
    this.dialEl.style.width = `${size}px`;
    this.dialEl.style.height = `${size}px`;
    this.dialEl.title = `${options.label} (Drag / Scroll / Double-click to reset)`;

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 64 64");
    svg.setAttribute("class", "dj-knob-svg");

    const bgArc = document.createElementNS(SVG_NS, "path");
    bgArc.setAttribute("d", describeArc(cx, cy, trackRadius, START_ANGLE, END_ANGLE));
    bgArc.setAttribute("class", "dj-knob-track");
    svg.appendChild(bgArc);

    this.valueArc = document.createElementNS(SVG_NS, "path");
    this.valueArc.setAttribute("class", "dj-knob-arc");
    this.valueArc.setAttribute("stroke", options.accentColor);
    svg.appendChild(this.valueArc);

    const cap = document.createElementNS(SVG_NS, "circle");
    cap.setAttribute("cx", String(cx));
    cap.setAttribute("cy", String(cy));
    cap.setAttribute("r", "17");
    cap.setAttribute("class", "dj-knob-cap");
    svg.appendChild(cap);

    const innerRing = document.createElementNS(SVG_NS, "circle");
    innerRing.setAttribute("cx", String(cx));
    innerRing.setAttribute("cy", String(cy));
    innerRing.setAttribute("r", "14");
    innerRing.setAttribute("class", "dj-knob-cap-inner");
    svg.appendChild(innerRing);

    this.pointerLine = document.createElementNS(SVG_NS, "line");
    this.pointerLine.setAttribute("stroke", options.accentColor);
    this.pointerLine.setAttribute("class", "dj-knob-pointer");
    svg.appendChild(this.pointerLine);

    this.dialEl.appendChild(svg);

    this.valueEl = document.createElement("div");
    this.valueEl.className = "dj-knob-value";

    this.element.appendChild(header);
    this.element.appendChild(this.dialEl);
    this.element.appendChild(this.valueEl);

    this.bindEvents();
    this.render();
  }

  public setValue(v: number): void {
    const next = clamp(v, this.options.min, this.options.max);
    if (Math.abs(next - this.value) < 0.0005) {
      return;
    }
    this.value = next;
    this.render();
  }

  public setDimmed(dimmed: boolean): void {
    this.element.classList.toggle("is-dimmed", dimmed);
  }

  private updateFromUser(next: number): void {
    const clamped = clamp(next, this.options.min, this.options.max);
    // Gentle center snap for bipolar controls
    const snapped = this.options.bipolar && Math.abs(clamped) < 0.03 ? 0 : clamped;
    this.value = snapped;
    this.render();
    this.options.onChange(snapped);
  }

  private bindEvents(): void {
    this.dialEl.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.dragging = true;
      this.dragStartY = e.clientY;
      this.dragStartVal = this.value;
      this.dialEl.setPointerCapture(e.pointerId);
      this.dialEl.classList.add("is-dragging");
    });

    this.dialEl.addEventListener("pointermove", (e) => {
      if (!this.dragging) {
        return;
      }
      const dy = this.dragStartY - e.clientY;
      const sensitivity = e.shiftKey ? 360 : 140;
      const span = this.options.max - this.options.min;
      const next = this.dragStartVal + (dy / sensitivity) * span;
      this.updateFromUser(next);
    });

    const endDrag = (e: PointerEvent): void => {
      if (!this.dragging) {
        return;
      }
      this.dragging = false;
      this.dialEl.classList.remove("is-dragging");
      if (this.dialEl.hasPointerCapture(e.pointerId)) {
        this.dialEl.releasePointerCapture(e.pointerId);
      }
    };

    this.dialEl.addEventListener("pointerup", endDrag);
    this.dialEl.addEventListener("pointercancel", endDrag);

    this.dialEl.addEventListener("dblclick", () => {
      this.updateFromUser(this.options.defaultValue);
    });

    this.dialEl.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const span = this.options.max - this.options.min;
        const step = (e.shiftKey ? 0.015 : 0.05) * span;
        const dir = e.deltaY < 0 ? 1 : -1;
        this.updateFromUser(this.value + dir * step);
      },
      { passive: false },
    );
  }

  private render(): void {
    const span = this.options.max - this.options.min;
    const norm = span > 0 ? (this.value - this.options.min) / span : 0.5;
    const angle = START_ANGLE + norm * (END_ANGLE - START_ANGLE);

    const cx = 32;
    const cy = 32;
    const pInner = polarToCartesian(cx, cy, 5, angle);
    const pOuter = polarToCartesian(cx, cy, 15, angle);

    this.pointerLine.setAttribute("x1", pInner.x.toFixed(2));
    this.pointerLine.setAttribute("y1", pInner.y.toFixed(2));
    this.pointerLine.setAttribute("x2", pOuter.x.toFixed(2));
    this.pointerLine.setAttribute("y2", pOuter.y.toFixed(2));

    if (this.options.bipolar) {
      const midAngle = 0;
      this.valueArc.setAttribute("d", describeArc(cx, cy, 24, midAngle, angle));
    } else {
      this.valueArc.setAttribute("d", describeArc(cx, cy, 24, START_ANGLE, angle));
    }

    if (this.options.formatValue) {
      this.valueEl.textContent = this.options.formatValue(this.value);
    } else {
      this.valueEl.textContent = `${Math.round(norm * 100)}%`;
    }
  }
}
