import type { CuePoint, LoadedTrack, TrackMetadata } from "../types/dj.ts";
import { analyzeWaveform } from "./waveform.ts";

const SAMPLE_RATE = 44100;

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function createStereoReverbIR(
  ctx: BaseAudioContext,
  durationSeconds: number,
  decay: number,
): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSeconds));
  const ir = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    let seed = ch === 0 ? 1337 : 7331;
    for (let i = 0; i < length; i++) {
      // Deterministic PRNG for clean repeatable stereo reverb tail
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      const env = Math.pow(1 - i / length, decay);
      data[i] = white * env;
    }
  }
  return ir;
}

function createKickBuffer(
  ctx: BaseAudioContext,
  punchHz: number,
  bodyHz: number,
  drive: number,
): AudioBuffer {
  const dur = 0.42;
  const len = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const t = i / ctx.sampleRate;
    const freq = bodyHz + (punchHz - bodyHz) * Math.exp(-t / 0.024);
    phase += (2 * Math.PI * freq) / ctx.sampleRate;
    const body = Math.sin(phase) * Math.exp(-t / 0.13);
    const click = Math.sin(2 * Math.PI * 1900 * t) * Math.exp(-t / 0.004) * 0.35;
    const raw = (body + click) * drive;
    data[i] = Math.tanh(raw) * Math.min(1, t / 0.0015);
  }
  return buf;
}

function createClapBuffer(ctx: BaseAudioContext): AudioBuffer {
  const dur = 0.24;
  const len = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let seed = ch === 0 ? 4242 : 9191;
    let lp = 0;
    let hp = 0;
    let prev = 0;
    for (let i = 0; i < len; i++) {
      const t = i / ctx.sampleRate;
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = (seed / 0xffffffff) * 2 - 1;
      // Bandpass approx for snappy stereo clap
      lp = lp + 0.32 * (noise - lp);
      hp = 0.85 * (hp + lp - prev);
      prev = lp;
      const bursts =
        Math.exp(-Math.abs(t - 0.0) / 0.007) * 0.7 +
        Math.exp(-Math.abs(t - 0.011) / 0.007) * 0.7 +
        Math.exp(-Math.abs(t - 0.022) / 0.008) * 0.8 +
        Math.exp(-t / 0.065) * 0.75;
      data[i] = Math.tanh(hp * bursts * 1.4);
    }
  }
  return buf;
}

function createHatBuffer(ctx: BaseAudioContext, open: boolean): AudioBuffer {
  const dur = open ? 0.28 : 0.065;
  const len = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let seed = open ? 5555 : 2222;
  let hp1 = 0;
  let hp2 = 0;
  let prev1 = 0;
  let prev2 = 0;
  const decay = open ? 0.085 : 0.017;
  for (let i = 0; i < len; i++) {
    const t = i / ctx.sampleRate;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = (seed / 0xffffffff) * 2 - 1;
    // Metallic square partials + highpass noise
    const metal =
      Math.sign(Math.sin(2 * Math.PI * 3180 * t)) +
      Math.sign(Math.sin(2 * Math.PI * 4820 * t)) +
      Math.sign(Math.sin(2 * Math.PI * 6940 * t));
    const mix = noise * 0.65 + metal * 0.12;
    hp1 = 0.88 * (hp1 + mix - prev1);
    prev1 = mix;
    hp2 = 0.88 * (hp2 + hp1 - prev2);
    prev2 = hp1;
    data[i] = hp2 * Math.exp(-t / decay) * Math.min(1, t / 0.001);
  }
  return buf;
}

function createSnareBuffer(ctx: BaseAudioContext): AudioBuffer {
  const dur = 0.19;
  const len = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let seed = 8080;
  let hp = 0;
  let prev = 0;
  for (let i = 0; i < len; i++) {
    const t = i / ctx.sampleRate;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = (seed / 0xffffffff) * 2 - 1;
    hp = 0.82 * (hp + noise - prev);
    prev = noise;
    const tone =
      Math.sin(2 * Math.PI * (195 - 50 * (1 - Math.exp(-t / 0.02))) * t) * Math.exp(-t / 0.045);
    const snap = hp * Math.exp(-t / 0.065);
    data[i] = Math.tanh((tone * 0.7 + snap * 0.85) * 1.2);
  }
  return buf;
}

