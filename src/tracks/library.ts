import type { LoadedTrack } from "../types/dj.ts";
import {
  extractFileExtension,
  extractTrackTitle,
  formatFileSize,
  isSupportedAudioFile,
  loadAudioFile,
} from "./file-loader.ts";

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
  readonly bpm: number | null;
  readonly duration: number | null;
  readonly camelot: string;
  readonly decoded: LoadedTrack | null;
  readonly status: LocalTrackStatus;
  readonly errorMessage: string | null;
}

export type LibraryEntry = BuiltInLibraryEntry | LocalLibraryEntry;

const MAX_CACHED_LOCAL_BUFFERS = 6;

function fileFingerprint(file: Pick<File, "name" | "size" | "lastModified">): string {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

/**
 * In-memory DJ track crate managing built-in tracks and PC-selected local audio files.
 */
export class TrackLibrary {
  private entries: LibraryEntry[] = [];
  private readonly localFingerprints = new Map<string, string>(); // fingerprint -> entry id
  private readonly decodeOrder: string[] = []; // LRU tracking for cached local AudioBuffers
  private readonly listeners = new Set<() => void>();
  private nextLocalSeq = 1;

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
    this.entries.push(entry);
    this.notify();
    return entry;
  }

  public addLocalFiles(files: Iterable<File>): {
    added: LibraryEntry[];
    entries: LibraryEntry[];
    skippedCount: number;
  } {
    const added: LibraryEntry[] = [];
    const matched: LibraryEntry[] = [];
    let skippedCount = 0;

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

      const id = `local-${this.nextLocalSeq++}-${file.size}-${file.lastModified}`;
      const ext = extractFileExtension(file.name);
      const format = ext ? ext.toUpperCase() : "AUDIO";
      const entry: LocalLibraryEntry = {
        kind: "local",
        id,
        file,
        title: extractTrackTitle(file.name),
        subtitle: `${format} · ${formatFileSize(file.size)}`,
        format,
        bpm: null,
        duration: null,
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

    return { added, entries: matched, skippedCount };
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
    return true;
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
      const loaded = await loadAudioFile(entry.file, audioContext, entry.id);
      this.replaceLocalEntry(id, (cur) => ({
        ...cur,
        bpm: loaded.metadata.bpm,
        duration: loaded.metadata.duration,
        decoded: loaded,
        status: "ready",
        errorMessage: null,
      }));
      this.touchDecodeOrder(id);
      this.evictOldBuffers(protectedIds);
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
