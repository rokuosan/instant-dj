import "./styles/console.css";
import { DJEngine } from "./audio/dj-engine.ts";
import { KeyboardController } from "./keyboard/controller.ts";
import { TrackLibrary } from "./tracks/library.ts";
import { synthesizeBuiltInTracks } from "./tracks/synthesizer.ts";
import { ConsoleView } from "./ui/console-view.ts";

async function bootstrap(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Root #app element not found");
  }

  const engine = new DJEngine();
  const library = new TrackLibrary();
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

  // Start 60fps UI & DSP animation loop immediately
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

  // Synthesize the two built-in harmonically compatible tracks offline
  try {
    const [trackA, trackB] = await synthesizeBuiltInTracks();
    library.registerBuiltIn(trackA);
    library.registerBuiltIn(trackB);
    engine.loadTrack("A", trackA);
    engine.loadTrack("B", trackB);
    view.setTrackWaveform("A", trackA);
    view.setTrackWaveform("B", trackB);
    view.setTracksReady(true);
    keyboardController.emitAction("TRACKS READY · Q PLAY A · P PLAY B · SPACE AUTO MIX");
  } catch (err) {
    console.error("Failed to synthesize built-in tracks:", err);
    keyboardController.emitAction("TRACK SYNTHESIS ERROR — DROP LOCAL AUDIO FILES");
  }
}

void bootstrap();
