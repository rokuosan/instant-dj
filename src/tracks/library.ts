import type { CuePoint, LoadedTrack, TrackMarkerPatch } from "../types/dj.ts";
import {
  extractFileExtension,
  extractTrackTitle,
  formatFileSize,
  isSupportedAudioFile,
  loadAudioFile,
} from "./file-loader.ts";
import { isQuotaExceededError, type PersistedTrackRecord, type TrackStorage } from "./storage.ts";

export type LocalTrackStatus = "ready" | "decoding" | "error";

export interface BuiltInLibraryEntry {
  readonly kind: "builtin";
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly bpm: number;
  readonly duration: number;
  readonly camelot: string;
  readonly track: LoadedTrack;
}

export interface LocalLibraryEntry {
  readonly kind: "local";
  readonly id: string;
  readonly file: File;
  readonly title: string;
  readonly subtitle: string;
  readonly format: string;
  readonly sizeBytes: number;
  readonly saved: boolean;
  readonly bpm: number | null;
  readonly duration: number | null;
  readonly beatOffset: number;
  readonly mainCueTime: number;
  readonly cues: readonly (CuePoint | null)[];
  readonly camelot: string;
  readonly decoded: LoadedTrack | null;
  readonly status: LocalTrackStatus;
  readonly errorMessage: string | null;
}

export type LibraryEntry = BuiltInLibraryEntry | LocalLibraryEntry;

export interface PersistBatchResult {
  readonly savedCount: number;
  readonly quotaExceeded: boolean;
  readonly failedCount: number;
}

export interface LibraryStorageStats {
  readonly localCount: number;
  readonly savedCount: number;
  readonly savedBytes: number;
  readonly persistentAvailable: boolean;
}

const MAX_CACHED_LOCAL_BUFFERS = 6;