function createNoiseBuffer(ctx: BaseAudioContext, durationSeconds: number): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * durationSeconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let seed = ch === 0 ? 12345 : 67890;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
  }
  return buf;
}

function triggerSample(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  dest: AudioNode,
  time: number,
  gainVal: number,
  rate = 1,
): void {
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = rate;
  const g = ctx.createGain();
  g.gain.value = gainVal;
  src.connect(g);
  g.connect(dest);
  src.start(time);
}

function scheduleSynthNote(
  ctx: BaseAudioContext,
  dest: AudioNode,
  freq: number,
  startTime: number,
  duration: number,
  type: OscillatorType,
  peakGain: number,
  filterStartHz: number,
  filterEndHz: number,
  filterQ = 2.0,
  detuneCents = 0,
): void {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, startTime);
  if (detuneCents !== 0) {
    osc.detune.setValueAtTime(detuneCents, startTime);
  }

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.Q.value = filterQ;
  filter.frequency.setValueAtTime(filterStartHz, startTime);
  filter.frequency.exponentialRampToValueAtTime(
    Math.max(40, filterEndHz),
    startTime + duration * 0.9,
  );

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, startTime);
  env.gain.linearRampToValueAtTime(peakGain, startTime + 0.006);
  env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  osc.connect(filter);
  filter.connect(env);
  env.connect(dest);

  osc.start(startTime);
  osc.stop(startTime + duration + 0.015);
}

function createMasterBus(ctx: OfflineAudioContext): {
  musicBus: GainNode;
  sidechainBus: GainNode;
  reverbSend: GainNode;
} {
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -4;
  limiter.knee.value = 6;
  limiter.ratio.value = 8;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.14;

  const masterGain = ctx.createGain();
  masterGain.gain.value = 0.9;
  masterGain.connect(limiter);
  limiter.connect(ctx.destination);

  const musicBus = ctx.createGain();
  musicBus.gain.value = 1;
  musicBus.connect(masterGain);

  const sidechainBus = ctx.createGain();
  sidechainBus.gain.value = 1;
  sidechainBus.connect(masterGain);

  const convolver = ctx.createConvolver();
  convolver.buffer = createStereoReverbIR(ctx, 2.2, 2.6);
  const reverbReturn = ctx.createGain();
  reverbReturn.gain.value = 0.34;
  const reverbHpf = ctx.createBiquadFilter();
  reverbHpf.type = "highpass";
  reverbHpf.frequency.value = 220;

  const reverbSend = ctx.createGain();
  reverbSend.gain.value = 1;
  reverbSend.connect(convolver);
  convolver.connect(reverbHpf);
  reverbHpf.connect(reverbReturn);
  reverbReturn.connect(sidechainBus);

  return { musicBus, sidechainBus, reverbSend };
}

/**
 * Track 1: "NEON HORIZON" — 124 BPM Deep Melodic House in A minor (Camelot 8A)
 */
