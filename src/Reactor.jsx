import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ear, Eye, EyeOff, Languages, SlidersHorizontal } from 'lucide-react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { createAudioLevel } from './audio.js';
import { createOrbits, OUTER_RING_RADIUS } from './orbits.js';
import { createOuterParticleLayer } from './reactor/OuterParticleLayer.js';
import { createDustLayer } from './reactor/DustLayer.js';
import { createPerfGovernor } from './reactor/perfGovernor.js';
import SpectrumPanel from './reactor/SpectrumPanel.jsx';
import GesturePreview from './components/GesturePreview';
import { gesturePerf } from './hooks/useHandGesture';
import { COLOR_PRESETS, DEFAULTS, RANGES, applyPreset, cloneDefaults, loadSettings, saveSettings } from './reactor/settings.js';
import { useVoiceState } from './context/VoiceStateContext';
import { useGesture } from './context/GestureContext';
import { useVoiceLevel } from './context/VoiceLevelContext';
import { SHOW_PARTICLES } from './config/reactorFlags';
import { useJarvisStore } from './store/jarvis';
import { useChatStore } from './store/chat';
import { addressUser, getSettings, useSettingsStore } from './store/settings';
import { handleContactUtterance, parseContactIntent } from './voice/contactVoice';
import { isAgentCommand } from './agents/commandParser';
import { answersConfirm, handleAgentInput, observeCommand } from './agents/runtime';
import { logVoice } from './voice/diag';
import { gateTurn, noteConversation, wantsUnclearLine } from './voice/gate';
import { matchCommand } from './voice/commands';

/** A turn that is clearly a command (never filtered as noise): app commands, agents, contacts, stop. */
const isKnownCommand = (text) =>
  Boolean(matchCommand(text)) || isAgentCommand(text) || Boolean(parseContactIntent(text)) || /^(stop|ruko|bas|chup|band karo|रुको|बस|चुप)[s.!।]*$/i.test(text.trim());
import { useCallMode } from './hooks/useCallMode';
import { useVoiceCommands } from './hooks/useVoiceCommands';
import { useClapOff } from './hooks/useClapOff';
import { sfx } from './lib/sfx';
import { CALL_CONFIG } from './config/callConfig';
import { speakSentence, ttsSupported, useVoiceUnlocked } from './lib/speech';
import {
  ArcReactor,
  createReactorPostFX,
  PALETTE,
  QUALITY,
  QUALITY_LEVEL,
  LENS_OUTER_RADIUS,
  LENS_INNER_HOLE,
  GLASS_DISC_OPACITY,
  WIREFRAME_OPACITY,
  ELLIPTIC_BANDS,
  BLOOM_STRENGTH_IDLE,
  BLOOM_STRENGTH_SPEAK,
  BLOOM_THRESHOLD,
  BLOOM_RADIUS,
  AUTO_ROTATE_SPEED,
  BREATH_PERIOD,
  SPEAK_SIZE_GAIN,
  SPEAK_RADIUS_GAIN,
  SPEAK_SPEED_GAIN,
  REACTOR_BASE_HUE,
} from './ArcReactor.js';

// Camera framing & sway (replaces the 360° autoRotate)
const SWAY_AZIMUTH = 20;          // degrees either side of the front view
const SWAY_POLAR = 8;             // degrees up/down around the front view
const SWAY_PERIOD = 24;           // seconds of simTime per sway cycle
const SWAY_RETURN_DELAY = 4000;   // ms without input before easing back to the sway
const FRAME_FILL = 0.8;           // outer orbit diameter as a fraction of the viewport height
const FRAME_RADIUS = OUTER_RING_RADIUS;

// Distance at which FRAME_RADIUS fills FRAME_FILL of the limiting viewport dimension
function frameDistance(camera) {
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  return FRAME_RADIUS / FRAME_FILL / (tanHalf * Math.min(1, camera.aspect));
}

// REACTOR SPECTRUM panel: settings, ranges, presets and persistence live in reactor/settings.js.
const SPEED_MIN = RANGES.speed[0];
const SPEED_MAX = RANGES.speed[1];
const BRIGHTNESS_MIN = RANGES.brightness[0];
const BRIGHTNESS_MAX = RANGES.brightness[1];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round1 = (v) => Math.round(v * 10) / 10;
const hueHex = (hue, saturation = 1, lightness = 0.55) => {
  const h = ((((Number(hue) || 0) % 360) + 360) % 360) / 360;
  return `#${new THREE.Color().setHSL(h, saturation, lightness).getHexString()}`;
};

const COLOR_ORANGE_PRIMARY = '#ff6a00';
const COLOR_HIGHLIGHT = '#ffd000';
const LATTICE_DETAIL = 3;
const LATTICE_LINEWIDTH = 1.4;
const WAVE_INTERVAL = 2.5;
const WAVE_HOP_TIME = 0.12;
const EDGE_FADE_TIME = 1.2;
const FACE_FLASH_ALPHA = 0.3;
const RIBBON_WIDTH = 0.28;

// Re-export constants for easy access and tuning
export {
  ArcReactor,
  createReactorPostFX,
  PALETTE,
  QUALITY,
  QUALITY_LEVEL,
  LENS_OUTER_RADIUS,
  LENS_INNER_HOLE,
  GLASS_DISC_OPACITY,
  WIREFRAME_OPACITY,
  ELLIPTIC_BANDS,
  BLOOM_STRENGTH_IDLE,
  BLOOM_STRENGTH_SPEAK,
  BLOOM_THRESHOLD,
  BLOOM_RADIUS,
  AUTO_ROTATE_SPEED,
  BREATH_PERIOD,
  SPEAK_SIZE_GAIN,
  SPEAK_RADIUS_GAIN,
  SPEAK_SPEED_GAIN,
  COLOR_ORANGE_PRIMARY,
  COLOR_HIGHLIGHT,
  LATTICE_DETAIL,
  LATTICE_LINEWIDTH,
  WAVE_INTERVAL,
  WAVE_HOP_TIME,
  EDGE_FADE_TIME,
  FACE_FLASH_ALPHA,
  RIBBON_WIDTH,
};

/**
 * ============================================================================
 * HOW TO ADD ARC REACTOR TO ANOTHER THREE.JS SCENE:
 * ============================================================================
 * ```javascript
 * import { ArcReactor, createReactorPostFX } from './ArcReactor.js';
 * 
 * // 1. Create and add to your existing Three.js scene
 * const reactor = new ArcReactor({
 *   scale: 1.0,           // Total outer radius is ~6.0 at scale 1
 *   quality: 'medium',    // 'high' | 'medium' | 'low'
 *   mode: 'auto',         // 'auto' | 'idle' | 'speaking'
 * });
 * scene.add(reactor);
 * 
 * // 2. (Optional) Setup bloom post-processing if not already present
 * const postFX = createReactorPostFX(renderer, scene, camera, window.innerWidth, window.innerHeight);
 * 
 * // 3. In your existing animation/render loop:
 * function animate() {
 *   requestAnimationFrame(animate);
 *   const dt = Math.min(clock.getDelta(), 0.05);
 *   reactor.update(dt, camera);
 *   postFX.composer.render();
 * }
 * ```
 * ============================================================================
 */

const HUD_START = { stability: '99.8%', output: '3.21 GJ/S', pulseDetected: false, isSpeaking: false };

/**
 * The two corner HUD blocks. The render loop pushes telemetry through apiRef (a few times a second, only on a
 * change), so only this small component re-renders; the level bar width is written by the loop via meterRef.
 */
