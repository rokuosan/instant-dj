import type { CuePoint, LoadedTrack, TrackMarkerPatch, TrackMetadata } from "../types/dj.ts";
import { analyzeWaveform } from "./waveform.ts";

export const AUDIO_ACCEPT_ATTR = "audio/*,.mp3,.wav,.flac,.ogg,.m4a,.aac,.opus,.webm,.aiff,.aif";

export const SUPPORTED_AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([
  "mp3",
  "wav",
  "flac",
  "ogg",
  "m4a",
  "aac",
  "opus",
  "webm",
  "aiff",
  "aif",
]);

/**
 * Extract the lowercase file extension without leading dot, or `""` if none exists.
 */
export function extractFileExtension(filename: string): string {
  const lastDot = filename.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === filename.length - 1) {
    return "";
  }
  return filename.slice(lastDot + 1).toLowerCase();
}

/**
 * Return `true` when the file looks like a playable audio file by MIME type or extension.
 */
export function isSupportedAudioFile(file: Pick<File, "name" | "type">): boolean {
  if (file.type.startsWith("audio/")) {
    return true;
  }
  const ext = extractFileExtension(file.name);
  return SUPPORTED_AUDIO_EXTENSIONS.has(ext);
}

/**
 * Strip only the final extension from a filename while preserving Unicode and casing.
 */
export function extractTrackTitle(filename: string): string {
  const trimmed = filename.trim();
  const lastDot = trimmed.lastIndexOf(".");
  const base = lastDot > 0 ? trimmed.slice(0, lastDot).trim() : trimmed;
  return base || "Local Track";
}

/**
 * Format a byte count as a compact human-readable KB or MB string.
 */
export function formatFileSize(bytes: number): string {
  const safeBytes = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  const mb = safeBytes / (1024 * 1024);
  if (mb >= 1) {
    return `${mb.toFixed(1)} MB`;
  }
  const kb = Math.max(1, Math.round(safeBytes / 1024));
  return `${kb} KB`;
}

/**
 * Estimate track BPM from onset energy autocorrelation across 90..160 BPM.
 */
function estimateBpm(buffer: AudioBuffer): number {
  const sampleRate = buffer.sampleRate;
  const left = buffer.getChannelData(0);
  const windowSamples = Math.max(1, Math.floor(sampleRate * 0.01)); // 10ms energy frames
  const maxFrames = Math.min(4000, Math.floor(left.length / windowSamples));
  if (maxFrames < 200) {
    return 124;
  }

  const energies = new Float32Array(maxFrames);
  for (let f = 0; f < maxFrames; f++) {
    let sum = 0;
    const start = f * windowSamples;
    for (let i = 0; i < windowSamples; i++) {
      const s = left[start + i] ?? 0;
      sum += s * s;
    }
    energies[f] = Math.sqrt(sum / windowSamples);
  }

  // Positive onset derivative
  const onsets = new Float32Array(maxFrames);
  for (let f = 1; f < maxFrames; f++) {
    onsets[f] = Math.max(0, (energies[f] ?? 0) - (energies[f - 1] ?? 0));
  }

  const framesPerSec = sampleRate / windowSamples;
  let bestBpm = 124;
  let bestScore = -1;

  for (let bpm = 90; bpm <= 160; bpm += 0.5) {
    const lag = Math.round((60 / bpm) * framesPerSec);
    if (lag <= 0 || lag >= maxFrames) {
      continue;
    }
    let score = 0;
    for (let f = 0; f < maxFrames - lag; f++) {
      score += (onsets[f] ?? 0) * (onsets[f + lag] ?? 0);
    }
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }

  return Math.round(bestBpm * 10) / 10;
}

/**
 * Decode a user-supplied local audio file (MP3, WAV, FLAC, OGG, M4A, etc.) into a playable `LoadedTrack`.
 * Local tracks start with empty Hot Cue slots (`[null, null, null, null]`) unless restored from storage.
 */
export async function loadAudioFile(
  file: File,
  audioContext: AudioContext,
  overrideId?: string,
  savedMarkers?: TrackMarkerPatch,
): Promise<LoadedTrack> {
  const arrayBuffer = await file.arrayBuffer();
  const buffer = await audioContext.decodeAudioData(arrayBuffer);
  const waveform = analyzeWaveform(buffer);
  const detectedBpm = estimateBpm(buffer);
  const bpm =
    savedMarkers?.bpm !== undefined && savedMarkers.bpm > 0 ? savedMarkers.bpm : detectedBpm;

  const title = extractTrackTitle(file.name);
  const ext = extractFileExtension(file.name);
  const formatLabel = ext ? ext.toUpperCase() : "AUDIO";
  const duration = buffer.duration;
  const beatOffset = savedMarkers?.beatOffset ?? 0;
  const mainCueTime = savedMarkers?.mainCueTime ?? 0;

  const metadata: TrackMetadata = {
    id: overrideId ?? `local-${Date.now()}-${title}`,
    title,
    subtitle: `${formatLabel} · ${formatFileSize(file.size)}`,
    bpm,
    musicalKey: "—",
    camelot: "—",
    duration,
    beatOffset,
  };

  const defaultCues: readonly (CuePoint | null)[] = savedMarkers?.cues
    ? [
        savedMarkers.cues[0] ?? null,
        savedMarkers.cues[1] ?? null,
        savedMarkers.cues[2] ?? null,
        savedMarkers.cues[3] ?? null,
      ]
    : [null, null, null, null];

  return { metadata, buffer, waveform, defaultCues, mainCueTime };
}