async function renderNeonHorizon(): Promise<LoadedTrack> {
  const bpm = 124;
  const beatDur = 60 / bpm;
  const totalBars = 32;
  const totalBeats = totalBars * 4;
  const duration = totalBeats * beatDur;

  const ctx = new OfflineAudioContext(2, Math.round(SAMPLE_RATE * duration), SAMPLE_RATE);
  const { musicBus, sidechainBus, reverbSend } = createMasterBus(ctx);

  const kickBuf = createKickBuffer(ctx, 152, 46, 1.35);
  const clapBuf = createClapBuffer(ctx);
  const closedHatBuf = createHatBuffer(ctx, false);
  const openHatBuf = createHatBuffer(ctx, true);

  // Progression: Am -> F -> Dm -> Em (2 bars each = 8-bar cycle)
  const bassRoots = [45, 45, 41, 41, 38, 38, 40, 40]; // A2, F2, D2, E2
  const chordVoicings = [
    [57, 60, 64, 67, 71], // Am9
    [53, 57, 60, 64, 69], // Fmaj9
    [50, 53, 57, 60, 64], // Dm9
    [52, 55, 59, 62, 67], // Em7
  ];
  const arpPatterns = [
    [69, 72, 76, 79, 76, 72, 81, 76],
    [65, 69, 72, 76, 72, 69, 77, 72],
    [62, 65, 69, 72, 69, 65, 74, 69],
    [64, 67, 71, 74, 71, 67, 76, 71],
  ];
  const leadPhrase: Array<[number, number, number]> = [
    [0, 81, 1.5],
    [1.5, 79, 1.0],
    [2.5, 76, 1.5],
    [4, 72, 1.0],
    [5, 74, 1.0],
    [6, 76, 2.0],
    [8, 84, 1.5],
    [9.5, 81, 1.0],
    [10.5, 79, 1.5],
    [12, 76, 1.5],
    [13.5, 74, 1.0],
    [14.5, 72, 1.5],
  ];

  // Schedule sidechain ducking on sidechainBus for every kick beat
  for (let beat = 0; beat < totalBeats; beat++) {
    const t = beat * beatDur;
    const bar = Math.floor(beat / 4);
    // Drop bar 16's last 2 beats for classic build tension
    const skipKick = bar === 15 && beat % 4 >= 2;
    if (!skipKick) {
      triggerSample(ctx, kickBuf, musicBus, t, 0.92);
      sidechainBus.gain.setValueAtTime(0.32, t);
      sidechainBus.gain.exponentialRampToValueAtTime(1.0, t + beatDur * 0.72);
    }

    // Offbeat open hat (every bar except outro last 2 bars)
    if (bar < 30 && !skipKick) {
      triggerSample(
        ctx,
        openHatBuf,
        musicBus,
        t + beatDur * 0.5,
        bar >= 16 && bar < 24 ? 0.24 : 0.16,
      );
    }

    // 16th closed hats
    for (let step = 0; step < 4; step++) {
      if (step === 2) continue;
      const hatGain = step === 0 ? 0.05 : 0.11;
      triggerSample(ctx, closedHatBuf, musicBus, t + step * (beatDur * 0.25), hatGain);
    }

    // Clap on beats 2 and 4 starting bar 8
    if (bar >= 8 && bar < 28 && beat % 2 === 1) {
      triggerSample(ctx, clapBuf, musicBus, t, 0.42);
      triggerSample(ctx, clapBuf, reverbSend, t, 0.18);
    }

    // Extra clap build on bar 15
    if (bar === 15) {
      const subSteps = beat % 4 >= 2 ? 4 : 2;
      for (let s = 0; s < subSteps; s++) {
        triggerSample(
          ctx,
          clapBuf,
          musicBus,
          t + (s * beatDur) / subSteps,
          0.25 + (beat % 4) * 0.06,
        );
      }
    }
  }

  // Rolling bassline (bars 0..31)
  for (let bar = 0; bar < totalBars; bar++) {
    const chordIdx = Math.floor((bar % 8) / 2);
    const rootMidi = bassRoots[bar % 8] ?? 45;
    const bassFreq = midiToFreq(rootMidi);
    const octaveFreq = midiToFreq(rootMidi + 12);
    const filterMax = bar < 8 ? 520 : bar < 16 ? 780 : bar < 24 ? 1150 : 480;

    for (let sixteenth = 0; sixteenth < 16; sixteenth++) {
      if (bar === 15 && sixteenth >= 8) continue;
      // Syncopated deep house rolling pattern
      if (sixteenth % 4 === 0) continue; // Leave room for kick transient
      const st = (bar * 4 + sixteenth * 0.25) * beatDur;
      const noteFreq = sixteenth === 14 ? octaveFreq : bassFreq;
      const noteDur = sixteenth % 4 === 2 ? beatDur * 0.42 : beatDur * 0.22;
      scheduleSynthNote(
        ctx,
        sidechainBus,
        noteFreq,
        st,
        noteDur,
        "sawtooth",
        0.24,
        filterMax,
        150,
        2.5,
      );
      if (sixteenth % 4 === 2) {
        scheduleSynthNote(
          ctx,
          sidechainBus,
          bassFreq * 0.5,
          st,
          noteDur,
          "sine",
          0.26,
          200,
          120,
          0.7,
        );
      }
    }

    // Warm Pad / Chords every 2 bars
    if (bar % 2 === 0) {
      const chordStart = bar * 4 * beatDur;
      const chordDur = 8 * beatDur;
      const voicing = chordVoicings[chordIdx] ?? chordVoicings[0]!;
      const padCutoff = bar < 8 ? 1100 : bar < 16 ? 2100 : bar < 24 ? 3200 : 950;
      for (const note of voicing) {
        const f = midiToFreq(note);
        scheduleSynthNote(
          ctx,
          sidechainBus,
          f,
          chordStart,
          chordDur,
          "sawtooth",
          0.048,
          padCutoff * 0.5,
          padCutoff,
          1.1,
          -7,
        );
        scheduleSynthNote(
          ctx,
          reverbSend,
          f,
          chordStart,
          chordDur,
          "sawtooth",
          0.036,
          padCutoff * 0.6,
          padCutoff,
          1.0,
          7,
        );
      }
    }

    // Plucky Juno Arp (bars 8..27)
    if (bar >= 8 && bar < 28 && !(bar === 15)) {
      const pattern = arpPatterns[chordIdx] ?? arpPatterns[0]!;
      const arpEnergy = bar < 16 ? 0.09 + (bar - 8) * 0.008 : bar < 24 ? 0.16 : 0.09;
      const arpCutoff = bar < 16 ? 1600 + (bar - 8) * 280 : bar < 24 ? 4400 : 1400;
      for (let step = 0; step < 8; step++) {
        const st = (bar * 4 + step * 0.5) * beatDur;
        const note = pattern[step] ?? 69;
        scheduleSynthNote(
          ctx,
          sidechainBus,
          midiToFreq(note),
          st,
          beatDur * 0.36,
          "triangle",
          arpEnergy,
          arpCutoff,
          420,
          1.8,
        );
        scheduleSynthNote(
          ctx,
          reverbSend,
          midiToFreq(note),
          st,
          beatDur * 0.32,
          "sawtooth",
          arpEnergy * 0.38,
          arpCutoff,
          500,
          1.5,
        );
      }
    }
  }

  // Noise riser on bars 14..16
  {
    const riserStart = 14 * 4 * beatDur;
    const riserDur = 8 * beatDur;
    const riserSrc = ctx.createBufferSource();
    riserSrc.buffer = createNoiseBuffer(ctx, riserDur);
    const riserFilter = ctx.createBiquadFilter();
    riserFilter.type = "bandpass";
    riserFilter.Q.value = 3.2;
    riserFilter.frequency.setValueAtTime(280, riserStart);
    riserFilter.frequency.exponentialRampToValueAtTime(5200, riserStart + riserDur);
    const riserGain = ctx.createGain();
    riserGain.gain.setValueAtTime(0.001, riserStart);
    riserGain.gain.linearRampToValueAtTime(0.24, riserStart + riserDur - 0.08);
    riserGain.gain.linearRampToValueAtTime(0.001, riserStart + riserDur);
    riserSrc.connect(riserFilter);
    riserFilter.connect(riserGain);
    riserGain.connect(musicBus);
    riserGain.connect(reverbSend);
    riserSrc.start(riserStart);
  }

  // Uplifting Lead Melody on Drop (bars 16..23)
  for (const cycleBar of [16, 20]) {
    for (const [beatOffset, midi, lenBeats] of leadPhrase) {
      const st = (cycleBar * 4 + beatOffset) * beatDur;
      const dur = lenBeats * beatDur * 0.92;
      const freq = midiToFreq(midi);
      scheduleSynthNote(ctx, sidechainBus, freq, st, dur, "sawtooth", 0.11, 4800, 1600, 1.6, -9);
      scheduleSynthNote(ctx, reverbSend, freq, st, dur, "sawtooth", 0.09, 4400, 1400, 1.5, 9);
    }
  }

  const buffer = await ctx.startRendering();
  const waveform = analyzeWaveform(buffer);

  const metadata: TrackMetadata = {
    id: "neon-horizon",
    title: "NEON HORIZON",
    subtitle: "Melodic Deep House · Built-in",
    bpm,
    musicalKey: "A min",
    camelot: "8A",
    duration: buffer.duration,
    beatOffset: 0,
  };

  const defaultCues: readonly CuePoint[] = [
    { index: 0, time: 0, label: "INTRO", color: "#00e5ff" },
    { index: 1, time: 8 * 4 * beatDur, label: "BUILD", color: "#ffb800" },
    { index: 2, time: 16 * 4 * beatDur, label: "DROP", color: "#ff2e88" },
    { index: 3, time: 24 * 4 * beatDur, label: "OUTRO", color: "#2ce59b" },
  ];

  return { metadata, buffer, waveform, defaultCues };
}