const HudCorners = React.memo(function HudCorners({ apiRef, meterRef, infoOn }) {
  const [hud, setHud] = useState(HUD_START);
  useEffect(() => {
    apiRef.current = setHud;
    return () => {
      if (apiRef.current === setHud) apiRef.current = null;
    };
  }, [apiRef]);
  return (
    <>
      {/* Top Left HUD Title & Status */}
      <div className={`hud-header hud-info ${infoOn ? '' : 'is-hidden'}`} aria-hidden={!infoOn}>
        <span className="hud-title">MARK VII // ARC REACTOR</span>
        <span className={`hud-sub ${hud.isSpeaking ? 'voice-active' : hud.pulseDetected ? 'pulse-active' : ''}`}>
          CORE STATUS: {hud.isSpeaking ? '● VOICE ACTIVE' : hud.pulseDetected ? '⚠ PULSE DETECTED' : 'ONLINE'} · OUTPUT:{' '}
          {hud.output}
        </span>
        {/* Audio Level Meter Bar (width set by the render loop) */}
        <div className="hud-audio-meter">
          <div className="hud-audio-meter-fill" ref={meterRef} style={{ width: '0%' }} />
        </div>
      </div>

      {/* Top Right Live Telemetry */}
      <div className={`hud-telemetry hud-info hud-info--right ${infoOn ? '' : 'is-hidden'}`} aria-hidden={!infoOn}>
        <span>FIELD STABILITY: {hud.stability}</span>
        <span>TOROIDAL FLUX: NOMINAL</span>
        <span>AI INTERFACE: {hud.isSpeaking ? 'SPEAKING' : 'LISTENING'}</span>
      </div>
    </>
  );
});

