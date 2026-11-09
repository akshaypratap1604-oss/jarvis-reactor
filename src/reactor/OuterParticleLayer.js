import * as THREE from 'three';
import { SPHERE_RADIUS } from '../ArcReactor.js';

/**
 * ============================================================================
 * OUTER PARTICLE LAYER
 * ============================================================================
 * A round, gyroscope-like shell of thin dotted bands around the core, from
 * 1.15x to 2.2x the core radius. Each band is a circle around its OWN random
 * axis (axes uniform over the sphere), so the bands cross and the shell reads
 * as round from every camera angle. Soft round dots plus ~5% hard-edged
 * square sparkles that twinkle, clusters and gaps along each band, a few strays.
 *
 * Motion is on the GPU: each particle orbits its band's axis in the vertex
 * shader (Rodrigues rotation by uPhase * band speed). The CPU only integrates
 * the phase, eases a few uniforms and drifts the whole group slowly.
 *
 * Colour: drawn in the reactor's base orange/gold. Reactor.jsx renders this
 * layer after bloom but before the colour-grade pass, so presets, the hue
 * slider and BRIGHT apply to it without tinting here (that would double-shift).
 *
 * Density: geometry is built once at MAX_DENSITY capacity in shuffled order,
 * so drawing the first N particles is a uniform random subset; the slider only
 * changes the draw range.
 * ============================================================================
 */

export const MIN_DENSITY = 0.3;
export const MAX_DENSITY = 1.5;
export const SPEED_SCALE_MIN = 0.2;
export const SPEED_SCALE_MAX = 3.0;

const CORE_RADIUS = SPHERE_RADIUS;
const INNER_RADIUS = CORE_RADIUS * 1.15;
const OUTER_RADIUS = CORE_RADIUS * 2.2;

const BAND_COUNT_RANGE = [22, 26]; // picked at random per page load
const DEFAULT_DOTS = 16000; // at density 1.0
const DEFAULT_SQUARES = 840; // ~5% of all band particles
const STRAY_FRACTION = 0.02; // of all particles, just outside the shell
const LOW_END_SCALE = 0.5;

const DOT_SIZE_PX = [1.5, 2.5];
const SQUARE_SIZE_PX = [3.0, 5.0];
const BAND_SPEED = [0.03, 0.15]; // rad/s at speed 1.0, random sign per band
const GROUP_DRIFT = { y: 0.018, xAmp: 0.12, xRate: 0.05 }; // slow drift of the whole shell
const SPEAK_SPEED_GAIN = 1.0; // orbit speed eases up to 2x while speaking
const SPEAK_ATTACK = 2.5; // per second
const SPEAK_RELEASE = 1.2;
const FADE_RATE = 1.8; // toggle fade, per second (~0.55s in or out)
const RIPPLE_HZ = 0.75; // ripples per second, inner band to outer band
// Default camera distance (frameDistance in Reactor.jsx): points keep their pixel
// size there and scale gently with zoom and depth.
const REFERENCE_DISTANCE = 19;

// Depth fade: particles on the far side of the shell shrink and dim to 40%.
const DEPTH_FADE_MIN = 0.4;

const BEHAVIOURS = { STEADY: 0, WAVE: 1, RANDOM: 2 };

// Base palette (hue ~25deg, the reactor's base hue).
const DOT_DEEP = new THREE.Color('#ff6814');
const DOT_GOLD = new THREE.Color('#ffc04a');
const SQUARE_GOLD = new THREE.Color('#ffe2a0');

const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const gaussian = () => {
  // Box-Muller, clamped so a rare outlier can't leave the band
  const u = 1 - Math.random();
  const v = Math.random();
  return Math.max(-2.5, Math.min(2.5, Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)));
};

/** Uniformly distributed unit vector on the sphere. */
function randomAxis() {
  const z = rand(-1, 1);
  const phi = rand(0, Math.PI * 2);
  const s = Math.sqrt(1 - z * z);
  return new THREE.Vector3(s * Math.cos(phi), s * Math.sin(phi), z);
}

/** Orthonormal basis (u, v) spanning the plane perpendicular to n. */
function planeBasis(n) {
  const helper = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(n, helper).normalize();
  const v = new THREE.Vector3().crossVectors(n, u);
  return { u, v };
}

function isLowEndDevice() {
  const cores = navigator.hardwareConcurrency || 8;
  const memory = navigator.deviceMemory || 8;
  return cores <= 4 || memory <= 4;
}