/**
 * Track 2: "CYBER PULSE" — 128 BPM Peak-Time Electro Techno in E minor (Camelot 9A)
 */
async function renderCyberPulse(): Promise<LoadedTrack> {
  const bpm = 128;
  const beatDur = 60 / bpm;
  const totalBars = 32;
  const totalBeats = totalBars * 4;
  const duration = totalBeats * beatDur;

  const ctx = new OfflineAudioContext(2, Math.round(SAMPLE_RATE * duration), SAMPLE_RATE);
  const { musicBus, sidechainBus, reverbSend } = createMasterBus(ctx);

  const kickBuf = createKickBuffer(ctx, 178, 44, 1.65);
  const snareBuf = createSnareBuffer(ctx);
  const closedHatBuf = createHatBuffer(ctx, false);
  const openHatBuf = createHatBuffer(ctx, true);

  // Driving E minor 16-step acid bassline (MIDI notes)
  const acidPattern = [40, 40, 52, 40, 43, 40, 47, 40, 40, 48, 40, 47, 43, 45, 47, 50];
  const stabChord = [52, 55, 59, 62]; // Em7
  const stabChordAlt = [53, 57, 60, 64]; // Fmaj7 tension
  const leadHook: Array<[number, number, number]> = [
    [0, 76, 0.75],
    [0.75, 79, 0.75],
    [1.5, 83, 1.0],
    [2.5, 81, 0.5],
    [3.0, 79, 1.0],
    [4.0, 76, 0.75],
    [4.75, 74, 0.75],
    [5.5, 76, 1.5],
    [7.0, 71, 1.0],
  ];

  for (let beat = 0; beat < totalBeats; beat++) {
    const t = beat * beatDur;
    const bar = Math.floor(beat / 4);
    const skipKick = bar === 15;

    if (!skipKick) {
      triggerSample(ctx, kickBuf, musicBus, t, 0.94);
      sidechainBus.gain.setValueAtTime(0.28, t);
      sidechainBus.gain.exponentialRampToValueAtTime(1.0, t + beatDur * 0.68);
    }

    // Crisp 909 offbeat open hat
    if (!skipKick && bar < 30) {
      triggerSample(
        ctx,
        openHatBuf,
        musicBus,
        t + beatDur * 0.5,
        bar >= 16 && bar < 24 ? 0.25 : 0.18,
      );
    }

    // Driving 16th hats
    for (let s = 0; s < 4; s++) {
      if (s === 2) continue;
      triggerSample(ctx, closedHatBuf, musicBus, t + s * (beatDur * 0.25), s === 0 ? 0.04 : 0.12);
    }

    // Snare on 2 & 4 starting bar 4
    if (bar >= 4 && bar < 28 && beat % 2 === 1 && !skipKick) {
      triggerSample(ctx, snareBuf, musicBus, t, 0.44);
      triggerSample(ctx, snareBuf, reverbSend, t, 0.16);
    }

    // 16th snare roll on build bar 15
    if (bar === 15) {
      for (let s = 0; s < 4; s++) {
        const idx = (beat % 4) * 4 + s;
        triggerSample(ctx, snareBuf, musicBus, t + s * (beatDur * 0.25), 0.18 + idx * 0.025);
      }
    }
  }

  // Acid 303 bassline & dark offbeat stabs
  for (let bar = 0; bar < totalBars; bar++) {
    const cutoffCeiling = bar < 8 ? 850 : bar < 16 ? 1300 + (bar - 8) * 260 : bar < 24 ? 3200 : 900;
    const resonance = bar >= 8 && bar < 24 ? 6.8 : 4.2;

    for (let step = 0; step < 16; step++) {
      if (bar === 15 && step >= 12) continue;
      const st = (bar * 4 + step * 0.25) * beatDur;
      const midi = acidPattern[step] ?? 40;
      const accent = step % 4 === 2 || step === 15;
      const peakCutoff = accent ? cutoffCeiling * 1.4 : cutoffCeiling * 0.78;
      scheduleSynthNote(
        ctx,
        sidechainBus,
        midiToFreq(midi),
        st,
        beatDur * 0.21,
        "sawtooth",
        accent ? 0.22 : 0.15,
        peakCutoff,
        140,
        resonance,
      );

      // Clean sub pulse on offbeats
      if (step % 4 === 2) {
        scheduleSynthNote(
          ctx,
          sidechainBus,
          midiToFreq(28),
          st,
          beatDur * 0.35,
          "sine",
          0.26,
          220,
          90,
          0.7,
        );
      }
    }

    // Dark rave stabs on offbeats (bars 8..25)
    if (bar >= 8 && bar < 26 && bar !== 15) {
      const chord = bar % 4 === 3 ? stabChordAlt : stabChord;
      for (const beatOffset of [1.5, 3.5]) {
        const st = (bar * 4 + beatOffset) * beatDur;
        for (const note of chord) {
          scheduleSynthNote(
            ctx,
            reverbSend,
            midiToFreq(note),
            st,
            beatDur * 0.28,
            "square",
            0.055,
            2400,
            380,
            1.5,
          );
          scheduleSynthNote(
            ctx,
            sidechainBus,
            midiToFreq(note),
            st,
            beatDur * 0.24,
            "sawtooth",
            0.045,
            2600,
            420,
            1.4,
            8,
          );
        }
      }
    }
  }

  // Sweeping filter riser bars 14..16
  {
    const riserStart = 14 * 4 * beatDur;
    const riserDur = 8 * beatDur;
    const riserSrc = ctx.createBufferSource();
    riserSrc.buffer = createNoiseBuffer(ctx, riserDur);
    const riserFilter = ctx.createBiquadFilter();
    riserFilter.type = "bandpass";
    riserFilter.Q.value = 4.0;
    riserFilter.frequency.setValueAtTime(220, riserStart);
    riserFilter.frequency.exponentialRampToValueAtTime(6400, riserStart + riserDur);
    const riserGain = ctx.createGain();
    riserGain.gain.setValueAtTime(0.001, riserStart);
    riserGain.gain.linearRampToValueAtTime(0.28, riserStart + riserDur - 0.06);
    riserGain.gain.linearRampToValueAtTime(0.001, riserStart + riserDur);
    riserSrc.connect(riserFilter);
    riserFilter.connect(riserGain);
    riserGain.connect(musicBus);
    riserGain.connect(reverbSend);
    riserSrc.start(riserStart);
  }

  // Peak-Time Electro Lead Hook (bars 16..23)
  for (const cycleBar of [16, 18, 20, 22]) {
    for (const [beatOffset, midi, lenBeats] of leadHook) {
      const st = (cycleBar * 4 + beatOffset) * beatDur;
      const dur = lenBeats * beatDur * 0.85;
      const freq = midiToFreq(midi);
      scheduleSynthNote(ctx, sidechainBus, freq, st, dur, "sawtooth", 0.12, 5400, 1800, 2.0, -8);
      scheduleSynthNote(ctx, reverbSend, freq, st, dur, "square", 0.06, 4600, 1400, 1.6, 8);
    }
  }

  const buffer = await ctx.startRendering();
  const waveform = analyzeWaveform(buffer);

  const metadata: TrackMetadata = {
    id: "cyber-pulse",
    title: "CYBER PULSE",
    subtitle: "Peak-Time Electro Techno · Built-in",
    bpm,
    musicalKey: "E min",
    camelot: "9A",
    duration: buffer.duration,
    beatOffset: 0,
  };

  const defaultCues: readonly CuePoint[] = [
    { index: 0, time: 0, label: "INTRO", color: "#00e5ff" },
    { index: 1, time: 8 * 4 * beatDur, label: "BUILD", color: "#ffb800" },
    { index: 2, time: 16 * 4 * beatDur, label: "DROP", color: "#ff2e88" },
    { index: 3, time: 24 * 4 * beatDur, label: "OUTRO", color: "#2ce59b" },
  ];

  return { metadata, buffer, waveform, defaultCues };
}

/**
 * Synthesize both built-in club-ready tracks offline via OfflineAudioContext.
 */
export async function synthesizeBuiltInTracks(): Promise<[LoadedTrack, LoadedTrack]> {
  return Promise.all([renderNeonHorizon(), renderCyberPulse()]);
}
