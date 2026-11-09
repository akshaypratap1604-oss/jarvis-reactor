import { disconnectNodes, sharedAudioContext } from './lib/sharedAudio';

const ATTACK = 0.35;
const RELEASE = 0.08;
const GATE = 0.02; // noise gate: quieter than this counts as silence
const ONSET_THRESHOLD = 0.12;
const ONSET_REFRACTORY = 0.16;

const clamp01 = (value) => Math.min(1, Math.max(0, value));
const nowSeconds = () => performance.now() / 1000;

const friendlyMicError = (error) => {
  const name = error && error.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone permission denied.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone found.';
  }
  if (name === 'NotReadableError') {
    return 'Microphone is busy in another app.';
  }
  return 'Could not access microphone.';
};

export function createAudioLevel() {
  let ctx = null;
  let analyser = null;
  let sourceNode = null;
  let stream = null;
  let ownsStream = false;
  let freqData = null;
  let timeData = null;
  let analyserToDestination = false;
  let simulated = false;
  let disposed = false;

  let lastUpdate = nowSeconds();
  let runningAverage = 0;
  let lastPeakAt = -10;

  const smoothed = { level: 0, low: 0, mid: 0, high: 0 };
  const simulation = {
    state: 'pause',
    start: 0,
    duration: 0.1,
    amplitude: 0,
    nextChange: 0,
  };

  const ensureAnalyser = () => {
    if (!ctx) {
      // The app-wide context (lib/sharedAudio.js): a new AudioContext per call froze the reactor for ~50 ms.
      ctx = sharedAudioContext();
      if (!ctx) {
        throw new Error('Web Audio is not supported in this browser.');
      }
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.8;
      freqData = new Uint8Array(analyser.frequencyBinCount);
      timeData = new Uint8Array(analyser.fftSize);
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  };

  const disconnectGraph = () => {
    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch (error) {
        // Already disconnected.
      }
    }
    if (analyser && analyserToDestination) {
      try {
        analyser.disconnect();
      } catch (error) {
        // Already disconnected.
      }
    }
    if (stream && ownsStream) {
      stream.getTracks().forEach((track) => track.stop());
    }
    sourceNode = null;
    stream = null;
    ownsStream = false;
    analyserToDestination = false;
  };

  const resetSimulation = () => {
    const t = nowSeconds();
    simulation.state = 'pause';
    simulation.start = t;
    simulation.duration = 0.06 + Math.random() * 0.2;
    simulation.amplitude = 0;
    simulation.nextChange = t + simulation.duration;
  };

  const connectMic = async () => {
    if (disposed) return { success: false, error: 'Audio engine disposed.' };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return { success: false, error: 'Microphone is not supported.' };
    }

    let mediaStream = null;
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      disconnectGraph();
      const context = ensureAnalyser();
      await context.resume();

      sourceNode = context.createMediaStreamSource(mediaStream);
      sourceNode.connect(analyser);
      stream = mediaStream;
      ownsStream = true;
      simulated = false;
      return { success: true };
    } catch (error) {
      if (mediaStream) {
        mediaStream.getTracks().forEach((track) => track.stop());
      }
      return { success: false, error: friendlyMicError(error) };
    }
  };

  const connectElement = async (audioEl) => {
    if (disposed) return { success: false, error: 'Audio engine disposed.' };
    try {
      disconnectGraph();
      const context = ensureAnalyser();
      await context.resume();

      sourceNode = context.createMediaElementSource(audioEl);
      sourceNode.connect(analyser);
      analyser.connect(context.destination);
      analyserToDestination = true;
      simulated = false;
      return { success: true };
    } catch (error) {
      return { success: false, error: 'Could not analyse this audio element.' };
    }
  };

  const connectStream = async (mediaStream) => {
    if (disposed) return { success: false, error: 'Audio engine disposed.' };
    if (!mediaStream) return { success: false, error: 'No media stream supplied.' };
    try {
      disconnectGraph();
      const context = ensureAnalyser();
      await context.resume();

      sourceNode = context.createMediaStreamSource(mediaStream);
      sourceNode.connect(analyser);
      stream = mediaStream;
      ownsStream = false;
      simulated = false;
      return { success: true };
    } catch (error) {
      return { success: false, error: 'Could not analyse this media stream.' };
    }
  };

  const setSimulated = (enabled) => {
    simulated = !!enabled;
    if (simulated) resetSimulation();
  };

  const getLevels = () => {
    const t = nowSeconds();
    let dt = t - lastUpdate;
    lastUpdate = t;
    if (!Number.isFinite(dt) || dt <= 0) dt = 1 / 60;
    dt = Math.min(dt, 0.1);

    let rawLevel = 0;
    let rawLow = 0;
    let rawMid = 0;
    let rawHigh = 0;

    if (analyser && sourceNode && timeData && freqData) {
      analyser.getByteTimeDomainData(timeData);
      let sumSquares = 0;
      for (let i = 0; i < timeData.length; i++) {
        const sample = (timeData[i] - 128) / 128;
        sumSquares += sample * sample;
      }
      rawLevel = clamp01(Math.sqrt(sumSquares / timeData.length) * 2.5);

      analyser.getByteFrequencyData(freqData);
      const binHz = ctx.sampleRate / 2 / (freqData.length - 1);

      const bandAverage = (lowHz, highHz) => {
        const start = Math.max(0, Math.floor(lowHz / binHz));
        const end = Math.min(freqData.length - 1, Math.ceil(highHz / binHz));
        let sum = 0;
        let count = 0;
        for (let i = start; i <= end; i++) {
          sum += freqData[i] / 255;
          count++;
        }
        return count > 0 ? sum / count : 0;
      };

      rawLow = clamp01(bandAverage(0, 250) * 2.5);
      rawMid = clamp01(bandAverage(250, 2000) * 3.0);
      rawHigh = clamp01(bandAverage(2000, Math.min(8000, ctx.sampleRate / 2)) * 3.5);
    }

    if (simulated) {
      if (t >= simulation.nextChange) {
        if (simulation.state === 'pause') {
          simulation.state = 'burst';
          simulation.start = t;
          simulation.duration = 0.08 + Math.random() * 0.17;
          simulation.amplitude = 0.35 + Math.random() * 0.55;
          simulation.nextChange = t + simulation.duration;
        } else {
          simulation.state = 'pause';
          simulation.start = t;
          simulation.duration = 0.06 + Math.random() * 0.24;
          simulation.amplitude = 0;
          simulation.nextChange = t + simulation.duration;
        }
      }

      if (simulation.state === 'burst') {
        const progress = clamp01((t - simulation.start) / simulation.duration);
        const envelope = Math.sin(Math.PI * progress);
        const level = simulation.amplitude * envelope;
        rawLevel = Math.max(rawLevel, clamp01(level));
        rawLow = Math.max(rawLow, clamp01(level * 0.55));
        rawMid = Math.max(rawMid, clamp01(level * 0.9));
        rawHigh = Math.max(rawHigh, clamp01(level * 0.45));
      }
    }

    rawLevel = rawLevel < GATE ? 0 : rawLevel;
    rawLow = rawLow < GATE ? 0 : rawLow;
    rawMid = rawMid < GATE ? 0 : rawMid;
    rawHigh = rawHigh < GATE ? 0 : rawHigh;

    const smooth = (current, target) => {
      const coefficient = target > current ? ATTACK : RELEASE;
      const alpha = 1 - Math.pow(1 - coefficient, dt * 60);
      return current + (target - current) * alpha;
    };

    smoothed.level = smooth(smoothed.level, rawLevel);
    smoothed.low = smooth(smoothed.low, rawLow);
    smoothed.mid = smooth(smoothed.mid, rawMid);
    smoothed.high = smooth(smoothed.high, rawHigh);

    const peak =
      rawLevel > GATE &&
      rawLevel > runningAverage + ONSET_THRESHOLD &&
      t - lastPeakAt > ONSET_REFRACTORY;

    if (peak) lastPeakAt = t;
    runningAverage += (rawLevel - runningAverage) * Math.min(1, dt * 5);

    return {
      level: clamp01(smoothed.level),
      low: clamp01(smoothed.low),
      mid: clamp01(smoothed.mid),
      high: clamp01(smoothed.high),
      peak,
    };
  };

  const disconnect = () => {
    disconnectGraph();
    // The context is shared (never closed here): only this engine's own analyser node is dropped.
    disconnectNodes(analyser);
    ctx = null;
    analyser = null;
    freqData = null;
    timeData = null;
    smoothed.level = 0;
    smoothed.low = 0;
    smoothed.mid = 0;
    smoothed.high = 0;
    runningAverage = 0;
    simulated = false;
  };

  const dispose = () => {
    disposed = true;
    disconnect();
  };

  return {
    getLevels,
    connectMic,
    connectElement,
    connectStream,
    setSimulated,
    disconnect,
    dispose,
  };
}
