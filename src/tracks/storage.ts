import type { CuePoint, TrackMarkerPatch } from "../types/dj.ts";

export interface PersistedTrackRecord {
  readonly id: string;
  readonly fingerprint: string;
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly lastModified: number;
  readonly title: string;
  readonly format: string;
  readonly bpm: number | null;
  readonly duration: number | null;
  readonly beatOffset: number;
  readonly mainCueTime: number;
  readonly cues: readonly (CuePoint | null)[];
  readonly savedAt: number;
  readonly blob: Blob;
}

export interface TrackStorage {
  list(): Promise<readonly PersistedTrackRecord[]>;
  put(record: PersistedTrackRecord): Promise<void>;
  updateMetadata(id: string, patch: TrackMarkerPatch): Promise<void>;
  delete(id: string): Promise<void>;
  clear(): Promise<void>;
}

const DB_NAME = "instant-dj-db";
const DB_VERSION = 1;
const STORE_NAME = "tracks";

function parseCueSlot(raw: unknown, expectedIndex: 0 | 1 | 2 | 3): CuePoint | null {
  if (raw === null || raw === undefined || typeof raw !== "object") {
    return null;
  }
  const c = raw as Record<string, unknown>;
  if (
    typeof c.time !== "number" ||
    !Number.isFinite(c.time) ||
    c.time < 0 ||
    typeof c.label !== "string" ||
    typeof c.color !== "string"
  ) {
    return null;
  }
  return {
    index: expectedIndex,
    time: c.time,
    label: c.label,
    color: c.color,
  };
}

function parseCueSlots(raw: unknown): readonly (CuePoint | null)[] {
  if (!Array.isArray(raw)) {
    return [null, null, null, null];
  }
  return [
    parseCueSlot(raw[0], 0),
    parseCueSlot(raw[1], 1),
    parseCueSlot(raw[2], 2),
    parseCueSlot(raw[3], 3),
  ];
}

/**
 * Validate an unknown value read from IndexedDB into a `PersistedTrackRecord`.
 */
export function parsePersistedTrackRecord(raw: unknown): PersistedTrackRecord | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }

  const r = raw as Record<string, unknown>;
  if (
    typeof r.id !== "string" ||
    r.id.length === 0 ||
    typeof r.fingerprint !== "string" ||
    typeof r.name !== "string" ||
    typeof r.type !== "string" ||
    typeof r.size !== "number" ||
    !Number.isFinite(r.size) ||
    r.size < 0 ||
    typeof r.lastModified !== "number" ||
    !Number.isFinite(r.lastModified) ||
    typeof r.title !== "string" ||
    typeof r.format !== "string" ||
    typeof r.savedAt !== "number" ||
    !Number.isFinite(r.savedAt) ||
    !(r.blob instanceof Blob)
  ) {
    return null;
  }

  const bpm =
    r.bpm === null || (typeof r.bpm === "number" && Number.isFinite(r.bpm)) ? r.bpm : null;
  const duration =
    r.duration === null || (typeof r.duration === "number" && Number.isFinite(r.duration))
      ? r.duration
      : null;
  const beatOffset =
    typeof r.beatOffset === "number" && Number.isFinite(r.beatOffset) ? r.beatOffset : 0;
  const mainCueTime =
    typeof r.mainCueTime === "number" && Number.isFinite(r.mainCueTime) && r.mainCueTime >= 0
      ? r.mainCueTime
      : 0;
  const cues = parseCueSlots(r.cues);

  return {
    id: r.id,
    fingerprint: r.fingerprint,
    name: r.name,
    type: r.type,
    size: r.size,
    lastModified: r.lastModified,
    title: r.title,
    format: r.format,
    bpm,
    duration,
    beatOffset,
    mainCueTime,
    cues,
    savedAt: r.savedAt,
    blob: r.blob,
  };
}

/**
 * Return `true` when an error represents a browser storage quota failure.
 */
export function isQuotaExceededError(error: unknown): boolean {
  if (error instanceof DOMException) {
    return error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED";
  }
  if (typeof error === "object" && error !== null && "name" in error) {
    const name = (error as { name?: unknown }).name;
    return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED";
  }
  return false;
}

/**
 * Browser-local IndexedDB persistence for user-imported audio files and DJ marker metadata.
 */
export class IndexedDbTrackStorage implements TrackStorage {
  private dbPromise: Promise<IDBDatabase> | null = null;

  public async list(): Promise<readonly PersistedTrackRecord[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rawItems: unknown = req.result;
        if (!Array.isArray(rawItems)) {
          resolve([]);
          return;
        }
        const records: PersistedTrackRecord[] = [];
        for (const item of rawItems) {
          const parsed = parsePersistedTrackRecord(item);
          if (parsed) {
            records.push(parsed);
          }
        }
        records.sort((a, b) => a.savedAt - b.savedAt);
        resolve(records);
      };
      req.onerror = () => reject(req.error ?? new Error("Failed to read saved tracks"));
    });
  }

  public async put(record: PersistedTrackRecord): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to save track"));
      tx.onabort = () => reject(tx.error ?? new Error("Track save aborted"));
    });
  }

  public async updateMetadata(id: string, patch: TrackMarkerPatch): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = parsePersistedTrackRecord(getReq.result);
        if (!existing) {
          return;
        }
        const updated: PersistedTrackRecord = {
          ...existing,
          bpm: patch.bpm !== undefined ? patch.bpm : existing.bpm,
          duration: patch.duration !== undefined ? patch.duration : existing.duration,
          beatOffset: patch.beatOffset !== undefined ? patch.beatOffset : existing.beatOffset,
          mainCueTime: patch.mainCueTime !== undefined ? patch.mainCueTime : existing.mainCueTime,
          cues:
            patch.cues !== undefined ? patch.cues.map((c) => (c ? { ...c } : null)) : existing.cues,
        };
        store.put(updated);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to update track metadata"));
      tx.onabort = () => reject(tx.error ?? new Error("Track metadata update aborted"));
    });
  }

  public async delete(id: string): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to delete track"));
      tx.onabort = () => reject(tx.error ?? new Error("Track delete aborted"));
    });
  }

  public async clear(): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to clear saved tracks"));
      tx.onabort = () => reject(tx.error ?? new Error("Track clear aborted"));
    });
  }

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }

    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error("Failed to open IndexedDB"));
      };
    });

    return this.dbPromise;
  }
}

/**
 * Create the default browser IndexedDB storage when available, otherwise `null`.
 */
export function createDefaultTrackStorage(): TrackStorage | null {
  if (typeof indexedDB === "undefined") {
    return null;
  }
  return new IndexedDbTrackStorage();
}