function fileFingerprint(file: Pick<File, "name" | "size" | "lastModified">): string {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

/**
 * DJ track crate managing built-in tracks and PC-selected local audio files,
 * optionally persisted in browser-local IndexedDB storage.
 */
export class TrackLibrary {
  private readonly storage: TrackStorage | null;
  private entries: LibraryEntry[] = [];
  private readonly localFingerprints = new Map<string, string>(); // fingerprint -> entry id
  private readonly decodeOrder: string[] = []; // LRU tracking for cached local AudioBuffers
  private readonly listeners = new Set<() => void>();
  private nextLocalSeq = 1;

  constructor(storage: TrackStorage | null = null) {
    this.storage = storage;
  }

  public registerBuiltIn(track: LoadedTrack): LibraryEntry {
    const existing = this.entries.find((e) => e.id === track.metadata.id);
    if (existing) {
      return existing;
    }

    const entry: BuiltInLibraryEntry = {
      kind: "builtin",
      id: track.metadata.id,
      title: track.metadata.title,
      subtitle: track.metadata.subtitle,
      bpm: track.metadata.bpm,
      duration: track.metadata.duration,
      camelot: track.metadata.camelot,
      track,
    };

    // Keep built-in tracks grouped ahead of restored local entries
    let insertIdx = 0;
    while (insertIdx < this.entries.length && this.entries[insertIdx]?.kind === "builtin") {
      insertIdx++;
    }
    this.entries.splice(insertIdx, 0, entry);
    this.notify();
    return entry;
  }

  public async hydrateFromStorage(): Promise<number> {
    if (!this.storage) {
      return 0;
    }

    try {
      const records = await this.storage.list();
      let restoredCount = 0;

      for (const rec of records) {
        if (
          this.localFingerprints.has(rec.fingerprint) ||
          this.entries.some((e) => e.id === rec.id)
        ) {
          continue;
        }

        const file = new File([rec.blob], rec.name, {
          type: rec.type,
          lastModified: rec.lastModified,
        });
        const entry: LocalLibraryEntry = {
          kind: "local",
          id: rec.id,
          file,
          title: rec.title,
          subtitle: `${rec.format} · ${formatFileSize(rec.size)}`,
          format: rec.format,
          sizeBytes: rec.size,
          saved: true,
          bpm: rec.bpm,
          duration: rec.duration,
          beatOffset: rec.beatOffset,
          mainCueTime: rec.mainCueTime,
          cues: rec.cues.map((c) => (c ? { ...c } : null)),
          camelot: "—",
          decoded: null,
          status: "ready",
          errorMessage: null,
        };

        this.entries.push(entry);
        this.localFingerprints.set(rec.fingerprint, rec.id);
        restoredCount++;
      }

      if (restoredCount > 0) {
        this.notify();
      }
      return restoredCount;
    } catch {
      return 0;
    }
  }

  public addLocalFiles(files: Iterable<File>): {
    added: LibraryEntry[];
    entries: LibraryEntry[];
    skippedCount: number;
    persistPromise: Promise<PersistBatchResult>;
  } {
    const added: LocalLibraryEntry[] = [];
    const matched: LibraryEntry[] = [];
    let skippedCount = 0;
    const baseTime = Date.now();

    for (const file of files) {
      if (!isSupportedAudioFile(file)) {
        skippedCount++;
        continue;
      }

      const fp = fileFingerprint(file);
      const existingId = this.localFingerprints.get(fp);
      if (existingId) {
        const existing = this.entries.find((e) => e.id === existingId);
        if (existing) {
          matched.push(existing);
        }
        continue;
      }

      const id = `local-${baseTime}-${this.nextLocalSeq++}-${file.size}-${file.lastModified}`;
      const ext = extractFileExtension(file.name);
      const format = ext ? ext.toUpperCase() : "AUDIO";
      const entry: LocalLibraryEntry = {
        kind: "local",
        id,
        file,
        title: extractTrackTitle(file.name),
        subtitle: `${format} · ${formatFileSize(file.size)}`,
        format,
        sizeBytes: file.size,
        saved: false,
        bpm: null,
        duration: null,
        beatOffset: 0,
        mainCueTime: 0,
        cues: [null, null, null, null],
        camelot: "—",
        decoded: null,
        status: "ready",
        errorMessage: null,
      };

      this.entries.push(entry);
      this.localFingerprints.set(fp, id);
      added.push(entry);
      matched.push(entry);
    }

    if (added.length > 0) {
      this.notify();
    }

    const persistPromise = this.persistEntries(added, baseTime);
    return { added, entries: matched, skippedCount, persistPromise };
  }

  public updateTrackMarkers(id: string, patch: TrackMarkerPatch): void {
    const idx = this.entries.findIndex((e) => e.id === id);
    const entry = idx >= 0 ? this.entries[idx] : undefined;
    if (!entry) {
      return;
    }

    if (entry.kind === "builtin") {
      const updatedTrack: LoadedTrack = {
        ...entry.track,
        metadata: {
          ...entry.track.metadata,
          bpm: patch.bpm ?? entry.track.metadata.bpm,
          beatOffset: patch.beatOffset ?? entry.track.metadata.beatOffset,
        },
        mainCueTime: patch.mainCueTime ?? entry.track.mainCueTime ?? 0,
        defaultCues: patch.cues
          ? patch.cues.map((c) => (c ? { ...c } : null))
          : entry.track.defaultCues,
      };
      this.entries[idx] = {
        ...entry,
        bpm: updatedTrack.metadata.bpm,
        track: updatedTrack,
      };
      this.notify();
      return;
    }

    const nextCues = patch.cues ? patch.cues.map((c) => (c ? { ...c } : null)) : entry.cues;
    const nextBpm = patch.bpm ?? entry.bpm;
    const nextDuration = patch.duration ?? entry.duration;
    const nextBeatOffset = patch.beatOffset ?? entry.beatOffset;
    const nextMainCue = patch.mainCueTime ?? entry.mainCueTime;

    const updatedDecoded: LoadedTrack | null = entry.decoded
      ? {
          ...entry.decoded,
          metadata: {
            ...entry.decoded.metadata,
            bpm: nextBpm ?? entry.decoded.metadata.bpm,
            duration: nextDuration ?? entry.decoded.metadata.duration,
            beatOffset: nextBeatOffset,
          },
          mainCueTime: nextMainCue,
          defaultCues: nextCues,
        }
      : null;

    this.entries[idx] = {
      ...entry,
      bpm: nextBpm,
      duration: nextDuration,
      beatOffset: nextBeatOffset,
      mainCueTime: nextMainCue,
      cues: nextCues,
      decoded: updatedDecoded,
    };
    this.notify();

    if (this.storage) {
      void this.storage
        .updateMetadata(id, {
          bpm: patch.bpm,
          duration: patch.duration,
          beatOffset: patch.beatOffset,
          mainCueTime: patch.mainCueTime,
          cues: patch.cues,
        })
        .catch(() => undefined);
    }
  }

  public removeLocalEntry(id: string): boolean {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) {
      return false;
    }
    const target = this.entries[idx];
    if (!target || target.kind !== "local") {
      return false;
    }

    this.entries.splice(idx, 1);
    this.localFingerprints.delete(fileFingerprint(target.file));
    this.removeFromDecodeOrder(id);
    this.notify();

    if (this.storage) {
      void this.storage.delete(id).catch(() => undefined);
    }
    return true;
  }

  public async clearLocalEntries(): Promise<number> {
    const removedIds = this.entries.filter((e) => e.kind === "local").map((e) => e.id);
    if (removedIds.length === 0) {
      return 0;
    }

    this.entries = this.entries.filter((e) => e.kind === "builtin");
    this.localFingerprints.clear();
    this.decodeOrder.length = 0;
    this.notify();

    if (this.storage) {
      await this.storage.clear().catch(() => undefined);
    }
    return removedIds.length;
  }

  public getStorageStats(): LibraryStorageStats {
    let localCount = 0;
    let savedCount = 0;
    let savedBytes = 0;
    for (const entry of this.entries) {
      if (entry.kind === "local") {
        localCount++;
        if (entry.saved) {
          savedCount++;
          savedBytes += entry.sizeBytes;
        }
      }
    }
    return {
      localCount,
      savedCount,
      savedBytes,
      persistentAvailable: this.storage !== null,
    };
  }

  public getEntries(query?: string): readonly LibraryEntry[] {
    const trimmed = query?.trim().toLowerCase() ?? "";
    if (!trimmed) {
      return this.entries;
    }
    return this.entries.filter(
      (entry) =>
        entry.title.toLowerCase().includes(trimmed) ||
        entry.subtitle.toLowerCase().includes(trimmed),
    );
  }

  public getById(id: string): LibraryEntry | undefined {
    return this.entries.find((e) => e.id === id);
  }

  public async resolveTrack(
    id: string,
    audioContext: AudioContext,
    protectedIds: ReadonlySet<string> = new Set(),
  ): Promise<LoadedTrack> {
    const idx = this.entries.findIndex((e) => e.id === id);
    const entry = idx >= 0 ? this.entries[idx] : undefined;
    if (!entry) {
      throw new Error("Track not found in library");
    }

    if (entry.kind === "builtin") {
      return entry.track;
    }

    if (entry.decoded) {
      this.touchDecodeOrder(id);
      return entry.decoded;
    }

    this.replaceLocalEntry(id, (cur) => ({
      ...cur,
      status: "decoding",
      errorMessage: null,
    }));

    try {
      const loaded = await loadAudioFile(entry.file, audioContext, entry.id, {
        bpm: entry.bpm ?? undefined,
        beatOffset: entry.beatOffset,
        mainCueTime: entry.mainCueTime,
        cues: entry.cues,
      });
      this.replaceLocalEntry(id, (cur) => ({
        ...cur,
        bpm: loaded.metadata.bpm,
        duration: loaded.metadata.duration,
        beatOffset: loaded.metadata.beatOffset,
        mainCueTime: loaded.mainCueTime ?? 0,
        cues: loaded.defaultCues.map((c) => (c ? { ...c } : null)),
        decoded: loaded,
        status: "ready",
        errorMessage: null,
      }));
      this.touchDecodeOrder(id);
      this.evictOldBuffers(protectedIds);

      if (this.storage) {
        void this.storage
          .updateMetadata(id, {
            bpm: loaded.metadata.bpm,
            duration: loaded.metadata.duration,
            beatOffset: loaded.metadata.beatOffset,
            mainCueTime: loaded.mainCueTime ?? 0,
            cues: loaded.defaultCues,
          })
          .catch(() => undefined);
      }
      return loaded;
    } catch (error) {
      const message =
        error instanceof Error && error.message ? error.message : "デコードに失敗しました";
      this.replaceLocalEntry(id, (cur) => ({
        ...cur,
        status: "error",
        errorMessage: message,
      }));
      throw error;
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async persistEntries(
    added: readonly LocalLibraryEntry[],
    baseTime: number,
  ): Promise<PersistBatchResult> {
    if (!this.storage || added.length === 0) {
      return { savedCount: 0, quotaExceeded: false, failedCount: 0 };
    }

    let savedCount = 0;
    let quotaExceeded = false;
    let failedCount = 0;

    for (let i = 0; i < added.length; i++) {
      const entry = added[i];
      if (!entry) continue;

      const record: PersistedTrackRecord = {
        id: entry.id,
        fingerprint: fileFingerprint(entry.file),
        name: entry.file.name,
        type: entry.file.type,
        size: entry.file.size,
        lastModified: entry.file.lastModified,
        title: entry.title,
        format: entry.format,
        bpm: entry.bpm,
        duration: entry.duration,
        beatOffset: entry.beatOffset,
        mainCueTime: entry.mainCueTime,
        cues: entry.cues.map((c) => (c ? { ...c } : null)),
        savedAt: baseTime + i,
        blob: entry.file,
      };

      try {
        await this.storage.put(record);
        if (this.entries.some((e) => e.id === entry.id)) {
          this.replaceLocalEntry(entry.id, (cur) => ({ ...cur, saved: true }));
          savedCount++;
        }
      } catch (error) {
        if (isQuotaExceededError(error)) {
          quotaExceeded = true;
        } else {
          failedCount++;
        }
      }
    }

    return { savedCount, quotaExceeded, failedCount };
  }

  private replaceLocalEntry(
    id: string,
    updater: (entry: LocalLibraryEntry) => LocalLibraryEntry,
  ): void {
    const idx = this.entries.findIndex((e) => e.id === id);
    const current = idx >= 0 ? this.entries[idx] : undefined;
    if (!current || current.kind !== "local") {
      return;
    }
    this.entries[idx] = updater(current);
    this.notify();
  }

  private touchDecodeOrder(id: string): void {
    this.removeFromDecodeOrder(id);
    this.decodeOrder.push(id);
  }

  private removeFromDecodeOrder(id: string): void {
    const idx = this.decodeOrder.indexOf(id);
    if (idx >= 0) {
      this.decodeOrder.splice(idx, 1);
    }
  }

  private evictOldBuffers(protectedIds: ReadonlySet<string>): void {
    while (this.decodeOrder.length > MAX_CACHED_LOCAL_BUFFERS) {
      const victimIdx = this.decodeOrder.findIndex((id) => !protectedIds.has(id));
      if (victimIdx < 0) {
        break;
      }
      const victimId = this.decodeOrder[victimIdx];
      if (!victimId) {
        break;
      }
      this.decodeOrder.splice(victimIdx, 1);
      const entryIdx = this.entries.findIndex((e) => e.id === victimId);
      const entry = entryIdx >= 0 ? this.entries[entryIdx] : undefined;
      if (entry && entry.kind === "local" && entry.decoded) {
        this.entries[entryIdx] = { ...entry, decoded: null };
      }
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
