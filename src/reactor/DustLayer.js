import * as THREE from 'three';
import { SPHERE_RADIUS } from '../ArcReactor.js';

/**
 * ============================================================================
 * DUST LAYER
 * ============================================================================
 * Sparse, very faint specks in a large sphere around the reactor (2.5x-5x the
 * core radius). One THREE.Points + ShaderMaterial; all motion is computed in the
 * vertex shader from uniforms (no per-frame CPU position updates).
 *
 * Behaviours (blended with eased weights, so switching never jumps):
 *   FLOAT  slow random drift around each speck's home position
 *   SWIRL  slow orbit around the core's view axis, inner specks faster
 *   PULL   specks drift toward the reactor and respawn at the far edge
 *
 * Colour: drawn in the reactor's base orange; Reactor.jsx renders it before the
 * colour-grade pass, so presets, hue and BRIGHT apply automatically.
 * Amount uses the draw range of a shuffled buffer (no rebuild).
 * ============================================================================
 */

export const DUST_BEHAVIOURS = ['FLOAT', 'SWIRL', 'PULL'];

const INNER = SPHERE_RADIUS * 2.5;
const OUTER = SPHERE_RADIUS * 5.0;
const DEFAULT_COUNT = 2400;
const LOW_END_SCALE = 0.5;
const FADE_RATE = 1 / 0.3; // on/off fade over 300ms
const BLEND_RATE = 1.6; // behaviour cross-fade, per second
const VOICE_ATTACK = 2.5;
const VOICE_RELEASE = 1.0;
const VOICE_DRIFT_GAIN = 1.5; // drift up to 2.5x while speaking
const REFERENCE_DISTANCE = 19;

const rand = (lo, hi) => lo + Math.random() * (hi - lo);

const vertexShader = /* glsl */ `
  attribute vec3 aDir;     // unit direction from the core
  attribute float aRadius; // home radius
  attribute float aSeed;

  uniform float uTime;
  uniform float uPhase;    // integrated drift time (speed changes never jump)
  uniform vec3 uMode;      // blend weights: x FLOAT, y SWIRL, z PULL (sum 1)
  uniform float uInner;
  uniform float uOuter;
  uniform float uSize;
  uniform float uPixelRatio;
  uniform float uRootScale; // reactorRoot zoom
  uniform float uFade;
  uniform float uVoice;
  uniform float uRefDist;

  varying float vAlpha;

  vec3 rotateZ(vec3 p, float a) {
    float c = cos(a), s = sin(a);
    return vec3(p.x * c - p.y * s, p.x * s + p.y * c, p.z);
  }

  void main() {
    vec3 home = aDir * aRadius;
    float s1 = aSeed * 37.0;
    float s2 = aSeed * 91.0;

    // FLOAT: slow wandering around the home position.
    vec3 floatPos = home + vec3(
      sin(uPhase * 0.23 + s1),
      cos(uPhase * 0.19 + s2),
      sin(uPhase * 0.17 + s1 + s2)
    ) * 0.6;

    // SWIRL: orbit the view axis; inner specks move faster (Kepler-ish).
    float swirlAng = uPhase * 0.09 * pow(uInner / aRadius, 1.5) + sin(s1) * 0.2;
    vec3 swirlPos = rotateZ(home, swirlAng);

    // PULL: travel inward along the direction, respawning at the far edge.
    float t = fract(aSeed * 7.31 + uPhase * 0.035);
    vec3 pullPos = aDir * mix(uOuter, uInner * 0.85, t);
    float pullAlpha = smoothstep(0.0, 0.12, t) * (1.0 - smoothstep(0.82, 1.0, t));

    vec3 p = floatPos * uMode.x + swirlPos * uMode.y + pullPos * uMode.z;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float atten = clamp(uRefDist / max(0.001, -mv.z), 0.5, 1.6);
    gl_PointSize = max(1.0, (1.0 + aSeed) * uSize * uPixelRatio * uRootScale * atten);

    float twinkle = 0.65 + 0.35 * sin(uTime * (0.6 + aSeed * 1.4) + s2);
    float modeAlpha = mix(1.0, pullAlpha, uMode.z);
    vAlpha = (0.12 + 0.22 * aSeed) * twinkle * modeAlpha * (1.0 + 1.3 * uVoice) * uFade;
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColor;
  varying float vAlpha;
  void main() {
    // Soft round speck.
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    gl_FragColor = vec4(uColor, (1.0 - smoothstep(0.1, 0.5, d)) * vAlpha);
  }
`;

