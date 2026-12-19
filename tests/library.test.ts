import { describe, expect, test } from "vitest";
import {
  extractFileExtension,
  extractTrackTitle,
  formatFileSize,
  isSupportedAudioFile,
} from "../src/tracks/file-loader.ts";
import { TrackLibrary } from "../src/tracks/library.ts";
import {
  parsePersistedTrackRecord,
  type PersistedTrackRecord,
  type TrackStorage,
} from "../src/tracks/storage.ts";
import type { LoadedTrack, TrackMarkerPatch } from "../src/types/dj.ts";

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

class MemoryTrackStorage implements TrackStorage {
  public readonly records = new Map<string, PersistedTrackRecord>();
  public deletedIds: string[] = [];
  public clearedCount = 0;
  public throwQuotaOnPut = false;

  public async list(): Promise<readonly PersistedTrackRecord[]> {
    return Array.from(this.records.values()).sort((a, b) => a.savedAt - b.savedAt);
  }

  public async put(record: PersistedTrackRecord): Promise<void> {
    if (this.throwQuotaOnPut) {
      const err = new Error("Storage quota exceeded");
      err.name = "QuotaExceededError";
      throw err;
    }
    this.records.set(record.id, record);
  }

  public async updateMetadata(id: string, patch: TrackMarkerPatch): Promise<void> {
    const existing = this.records.get(id);
    if (existing) {
      this.records.set(id, {
        ...existing,
        bpm: patch.bpm !== undefined ? patch.bpm : existing.bpm,
        duration: patch.duration !== undefined ? patch.duration : existing.duration,
        beatOffset: patch.beatOffset !== undefined ? patch.beatOffset : existing.beatOffset,
        mainCueTime: patch.mainCueTime !== undefined ? patch.mainCueTime : existing.mainCueTime,
        cues: patch.cues !== undefined ? patch.cues : existing.cues,
      });
    }
  }

  public async delete(id: string): Promise<void> {
    this.deletedIds.push(id);
    this.records.delete(id);
  }

  public async clear(): Promise<void> {
    this.clearedCount++;
    this.records.clear();
  }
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

describe("Track persistence boundary validation", () => {
  test("parsePersistedTrackRecord validates legitimate records and rejects invalid shapes", () => {
    const valid = {
      id: "local-1",
      fingerprint: "a.mp3::100::1",
      name: "a.mp3",
      type: "audio/mpeg",
      size: 100,
      lastModified: 1,
      title: "a",
      format: "MP3",
      bpm: 124.5,
      duration: 180,
      savedAt: 999,
      blob: new Blob(["abc"], { type: "audio/mpeg" }),
    };

    expect(parsePersistedTrackRecord(valid)).not.toBeNull();
    expect(parsePersistedTrackRecord(null)).toBeNull();
    expect(parsePersistedTrackRecord({ ...valid, id: "" })).toBeNull();
    expect(parsePersistedTrackRecord({ ...valid, blob: "not-a-blob" })).toBeNull();
    expect(parsePersistedTrackRecord({ ...valid, size: -1 })).toBeNull();
  });
});

describe("TrackLibrary crate store & persistence", () => {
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
    expect(firstResult.entries.length).toBe(3);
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

  test("persists added files, hydrates them into a fresh library keeping built-ins first, and supports remove/clear", async () => {
    const storage = new MemoryTrackStorage();
    const lib1 = new TrackLibrary(storage);
    const file = makeFakeFile("Night Drive.mp3", 2_500_000, "audio/mpeg", 42);

    const addRes = lib1.addLocalFiles([file]);
    const persistRes = await addRes.persistPromise;
    expect(persistRes.savedCount).toBe(1);
    expect(persistRes.quotaExceeded).toBe(false);
    expect(lib1.getStorageStats().savedCount).toBe(1);

    const id = addRes.added[0]!.id;
    lib1.updateTrackMarkers(id, {
      bpm: 126.5,
      duration: 215,
      beatOffset: 0.12,
      mainCueTime: 16.4,
      cues: [{ index: 0, time: 32.8, label: "CUE 1", color: "#00e5ff" }, null, null, null],
    });
    await new Promise((r) => setTimeout(r, 0));

    // Hydrate into a fresh TrackLibrary before built-ins are registered
    const lib2 = new TrackLibrary(storage);
    const restored = await lib2.hydrateFromStorage();
    expect(restored).toBe(1);

    lib2.registerBuiltIn(makeFakeBuiltIn("neon-horizon", "NEON HORIZON", 124));
    const entries = lib2.getEntries();
    expect(entries.length).toBe(2);
    expect(entries[0]?.kind).toBe("builtin");
    expect(entries[1]?.kind).toBe("local");
    if (entries[1]?.kind === "local") {
      expect(entries[1].saved).toBe(true);
      expect(entries[1].bpm).toBe(126.5);
      expect(entries[1].duration).toBe(215);
      expect(entries[1].beatOffset).toBe(0.12);
      expect(entries[1].mainCueTime).toBe(16.4);
      expect(entries[1].cues[0]?.time).toBe(32.8);
      expect(entries[1].cues[1]).toBeNull();
      expect(entries[1].file).toBeInstanceOf(File);
    }

    // Clear removes only local entries and calls storage.clear()
    const cleared = await lib2.clearLocalEntries();
    expect(cleared).toBe(1);
    expect(storage.clearedCount).toBe(1);
    expect(lib2.getEntries().map((e) => e.id)).toEqual(["neon-horizon"]);
  });

  test("delete removes entry from storage and QuotaExceededError keeps track playable in memory", async () => {
    const storage = new MemoryTrackStorage();
    const lib = new TrackLibrary(storage);

    const okFile = makeFakeFile("ok.mp3", 1000, "audio/mpeg", 1);
    const res1 = lib.addLocalFiles([okFile]);
    await res1.persistPromise;
    const okId = res1.added[0]!.id;

    expect(lib.removeLocalEntry(okId)).toBe(true);
    expect(storage.deletedIds).toEqual([okId]);

    storage.throwQuotaOnPut = true;
    const bigFile = makeFakeFile("huge.flac", 90_000_000, "audio/flac", 2);
    const res2 = lib.addLocalFiles([bigFile]);
    const persistRes = await res2.persistPromise;
    expect(persistRes.quotaExceeded).toBe(true);
    expect(persistRes.savedCount).toBe(0);

    const storedEntry = lib.getById(res2.added[0]!.id);
    expect(storedEntry?.kind).toBe("local");
    if (storedEntry?.kind === "local") {
      expect(storedEntry.saved).toBe(false);
    }
  });
});
