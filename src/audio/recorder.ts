function pickSupportedMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") {
    return undefined;
  }
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return undefined;
}

function formatFilenameTimestamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/**
 * Records the live master output stream via MediaRecorder and downloads the mix file on stop.
 */
export class MixRecorder {
  public readonly destination: MediaStreamAudioDestinationNode;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAtMs = 0;

  constructor(ctx: AudioContext) {
    this.destination = ctx.createMediaStreamDestination();
  }

  public isSupported(): boolean {
    return typeof MediaRecorder !== "undefined";
  }

  public isRecording(): boolean {
    return this.recorder !== null && this.recorder.state === "recording";
  }

  public getElapsedSeconds(): number {
    if (!this.isRecording()) {
      return 0;
    }
    return Math.max(0, (performance.now() - this.startedAtMs) / 1000);
  }

  public start(): boolean {
    if (!this.isSupported() || this.isRecording()) {
      return false;
    }

    const mimeType = pickSupportedMimeType();
    const options: MediaRecorderOptions | undefined = mimeType ? { mimeType } : undefined;
    const recorder = new MediaRecorder(this.destination.stream, options);
    this.chunks = [];

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        this.chunks.push(event.data);
      }
    };

    recorder.onstop = () => {
      const actualMime = recorder.mimeType || mimeType || "audio/webm";
      const ext = actualMime.includes("mp4") ? "m4a" : "webm";
      const blob = new Blob(this.chunks, { type: actualMime });
      this.chunks = [];
      this.recorder = null;

      if (blob.size === 0) {
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `instant-dj-mix-${formatFilenameTimestamp(new Date())}.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    };

    this.recorder = recorder;
    this.startedAtMs = performance.now();
    recorder.start(250);
    return true;
  }

  public stop(): boolean {
    if (!this.recorder || this.recorder.state === "inactive") {
      return false;
    }
    this.recorder.stop();
    return true;
  }

  public toggle(): boolean {
    if (this.isRecording()) {
      this.stop();
      return false;
    }
    return this.start();
  }
}
