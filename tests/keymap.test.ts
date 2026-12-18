import { describe, expect, test } from "vitest";
import { BOUND_KEY_CODES, KEY_BINDINGS } from "../src/keyboard/keymap.ts";

describe("Keyboard binding map integrity", () => {
  test("every binding uses a unique physical event.code with zero collisions", () => {
    const codes = KEY_BINDINGS.map((b) => b.code);
    expect(BOUND_KEY_CODES.size).toBe(codes.length);
  });

  test("covers Deck A, Deck B, and Mixer/Transition controls", () => {
    const groups = new Set(KEY_BINDINGS.map((b) => b.group));
    expect(groups.has("deckA")).toBe(true);
    expect(groups.has("deckB")).toBe(true);
    expect(groups.has("mixer")).toBe(true);
    expect(BOUND_KEY_CODES.has("KeyQ")).toBe(true);
    expect(BOUND_KEY_CODES.has("KeyP")).toBe(true);
    expect(BOUND_KEY_CODES.has("Space")).toBe(true);
  });
});