/** Uneven, sorted band radii, each band with its own axis and look. */
function makeBands(count) {
  const bands = [];
  for (let i = 0; i < count; i++) {
    const t = Math.min(1, Math.max(0, (i + rand(-0.38, 0.38)) / (count - 1)));
    // A few faint dotted lines, most medium, a few dense and bright.
    const roll = Math.random();
    const kind = roll < 0.34 ? 'faint' : roll < 0.86 ? 'normal' : 'dense';
    const axis = randomAxis();
    bands.push({
      radius: INNER_RADIUS + (OUTER_RADIUS - INNER_RADIUS) * t,
      width: kind === 'dense' ? rand(0.06, 0.12) : kind === 'faint' ? rand(0.008, 0.02) : rand(0.02, 0.06),
      weight: kind === 'dense' ? 2.2 : kind === 'faint' ? 0.3 : 1.0,
      bright: kind === 'dense' ? 1.0 : kind === 'faint' ? 0.22 : 0.6,
      axis,
      ...planeBasis(axis),
      speed: rand(BAND_SPEED[0], BAND_SPEED[1]) * (Math.random() < 0.5 ? -1 : 1),
      // Clusters and gaps along the band: a few sine harmonics of the angle.
      noise: [1, 2, 3].map(() => ({ k: Math.floor(rand(2, 9)), phase: rand(0, Math.PI * 2), amp: rand(0.15, 0.4) })),
    });
  }
  return bands.sort((a, b) => a.radius - b.radius);
}

function sampleAngle(band) {
  // Rejection sampling against the band's cluster pattern.
  for (let tries = 0; tries < 12; tries++) {
    const a = Math.random() * Math.PI * 2;
    let density = 0.55;
    for (const n of band.noise) density += n.amp * Math.sin(n.k * a + n.phase);
    if (Math.random() < Math.max(0.04, Math.min(1, density))) return a;
  }
  return Math.random() * Math.PI * 2;
}

function pickBand(bands, totalWeight) {
  let r = Math.random() * totalWeight;
  for (let i = 0; i < bands.length; i++) {
    r -= bands[i].weight;
    if (r <= 0) return i;
  }
  return bands.length - 1;
}

const vertexShader = /* glsl */ `
  attribute vec3 aAxis;    // unit axis this particle orbits (its band's normal)
  attribute float aBand;
  attribute float aSeed;
  attribute float aType;   // 0 dot, 1 square sparkle, 2 stray dot
  attribute float aSize;   // px before pixel ratio
  attribute float aBright;
  attribute float aSpeed;  // signed rad/s at speed 1

  uniform float uTime;       // seconds, for twinkle and waves
  uniform float uPhase;      // integrated orbit time, so speed changes never jump
  uniform float uPixelRatio;
  uniform float uRootScale;  // reactorRoot zoom
  uniform float uFade;       // layer on/off fade
  uniform float uSpeak;      // eased 0..1 speaking envelope
  uniform float uAudio;      // eased 0..1 audio level
  uniform float uRipple;     // ripple clock, advances while speaking
  uniform float uBehaviour;  // 0 steady, 1 wave, 2 random
  uniform float uInner;
  uniform float uOuter;
  uniform float uRefDist;
  uniform float uSizeScale;  // PARTICLE SIZE slider (0.5..2)
  uniform float uDepthMin;   // size/opacity on the far side of the shell

  varying float vAlpha;
  varying float vType;
  varying float vMix;

  float hash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }

  void main() {
    float speed = aSpeed;
    if (uBehaviour > 1.5) {
      // RANDOM: each band gets its own multiplier, some reversed
      speed *= mix(0.3, 2.2, hash(aBand + 7.0)) * (hash(aBand + 3.0) > 0.7 ? -1.0 : 1.0);
    }
    float ang = uPhase * speed;
    if (uBehaviour > 0.5 && uBehaviour < 1.5) {
      // WAVE: bands sway back and forth in a travelling wave
      ang += 0.35 * sin(uTime * 0.7 - aBand * 0.55);
    }

    // Orbit around the band's own axis (Rodrigues rotation).
    float c = cos(ang);
    float s = sin(ang);
    vec3 p = position * c + cross(aAxis, position) * s + aAxis * dot(aAxis, position) * (1.0 - c);

    // Speaking ripple: a bright front travelling from the inner band to the outer one.
    float rn = clamp((length(position) - uInner) / (uOuter - uInner), 0.0, 1.2);
    float front = fract(uRipple) * 1.3 - 0.15;
    float wave = exp(-pow((rn - front) * 7.0, 2.0)) * uSpeak;
    p *= 1.0 + 0.022 * wave;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;

    // Depth fade: compare this particle's view depth with the shell centre's,
    // 1.0 on the near side down to uDepthMin on the far side.
    float centreDepth = -(modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).z;
    float shellRadius = uOuter * length(modelViewMatrix[0].xyz);
    float depthT = clamp((-mv.z - centreDepth) / max(0.001, shellRadius) * 0.5 + 0.5, 0.0, 1.0);
    float depthFade = mix(1.0, uDepthMin, depthT);

    // Gentle size attenuation around the default framing; never collapses to 0.
    float atten = clamp(uRefDist / max(0.001, -mv.z), 0.6, 1.8);
    gl_PointSize = max(1.0, aSize * uSizeScale * uPixelRatio * uRootScale * atten * depthFade * (1.0 + 0.3 * wave));

    // Squares twinkle (faster and stronger while speaking); dots shimmer a little.
    float rate = mix(1.5, 5.0, aSeed) * (1.0 + uSpeak);
    float tw = 0.5 + 0.5 * sin(uTime * rate + aSeed * 61.0);
    float twinkle = aType > 0.5 && aType < 1.5 ? mix(0.15, 1.0, tw * tw) : 0.82 + 0.18 * tw;

    float speakGain = 1.0 + 0.45 * uSpeak + 0.35 * uAudio + 1.4 * wave;
    vAlpha = aBright * twinkle * speakGain * uFade * depthFade;
    vType = aType;
    vMix = aSeed;
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uDeep;
  uniform vec3 uGold;
  uniform vec3 uSquare;

  varying float vAlpha;
  varying float vType;
  varying float vMix;

  void main() {
    vec3 color;
    float a;
    if (vType > 0.5 && vType < 1.5) {
      // Hard-edged square sparkle: the whole point sprite, no falloff.
      color = uSquare;
      a = 1.0;
    } else {
      // Small soft round dot: bright centre, smooth falloff to the edge.
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5) discard;
      a = 1.0 - smoothstep(0.12, 0.5, d);
      color = mix(uDeep, uGold, vMix);
    }
    gl_FragColor = vec4(color, a * vAlpha);
  }
`;