const isLowEndDevice = () => (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4;

export class DustLayer {
  constructor(options = {}) {
    this.group = new THREE.Group();
    this.group.name = 'DustLayer';
    this.group.scale.setScalar(options.scale ?? 1);

    this.enabled = true;
    this.amount = 1;
    this.size = 1;
    this.drift = 1;
    this.behaviour = 'FLOAT';
    this.reactToVoice = true;
    this._fade = 1;
    this._voice = 0;
    this._phase = 0;
    this._time = 0;
    this._mode = new THREE.Vector3(1, 0, 0);

    const count = Math.round((options.count ?? DEFAULT_COUNT) * ((options.lowEnd ?? isLowEndDevice()) ? LOW_END_SCALE : 1));
    this._build(count);
  }

  _build(count) {
    const position = new Float32Array(count * 3); // unused by the shader, kept for three.js
    const aDir = new Float32Array(count * 3);
    const aRadius = new Float32Array(count);
    const aSeed = new Float32Array(count);
    const dir = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      dir.randomDirection();
      // Uniform density by volume within the shell.
      const r = Math.cbrt(rand(INNER ** 3, OUTER ** 3));
      aDir.set([dir.x, dir.y, dir.z], i * 3);
      position.set([dir.x * r, dir.y * r, dir.z * r], i * 3);
      aRadius[i] = r;
      aSeed[i] = Math.random();
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geo.setAttribute('aDir', new THREE.BufferAttribute(aDir, 3));
    geo.setAttribute('aRadius', new THREE.BufferAttribute(aRadius, 1));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(aSeed, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), OUTER * 1.2);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPhase: { value: 0 },
        uMode: { value: this._mode },
        uInner: { value: INNER },
        uOuter: { value: OUTER },
        uSize: { value: 1 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uRootScale: { value: 1 },
        uFade: { value: 1 },
        uVoice: { value: 0 },
        uRefDist: { value: REFERENCE_DISTANCE },
        uColor: { value: new THREE.Color('#ff9a3c') },
      },
      vertexShader,
      fragmentShader,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
    });

    const points = new THREE.Points(geo, mat);
    points.name = 'DustLayer.points';
    points.frustumCulled = false;
    this.group.add(points);
    this._geo = geo;
    this._mat = mat;
    this._points = points;
    this._count = count;
    this.setAmount(this.amount);
  }

  setEnabled(v) {
    this.enabled = Boolean(v);
  }

  /** 0..1 of the specks are drawn (draw range, no rebuild). */
  setAmount(v) {
    const amount = Math.min(1, Math.max(0, Number(v) || 0));
    if (amount === this.amount && this._drawn !== undefined) return;
    this.amount = amount;
    this._drawn = Math.round(this._count * amount);
    this._geo.setDrawRange(0, this._drawn);
  }

  setSize(v) {
    this.size = Math.min(2, Math.max(0.5, Number(v) || 1));
    this._mat.uniforms.uSize.value = this.size;
  }

  setDrift(v) {
    this.drift = Math.min(3, Math.max(0, Number.isFinite(v) ? v : 1));
  }

  setBehaviour(b) {
    this.behaviour = DUST_BEHAVIOURS.includes(b) ? b : 'FLOAT';
  }

  setReactToVoice(v) {
    this.reactToVoice = Boolean(v);
  }

  setPixelRatio(ratio) {
    this._mat.uniforms.uPixelRatio.value = Math.min(ratio || 1, 2);
  }

  /** reactorRoot zoom (gestures): dots keep their size relative to the core. */
  setRootScale(s) {
    this._mat.uniforms.uRootScale.value = Math.max(0.01, Number(s) || 1);
  }

  getInfo() {
    return {
      count: this._count,
      drawn: this._drawn,
      fade: Number(this._fade.toFixed(3)),
      voice: Number(this._voice.toFixed(3)),
      mode: this._mode.toArray().map((v) => Number(v.toFixed(2))),
      phase: Number(this._phase.toFixed(2)),
    };
  }

  /**
   * @param {number} dt         frame delta (s)
   * @param {boolean} speaking  shared speaking state
   * @param {number} globalSpeed reactor SPEED slider
   */
  update(dt, speaking = false, globalSpeed = 1) {
    const step = Math.min(Math.max(Number(dt) || 0, 0), 0.1);
    const u = this._mat.uniforms;

    const fadeTarget = this.enabled && this.amount > 0 ? 1 : 0;
    this._fade += Math.sign(fadeTarget - this._fade) * Math.min(Math.abs(fadeTarget - this._fade), step * FADE_RATE);
    this._points.visible = this._fade > 0.001;
    u.uFade.value = this._fade * this._fade * (3 - 2 * this._fade);
    if (!this._points.visible) return; // nothing to animate while hidden

    // Voice: brighten and drift faster, eased in and out.
    const voiceTarget = this.reactToVoice && speaking ? 1 : 0;
    const rate = voiceTarget > this._voice ? VOICE_ATTACK : VOICE_RELEASE;
    this._voice += (voiceTarget - this._voice) * Math.min(1, step * rate);
    const eased = this._voice * this._voice * (3 - 2 * this._voice);

    // Cross-fade behaviour weights toward the selected one.
    const target = DUST_BEHAVIOURS.indexOf(this.behaviour);
    const k = Math.min(1, step * BLEND_RATE);
    this._mode.x += ((target === 0 ? 1 : 0) - this._mode.x) * k;
    this._mode.y += ((target === 1 ? 1 : 0) - this._mode.y) * k;
    this._mode.z += ((target === 2 ? 1 : 0) - this._mode.z) * k;
    const sum = this._mode.x + this._mode.y + this._mode.z || 1;
    this._mode.divideScalar(sum);

    const global = Number.isFinite(globalSpeed) ? Math.max(0, globalSpeed) : 1;
    this._phase += step * this.drift * global * (1 + VOICE_DRIFT_GAIN * eased);
    this._time += step;

    u.uPhase.value = this._phase;
    u.uTime.value = this._time;
    u.uVoice.value = eased;
  }

  dispose() {
    this._geo?.dispose();
    this._mat?.dispose();
    this.group.parent?.remove(this.group);
    this.group.clear();
  }
}

export function createDustLayer(options = {}) {
  return new DustLayer(options);
}