export default function Reactor({
  audioLevels,
  mode = 'auto',
  scale = 1,
  quality = QUALITY_LEVEL,
  standby = false, // Jarvis asleep: dim, calm, centred, particles frozen
  wakeSignal = 0, // bumped on every wake: plays the wake ping and starts listening on this same scene
  onCallChange, // (inCall: boolean) => void, so the app pauses wake detection during a call
  onCommandsChange, // (listening: boolean) => void, same for the voice-command mic
  welcomeSignal = 0, // bumped on "Welcome back": brighter glow + faster spin for ~2 s
  audioTapRef, // filled with (audioEl) => connect it to this reactor's analyser (welcome clip)
  headerSlots, // { left, right, gesture, info }: elements in the top bar where the header toggles are portalled
}) {
  const standbyRef = useRef(standby);
  standbyRef.current = standby;
  const listeningRef = useRef(false); // awake and Jarvis not talking: gentle "listening" pulse
  const containerRef = useRef(null);
  const audioEngineRef = useRef(null);
  const reactorRef = useRef(null);
  // Hand-gesture move/zoom easing state (targets come from useHandGesture via GestureContext).
  const gesturePosRef = useRef({ x: 0, y: 0 });
  const gestureScaleRef = useRef(1);
  const { gestureValuesRef } = useGesture();
  const { voiceLevel } = useVoiceLevel();
  const orbitsRef = useRef(null);
  const { isSpeaking: contextSpeaking } = useVoiceState();
  // Dashboard chat (streaming reply / TTS) speaks through the shared store, even from the other view.
  const storeSpeaking = useJarvisStore((s) => s.speaking);
  const sharedSpeaking = contextSpeaking || storeSpeaking;
  const sharedSpeakingRef = useRef(sharedSpeaking);

  // HUD telemetry: the render loop hands values to <HudCorners> (hudApiRef) and writes the level bar width
  // straight to the DOM (hudMeterRef), so 60 fps telemetry never re-renders this whole component.
  const hudApiRef = useRef(null);
  const hudMeterRef = useRef(null);

  // All panel settings live in one object (see reactor/settings.js), persisted under one key.
  const [settings, setSettings] = useState(loadSettings);
  const spectrum = settings.color;
  const ringsCfg = settings.rings;
  // Updates one settings group with a patch object or a (current) => patch function.
  const updateGroup = useCallback(
    (group, patch) =>
      setSettings((s) => ({ ...s, [group]: { ...s[group], ...(typeof patch === 'function' ? patch(s[group]) : patch) } })),
    [],
  );
  // Setters used by the keyboard shortcuts (they take the full group, like before).
  const setSpectrum = (fn) => setSettings((s) => ({ ...s, color: fn(s.color) }));
  const setRingsCfg = (fn) => setSettings((s) => ({ ...s, rings: fn(s.rings) }));
  const setOuterLayerCfg = (fn) => setSettings((s) => ({ ...s, layer: fn(s.layer) }));
  // H and the header SPECTRUM button share this one state (settings.ui.hidden, saved with the other settings).
  const setPanelHidden = (fn) => setSettings((s) => ({ ...s, ui: { ...s.ui, hidden: fn(s.ui.hidden) } }));
  const setCompact = (fn) => setSettings((s) => ({ ...s, ui: { ...s.ui, open: true, compact: fn(s.ui.compact) } }));
  // The render loop reads settings through refs, never through a stale closure.
  const spectrumRef = useRef(settings.color);
  const ringsCfgRef = useRef(settings.rings);
  const outerLayerCfgRef = useRef(settings.layer);
  const dustCfgRef = useRef(settings.dust);
  const outerLayerRef = useRef(null);

  useEffect(() => {
    spectrumRef.current = settings.color;
    ringsCfgRef.current = settings.rings;
    outerLayerCfgRef.current = settings.layer;
    dustCfgRef.current = settings.dust;
    saveSettings(settings);
  }, [settings]);

  // Chat on the dashboard drives the reactor's speaking state.
  useEffect(() => {
    sharedSpeakingRef.current = sharedSpeaking;
    if (reactorRef.current) {
      reactorRef.current.mode = sharedSpeaking ? 'speaking' : mode;
    }
  }, [sharedSpeaking, mode]);

  listeningRef.current = !standby && !sharedSpeaking;

  // Welcome back: remember when it started; the render loop turns that into a 0..1 boost.
  const welcomeStartRef = useRef(0);
  const lastWelcomeRef = useRef(welcomeSignal);
  useEffect(() => {
    if (welcomeSignal === lastWelcomeRef.current) return;
    lastWelcomeRef.current = welcomeSignal;
    welcomeStartRef.current = performance.now();
  }, [welcomeSignal]);

  const [micActive, setMicActive] = useState(false);
  const micActiveRef = useRef(false);
  micActiveRef.current = micActive;
  const [micError, setMicError] = useState(null);

  // INFO toggle (header button, key N; I is the console-debug key): shows/hides the two corner blocks.
  const [infoOn, setInfoOn] = useState(() => {
    try {
      return localStorage.getItem('jarvis.headerInfo') !== '0'; // default ON
    } catch {
      return true;
    }
  });
  const infoOnRef = useRef(infoOn);
  infoOnRef.current = infoOn;
  const toggleInfo = useCallback(() => {
    setInfoOn((v) => {
      try {
        localStorage.setItem('jarvis.headerInfo', v ? '0' : '1');
      } catch {
        // storage blocked: not remembered
      }
      return !v;
    });
  }, []);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key.toLowerCase() !== 'n' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      toggleInfo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleInfo]);

  const chatWaiting = useChatStore((s) => s.waiting);
  const chatStreaming = useChatStore((s) => s.streaming);
  const lastReply = useChatStore((s) => {
    for (let i = s.messages.length - 1; i >= 0; i--) if (s.messages[i].role === 'assistant') return s.messages[i].content;
    return '';
  });
  const jarvisTalking = useJarvisStore((s) => s.speakingSources.tts);
  const [heard, setHeard] = useState('');
  const [typed, setTyped] = useState(''); // typed questions where speech recognition is missing
  // Personalization (store/settings.ts): names and the wake phrase shown in the HUD text.
  const assistantName = useSettingsStore((s) => s.assistantName);
  const wakeCommand = useSettingsStore((s) => s.wakeCommand);
  const closeCommand = useSettingsStore((s) => s.closeCommand);
  const NAME = assistantName.toUpperCase();
  const voiceUnlocked = useVoiceUnlocked();

  // Sends a question (spoken or typed) and has Jarvis answer it aloud.
  const ask = useCallback(async (text) => {
    setHeard(text);
    const chat = useChatStore.getState();
    if (chat.streaming) {
      // A new question interrupts the reply still streaming.
      chat.stop();
      for (let i = 0; i < 40 && useChatStore.getState().streaming; i++) await new Promise((r) => setTimeout(r, 25));
    }
    void useChatStore.getState().send(text, { speak: true }); // asked from the reactor: always answer aloud
  }, []);

  // CALL MODE (START CALL / SPACE): hands-free loop listen -> /api/chat (Gemini) -> Jarvis speaks
  // -> listen again, until END CALL / SPACE / "bye jarvis" (see hooks/useCallMode.js).
  // Commands win over chat: "volume kam karo" / "spotify pe believer chalao" run locally, anything else goes to Gemini.
  const call = useCallMode({
    onUtterance: (text, { confidence = 0, recognizer = 'chrome', language = null, ms, device } = {}) => {
      // Diagnostics: one console line per turn ([jarvis-voice]) with what was heard and what Jarvis did with it.
      const turn = (action, reason) => logVoice({ kind: 'turn', recognizer, transcript: text, confidence, language, action, reason, ms, device });
      // GATE (voice/gate.ts): noise, TV, fillers, Jarvis's own voice are ignored SILENTLY (no reply, no "सुन नहीं पाया").
      const settings = getSettings();
      const gate = gateTurn({ text, confidence, knownCommand: isKnownCommand(text) || answersConfirm(text), inCall: true, mode: settings.replyMode, assistantName: settings.assistantName });
      if (!gate.pass) {
        turn('ignored', `gate: ${gate.reason}`);
        callRef.current?.resume();
        return undefined;
      }
      // "agent media, gaana chalao" / "haan" for a waiting Safety request: the agents run it (src/agents).
      if (isAgentCommand(text) || answersConfirm(text)) {
        turn('agent');
        setHeard(text);
        void handleAgentInput(text, { source: 'voice', say: (line) => speakSentence(line, { merge: false }) });
        callRef.current?.resume();
        return undefined;
      }
      observeCommand(text, 'voice');
      // Saved contacts ("papa ko call karo", or the answer to "Rahul Sharma ya Rahul Verma?"): handled
      // locally with a spoken confirmation; never sent to the AI (voice/contactVoice.ts).
      if (handleContactUtterance(text, (line) => speakSentence(line, { merge: false }))) {
        turn('contact');
        setHeard(text);
        callRef.current?.resume();
        return undefined;
      }
      if (commandsRef.current?.tryCommand(text, { confidence })) {
        turn('command');
        setHeard(text);
        commandFlashRef.current = performance.now();
        reactorRef.current?.triggerBurst();
        callRef.current?.resume();
        return undefined;
      }
      // 3+ words the recognizer was really unsure of (a real, low confidence): ask once, never twice in 20 s.
      // Otherwise the AI answers (it asks back itself when the sentence makes no sense).
      if (wantsUnclearLine(text, confidence)) {
        turn('unclear', `low confidence ${confidence.toFixed(2)}`);
        speakSentence(CALL_CONFIG.UNCLEAR_LINE, { merge: false });
        callRef.current?.resume();
        return undefined;
      }
      turn('sent-to-ai', gate.reason);
      return ask(text);
    },
    onMicStream: (stream) => {
      const engine = audioEngineRef.current;
      if (!engine || micActiveRef.current) return;
      if (stream) void engine.connectStream(stream);
      else engine.disconnect();
    },
    onCallChange: (inCall) => {
      (inCall ? sfx.micOn : sfx.micOff)();
      if (inCall) noteConversation(); // smart reply mode: the first sentences of a call need no "Jarvis"
      onCallChange?.(inCall);
    },
  });
  const callRef = useRef(call);
  callRef.current = call;
  // 3 quick claps while Jarvis is ON = OFF (same as END CALL / "bye jarvis").
  useClapOff({ enabled: call.inCall, onOff: call.end });

  // Slow AI (no first word yet): short "ji" lines (CALL_CONFIG.THINK_FILLERS) so Jarvis is never silent.
  useEffect(() => {
    if (!chatWaiting || !call.inCall) return undefined;
    // Skipped when the server already said its own "ठीक है, देखता हूँ" for this reply (no double lines).
    const ids = CALL_CONFIG.THINK_FILLERS.map(([ms, line]) => setTimeout(() => !useChatStore.getState().acked && speakSentence(addressUser(line), { merge: false, filler: true }), ms));
    return () => ids.forEach(clearTimeout);
  }, [chatWaiting, call.inCall]);

  // VOICE COMMANDS ("open youtube", "youtube kholo", "play ...", "time"): see hooks/useVoiceCommands.js.
  // A recognized command flashes the core: burst + a ~500 ms colour shift in the render loop.
  const commandFlashRef = useRef(0);
  const commands = useVoiceCommands({
    onCommand: () => {
      sfx.ack();
      commandFlashRef.current = performance.now();
      reactorRef.current?.triggerBurst();
    },
    // Not a command but addressed to Jarvis ("Jarvis, ...", or right after he spoke): Gemini answers aloud.
    onUnmatched: (text) => {
      // Same gate as the call: noise, fillers and Jarvis's own voice never reach the AI.
      const settings = getSettings();
      const gate = gateTurn({ text, mode: settings.replyMode, assistantName: settings.assistantName });
      logVoice({ kind: gate.pass ? 'turn' : 'drop', recognizer: 'chrome', transcript: text, action: gate.pass ? 'sent-to-ai' : 'ignored', reason: `gate: ${gate.reason}` });
      if (gate.pass) void ask(text);
    },
  });
  const commandsRef = useRef(commands);
  commandsRef.current = commands;
  // ONE ON/OFF button: the call loop owns the mic and runs local commands first (tryCommand above),
  // so the separate command mic is never started. Language applies to the call recognizer.
  const onCommandsChangeRef = useRef(onCommandsChange);
  onCommandsChangeRef.current = onCommandsChange;
  const wasListening = useRef(false);
  useEffect(() => {
    onCommandsChangeRef.current?.(commands.listening);
    if (commands.listening !== wasListening.current) {
      wasListening.current = commands.listening;
      if (!call.inCall) (commands.listening ? sfx.micOn : sfx.micOff)(); // a call plays its own tone
    }
  }, [commands.listening]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onCommandsChangeRef.current?.(false), []);
  const callTime = `${String(Math.floor(call.elapsed / 60)).padStart(2, '0')}:${String(call.elapsed % 60).padStart(2, '0')}`;

  // Wake (clap / "Hey Jarvis"): shockwave ring + glow flash on the existing reactor (no scene
  // rebuild), then a call starts, exactly like pressing START CALL.
  const lastWakeRef = useRef(wakeSignal);
  useEffect(() => {
    if (wakeSignal === lastWakeRef.current) return undefined;
    lastWakeRef.current = wakeSignal;
    sfx.wake();
    reactorRef.current?.triggerBurst();
    // Short spoken acknowledgement; the call listens once it has been said (useCallMode sync).
    speakSentence(`Yes, ${getSettings().userName}?`, { merge: false });
    // Short delay so the wake detector's own recognizer has released the mic.
    const startId = setTimeout(() => callRef.current.start(), 300);
    return () => clearTimeout(startId);
  }, [wakeSignal]);
  const [showDebug, setShowDebug] = useState(false);
  const showDebugRef = useRef(false);
  showDebugRef.current = showDebug;
  const [debugData, setDebugData] = useState({
    state: 'IDLE',
    uSpeak: 0,
    level: 0,
    low: 0,
    mid: 0,
    high: 0,
    peak: false,
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let animationFrameId;
    let isTabVisible = true;
    let width = window.innerWidth;
    let height = window.innerHeight;

    // 1. Audio Engine Initialization
    const audioEngine = createAudioLevel();
    audioEngineRef.current = audioEngine;
    // Welcome clip -> the same analyser the reactor reads, so it reacts to Jarvis's voice.
    // Skipped while the manual mic is connected (one source at a time).
    if (audioTapRef) {
      audioTapRef.current = (el) => (micActiveRef.current ? Promise.resolve() : audioEngine.connectElement(el));
    }

    // 2. Scene, Camera, Renderer
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);

    const camera = new THREE.PerspectiveCamera(52, width / height, 0.1, 100);
    camera.position.set(0, 0, frameDistance(camera));

    // antialias off: every frame goes through the EffectComposer's own buffers, so canvas MSAA only cost
    // memory and a resolve per frame without smoothing anything. Same render-resolution cap as the post FX.
    const basePixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    const renderer = new THREE.WebGLRenderer({
      antialias: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(basePixelRatio);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    container.appendChild(renderer.domElement);

    // reactorRoot: the one transform that hand gestures move/zoom. The core + rings
    // (ArcReactor) and the orbit particles live inside it; the overlay particle layers
    // copy its transform every frame (see overlayRoot below).
    const reactorRoot = new THREE.Group();
    reactorRoot.name = 'ReactorRoot';
    scene.add(reactorRoot);

    // Particle orbit layer (replaces the old particle bands / hairlines)
    const orbits = createOrbits(renderer);
    if (orbits && orbits.group) {
      reactorRoot.add(orbits.group);
      orbitsRef.current = orbits;
      if (SHOW_PARTICLES) {
        const initial = spectrumRef.current;
        orbits.setColors?.(hueHex(initial.hue, 1, 0.55), hueHex(initial.hue + 16, 1, 0.68));
        orbits.setBrightness?.(initial.brightness);
      }
    } else {
      orbitsRef.current = orbits || null;
    }

    // 3. Post FX (UnrealBloomPass)
    const postFX = createReactorPostFX(renderer, scene, camera, width, height);

    // 4. OrbitControls
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.autoRotate = false; // the camera sways around the front view instead
    controls.minDistance = 2;
    controls.maxDistance = 30;
    controls.enableZoom = true;

    let isUserInteracting = false;
    // Start as if input ended long ago so the sway runs immediately
    let lastInteractionTime = performance.now() - SWAY_RETURN_DELAY - 2000;
    const swayOffset = new THREE.Vector3();
    const swaySpherical = new THREE.Spherical();
    const origin = new THREE.Vector3();

    const onControlsStart = () => {
      isUserInteracting = true;
    };
    const onControlsEnd = () => {
      isUserInteracting = false;
      lastInteractionTime = performance.now();
    };

    controls.addEventListener('start', onControlsStart);
    controls.addEventListener('end', onControlsEnd);

    // 5. Instantiate ArcReactor (Reusable THREE.Group)
    let micLevels = { level: 0, low: 0, mid: 0, high: 0 }; // what the reactor read from the analyser last frame
    const reactor = new ArcReactor({
      scale,
      quality,
      mode: sharedSpeakingRef.current ? 'speaking' : mode,
      audioLevels: () => (micLevels = audioLevels ? audioLevels() : audioEngine.getLevels(0.016)),
    });
    reactorRoot.add(reactor);
    reactorRef.current = reactor;

    // 6. Outer particle layer
    // ~16k soft dots + ~840 square sparkles (5%) at 100% density, 22-26 bands (half on low-end devices).
    // It lives in its own scene, drawn after bloom but before the colour grade:
    // thousands of additive dots through bloom smear into a haze, while the grade
    // still applies the colour presets, hue slider and BRIGHT to it.
    const outerLayer = createOuterParticleLayer({ scale });
    const overlayScene = new THREE.Scene();
    // Mirror of reactorRoot in the overlay scene: copied each frame so these layers
    // move/zoom/rotate with the core while still skipping bloom.
    const overlayRoot = new THREE.Group();
    overlayRoot.name = 'ReactorOverlayRoot';
    overlayScene.add(overlayRoot);
    overlayRoot.add(outerLayer.group);
    const overlayPass = new RenderPass(overlayScene, camera);
    overlayPass.clear = false; // draw on top of the bloomed frame, keep its depth
    const gradeIndex = postFX.composer.passes.indexOf(postFX.gradePass);
    postFX.composer.insertPass(overlayPass, gradeIndex === -1 ? postFX.composer.passes.length : gradeIndex);
    outerLayerRef.current = outerLayer;

    // 6b. Dust: faint specks in a large sphere (2.5x-5x the core), same overlay pass.
    const dustLayer = createDustLayer({ scale });
    overlayRoot.add(dustLayer.group);

    // 7. Keyboard Controls (SPACE = simulated speaking, SHIFT+D = debug)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2(-999, -999);
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const planeIntersect = new THREE.Vector3();
    // Scratch vectors: a gaming mouse sends up to 1000 moves a second, so nothing is allocated per event.
    const pointerDir = new THREE.Vector3();
    const pointerOrigin = new THREE.Vector3();
    const pointerLocal = new THREE.Vector3();
    const pointerFar = new THREE.Vector3(999, 999, 999);

    const onPointerMove = (e) => {
      pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
      pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;

      plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(pointerDir).negate(), reactor.getWorldPosition(pointerOrigin));
      raycaster.setFromCamera(pointer, camera);
      if (raycaster.ray.intersectPlane(plane, planeIntersect)) {
        reactor.setPointer(reactor.worldToLocal(pointerLocal.copy(planeIntersect)), true);
      }
    };

    const onPointerLeave = () => {
      reactor.setPointer(pointerFar, false);
    };

    const onPointerDown = () => {
      reactor.triggerBurst();
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerleave', onPointerLeave);
    window.addEventListener('pointerdown', onPointerDown);

    // 7. Keyboard Controls (SPACE = simulated speaking, SHIFT+D = debug)
    const onKeyDown = (e) => {
      const tagName = e.target?.tagName;
      if (
        tagName === 'INPUT' ||
        tagName === 'TEXTAREA' ||
        tagName === 'SELECT' ||
        e.target?.isContentEditable
      ) {
        return;
      }
      // Space/Enter on a focused panel control activates that control, not the voice test.
      const inPanel = Boolean(e.target?.closest?.('.sp'));
      if (inPanel && (e.code === 'Space' || e.code === 'Enter')) return;
      if (e.code === 'Space' && !e.repeat) {
        // SPACE press = START / END CALL; without speech recognition it stays the hold-to-test voice.
        e.preventDefault();
        if (callRef.current.supported) callRef.current.toggle();
        else audioEngine.setSimulated(true);
      }
      if (e.code === 'KeyM' && !e.repeat) {
        setCompact((compact) => !compact);
      }
      if (e.code === 'KeyD' && e.shiftKey) {
        e.preventDefault();
        setShowDebug((prev) => !prev);
      }
      if (e.code === 'KeyI') {
        if (orbitsRef.current && orbitsRef.current.getInfo) {
          const info = orbitsRef.current.getInfo();
          console.log('DEBUG:', { simTime: reactor.simTime?.toFixed(3), speed: spectrumRef.current.speed, ringCount: info.ringCount, rings: info.rings, voice: info.voice, visibleRays: info.rays, visibleRibbons: info.ribbons });
        }
      }
      if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
        const step = e.code === 'BracketLeft' ? -0.1 : 0.1;
        setSpectrum((s) => ({ ...s, speed: clamp(round1(s.speed + step), SPEED_MIN, SPEED_MAX) }));
      }
      if (e.code === 'Minus' || e.code === 'Equal') {
        const step = e.code === 'Minus' ? -0.1 : 0.1;
        setSpectrum((s) => ({ ...s, brightness: clamp(round1(s.brightness + step), BRIGHTNESS_MIN, BRIGHTNESS_MAX) }));
      }
      if (e.code === 'KeyC') {
        setSpectrum((s) => {
          const current = COLOR_PRESETS.findIndex((p) => p.hue === s.hue);
          return { ...s, hue: COLOR_PRESETS[(current + 1) % COLOR_PRESETS.length].hue };
        });
      }
      if (e.code === 'KeyH') {
        setPanelHidden((hidden) => !hidden);
      }
      if (e.code === 'KeyO') {
        const paused = reactor.toggleRingPause();
        console.info(`[ArcReactor] ring motion ${paused ? 'paused' : 'resumed'}`);
      }
      if (e.code === 'KeyI') {
        console.info('[ArcReactor] debug:', reactor.getDebugInfo());
        console.info('[OuterLayer] debug:', JSON.stringify(outerLayer.getInfo()));
        console.info('[DustLayer] debug:', JSON.stringify(dustLayer.getInfo()));
      }
      // R = toggle all rings (arc bands); text inputs are excluded by the guard above.
      if (e.code === 'KeyR') {
        setRingsCfg((prev) => ({ ...prev, ringsEnabled: !prev.ringsEnabled }));
      }
      if (e.code === 'KeyP') {
        const tagName = e.target?.tagName;
        if (
          tagName === 'INPUT' ||
          tagName === 'TEXTAREA' ||
          tagName === 'SELECT' ||
          e.target?.isContentEditable
        ) {
          return;
        }
        setOuterLayerCfg((prev) => ({ ...prev, enabled: !prev.enabled }));
      }
    };
    const onKeyUp = (e) => {
      if (e.code === 'Space' && !callRef.current.supported) audioEngine.setSimulated(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    // 8. Visibility Change (No time jumps)
    const clock = new THREE.Clock();
    const onVisibilityChange = () => {
      if (document.hidden) {
        isTabVisible = false;
      } else {
        isTabVisible = true;
        clock.getDelta();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    // 9. Perf governor (reactor/perfGovernor.js): holds 60 fps by trading bloom size, render resolution and
    // particle count, one locked step at a time. window.__jarvisPerf shows what it is doing.
    let densityK = 1;
    const governor = createPerfGovernor({
      basePixelRatio,
      apply: (lvl, index) => {
        postFX.setPixelRatio(basePixelRatio * lvl.pixelScale);
        postFX.setBloomScale(lvl.bloomScale);
        densityK = lvl.density;
        if (index >= 3) reactor.setQuality('low');
        else if (quality !== 'low') reactor.setQuality('high');
        // From level 2 the glass blur of the HUD panels goes too (index.css .jarvis-lite-fx).
        document.documentElement.classList.toggle('jarvis-lite-fx', index >= 2);
        if (import.meta.env.DEV) console.info('[perf] level', index, lvl, `fps ${governor.state.fps}`);
      },
    });
    {
      const start = governor.current();
      postFX.setPixelRatio(basePixelRatio * start.pixelScale);
      postFX.setBloomScale(start.bloomScale);
      densityK = start.density;
    }
    let hudTimer = 0;
    let lastHudKey = '';
    let lastMeterPct = -1;

    // 10. Animation Loop
    let standbyMix = standbyRef.current ? 1 : 0; // 0 = fully awake, 1 = fully in standby (eased)
    let listenMix = 0; // eased 0..1 strength of the listening pulse
    let listenPhase = 0;
    // Voice drive: user's mic + Jarvis's voice, fast attack / slow release (see ArcReactor.setVoiceDrive).
    const voice = { level: 0, bass: 0, mid: 0, treble: 0 };
    const dollyOffset = new THREE.Vector3();
    const animate = (rafNow = performance.now()) => {
      animationFrameId = requestAnimationFrame(animate);
      if (!isTabVisible) return;
      // Fully asleep (dim, frozen particles): half frame rate, the GPU stays free for Whisper / Ollama.
      governor.setIdle(standbyRef.current && standbyMix >= 1);
      // Frame cap on high-refresh displays + fps measuring; false = this vsync is skipped.
      if (!governor.tick(rafNow)) return;
      gesturePerf.renderFrames += 1; // render FPS for the G-key gesture overlay

      const rawDt = clock.getDelta();
      const dt = Math.min(rawDt, 0.05);
      standbyMix += ((standbyRef.current ? 1 : 0) - standbyMix) * (1 - Math.exp(-dt * 3));
      if (Math.abs(standbyMix - (standbyRef.current ? 1 : 0)) < 0.002) standbyMix = standbyRef.current ? 1 : 0;
      const awake = 1 - standbyMix;
      const pdt = dt * awake; // particle time: 0 in standby, so nothing moves
      // Listening: a slow, subtle breathing of size and glow while Jarvis waits for a command.
      listenMix += ((listeningRef.current ? 1 : 0) - listenMix) * (1 - Math.exp(-dt * 4));
      listenPhase += dt * Math.PI * 2 * 0.7;
      const listenPulse = listenMix * awake * (0.5 + 0.5 * Math.sin(listenPhase));

      // Camera sway: after SWAY_RETURN_DELAY without input, ease back toward a gentle
      // azimuth/polar oscillation around the front view (zoom distance is left to the user)
      const now = performance.now();
      const idleFor = now - lastInteractionTime;
      if (standbyMix < 1 && !isUserInteracting && idleFor > SWAY_RETURN_DELAY) {
        const ramp = Math.min((idleFor - SWAY_RETURN_DELAY) / 1500, 1.0);
        const follow = (1.0 - Math.exp(-dt * 2.0)) * ramp;
        const swayT = (reactor.accumulatedTime / SWAY_PERIOD) * Math.PI * 2;
        const targetTheta = THREE.MathUtils.degToRad(SWAY_AZIMUTH) * Math.sin(swayT);
        const targetPhi = Math.PI / 2 - THREE.MathUtils.degToRad(SWAY_POLAR) * Math.sin(swayT + Math.PI / 3);

        controls.target.lerp(origin, follow);
        swayOffset.copy(camera.position).sub(controls.target);
        swaySpherical.setFromVector3(swayOffset);
        const dTheta = Math.atan2(Math.sin(targetTheta - swaySpherical.theta), Math.cos(targetTheta - swaySpherical.theta));
        swaySpherical.theta += dTheta * follow;
        swaySpherical.phi += (targetPhi - swaySpherical.phi) * follow;
        swaySpherical.makeSafe();
        swayOffset.setFromSpherical(swaySpherical);
        camera.position.copy(controls.target).add(swayOffset);
        camera.lookAt(controls.target);
      }
      controls.update();

      // Update Reactor with the panel's speed / color / brightness
      const spectrumNow = spectrumRef.current;
      // Welcome back boost: quick rise, hold, then a smooth ease back to normal (~2.7 s total).
      let welcomeBoost = 0;
      if (welcomeStartRef.current) {
        const wt = (now - welcomeStartRef.current) / 1000;
        if (wt < 0.25) welcomeBoost = wt / 0.25;
        else if (wt < 1.5) welcomeBoost = 1;
        else if (wt < 2.7) {
          const k = (wt - 1.5) / 1.2;
          welcomeBoost = 1 - k * k * (3 - 2 * k); // smoothstep down
        } else welcomeStartRef.current = 0;
      }
      const speedNow = spectrumNow.speed * (1 + 1.5 * welcomeBoost);
      reactor.setSpeed(speedNow);
      reactor.setRingSettings(ringsCfgRef.current); // ring (arc band) controls live on the reactor
      // Voice command recognized: hue swings toward cyan and eases back over ~500 ms.
      let commandFlash = 0;
      if (commandFlashRef.current) {
        const ct = (now - commandFlashRef.current) / 500;
        if (ct < 1) commandFlash = (1 - ct) * (1 - ct);
        else commandFlashRef.current = 0;
      }
      postFX.setGrade(
        spectrumNow.hue + 150 * commandFlash,
        spectrumNow.brightness *
          (1 - 0.65 * standbyMix) *
          (1 + 0.08 * listenPulse) *
          (1 + 0.35 * welcomeBoost) *
          (1 + 0.4 * commandFlash),
      );
      {
        const js = useJarvisStore.getState();
        const tts = js.speakingSources.tts ? js.audioLevel : 0; // Jarvis's voice (analyser or smooth simulation)
        const ease = (cur, target) => {
          const c = target > cur ? 0.35 : 0.08; // attack / release per 60 fps frame
          return cur + (target - cur) * (1 - Math.pow(1 - c, dt * 60));
        };
        voice.level = ease(voice.level, Math.max(micLevels.level, tts));
        voice.bass = ease(voice.bass, Math.max(micLevels.low, tts * 0.7));
        voice.mid = ease(voice.mid, Math.max(micLevels.mid, tts * 0.85));
        voice.treble = ease(voice.treble, Math.max(micLevels.high, tts * 0.5));
        const k = (spectrumNow.voiceReact ?? 1) * awake; // VOICE REACT slider; nothing in standby
        reactor.setVoiceDrive({ level: voice.level * k, bass: voice.bass * k, mid: voice.mid * k, treble: voice.treble * k, raw: voice.level });
      }
      reactor.update(dt * (1 - 0.75 * standbyMix), camera); // core keeps a slow, calm breathing in standby

      // Hand-gesture move/zoom: ease the hook's smoothed targets onto the reactor so the
      // palm drives its position and the two-hand spread drives its size (all frame-rate independent).
      if (reactor) {
        const hand = gestureValuesRef.current;
        const gPos = gesturePosRef.current;
        const ease = 1 - Math.exp(-10 * dt); // frame-rate independent: k = 1 - e^(-10 dt)
        // Keep the FULL reactor (outer ring radius * scale) inside the camera frustum.
        const d = frameDistance(camera);
        const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * d;
        const halfW = halfH * camera.aspect;
        const edge = FRAME_RADIUS;
        const mX = Math.max(0, halfW - edge * gestureScaleRef.current) * 0.9;
        const mY = Math.max(0, halfH - edge * gestureScaleRef.current) * 0.9;
        const handOn = hand.active && !standbyRef.current; // standby: stay in one place
        gPos.x += ((handOn ? hand.palmX * mX : 0) - gPos.x) * ease;
        gPos.y += ((handOn ? hand.palmY * mY : 0) - gPos.y) * ease;
        gestureScaleRef.current += ((handOn ? hand.scaleTarget : 1) - gestureScaleRef.current) * ease;
        // Move the whole reactor as one piece; the overlay layers mirror the same transform.
        reactorRoot.position.set(gPos.x, gPos.y, 0);
        reactorRoot.scale.setScalar(gestureScaleRef.current * (1 + 0.015 * listenPulse));
        overlayRoot.position.copy(reactorRoot.position);
        overlayRoot.quaternion.copy(reactorRoot.quaternion);
        overlayRoot.scale.copy(reactorRoot.scale);
        orbits?.setRootScale?.(gestureScaleRef.current);
        outerLayer.setRootScale(gestureScaleRef.current);
        dustLayer.setRootScale(gestureScaleRef.current);
      }

      // Orbits: dt is the clamped frame delta times the speed slider. They get
      // the real audio amplitude plus the speaking state for voice-driven spin.
      const t = reactor.getTelemetry();
      const ttsLevel = useJarvisStore.getState().audioLevel; // AnalyserNode volume of Jarvis's voice
      const audioLevel = Math.max(t.level, voiceLevel, ttsLevel);
      const speakingNow = sharedSpeakingRef.current || reactor.mode === 'speaking' || t.uSpeak > 0.05;

      // Outer particle layer: settings come from the ref (never a stale closure).
      // Hue and BRIGHT reach it through the grade pass like everything else.
      const outerNow = outerLayerCfgRef.current;
      outerLayer.setEnabled(outerNow.enabled);
      outerLayer.setBehaviour(outerNow.behaviour);
      outerLayer.setDensity(outerNow.density * densityK); // densityK < 1 only when the perf governor steps down
      outerLayer.setSpeed(outerNow.speed);
      outerLayer.setSizeScale(outerNow.size);
      if (pdt > 0) outerLayer.update(pdt, reactor.simTime, audioLevel, speakingNow, speedNow);

      const dustNow = dustCfgRef.current;
      dustLayer.setEnabled(dustNow.enabled);
      dustLayer.setAmount(dustNow.amount * densityK);
      dustLayer.setSize(dustNow.size);
      dustLayer.setDrift(dustNow.drift);
      dustLayer.setBehaviour(dustNow.behaviour);
      dustLayer.setReactToVoice(dustNow.reactToVoice);
      if (pdt > 0) dustLayer.update(pdt, speakingNow, speedNow);
      const orbitDt = reactor.ringsPaused ? 0 : pdt;
      const voiceK = spectrumNow.voiceReact ?? 1;
      if (orbits?.update && pdt > 0) {
        orbits.update(orbitDt * (1 + voice.mid * voiceK * 2.5), reactor.simTime, audioLevel, t.low, speakingNow, speedNow);
      }
      orbits?.group?.scale.setScalar(1 + voice.treble * voiceK * 0.15);

      // Dynamically adjust bloom strength between idle and speaking
      const bloomTarget =
        BLOOM_STRENGTH_IDLE +
        1.5 * voice.level * voiceK * awake +
        reactor.clickBurstFlash * 0.35;
      postFX.bloomPass.strength =
        bloomTarget * Math.sqrt(spectrumNow.brightness) * (1 - 0.5 * standbyMix) * (1 + 0.12 * listenPulse) * (1 + 0.8 * welcomeBoost);

      // Render through composer. Voice "punch": the camera moves in by up to 0.4 for this frame only, so
      // OrbitControls (the user's own zoom/drag) never sees it.
      const dolly = Math.min(0.6, voice.level * voiceK * awake * 0.4);
      if (dolly > 0.001) {
        dollyOffset.copy(camera.position).sub(controls.target).setLength(dolly);
        camera.position.sub(dollyOffset);
      }
      postFX.composer.render();
      if (dolly > 0.001) camera.position.add(dollyOffset);

      // HUD: the level bar is written straight to the DOM (no React render); the text blocks update at most
      // 4x a second and only when a shown value changed; the debug block only while it is open (Shift+D).
      if (infoOnRef.current && hudMeterRef.current) {
        const pct = Math.round(Math.min(1, voice.level) * 100);
        if (pct !== lastMeterPct) {
          lastMeterPct = pct;
          hudMeterRef.current.style.width = `${pct}%`;
        }
      }
      hudTimer += dt;
      if (hudTimer >= 0.25) {
        hudTimer = 0;
        if (infoOnRef.current) {
          const key = `${t.stability}|${t.output}|${t.isPulseActive ? 1 : 0}|${t.isSpeaking ? 1 : 0}`;
          if (key !== lastHudKey) {
            lastHudKey = key;
            hudApiRef.current?.({ stability: t.stability, output: t.output, pulseDetected: t.isPulseActive, isSpeaking: t.isSpeaking });
          }
        }
        if (showDebugRef.current) {
          setDebugData({
            state: t.uSpeak > 0.4 ? 'SPEAKING' : 'IDLE',
            uSpeak: t.uSpeak,
            level: t.level,
            low: t.low,
            mid: t.mid,
            high: t.high,
            peak: t.peak,
          });
        }
      }
      governor.endFrame();
    };

    animate();

    // 11. Resize Handler
    const handleResize = () => {
      if (!container) return;
      width = window.innerWidth;
      height = window.innerHeight;

      // Keep the framing: scale the current camera distance by the change in frame distance
      const oldFrame = frameDistance(camera);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      const offset = camera.position.clone().sub(controls.target);
      const newLength = clamp(
        offset.length() * (frameDistance(camera) / oldFrame),
        controls.minDistance,
        controls.maxDistance
      );
      camera.position.copy(controls.target).add(offset.setLength(newLength));

      renderer.setSize(width, height);
      // Same resolution the perf governor chose (renderer + composer buffers stay in step).
      postFX.setPixelRatio(basePixelRatio * governor.state.pixelScale);
      postFX.resize(width, height);
    };

    window.addEventListener('resize', handleResize);

    // 12. Complete Cleanup
    return () => {
      cancelAnimationFrame(animationFrameId);
      document.documentElement.classList.remove('jarvis-lite-fx');
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('visibilitychange', onVisibilityChange);

      controls.removeEventListener('start', onControlsStart);
      controls.removeEventListener('end', onControlsEnd);
      controls.dispose();

      if (audioTapRef) audioTapRef.current = null; // the welcome clip plays without the analyser now
      audioEngine.dispose();
      reactor.dispose();
      if (orbits && typeof orbits.dispose === 'function') {
        orbits.dispose();
      }
      if (outerLayerRef.current && typeof outerLayerRef.current.dispose === 'function') {
        outerLayerRef.current.dispose();
      }
      outerLayerRef.current = null;
      dustLayer.dispose();
      orbitsRef.current = null;
      overlayPass.dispose?.();
      overlayScene.clear();
      postFX.dispose();

      // Safety net for anything not owned by reactor/orbits: free GPU buffers and textures.
      scene.traverse((obj) => {
        obj.geometry?.dispose?.();
        const materials = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
        materials.forEach((material) => {
          Object.values(material).forEach((value) => value?.isTexture && value.dispose());
          material.dispose();
        });
      });
      scene.clear();
      renderer.renderLists.dispose();
      renderer.dispose();
      // Release the WebGL context now instead of waiting for GC, so view switching can't pile them up.
      renderer.forceContextLoss();

      if (renderer.domElement && renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
    };
  }, [audioLevels, mode, scale, quality]);

  useEffect(() => {
    if (!SHOW_PARTICLES) return;
    orbitsRef.current?.setColors?.(
      hueHex(spectrum.hue, 1, 0.55),
      hueHex(spectrum.hue + 16, 1, 0.68)
    );
  }, [spectrum.hue]);

  useEffect(() => {
    if (!SHOW_PARTICLES) return;
    orbitsRef.current?.setBrightness?.(spectrum.brightness);
  }, [spectrum.brightness]);

  // Handle Microphone Connect Button
  const handleToggleMic = async () => {
    if (!audioEngineRef.current) return;
    if (micActive) {
      audioEngineRef.current.dispose();
      setMicActive(false);
      setMicError(null);
    } else {
      const res = await audioEngineRef.current.connectMic();
      if (res.success) {
        setMicActive(true);
        setMicError(null);
      } else {
        setMicActive(false);
        setMicError(res.error || 'Microphone unavailable.');
        setTimeout(() => setMicError(null), 4000);
      }
    }
  };

  return (
    <div className="reactor-container" ref={containerRef}>
      {/* Corner HUD blocks: their own small component, so telemetry ticks never re-render the whole reactor page. */}
      <HudCorners apiRef={hudApiRef} meterRef={hudMeterRef} infoOn={infoOn} />

      {/* REACTOR SPECTRUM panel: tabs, presets, compact pill (reactor/SpectrumPanel.jsx) */}
      <SpectrumPanel
        settings={settings}
        onChange={updateGroup}
        onPreset={(name) => setSettings((s) => applyPreset(s, name))}
        onReset={() => setSettings((s) => ({ ...cloneDefaults(), ui: { ...DEFAULTS.ui, tab: s.ui.tab } }))}
      />

      {/* EN-IN and BARGE-IN live in the top bar beside DASHBOARD [D] (same state, portalled there) */}
      {call.supported && headerSlots?.left
        ? createPortal(
            <button
              type="button"
              className="view-toggle view-toggle--chip is-on" /* a selector showing its value: always filled */
              onClick={() => call.setLang(call.lang === 'en-IN' ? 'hi-IN' : 'en-IN')}
              title="Speech recognition language (applies from the next sentence)"
              aria-label={`Speech language: ${call.lang === 'en-IN' ? 'English (India)' : 'Hindi'}. Switch`}
            >
              <Languages className="chip-icon" size={13} aria-hidden="true" />
              <span className="chip-full">{call.lang === 'en-IN' ? 'EN-IN' : 'HI-IN'}</span>
              <span className="chip-short">{call.lang === 'en-IN' ? 'EN' : 'HI'}</span>
            </button>,
            headerSlots.left,
          )
        : null}
      {call.supported && headerSlots?.right
        ? createPortal(
            <button
              type="button"
              className={`view-toggle view-toggle--chip ${call.bargeIn ? 'is-on' : ''}`}
              onClick={() => call.setBargeIn(!call.bargeIn)}
              aria-pressed={call.bargeIn}
              title="Barge-in: talking over Jarvis cuts him off. Turn it off if his own voice from the speakers keeps interrupting him."
            >
              <Ear className="chip-icon" size={13} aria-hidden="true" />
              <span className="chip-full">BARGE-IN {call.bargeIn ? 'ON' : 'OFF'}</span>
              <span className="chip-short">BARGE</span>
            </button>,
            headerSlots.right,
          )
        : null}

      {headerSlots?.info
        ? createPortal(
            <button
              type="button"
              className={`view-toggle view-toggle--chip ${infoOn ? 'is-on' : ''}`}
              onClick={toggleInfo}
              aria-pressed={infoOn}
              aria-label={`Corner info ${infoOn ? 'on' : 'off'}`}
              title={`Show / hide the MARK VII title and the telemetry block [N]`}
            >
              {infoOn ? <Eye size={13} aria-hidden="true" /> : <EyeOff size={13} aria-hidden="true" />}
              <span className="chip-full">{infoOn ? 'INFO ON' : 'INFO OFF'}</span>
            </button>,
            headerSlots.info,
          )
        : null}

      {headerSlots?.spectrum
        ? createPortal(
            <button
              type="button"
              className={`view-toggle view-toggle--chip ${settings.ui.hidden ? '' : 'is-on'}`}
              onClick={() => setPanelHidden((hidden) => !hidden)}
              aria-pressed={!settings.ui.hidden}
              aria-label={`Reactor spectrum panel ${settings.ui.hidden ? 'off' : 'on'}`}
              title="Show / hide the REACTOR SPECTRUM panel [H]"
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span className="chip-full">{settings.ui.hidden ? 'SPECTRUM OFF' : 'SPECTRUM ON'}</span>
            </button>,
            headerSlots.spectrum,
          )
        : null}

      {/* Call status: THINKING / JARVIS SPEAKING + live transcript */}
      <div className="hud-voice" role="status" aria-live="polite">
        <div className="hud-voice__row">
          {/* Status text; no badge while the call is listening (the reactor's own reaction shows that).
              No THINKING badge either: "thinking" is shown once, by the TaskPill (App.jsx). */}
          {call.inCall && (call.phase === 'listening' || call.phase === 'thinking') || (!call.inCall && chatWaiting) ? null : (
            <span className={`hud-voice__state ${call.phase === 'speaking' || jarvisTalking ? 'is-talking' : ''}`}>
              {!call.supported
                ? 'VOICE NEEDS CHROME OR EDGE'
                : call.inCall
                ? { speaking: `${NAME} SPEAKING` }[call.phase] ?? 'CONNECTING'
                : jarvisTalking
                ? `${NAME} SPEAKING`
                : `STANDBY · CLAP TWICE, SAY '${wakeCommand.toUpperCase()}' OR PRESS SPACE`}
            </span>
          )}
        </div>
        {!voiceUnlocked && ttsSupported() ? (
          <p className="hud-voice__unlock">CLICK ANYWHERE TO ENABLE VOICE</p>
        ) : null}
        {!call.supported ? (
          // No SpeechRecognition (e.g. Firefox): type to Jarvis instead; he still answers aloud.
          <form
            className="hud-voice__type"
            onSubmit={(e) => {
              e.preventDefault();
              const text = typed.trim();
              if (!text) return;
              setTyped('');
              void ask(text);
            }}
          >
            <input
              className="hud-voice__input"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={`Type to ${assistantName}…`}
              maxLength={4000}
              aria-label={`Message ${assistantName}`}
            />
            <button type="submit" className="hud-voice__lang" disabled={!typed.trim() || chatWaiting}>
              SEND
            </button>
          </form>
        ) : null}
        {call.phase === 'listening' ? (
          call.interim ? <p className="hud-voice__text">{call.interim}</p> : null
        ) : heard && (chatWaiting || chatStreaming || jarvisTalking) ? (
          <>
            <p className="hud-voice__text hud-voice__text--you">YOU: {heard}</p>
            {lastReply && !chatWaiting ? <p className="hud-voice__text">{NAME}: {lastReply.replace(/\[(?:MOCK REPLY|OFFLINE MOCK)[^\]]*\]\s*/, '')}</p> : null}
          </>
        ) : null}
      </div>

      {/* Bottom right: START CALL / END CALL (+ call timer); without speech recognition it keeps the mic-level toggle. */}
      {call.supported ? (
        <button
          type="button"
          className={`hud-mic-btn hud-call-btn ${call.inCall ? 'is-live' : ''}`}
          onClick={call.toggle}
          title={call.inCall ? `${NAME} ON: sunta hai, baat karta hai aur kaam karta hai. Band karne ke liye dabao, SPACE dabao ya "${closeCommand}" bolo.` : `${NAME} ON karo: normal baat bhi, aur "spotify pe gana chalao" jaise kaam bhi (ya SPACE dabao)`}
          aria-pressed={call.inCall}
        >
          <div className="hud-mic-dot" />
          <span>{call.inCall ? `${NAME} ON` : `${NAME} OFF`}</span>
          {call.inCall ? <span className="hud-call-btn__time">{callTime}</span> : null}
        </button>
      ) : (
        <button
          className={`hud-mic-btn ${micActive ? 'active' : ''}`}
          onClick={handleToggleMic}
          title="Toggle Microphone"
        >
          <div className="hud-mic-dot" />
          <span>{micActive ? 'MIC ACTIVE' : 'CONNECT MIC'}</span>
        </button>
      )}

      {/* Popup-blocked fallback only; what Jarvis is doing is the one-line TaskPill (App.jsx) */}
      {commands.blocked ? (
        <div className="hud-cmd" role="status" aria-live="polite">
          <div className="hud-cmd__blocked">
            <button type="button" className="hud-cmd__open" onClick={commands.openBlocked}>
              Click to open {commands.blocked.label}
            </button>
            <button type="button" className="hud-cmd__dismiss" onClick={commands.dismissBlocked} aria-label="Dismiss">
              ×
            </button>
          </div>
        </div>
      ) : null}

      {/* Mic Permission / voice input error message */}
      {micError || call.error ? <div className="hud-mic-error">⚠ {micError || call.error}</div> : null}

      {/* Corner webcam preview + GESTURE ON/OFF toggle (components/GesturePreview.jsx) */}
      <GesturePreview buttonSlot={headerSlots?.gesture} />

      {/* Debug Overlay (Toggled with SHIFT+D) */}
      {showDebug && (
        <div className="hud-debug-overlay">
          <div className="hud-debug-header">
            <span>AUDIO DEBUG</span>
            <span>[{debugData.state}]</span>
          </div>
          <div className="hud-debug-row">
            <span>uSpeak:</span>
            <span>{debugData.uSpeak}</span>
          </div>
          <div className="hud-debug-row">
            <span>Level:</span>
            <div className="hud-debug-bar">
              <div
                className="hud-debug-fill"
                style={{ width: `${Math.round(debugData.level * 100)}%` }}
              />
            </div>
            <span>{debugData.level}</span>
          </div>
          <div className="hud-debug-row">
            <span>Low (Bass):</span>
            <div className="hud-debug-bar">
              <div
                className="hud-debug-fill"
                style={{ width: `${Math.round(debugData.low * 100)}%` }}
              />
            </div>
            <span>{debugData.low}</span>
          </div>
          <div className="hud-debug-row">
            <span>Mid:</span>
            <div className="hud-debug-bar">
              <div
                className="hud-debug-fill"
                style={{ width: `${Math.round(debugData.mid * 100)}%` }}
              />
            </div>
            <span>{debugData.mid}</span>
          </div>
          <div className="hud-debug-row">
            <span>High:</span>
            <div className="hud-debug-bar">
              <div
                className="hud-debug-fill"
                style={{ width: `${Math.round(debugData.high * 100)}%` }}
              />
            </div>
            <span>{debugData.high}</span>
          </div>
          <div className="hud-debug-row">
            <span>Peak Onset:</span>
            <span className={debugData.peak ? 'hud-debug-peak' : ''}>
              {debugData.peak ? 'TRIGGERED' : '---'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