export class OuterParticleLayer {
  constructor(options = {}) {
    this.group = new THREE.Group();
    this.group.name = 'OuterParticleLayer';
    const scale = options.scale !== undefined ? options.scale : 1;
    this.group.scale.setScalar(scale);

    this.enabled = true;
    this.behaviour = 'STEADY';
    this.speakBehaviour = 'NONE';
    this.density = 1.0;
    this.speed = 1.0;
    this._phase = 0;
    this._time = 0;
    this._ripple = 0;
    this._speak = 0;
    this._audio = 0;
    this._audioTarget = 0;
    this._fade = 1;
    this._speedMult = 1;

    const countScale = (options.lowEnd ?? isLowEndDevice()) ? LOW_END_SCALE : 1;
    const bandCount = Math.max(
      BAND_COUNT_RANGE[0],
      Math.min(BAND_COUNT_RANGE[1], options.bandCount || Math.round(rand(BAND_COUNT_RANGE[0], BAND_COUNT_RANGE[1]))),
    );
    this._build(
      bandCount,
      Math.round((options.dots || DEFAULT_DOTS) * countScale),
      Math.round((options.squares || DEFAULT_SQUARES) * countScale),
    );
    this.setDensity(1.0);
  }

  _build(bandCount, dotsAtDefault, squaresAtDefault) {
    const bands = makeBands(bandCount);
    const totalWeight = bands.reduce((s, b) => s + b.weight, 0);
    const dots = Math.round(dotsAtDefault * MAX_DENSITY);
    const squares = Math.round(squaresAtDefault * MAX_DENSITY);
    const strays = Math.round((dots + squares) * STRAY_FRACTION);
    const total = dots + squares + strays;

    const position = new Float32Array(total * 3);
    const aAxis = new Float32Array(total * 3);
    const aBand = new Float32Array(total);
    const aSeed = new Float32Array(total);
    const aType = new Float32Array(total);
    const aSize = new Float32Array(total);
    const aBright = new Float32Array(total);
    const aSpeed = new Float32Array(total);

    // Shuffled slot order so any prefix [0, N) is a uniform random subset (density).
    const order = Array.from({ length: total }, (_, i) => i);
    for (let i = total - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }

    const pos = new THREE.Vector3();
    for (let n = 0; n < total; n++) {
      const slot = order[n];
      const type = n < dots ? 0 : n < dots + squares ? 1 : 2;
      let axis;
      let speed;
      let bandIndex;
      if (type === 2) {
        // Sparse strays just outside the shell, each on its own slow orbit.
        bandIndex = bandCount;
        axis = randomAxis();
        const { u, v } = planeBasis(axis);
        const r = rand(OUTER_RADIUS * 1.02, OUTER_RADIUS * 1.2);
        const a = rand(0, Math.PI * 2);
        pos.copy(u).multiplyScalar(Math.cos(a) * r).addScaledVector(v, Math.sin(a) * r);
        speed = rand(BAND_SPEED[0], BAND_SPEED[1]) * 0.5 * (Math.random() < 0.5 ? -1 : 1);
      } else {
        bandIndex = pickBand(bands, totalWeight);
        const band = bands[bandIndex];
        axis = band.axis;
        speed = band.speed;
        // On the circle in the band's plane, with tiny radial and axial thickness jitter.
        const r = band.radius + gaussian() * band.width * 0.5;
        const a = sampleAngle(band);
        pos
          .copy(band.u)
          .multiplyScalar(Math.cos(a) * r)
          .addScaledVector(band.v, Math.sin(a) * r)
          .addScaledVector(axis, gaussian() * band.width * 0.25);
      }

      position[slot * 3] = pos.x;
      position[slot * 3 + 1] = pos.y;
      position[slot * 3 + 2] = pos.z;
      aAxis[slot * 3] = axis.x;
      aAxis[slot * 3 + 1] = axis.y;
      aAxis[slot * 3 + 2] = axis.z;
      aBand[slot] = bandIndex;
      aSeed[slot] = Math.random();
      aType[slot] = type;
      aSpeed[slot] = speed;
      if (type === 1) {
        aSize[slot] = rand(SQUARE_SIZE_PX[0], SQUARE_SIZE_PX[1]);
        aBright[slot] = Math.min(0.9, bands[bandIndex].bright + 0.1);
      } else if (type === 2) {
        aSize[slot] = rand(DOT_SIZE_PX[0], DOT_SIZE_PX[1]) * 0.85;
        aBright[slot] = rand(0.2, 0.35);
      } else {
        aSize[slot] = rand(DOT_SIZE_PX[0], DOT_SIZE_PX[1]);
        aBright[slot] = Math.min(1, bands[bandIndex].bright * rand(0.8, 1.15));
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geo.setAttribute('aAxis', new THREE.BufferAttribute(aAxis, 3));
    geo.setAttribute('aBand', new THREE.BufferAttribute(aBand, 1));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(aSeed, 1));
    geo.setAttribute('aType', new THREE.BufferAttribute(aType, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(aSize, 1));
    geo.setAttribute('aBright', new THREE.BufferAttribute(aBright, 1));
    geo.setAttribute('aSpeed', new THREE.BufferAttribute(aSpeed, 1));
    // Positions move in the shader, so give a generous fixed bound.
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), OUTER_RADIUS * 1.3);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPhase: { value: 0 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uRootScale: { value: 1 },
        uFade: { value: 1 },
        uSpeak: { value: 0 },
        uAudio: { value: 0 },
        uRipple: { value: 0 },
        uBehaviour: { value: 0 },
        uInner: { value: INNER_RADIUS },
        uOuter: { value: OUTER_RADIUS },
        uRefDist: { value: REFERENCE_DISTANCE },
        uSizeScale: { value: 1 },
        uDepthMin: { value: DEPTH_FADE_MIN },
        uDeep: { value: DOT_DEEP.clone() },
        uGold: { value: DOT_GOLD.clone() },
        uSquare: { value: SQUARE_GOLD.clone() },
      },
      vertexShader,
      fragmentShader,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
    });

    const points = new THREE.Points(geo, mat);
    points.name = 'OuterParticleLayer.points';
    points.frustumCulled = false;
    this.group.add(points);

    this._geo = geo;
    this._mat = mat;
    this._points = points;
    this._counts = { dots, squares, strays, total };
    this.bandCount = bandCount;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  setBehaviour(behaviour) {
    this.behaviour = behaviour in BEHAVIOURS ? behaviour : 'STEADY';
    this._mat.uniforms.uBehaviour.value = BEHAVIOURS[this.behaviour];
  }

  /** Kept for API compatibility; the speaking response is fixed (ripple, brighter, faster). */
  setSpeakBehaviour(behaviour) {
    this.speakBehaviour = behaviour;
  }

  /** 1.0 draws the default counts; the range is MIN_DENSITY..MAX_DENSITY. */
  setDensity(value) {
    const density = Math.min(MAX_DENSITY, Math.max(MIN_DENSITY, Number(value) || 1));
    if (density === this.density && this._drawn !== undefined) return;
    this.density = density;
    this._drawn = Math.round(this._counts.total * (density / MAX_DENSITY));
    this._geo.setDrawRange(0, this._drawn);
  }

  setSpeed(value) {
    this.speed = Math.max(SPEED_SCALE_MIN, Math.min(SPEED_SCALE_MAX, Number(value) || 1));
  }

  /** PARTICLE SIZE slider: scales every dot and square (0.5x..2x). */
  setSizeScale(value) {
    this._mat.uniforms.uSizeScale.value = Math.min(2, Math.max(0.5, Number(value) || 1));
  }

  setAudioLevel(level) {
    this._audioTarget = Math.max(0, Math.min(1, Number(level) || 0));
  }

  /** No-op on purpose: the grade pass already applies the hue (see header comment). */
  setColor() {}

  setPixelRatio(ratio) {
    this._mat.uniforms.uPixelRatio.value = Math.min(ratio || 1, 2);
  }

  /** reactorRoot zoom (gestures): dots keep their size relative to the core. */
  setRootScale(s) {
    this._mat.uniforms.uRootScale.value = Math.max(0.01, Number(s) || 1);
  }

  /** Current state, for the I-key debug log and tests. */
  getInfo() {
    return {
      bands: this.bandCount,
      drawn: this._drawn,
      ...this._counts,
      density: this.density,
      fade: Number(this._fade.toFixed(3)),
      speak: Number(this._speak.toFixed(3)),
      speedMult: Number(this._speedMult.toFixed(3)),
      phase: Number(this._phase.toFixed(2)),
      ripples: Number(this._ripple.toFixed(2)),
    };
  }

  /**
   * @param {number} dt          frame delta (s)
   * @param {number} _simTime    unused, kept for API compatibility
   * @param {number} level       0..1 audio level
   * @param {boolean} speaking   shared speaking state
   * @param {number} globalSpeed reactor SPEED slider (default 1)
   */
  update(dt, _simTime, level = 0, speaking = false, globalSpeed = 1) {
    const step = Math.min(Math.max(Number(dt) || 0, 0), 0.1);
    const u = this._mat.uniforms;

    // Toggle fade in/out; skip drawing entirely once fully faded out.
    const fadeTarget = this.enabled ? 1 : 0;
    this._fade += Math.sign(fadeTarget - this._fade) * Math.min(Math.abs(fadeTarget - this._fade), step * FADE_RATE);
    this._points.visible = this._fade > 0.001;
    u.uFade.value = this._fade * this._fade * (3 - 2 * this._fade); // smoothstep easing
    if (!this._points.visible) return;

    // Speaking envelope: quick attack, slower release.
    const speakTarget = speaking ? 1 : 0;
    const rate = speakTarget > this._speak ? SPEAK_ATTACK : SPEAK_RELEASE;
    this._speak += (speakTarget - this._speak) * Math.min(1, step * rate);
    const audioTarget = Math.max(this._audioTarget, Math.max(0, Math.min(1, Number(level) || 0)));
    this._audio += (audioTarget - this._audio) * Math.min(1, step * 8);
    const eased = this._speak * this._speak * (3 - 2 * this._speak);

    // Orbit speed eases up to 2x while speaking. Integrating the phase keeps changes smooth.
    const global = Number.isFinite(globalSpeed) ? Math.max(0, globalSpeed) : 1;
    this._speedMult = this.speed * global * (1 + SPEAK_SPEED_GAIN * eased);
    this._phase += step * this._speedMult;
    this._time += step;
    // The ripple clock runs while speaking and finishes its current wave as speech fades.
    if (this._speak > 0.01) this._ripple += step * RIPPLE_HZ;

    // Slow drift of the whole shell so it never looks frozen.
    this.group.rotation.y += step * GROUP_DRIFT.y * this._speedMult;
    this.group.rotation.x = Math.sin(this._time * GROUP_DRIFT.xRate) * GROUP_DRIFT.xAmp;

    u.uPhase.value = this._phase;
    u.uTime.value = this._time;
    u.uSpeak.value = eased;
    u.uAudio.value = this._audio;
    u.uRipple.value = this._ripple;
  }

  dispose() {
    this._geo?.dispose();
    this._mat?.dispose();
    this.group.parent?.remove(this.group);
    this.group.clear();
  }
}

export function createOuterParticleLayer(options = {}) {
  return new OuterParticleLayer(options);
}
