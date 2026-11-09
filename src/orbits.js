import * as THREE from 'three';
import { SHOW_PARTICLES } from './config/reactorFlags';

export const OUTER_RING_RADIUS = 7.5;

const additive = {
  transparent: true,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
  depthTest: false,
};

const clamp01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));

function createTightSprite() {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,220,150,0.6)');
  grad.addColorStop(0.5, 'rgba(255,150,60,0.25)');
  grad.addColorStop(1, 'rgba(255,150,60,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function gaussian() {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

function buildRingGeometry(radius, count) {
  const positions = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const seeds = new Float32Array(count);
  const phases = new Float32Array(count);
  const colors = new Float32Array(count * 3);
  
  const bandWidth = 0.05;
  const thickness = 0.02;
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const r = radius + (Math.random() - 0.5) * radius * bandWidth * 2;
    const ySpread = (Math.random() - 0.5) * radius * thickness;
    
    positions[i * 3] = Math.cos(angle) * r;
    positions[i * 3 + 1] = ySpread;
    positions[i * 3 + 2] = Math.sin(angle) * r;
    
    const rnd = Math.random();
    if (rnd < 0.9) {
      sizes[i] = 1.2 + Math.random() * 0.6;
    } else {
      sizes[i] = 1.8 + Math.random() * 0.4;
    }
    
    seeds[i] = Math.random();
    phases[i] = Math.random() * Math.PI * 2;
    
    colors[i * 3] = 1.0;
    colors[i * 3 + 1] = 0.5 + Math.random() * 0.3;
    colors[i * 3 + 2] = 0.1 + Math.random() * 0.2;
  }
  
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('size', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('seed', new THREE.BufferAttribute(seeds, 1));
  geo.setAttribute('phase', new THREE.BufferAttribute(phases, 1));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

// Three rings on three fixed axes
const RING_CONFIG = {
  rings: [
    { name: 'A', axis: 'y', radius: 2.3, dir: 1, base: 0.18, k: 3.0, plane: 'xz' },
    { name: 'B', axis: 'z', radius: 2.1, dir: -1, base: 0.12, k: 2.0, plane: 'xy' },
    { name: 'C', axis: 'x', radius: 2.5, dir: 1, base: 0.15, k: 4.0, plane: 'yz' },
  ]
};

// Per-frame voice smoothing (attack/release), normalised for variable dt
const VOICE_ATTACK = 0.12;
const VOICE_RELEASE = 0.04;
const SPEAK_BRIGHTNESS_GAIN = 0.15;
const SPEAK_RADIUS_GAIN = 0.03;

export function createOrbits(renderer) {
  if (!SHOW_PARTICLES) {
    const group = new THREE.Group();
    group.name = 'ReactorOrbits';
    let disposed = false;
    const noop = () => {};
    return {
      group,
      update: noop,
      setColors: noop,
      setBrightness: noop,
      setRootScale: noop,
      dispose: () => { if (disposed) return; disposed = true; if (group.parent) group.parent.remove(group); group.clear(); },
      getInfo: () => ({ ringCount: 0, voice: 0, rings: [] }),
    };
  }
  const group = new THREE.Group();
  group.name = 'ReactorOrbits';
  // tilt the whole system so all three rings are seen as ellipses
  group.rotation.set(THREE.MathUtils.degToRad(22), THREE.MathUtils.degToRad(18), 0);
  const R = 3.0;
  const spriteTex = createTightSprite();
  
  let disposed = false;
  let voice = 0;
  const rings = [];
  const angles = { A: 0, B: 0, C: 0 };
  RING_CONFIG.rings.forEach((cfg) => {
    const geo = buildRingGeometry(cfg.radius * R, 1800);
    // Bake each ring's fixed orientation into its geometry so the pivot only
    // ever rotates on that ring's own axis.
    if (cfg.plane === 'xy') geo.rotateX(Math.PI / 2);
    else if (cfg.plane === 'yz') geo.rotateZ(-Math.PI / 2);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uLevel: { value: 0 },
        uVoice: { value: 0 },
        uBrightness: { value: 1 },
        uBaseSize: { value: 1.2 },
        uRootScale: { value: 1 }, // reactorRoot zoom: dots keep their size relative to the core
      },
      vertexShader: `
        attribute float size;
        attribute float seed;
        attribute float phase;
        attribute vec3 color;
        
        uniform float uTime;
        uniform float uPixelRatio;
        uniform float uLevel;
        uniform float uBrightness;
        uniform float uBaseSize;
        uniform float uRootScale;
        
        varying vec3 vColor;
        varying float vAlpha;
        
        void main() {
          vColor = color;
          float twinkle = 0.25 + 0.35 * sin(uTime * (2.0 + seed * 3.0 + uLevel * 4.0) + phase);
          vAlpha = 0.35 + 0.25 * twinkle;
          
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          float distFactor = 300.0 / max(-mvPosition.z, 0.1);
          gl_PointSize = clamp(size * uPixelRatio * distFactor * (uBaseSize + uLevel * 0.3) * uRootScale, 1.0, 4.0 * uRootScale);
        }
      `,
      fragmentShader: `
        uniform sampler2D map;
        uniform float uVoice;
        varying vec3 vColor;
        varying float vAlpha;
        
        void main() {
          vec2 uv = gl_PointCoord - vec2(0.5);
          float dist = length(uv);
          if (dist > 0.5) discard;
          float falloff = exp(-dist * dist * 8.0);
          vec3 color = vColor * (1.0 + uVoice * ${SPEAK_BRIGHTNESS_GAIN.toFixed(2)});
          gl_FragColor = vec4(color, falloff * vAlpha * (0.3 + 0.3));
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    mat.map = spriteTex;
    const points = new THREE.Points(geo, mat);
    const pivot = new THREE.Group();
    pivot.name = cfg.name;
    pivot.add(points);
    rings.push({ pivot, points, geo, mat, config: cfg, angle: angles[cfg.name] || 0 });
    group.add(pivot);
  });

  const setColors = (primaryHex, highlightHex) => {
    rings.forEach((ring, idx) => {
      const c = new THREE.Color(primaryHex);
      const colors = ring.geo.attributes.color.array;
      for (let i = 0; i < colors.length; i += 3) {
        colors[i] = c.r;
        colors[i + 1] = c.g * (0.6 - idx * 0.05);
        colors[i + 2] = c.b * (0.2 - idx * 0.02);
      }
      ring.geo.attributes.color.needsUpdate = true;
    });
  };

  const setBrightness = (value) => {
    const brightness = Number(value);
    rings.forEach((ring, idx) => {
      ring.mat.uniforms.uBrightness.value = Math.max(0, brightness);
    });
  };

  const update = (dt, simTime, level = 0, low = 0, speaking = false, speedSlider = 1.0) => {
    if (disposed) return;
    const step = Math.min(Math.max(Number(dt) || 0, 0), 0.1);
    const time = Number.isFinite(simTime) ? simTime : 0;
    const audioLevel = clamp01(level);

    // Real amplitude when present, otherwise the speaking boolean. Attack is
    // quicker than release so speech kicks in fast and eases back out.
    const targetVoice = (speaking || audioLevel > 0.01) ? Math.max(audioLevel, speaking && audioLevel < 0.6 ? 0.6 : audioLevel) : 0;
    const rateV = targetVoice > voice ? VOICE_ATTACK : VOICE_RELEASE;
    const alphaV = 1 - Math.pow(1 - rateV, step * 60);
    voice += (targetVoice - voice) * alphaV;

    const speed = Number.isFinite(speedSlider) ? speedSlider : 1.0;

    // Particle orbit rings: constant slow per-ring spin in their own direction,
    // with the voice-driven spin gain. (Ring show/hide & behaviours live on the
    // arc bands inside ArcReactor, not here.)
    rings.forEach((ring) => {
      const cfg = ring.config;
      const baseSpeed = cfg.base !== undefined ? cfg.base : 0.15;
      const dir = cfg.dir !== undefined ? cfg.dir : 1;
      const voiceGain = 1 + voice * (cfg.k !== undefined ? cfg.k : 2.0);
      angles[cfg.name] += baseSpeed * speed * dir * voiceGain * step;
      ring.angle = angles[cfg.name];
      ring.pivot.rotation[cfg.axis] = ring.angle;

      ring.mat.uniforms.uTime.value = time;
      ring.mat.uniforms.uLevel.value = voice;
      ring.mat.uniforms.uVoice.value = voice;
      ring.mat.uniforms.uBrightness.value = 1 + SPEAK_BRIGHTNESS_GAIN * voice;
    });
  };

  const setRootScale = (s) => {
    const v = Math.max(0.01, Number(s) || 1);
    rings.forEach((ring) => {
      ring.mat.uniforms.uRootScale.value = v;
    });
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (spriteTex) spriteTex.dispose();
    rings.forEach((ring) => {
      if (ring.geo) ring.geo.dispose();
      if (ring.mat) ring.mat.dispose();
    });
    group.clear();
    if (group.parent) group.parent.remove(group);
  };

  return {
    group,
    update,
    setColors,
    setBrightness,
    setRootScale,
    dispose,
    getInfo: () => ({
      ringCount: rings.length,
      voice: Number(voice.toFixed(3)),
      rings: rings.map((ring) => ({
        axis: ring.config.axis,
        plane: ring.config.plane,
        radius: ring.config.radius,
        angle: Number(ring.angle.toFixed(3)),
        speedMult: 1,
      })),
    }),
  };
}
