import { describe, expect, test } from "vitest";
import {
  extractFileExtension,
  extractTrackTitle,
  formatFileSize,
  isSupportedAudioFile,
} from "../src/tracks/file-loader.ts";
import { TrackLibrary } from "../src/tracks/library.ts";
import type { LoadedTrack } from "../src/types/dj.ts";

function makeFakeBuiltIn(id: string, title: string, bpm: number): LoadedTrack {
  return {
    metadata: {
      id,
      title,
      subtitle: "Built-in Test Track",
      bpm,
      musicalKey: "A min",
      camelot: "8A",
      duration: 60,
      beatOffset: 0,
    },
    buffer: {} as AudioBuffer,
    waveform: {
      peaks: new Float32Array(8),
      low: new Float32Array(8),
      mid: new Float32Array(8),
      high: new Float32Array(8),
      bucketCount: 8,
      duration: 60,
    },
    defaultCues: [],
  };
}

function makeFakeFile(name: string, size: number, type = "", lastModified = 1000): File {
  const bytes = new Uint8Array(Math.min(size, 16));
  const file = new File([bytes], name, { type, lastModified });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

describe("Local audio file helpers", () => {
  test("extractFileExtension extracts lowercase extension safely", () => {
    expect(extractFileExtension("Midnight.Drive.MP3")).toBe("mp3");
    expect(extractFileExtension("track.flac")).toBe("flac");
    expect(extractFileExtension("noext")).toBe("");
    expect(extractFileExtension(".hidden")).toBe("");
    expect(extractFileExtension("trailing.")).toBe("");
  });

  test("isSupportedAudioFile accepts audio MIME types and common extensions", () => {
    expect(isSupportedAudioFile({ name: "song.mp3", type: "" })).toBe(true);
    expect(isSupportedAudioFile({ name: "mix.WAV", type: "" })).toBe(true);
    expect(isSupportedAudioFile({ name: "track.m4a", type: "" })).toBe(true);
    expect(isSupportedAudioFile({ name: "unknown.bin", type: "audio/mpeg" })).toBe(true);
    expect(isSupportedAudioFile({ name: "notes.txt", type: "text/plain" })).toBe(false);
    expect(isSupportedAudioFile({ name: "cover.png", type: "image/png" })).toBe(false);
    expect(isSupportedAudioFile({ name: "meta.json", type: "application/json" })).toBe(false);
  });

  test("extractTrackTitle preserves Japanese and mixed-case titles while stripping final extension", () => {
    expect(extractTrackTitle("夜に駆ける (Club Edit).mp3")).toBe("夜に駆ける (Club Edit)");
    expect(extractTrackTitle("My.Track.v2.wav")).toBe("My.Track.v2");
    expect(extractTrackTitle("NoExtension")).toBe("NoExtension");
    expect(extractTrackTitle(".mp3")).toBe(".mp3");
  });

  test("formatFileSize formats KB and MB cleanly", () => {
    expect(formatFileSize(500)).toBe("1 KB");
    expect(formatFileSize(512 * 1024)).toBe("512 KB");
    expect(formatFileSize(4.5 * 1024 * 1024)).toBe("4.5 MB");
  });
});

describe("TrackLibrary crate store", () => {
  test("registers built-in tracks idempotently and protects them from removal", () => {
    const library = new TrackLibrary();
    const builtIn = makeFakeBuiltIn("neon-horizon", "NEON HORIZON", 124);

    library.registerBuiltIn(builtIn);
    library.registerBuiltIn(builtIn);
    expect(library.getEntries().length).toBe(1);

    expect(library.removeLocalEntry("neon-horizon")).toBe(false);
    expect(library.getEntries().length).toBe(1);
  });

  test("adds local audio files, skips unsupported files, deduplicates, and filters by search query", () => {
    const library = new TrackLibrary();
    library.registerBuiltIn(makeFakeBuiltIn("neon-horizon", "NEON HORIZON", 124));

    const song1 = makeFakeFile("東京ナイト.mp3", 3_200_000, "audio/mpeg", 10);
    const song1Dup = makeFakeFile("東京ナイト.mp3", 3_200_000, "audio/mpeg", 10);
    const song2 = makeFakeFile("Sunset Groove.wav", 8_400_000, "", 20);
    const ignored = makeFakeFile("readme.txt", 1200, "text/plain", 30);

    const firstResult = library.addLocalFiles([song1, song1Dup, song2, ignored]);
    expect(firstResult.added.length).toBe(2);
    expect(firstResult.entries.length).toBe(3); // includes matched duplicate reference
    expect(firstResult.skippedCount).toBe(1);
    expect(library.getEntries().length).toBe(3);

    expect(library.getEntries("東京").map((e) => e.title)).toEqual(["東京ナイト"]);
    expect(library.getEntries("sunset").map((e) => e.title)).toEqual(["Sunset Groove"]);
    expect(library.getEntries("wav").map((e) => e.title)).toEqual(["Sunset Groove"]);

    const addedLocalId = firstResult.added[0]?.id;
    expect(addedLocalId).toBeDefined();
    if (addedLocalId) {
      expect(library.removeLocalEntry(addedLocalId)).toBe(true);
      expect(library.getEntries().length).toBe(2);
    }
  });
});
