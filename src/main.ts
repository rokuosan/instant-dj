import "./styles/console.css";
import { DJEngine } from "./audio/dj-engine.ts";
import { KeyboardController } from "./keyboard/controller.ts";
import { TrackLibrary } from "./tracks/library.ts";
import { createDefaultTrackStorage } from "./tracks/storage.ts";
import { synthesizeBuiltInTracks } from "./tracks/synthesizer.ts";
import { ConsoleView } from "./ui/console-view.ts";

async function bootstrap(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Root #app element not found");
  }

  const engine = new DJEngine();
  const library = new TrackLibrary(createDefaultTrackStorage());

  // Persist user-configured Main Cue, Hot Cues, BPM & Beatgrid changes automatically
  engine.setOnTrackMarkersChange((trackId, patch) => {
    library.updateTrackMarkers(trackId, patch);
  });

  let interacted = false;

  const markInteracted = (): void => {
    if (!interacted) {
      interacted = true;
    }
  };

  let keyboardController: KeyboardController | null = null;

  const view = new ConsoleView(root, engine, library, markInteracted, (toastText) => {
    keyboardController?.emitAction(toastText);
  });

  keyboardController = new KeyboardController(engine, {
    onToggleHelp: () => view.toggleHelp(),
    onCloseHelp: () => view.closeHelp(),
    isHelpOpen: () => view.isHelpOpen(),
    onHudUpdate: (hud) => view.updateHud(hud),
    onUserInteract: markInteracted,
  });

  let lastTimeMs = performance.now();
  const frame = (nowMs: number): void => {
    const dtSeconds = Math.min(0.1, Math.max(0, (nowMs - lastTimeMs) / 1000));
    lastTimeMs = nowMs;

    keyboardController?.tick(dtSeconds);
    engine.tick(nowMs, dtSeconds);
    view.render(engine.getSnapshot());

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  // Synthesize built-in tracks, initialize sampler FX, and restore saved tracks in parallel
  try {
    const [[trackA, trackB], restoredCount] = await Promise.all([
      synthesizeBuiltInTracks(),
      library.hydrateFromStorage(),
      engine.sampler.init(),
    ]);
    library.registerBuiltIn(trackA);
    library.registerBuiltIn(trackB);
    engine.loadTrack("A", trackA);
    engine.loadTrack("B", trackB);
    view.setTrackWaveform("A", trackA);
    view.setTrackWaveform("B", trackB);
    view.setTracksReady(true);
    keyboardController.emitAction(
      restoredCount > 0
        ? `TRACKS READY · 保存済み ${restoredCount}曲を復元しました`
        : "TRACKS READY · Q PLAY A · P PLAY B · SPACE AUTO MIX",
    );
  } catch (err) {
    console.error("Failed to initialize audio assets:", err);
    keyboardController.emitAction("TRACK SYNTHESIS ERROR — DROP LOCAL AUDIO FILES");
  }
}

void bootstrap();
