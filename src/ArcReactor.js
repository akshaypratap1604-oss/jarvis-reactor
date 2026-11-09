import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

/**
 * ============================================================================
 * TWEAKABLE CONSTANTS (Holographic geodesic arc reactor)
 * ============================================================================
 */

// Layout (world units, outermost orbit ≈ 6.1)
export const SPHERE_RADIUS = 3.0;         // Geodesic wireframe sphere (about half the outer orbit, like the reference)
export const SPHERE_DETAIL = 2;           // Icosahedron subdivision level
export const CHORD_COUNT = 70;            // Random flickering chords inside the sphere
export const RAY_COUNT = 11;              // Straight light beams from the core
export const SPARK_POOL_COUNT = 120;      // Recycled spark pool on click

// Particle bands: concentric bead-lines with clear empty gaps between them
export const BAND_RADII = [3.9, 4.3, 4.7, 5.05, 5.4, 5.7, 6.0];
export const BAND_WIDTH = [0.3, 0.26, 0.22, 0.2, 0.18, 0.15, 0.12]; // radial width per band
export const BAND_PARTICLES_INNER = 1500;          // innermost band (medium quality)
export const BAND_PARTICLES_OUTER = 700;           // outermost band
export const CLUSTER_SHARE = 0.25;                 // rest is an even bead-line
export const CLUSTERS_PER_BAND = [2, 3];           // soft travelling clusters (min, max)
export const BAND_TILTS = [2, 6, 0, 4, 0, 8, 5];   // degrees, face-on bands
export const INCLINED_BANDS = [                    // gyroscope rings (override BAND_TILTS)
  { index: 2, tilt: 35, precession: 0.12 },        // radius 4.7
  { index: 4, tilt: 55, precession: -0.09 },       // radius 5.4
];
export const WOBBLE_AMPLITUDE = 4;                 // degrees, deterministic wobble of face-on rings
export const BAND_SPEED_MIN = 0.25;                // rad/s, outermost band
export const BAND_SPEED_MAX = 0.8;                 // rad/s, innermost band
export const STRAY_SPARKS = 160;                   // sparse sparks beyond the outer band
export const STRAY_SPREAD = 1.0;
export const RIPPLE_GAIN = 0.04;                   // band radius *= 1 + gain * low
export const RIPPLE_STAGGER = 0.07;                // s delay per band, so bass ripples outward
export const TRAIL_LENGTH = 6;                     // older positions drawn behind each comet
export const TRAIL_STEP = 0.035;                   // orbit phase between trail samples (rad)
export const COMET_SPEED_MULT = 1.6;               // hairline dots overtake their circle
export const VOICE_ORBIT_GAIN = 1.5;               // orbital speed *= 1 + gain * level
const PULSE_OUTER_RADIUS = 6.7;                    // shockwave reaches past the outer orbit

// Hairline circles in the gaps (1px)
export const HAIRLINE_RADII = [3.75, 4.1, 4.5, 4.88, 5.22, 5.55, 5.85, 6.15];
export const HAIRLINE_TILTS = [0, 3, 5, 2, 6, 1, 4, 3]; // degrees
export const HAIRLINE_OPACITY = [0.2, 0.3];        // outer .. inner
export const HAIRLINE_DOTS = 2;

// C-ribbons: two thick dashed ribbons in the 3.0..3.7 zone
export const RIBBON_RADII = [3.3, 4.2];
export const RIBBON_WIDTH = 0.32;
export const RIBBON_ARCS = [1.9, 1.7];             // arc length (rad), short C-shapes on the left
export const RIBBON_SPIN = [0.35, -0.5];           // rad/s
export const RIBBON_CENTER = Math.PI + 0.3;        // ribbons start centred on the left, slightly below

// Color grading (the panel rotates hue relative to the native orange)
export const REACTOR_BASE_HUE = 25;
export const PULSE_INTERVAL = 4.0;        // Idle shockwave interval (s)

// Bloom tuning
export const BLOOM_STRENGTH_IDLE = 0.75;
/** Per-ring voice speed multiplier: [inner arcX, middle arcY, outer arcZ]. */
const RING_VOICE_K = [5, 4, 3];
export const BLOOM_STRENGTH_SPEAK = 1.25;
export const BLOOM_RADIUS = 0.45;
export const BLOOM_THRESHOLD = 0.32;

// Motion & audio dynamics
export const AUTO_ROTATE_SPEED = 0;       // Camera sways instead (see Reactor.jsx)
export const SPEAK_SIZE_GAIN = 0.8;       // Particle size +80% while speaking
export const SPEAK_RADIUS_GAIN = RIPPLE_GAIN;
export const SPEAK_SPEED_GAIN = VOICE_ORBIT_GAIN;
export const BREATH_PERIOD = 4.0;

// Quality presets
export const QUALITY_LEVEL = 'medium';
export const QUALITY = {
  high: { bandScale: 1.3, dustCount: 900 },
  medium: { bandScale: 1.0, dustCount: 600 },
  low: { bandScale: 0.5, dustCount: 300 },
};

// Colors
export const PALETTE = {
  amber: '#ffb000',
  deepOrange: '#ff6a00',
  brightGold: '#ffd000',
  hotWhite: '#fff5e0',
};
const COLOR_ORANGE = new THREE.Color(PALETTE.deepOrange);
const COLOR_GOLD = new THREE.Color(PALETTE.amber);
const COLOR_BRIGHT_GOLD = new THREE.Color(PALETTE.brightGold);
const COLOR_HOT = new THREE.Color(PALETTE.hotWhite);

// Compatibility exports used by Reactor.jsx
export const WIREFRAME_OPACITY = 1.0;
export const LENS_OUTER_RADIUS = SPHERE_RADIUS;
export const LENS_INNER_HOLE = 0.0;
export const GLASS_DISC_OPACITY = 0.0;
export const ELLIPTIC_BANDS = BAND_RADII.length;

// Final pass: hue rotation around the grey axis + brightness
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uHueShift: { value: 0 },
    uBrightness: { value: 1 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uHueShift;
    uniform float uBrightness;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      const vec3 k = vec3(0.57735);
      float ca = cos(uHueShift);
      vec3 rgb = c.rgb * ca + cross(k, c.rgb) * sin(uHueShift) + k * dot(k, c.rgb) * (1.0 - ca);
      gl_FragColor = vec4(max(rgb, 0.0) * uBrightness, c.a);
    }
  `,
};

/**
 * Setup post-processing bloom for the host application
 */
export function createReactorPostFX(renderer, scene, camera, width, height) {
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  renderer.setPixelRatio(pixelRatio);

  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(width, height),
    BLOOM_STRENGTH_IDLE,
    BLOOM_RADIUS,
    BLOOM_THRESHOLD
  );

  const gradePass = new ShaderPass(GradeShader);

  // Bloom buffers can run below the frame size (perf governor): the glow is a blur anyway, so half size
  // looks the same and costs about a quarter. The composer calls setSize with the full size; this scales it.
  let bloomScale = 1;
  let bloomW = Math.round(width * pixelRatio);
  let bloomH = Math.round(height * pixelRatio);
  const bloomSetSize = bloomPass.setSize.bind(bloomPass);
  bloomPass.setSize = (w, h) => {
    bloomW = w;
    bloomH = h;
    bloomSetSize(Math.max(2, Math.round(w * bloomScale)), Math.max(2, Math.round(h * bloomScale)));
  };

  const composer = new EffectComposer(renderer);
  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(gradePass);

  return {
    composer,
    bloomPass,
    gradePass,
    setGrade: (hueDeg, brightness) => {
      gradePass.uniforms.uHueShift.value = THREE.MathUtils.degToRad(hueDeg - REACTOR_BASE_HUE);
      gradePass.uniforms.uBrightness.value = brightness;
    },
    resize: (w, h) => {
      composer.setSize(w, h);
      bloomPass.resolution.set(w, h);
    },
    /** Render resolution (renderer + every composer buffer). */
    setPixelRatio: (pr) => {
      if (Math.abs(renderer.getPixelRatio() - pr) < 0.001) return;
      renderer.setPixelRatio(pr);
      composer.setPixelRatio(pr);
    },
    /** 1 = bloom buffers at the frame size (the pass halves it again inside), 0.5 = half of that. */
    setBloomScale: (k) => {
      if (k === bloomScale) return;
      bloomScale = k;
      bloomPass.setSize(bloomW, bloomH);
    },
    dispose: () => {
      composer.dispose();
    },
  };
}

/**
 * ============================================================================
 * Helpers
 * ============================================================================
 */

// Deduplicated vertices + unique edges of a (possibly non-indexed) triangle mesh
function uniqueEdges(geo) {
  const pos = geo.attributes.position;
  const idx = geo.index ? geo.index.array : null;
  const count = idx ? idx.length : pos.count;

  const verts = [];
  const ids = new Map();
  const remap = new Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    if (!ids.has(key)) {
      ids.set(key, verts.length);
      verts.push(new THREE.Vector3().fromBufferAttribute(pos, i));
    }
    remap[i] = ids.get(key);
  }

  const seen = new Set();
  const edges = [];
  for (let i = 0; i < count; i += 3) {
    const tri = [0, 1, 2].map((k) => remap[idx ? idx[i + k] : i + k]);
    for (let j = 0; j < 3; j++) {
      const a = Math.min(tri[j], tri[(j + 1) % 3]);
      const b = Math.max(tri[j], tri[(j + 1) % 3]);
      const key = a * 100000 + b;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push([a, b]);
      }
    }
  }
  return { verts, edges };
}

// Flat ribbon strips (in the XY plane) along polylines.
// Each path: { points: Vector3[], width, seed, param }
function buildStrip(paths) {
  const positions = [];
  const along = [];
  const side = [];
  const seeds = [];
  const params = [];
  const indices = [];
  let offset = 0;

  for (const path of paths) {
    const pts = path.points;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const prev = pts[Math.max(i - 1, 0)];
      const next = pts[Math.min(i + 1, n - 1)];
      const tx = next.x - prev.x;
      const ty = next.y - prev.y;
      const l = Math.hypot(tx, ty) || 1;
      const nx = -ty / l;
      const ny = tx / l;
      const hw = path.width * 0.5;

      for (const s of [-1, 1]) {
        positions.push(p.x + nx * hw * s, p.y + ny * hw * s, p.z);
        along.push(i / (n - 1));
        side.push(s);
        seeds.push(path.seed);
        params.push(path.param || 0);
      }
      if (i < n - 1) {
        const b = offset + i * 2;
        indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }
    offset += n * 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 1));
  geo.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geo.setAttribute('aParam', new THREE.Float32BufferAttribute(params, 1));
  geo.setIndex(indices);
  return geo;
}

function arcPoints(radius, a0, a1, segments = 96) {
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const a = a0 + (a1 - a0) * (i / segments);
    pts.push(new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, 0));
  }
  return pts;
}

function makeCanvasTexture(size, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  draw(canvas.getContext('2d'), size);
  return new THREE.CanvasTexture(canvas);
}

function radialGlowTexture(stops) {
  return makeCanvasTexture(256, (ctx, s) => {
    const grad = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    stops.forEach(([at, color]) => grad.addColorStop(at, color));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, s, s);
  });
}

// 4-point star flare: two thin squashed radial gradients
function starFlareTexture() {
  return makeCanvasTexture(256, (ctx, s) => {
    const spike = (sx, sy) => {
      ctx.save();
      ctx.translate(s / 2, s / 2);
      ctx.scale(sx, sy);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, s / 2);
      grad.addColorStop(0, 'rgba(255,245,225,1)');
      grad.addColorStop(0.25, 'rgba(255,190,90,0.45)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, s / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    ctx.globalCompositeOperation = 'lighter';
    spike(1, 0.035);
    spike(0.035, 1);
  });
}

const additive = {
  transparent: true,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
  depthTest: false,
};

// Scratch identity quaternion for ring quaternion slerps
const _QUAT_IDENTITY = new THREE.Quaternion();

/**
 * ============================================================================
 * ArcReactor Class (Extends THREE.Group)
 * Geodesic core, light beams, C-ribbons and HUD arcs
 * ============================================================================
 */
export class ArcReactor extends THREE.Group {
  constructor(options = {}) {
    super();

    this.name = 'ArcReactor';
    this.audioLevels = options.audioLevels || null;
    this.mode = options.mode || 'auto';
    this.quality = QUALITY[options.quality] || QUALITY[QUALITY_LEVEL];

    const initialScale = options.scale !== undefined ? options.scale : 1;
    this.scale.set(initialScale, initialScale, initialScale);

    // State tracking
    this.accumulatedTime = 0;  // real seconds
    this.simTime = 0;          // seconds scaled by the speed slider
    this.ringTime = 0;         // simTime that stops while rings are paused (key O)
    this.speed = 1;
    this.voice = { level: 0, bass: 0, mid: 0, treble: 0, raw: 0 }; // see setVoiceDrive()
    this.voiceCore = 1; // eased core scale target 1 + level * 0.45
    this.innerDir = 1; // inner ring direction: eases to -1 on loud peaks and back
    this.ringsPaused = false;
    this.uSpeak = 0;
    this.silenceTimer = 0;
    this.pulseWaveProgress = 2.0;
    this.nextPulseTime = PULSE_INTERVAL;
    this.clickBurstFlash = 0;
    this.sparksActive = false;
    this.sparkTimer = 0;
    this.pointerLocal = new THREE.Vector3(999, 999, 999);
    this.pointerActive = false;
    this.arcVoice = 0;

    // Ring (arc band) control state — driven by the Reactor Spectrum panel's RINGS section
    this.ringSettings = {
      ringsEnabled: true,
      ringVisible: [true, true, true],
      behaviour: 'STEADY',
      speakBehaviour: 'PULSE',
      ringSpeed: 1.0,
    };
    this.ringSpeakEase = 0;      // 0..1 eased speaking factor for ring behaviours
    this.ringSpeakMode = 'PULSE';// resolved "while speaking" effect (RANDOM re-rolls per speech)
    this.ringSpeakingPrev = false;
    this.ringAlignEase = 0;      // 0..1 eased axis-alignment factor (SYNC / ALIGN)
    this._ringQuatA = new THREE.Quaternion(); // scratch quats (no per-frame allocation)
    this._ringQuatT = new THREE.Quaternion();

    this.telemetry = {
      uSpeak: 0,
      level: 0,
      low: 0,
      mid: 0,
      high: 0,
      peak: false,
      stability: '99.8%',
      output: '3.21 GJ/S',
      isPulseActive: false,
      isSpeaking: false,
    };

    this.disposables = [];

    // Everything sways inside this pivot so the host can freely transform the group itself
    this.root = new THREE.Group();
    this.add(this.root);

    this._initCore();
    this._initGeodesicSphere();
    this._initBeams();
    this._initHUDArcs();
    this._initDust();
    this._initClickSparksPool();
    this._initPulseRing();
  }

  _track(...items) {
    this.disposables.push(...items);
  }

  // ----------------------------------------------------
  // 1. CORE: white-hot point, halo and 4-point star flare
  // ----------------------------------------------------
  _initCore() {
    this.coreGroup = new THREE.Group();
    this.root.add(this.coreGroup);

    const haloTex = radialGlowTexture([
      [0.0, 'rgba(255,230,180,0.9)'],
      [0.15, 'rgba(255,160,40,0.45)'],
      [0.45, 'rgba(255,90,0,0.12)'],
      [1.0, 'rgba(0,0,0,0)'],
    ]);
    this.haloMat = new THREE.SpriteMaterial({ map: haloTex, ...additive, opacity: 0.35 });
    this.haloSprite = new THREE.Sprite(this.haloMat);
    this.haloSprite.scale.set(2.8, 2.8, 1);
    this.haloSprite.renderOrder = 20;

    const coreTex = radialGlowTexture([
      [0.0, 'rgba(255,255,255,1)'],
      [0.25, 'rgba(255,240,210,0.9)'],
      [0.6, 'rgba(255,170,60,0.25)'],
      [1.0, 'rgba(0,0,0,0)'],
    ]);
    this.coreMat = new THREE.SpriteMaterial({ map: coreTex, ...additive, color: new THREE.Color(1.8, 1.5, 1.2) });
    this.coreSprite = new THREE.Sprite(this.coreMat);
    this.coreSprite.scale.set(0.65, 0.65, 1);
    this.coreSprite.renderOrder = 22;

    const starTex = starFlareTexture();
    this.starMat = new THREE.SpriteMaterial({ map: starTex, ...additive, color: new THREE.Color(1.8, 1.5, 1.1) });
    this.starSprite = new THREE.Sprite(this.starMat);
    this.starSprite.scale.set(2.2, 2.2, 1);
    this.starSprite.renderOrder = 21;

    this.coreGroup.add(this.haloSprite, this.starSprite, this.coreSprite);
    this._track(haloTex, this.haloMat, coreTex, this.coreMat, starTex, this.starMat);
  }

  // ----------------------------------------------------
  // 2. GEODESIC SPHERE: wire lattice, chords, flashing facets, rim glow
  // ----------------------------------------------------
  _initGeodesicSphere() {
    this.sphereGroup = new THREE.Group();
    this.root.add(this.sphereGroup);

    const R = SPHERE_RADIUS;
    const ico = new THREE.IcosahedronGeometry(R, SPHERE_DETAIL);
    const { verts, edges } = uniqueEdges(ico);
    this.sphereVerts = verts;

    // Shared "how much does this point face the camera" vertex logic
    const frontVarying = `
      varying float vFront;
      varying vec3 vDir;
    `;
    const frontCompute = `
      vDir = normalize(position);
      vFront = normalize(normalMatrix * position).z;
    `;

    // --- Wire lattice with a sweeping scan band ---
    const wirePos = new Float32Array(edges.length * 6);
    const wireSeed = new Float32Array(edges.length * 2);
    edges.forEach(([a, b], e) => {
      verts[a].toArray(wirePos, e * 6);
      verts[b].toArray(wirePos, e * 6 + 3);
      wireSeed[e * 2] = wireSeed[e * 2 + 1] = Math.random();
    });
    const wireGeo = new THREE.BufferGeometry();
    wireGeo.setAttribute('position', new THREE.BufferAttribute(wirePos, 3));
    wireGeo.setAttribute('aSeed', new THREE.BufferAttribute(wireSeed, 1));

    this.wireMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 1 },
        uWaveDir: { value: new THREE.Vector3(1, 0, 0) },
        uWavePos: { value: -2 },
      },
      vertexShader: `
        attribute float aSeed;
        ${frontVarying}
        varying float vSeed;
        void main() {
          ${frontCompute}
          vSeed = aSeed;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uIntensity;
        uniform vec3 uWaveDir;
        uniform float uWavePos;
        ${frontVarying}
        varying float vSeed;
        void main() {
          float facing = mix(0.2, 1.0, smoothstep(-0.5, 0.7, vFront));
          float d = dot(vDir, uWaveDir) - uWavePos;
          float wave = exp(-d * d * 40.0);
          float flicker = 0.75 + 0.25 * sin(uTime * 3.0 + vSeed * 50.0);
          vec3 col = vec3(1.0, 0.42, 0.06) * facing * flicker * 0.95
                   + vec3(1.0, 0.8, 0.35) * wave * 1.6;
          gl_FragColor = vec4(col * uIntensity, 1.0);
        }
      `,
      ...additive,
    });
    this.wireLines = new THREE.LineSegments(wireGeo, this.wireMat);
    this.wireLines.renderOrder = 10;
    this.sphereGroup.add(this.wireLines);
    this._track(wireGeo, this.wireMat);

    // --- Random chords criss-crossing the interior ---
    const randomOnSphere = () => {
      if (Math.random() < 0.6) return verts[Math.floor(Math.random() * verts.length)].clone();
      const v = new THREE.Vector3().randomDirection();
      return v.multiplyScalar(R);
    };
    const chordPos = new Float32Array(CHORD_COUNT * 6);
    const chordSeed = new Float32Array(CHORD_COUNT * 2);
    for (let c = 0; c < CHORD_COUNT; c++) {
      randomOnSphere().toArray(chordPos, c * 6);
      randomOnSphere().toArray(chordPos, c * 6 + 3);
      chordSeed[c * 2] = chordSeed[c * 2 + 1] = Math.random();
    }
    const chordGeo = new THREE.BufferGeometry();
    chordGeo.setAttribute('position', new THREE.BufferAttribute(chordPos, 3));
    chordGeo.setAttribute('aSeed', new THREE.BufferAttribute(chordSeed, 1));

    this.chordMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uIntensity: { value: 1 } },
      vertexShader: `
        attribute float aSeed;
        varying float vSeed;
        void main() {
          vSeed = aSeed;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uIntensity;
        varying float vSeed;
        void main() {
          float speed = 0.4 + fract(vSeed * 7.0) * 1.2;
          float on = pow(0.5 + 0.5 * sin(uTime * speed + vSeed * 30.0), 4.0);
          vec3 col = vec3(1.0, 0.62, 0.14) * (0.12 + 0.88 * on) * 0.75;
          gl_FragColor = vec4(col * uIntensity, 1.0);
        }
      `,
      ...additive,
    });
    this.chordLines = new THREE.LineSegments(chordGeo, this.chordMat);
    this.chordLines.renderOrder = 9;
    this.sphereGroup.add(this.chordLines);
    this._track(chordGeo, this.chordMat);

    // --- Facets that flash on and off ---
    const facetGeo = new THREE.IcosahedronGeometry(R * 0.995, SPHERE_DETAIL);
    const triCount = facetGeo.attributes.position.count / 3;
    const facetSeed = new Float32Array(triCount * 3);
    for (let f = 0; f < triCount; f++) {
      facetSeed[f * 3] = facetSeed[f * 3 + 1] = facetSeed[f * 3 + 2] = Math.random();
    }
    facetGeo.setAttribute('aSeed', new THREE.BufferAttribute(facetSeed, 1));

    this.facetMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uIntensity: { value: 1 } },
      vertexShader: `
        attribute float aSeed;
        ${frontVarying}
        varying float vSeed;
        void main() {
          ${frontCompute}
          vSeed = aSeed;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uIntensity;
        ${frontVarying}
        varying float vSeed;
        void main() {
          float speed = 0.3 + fract(vSeed * 13.0) * 0.5;
          float flash = pow(max(0.0, sin(uTime * speed + vSeed * 6.2831)), 40.0);
          float alpha = flash * 0.8 * smoothstep(-0.2, 0.6, vFront) * uIntensity;
          gl_FragColor = vec4(vec3(1.0, 0.62, 0.12) * 1.4, alpha);
        }
      `,
      side: THREE.DoubleSide,
      ...additive,
    });
    this.facets = new THREE.Mesh(facetGeo, this.facetMat);
    this.facets.renderOrder = 8;
    this.sphereGroup.add(this.facets);
    this._track(facetGeo, this.facetMat);

    // --- Lattice nodes ---
    const nodePos = new Float32Array(verts.length * 3);
    verts.forEach((v, i) => v.toArray(nodePos, i * 3));
    const nodeGeo = new THREE.BufferGeometry();
    nodeGeo.setAttribute('position', new THREE.BufferAttribute(nodePos, 3));
    this.nodeMat = new THREE.ShaderMaterial({
      uniforms: { uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) } },
      vertexShader: `
        uniform float uPixelRatio;
        ${frontVarying}
        void main() {
          ${frontCompute}
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = mix(1.5, 4.0, smoothstep(-0.3, 0.8, vFront)) * uPixelRatio;
        }
      `,
      fragmentShader: `
        ${frontVarying}
        void main() {
          float d = length(gl_PointCoord - 0.5);
          if (d > 0.5) discard;
          float a = smoothstep(0.5, 0.0, d) * mix(0.25, 1.0, smoothstep(-0.3, 0.8, vFront));
          gl_FragColor = vec4(vec3(1.0, 0.85, 0.55) * 1.6, a);
        }
      `,
      ...additive,
    });
    this.nodes = new THREE.Points(nodeGeo, this.nodeMat);
    this.nodes.renderOrder = 11;
    this.sphereGroup.add(this.nodes);
    this._track(nodeGeo, this.nodeMat);

    // --- Rim glow shell (dark red interior, bright fresnel edge) ---
    const shellGeo = new THREE.SphereGeometry(R * 0.99, 48, 32);
    this.shellMat = new THREE.ShaderMaterial({
      uniforms: { uIntensity: { value: 1 } },
      vertexShader: `
        varying vec3 vNormal;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uIntensity;
        varying vec3 vNormal;
        void main() {
          float rim = pow(1.0 - abs(vNormal.z), 3.0);
          float alpha = (0.12 + rim * 0.35) * uIntensity;
          gl_FragColor = vec4(mix(vec3(0.7, 0.16, 0.02), vec3(1.0, 0.5, 0.08), rim), alpha);
        }
      `,
      side: THREE.FrontSide,
      ...additive,
    });
    this.shell = new THREE.Mesh(shellGeo, this.shellMat);
    this.shell.renderOrder = 7;
    this.sphereGroup.add(this.shell);
    this._track(shellGeo, this.shellMat, ico);
  }

  // ----------------------------------------------------
  // 3. LIGHT BEAMS: straight rays + a couple of curved beams
  // ----------------------------------------------------
  _initBeams() {
    this.beamGroup = new THREE.Group();
    this.root.add(this.beamGroup);

    const paths = [];
    for (let i = 0; i < RAY_COUNT; i++) {
      const theta = (i / RAY_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const length = 4.6 + Math.random() * 2.0; // thin beams reaching out to the bands
      const dir = new THREE.Vector3(Math.cos(theta), Math.sin(theta), (Math.random() - 0.5) * 0.5).normalize();
      paths.push({
        points: [dir.clone().multiplyScalar(0.1), dir.clone().multiplyScalar(length)],
        width: 0.09 + Math.random() * 0.03,
        seed: Math.random(),
      });
    }

    // Curved beams bending away from the core
    const curves = [
      new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0.6, -2.6, 0.3),
        new THREE.Vector3(0.9, -5.6, 0.2)
      ),
    ];
    curves.forEach((curve) => {
      paths.push({ points: curve.getPoints(48), width: 0.08, seed: Math.random() });
    });

    const geo = buildStrip(paths);
    this.beamMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uBoost: { value: 1 } },
      vertexShader: `
        attribute float aAlong;
        attribute float aSide;
        attribute float aSeed;
        varying float vAlong;
        varying float vSide;
        varying float vSeed;
        void main() {
          vAlong = aAlong;
          vSide = aSide;
          vSeed = aSeed;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uBoost;
        varying float vAlong;
        varying float vSide;
        varying float vSeed;
        void main() {
          // Each beam breathes in length and carries a travelling energy pulse
          float reach = clamp((0.78 + 0.22 * sin(uTime * (0.6 + vSeed * 0.9) + vSeed * 20.0)) * uBoost, 0.2, 1.0);
          float lenMask = smoothstep(0.0, 0.05, vAlong) * (1.0 - smoothstep(reach - 0.2, reach, vAlong));
          float s = abs(vSide);
          float core = exp(-s * s * 30.0);
          float glow = exp(-s * s * 5.0) * 0.18;
          float pulse = exp(-pow((vAlong - fract(uTime * 0.35 + vSeed)) * 10.0, 2.0));
          float rootBoost = 1.0 + 0.6 * (1.0 - smoothstep(0.0, 0.15, vAlong));
          float intensity = (core + glow) * lenMask * (0.7 + 0.9 * pulse) * rootBoost;
          vec3 col = mix(vec3(1.0, 0.55, 0.08), vec3(1.0, 0.95, 0.75), core * 0.7 + pulse * 0.3);
          gl_FragColor = vec4(col * 1.6, clamp(intensity, 0.0, 1.0));
        }
      `,
      side: THREE.DoubleSide,
      ...additive,
    });
    this.beams = new THREE.Mesh(geo, this.beamMat);
    this.beams.renderOrder = 15;
    this.beamGroup.add(this.beams);
    this._track(geo, this.beamMat);
  }

  // ----------------------------------------------------
  // 4. C-RIBBONS: two thick ribbons (solid gold inner half, segmented outer edge)
  //    plus the thin tilted arc crossing the sphere
  // ----------------------------------------------------
  _initHUDArcs() {
    this.hudGroup = new THREE.Group();
    this.root.add(this.hudGroup);

    this.hudMat = this._makeHudMaterial();
    this._track(this.hudMat);

    const arcSystem = new THREE.Group();
    arcSystem.rotation.set(THREE.MathUtils.degToRad(15), THREE.MathUtils.degToRad(-12), 0);
    this.hudGroup.add(arcSystem);

    const SPHERE_R = SPHERE_RADIUS;
    const arcDefs = [
      { name: 'arcX', axis: 'x', radius: 1.30 * SPHERE_R, span: 130, dir: 1, base: 0.40, k: 3.0 },
      { name: 'arcY', axis: 'y', radius: 1.50 * SPHERE_R, span: 150, dir: -1, base: 0.30, k: 2.5 },
      { name: 'arcZ', axis: 'z', radius: 1.70 * SPHERE_R, span: 120, dir: 1, base: 0.22, k: 3.5 },
    ];

    // Tilt axes for the RANDOM behaviour (fixed per ring so easing is stable) and
    // the axis every ring converges to for SYNC / ALIGN.
    const TILT_AXES = {
      x: new THREE.Vector3(0, 0, 1),
      y: new THREE.Vector3(1, 0, 0),
      z: new THREE.Vector3(0, 1, 0),
    };
    const SPIN_AXES = {
      x: new THREE.Vector3(1, 0, 0),
      y: new THREE.Vector3(0, 1, 0),
      z: new THREE.Vector3(0, 0, 1),
    };
    const ALIGN_AXIS = new THREE.Vector3(0, 1, 0);

    this.hudArcs = arcDefs.map((def, idx) => {
      const spanRad = THREE.MathUtils.degToRad(def.span);
      const offset = (idx * 120) * Math.PI / 180;
      const a0 = offset - spanRad / 2;
      const a1 = offset + spanRad / 2;
      const arcWidth = def.radius * 0.10;
      const blockRef = def.radius * 0.06;
      const mat = this._makeHudMaterial();
      const geo = buildStrip([{ points: arcPoints(def.radius, a0, a1, 160), width: arcWidth, seed: Math.random(), param: Math.max(1, Math.round((spanRad * def.radius) / blockRef)) }]);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 14;
      // arc's plane perpendicular to rotation axis
      if (def.axis === 'x') {
        // lies in YZ plane -> rotate mesh so it lies in YZ
        mesh.rotation.y = Math.PI / 2;
      } else if (def.axis === 'z') {
        // lies in XY plane -> no extra rotation
        mesh.rotation.x = 0;
      } else if (def.axis === 'y') {
        // lies in XZ plane -> rotate
        mesh.rotation.x = Math.PI / 2;
      }
      const pivot = new THREE.Group();
      pivot.add(mesh);
      // Wrapper carries the panel-driven tilt + axis alignment via quaternion.
      // pivot keeps its own single-axis spin underneath, untouched.
      const wrap = new THREE.Group();
      wrap.add(pivot);
      arcSystem.add(wrap);
      this._track(geo, mat);
      const spinAxis = SPIN_AXES[def.axis].clone();
      return {
        mesh, pivot, wrap, mat,
        axis: def.axis, dir: def.dir, base: def.base, k: def.k,
        angle: offset,
        // Eased ring dynamics (targets are set every frame from the behaviour)
        speed: def.base * def.dir,
        targetSpeed: def.base * def.dir,
        tilt: 0,
        targetTilt: 0,
        tiltAxis: TILT_AXES[def.axis],
        alignQuat: new THREE.Quaternion().setFromUnitVectors(spinAxis, ALIGN_AXIS),
        opacity: 1,
        nextRandom: 0,
      };
    });
    this.arcSystem = arcSystem;
  }

  // Segmented arc-band material. One instance per ring (plus a shared base kept
  // for the no-arc fallback) so each ring can fade and glow independently.
  _makeHudMaterial() {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 1 },
        uOpacity: { value: 1 },
      },
      vertexShader: `
        attribute float aAlong;
        attribute float aSide;
        attribute float aSeed;
        attribute float aParam;
        varying float vAlong;
        varying float vSide;
        varying float vSeed;
        varying float vDash;
        void main() {
          vAlong = aAlong;
          vSide = aSide;
          vSeed = aSeed;
          vDash = aParam;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uIntensity;
        uniform float uOpacity;
        varying float vAlong;
        varying float vSide;
        varying float vSeed;
        varying float vDash;
        void main() {
          float tips = smoothstep(0.0, 0.025, vAlong) * smoothstep(1.0, 0.975, vAlong);
          float scan = exp(-pow((vAlong - fract(uTime * 0.18 + vSeed)) * 6.0, 2.0));
          float intensity;
          if (vDash > 0.5) {
            float f = fract(vAlong * vDash);
            float seg = smoothstep(0.0, 0.06, f) * smoothstep(0.8, 0.72, f);
            float inner = smoothstep(-0.12, 0.04, vSide);
            float innerEdge = exp(-pow((vSide - 0.88) * 12.0, 2.0));
            float outerEdge = exp(-pow((vSide + 0.9) * 14.0, 2.0));
            intensity = inner * 0.38 + innerEdge * 0.45 + (1.0 - inner) * seg * 0.5 + outerEdge * seg * 0.35;
          } else {
            intensity = exp(-vSide * vSide * 3.0);
          }
          intensity *= tips;
          vec3 col = mix(vec3(1.0, 0.64, 0.1), vec3(1.0, 0.9, 0.5), scan * 0.6);
          gl_FragColor = vec4(col * (1.05 + scan * 0.7) * uIntensity, clamp(intensity, 0.0, 1.0) * uOpacity);
        }
      `,
      side: THREE.DoubleSide,
      ...additive,
    });
  }

  // ----------------------------------------------------
  // 5. BACKGROUND DUST
  // ----------------------------------------------------
  _initDust() {
    const count = this.quality.dustCount;
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 26;
      positions[i * 3 + 1] = (Math.random() - 0.5) * 18;
      positions[i * 3 + 2] = -10 + Math.random() * 10;
      seeds[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

    this.dustMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) } },
      vertexShader: `
        attribute float aSeed;
        uniform float uTime;
        uniform float uPixelRatio;
        varying float vAlpha;
        void main() {
          vec3 pos = position;
          pos.y += sin(uTime * 0.1 + aSeed * 20.0) * 0.3;
          vec4 mv = modelViewMatrix * vec4(pos, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = (1.0 + aSeed * 1.5) * uPixelRatio;
          vAlpha = 0.1 + 0.25 * (0.5 + 0.5 * sin(uTime * 0.7 + aSeed * 50.0));
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          if (d > 0.5) discard;
          gl_FragColor = vec4(1.0, 0.62, 0.2, smoothstep(0.5, 0.0, d) * vAlpha);
        }
      `,
      ...additive,
    });
    this.dust = new THREE.Points(geo, this.dustMat);
    this.dust.renderOrder = 0;
    this.add(this.dust); // outside the sway pivot so the background stays put
    this._track(geo, this.dustMat);
  }

  // ----------------------------------------------------
  // 6. CLICK SPARKS POOL
  // ----------------------------------------------------
  _initClickSparksPool() {
    this.poolPositions = new Float32Array(SPARK_POOL_COUNT * 3);
    this.poolVelocities = new Float32Array(SPARK_POOL_COUNT * 3);

    const geo = new THREE.BufferGeometry();
    this.poolPosAttr = new THREE.BufferAttribute(this.poolPositions, 3);
    geo.setAttribute('position', this.poolPosAttr);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 10);

    this.poolMat = new THREE.ShaderMaterial({
      uniforms: { uOpacity: { value: 0 } },
      vertexShader: `
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(48.0 / -mv.z, 1.5, 8.0);
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          if (d > 0.5) discard;
          gl_FragColor = vec4(vec3(1.0, 0.78, 0.3) * 2.5, smoothstep(0.5, 0.0, d) * uOpacity);
        }
      `,
      ...additive,
    });
    this.poolPoints = new THREE.Points(geo, this.poolMat);
    this.poolPoints.renderOrder = 23;
    this.root.add(this.poolPoints);
    this._track(geo, this.poolMat);
  }

  // ----------------------------------------------------
  // 7. EXPANDING SHOCKWAVE RING
  // ----------------------------------------------------
  _initPulseRing() {
    const geo = new THREE.RingGeometry(0.97, 1.0, 128);
    this.pulseRingMat = new THREE.MeshBasicMaterial({
      color: COLOR_GOLD,
      opacity: 0,
      side: THREE.DoubleSide,
      ...additive,
    });
    this.pulseRingMesh = new THREE.Mesh(geo, this.pulseRingMat);
    this.pulseRingMesh.renderOrder = 3;
    this.root.add(this.pulseRingMesh);
    this._track(geo, this.pulseRingMat);
  }

  // ----------------------------------------------------
  // PUBLIC API METHODS
  // ----------------------------------------------------
  /**
   * Voice drive from the host (mic + Jarvis's voice, already smoothed and scaled by VOICE REACT):
   * { level, bass, mid, treble, raw } in 0..~2; raw = unscaled level for the HUD.
   */
  setVoiceDrive(drive) {
    Object.assign(this.voice, drive);
  }

  setMode(mode) {
    this.mode = mode;
  }

  setAudioLevels(fn) {
    this.audioLevels = fn;
  }

  setScale(s) {
    this.scale.set(s, s, s);
  }

  setPointer(pointerLocalVec3, active = true) {
    this.pointerLocal.copy(pointerLocalVec3);
    this.pointerActive = Boolean(active);
  }

  triggerBurst() {
    this.clickBurstFlash = 1.0;
    this.sparksActive = true;
    this.sparkTimer = 0.9;
    this.pulseWaveProgress = 0.0;

    for (let s = 0; s < SPARK_POOL_COUNT; s++) {
      this.poolPositions[s * 3] = 0;
      this.poolPositions[s * 3 + 1] = 0;
      this.poolPositions[s * 3 + 2] = 0;

      const dir = new THREE.Vector3().randomDirection();
      dir.z *= 0.35; // spray mostly across the reactor face
      dir.normalize().multiplyScalar(3.5 + Math.random() * 5);
      dir.toArray(this.poolVelocities, s * 3);
    }
    this.poolPosAttr.needsUpdate = true;
  }

  /** 'low' draws half of the core dust; 'high' all of it again (the perf governor steps both ways). */
  setQuality(level) {
    const dustGeo = this.dust.geometry;
    const count = dustGeo.attributes.position.count;
    dustGeo.setDrawRange(0, level === 'low' ? Math.floor(count * 0.5) : count);
  }

  // Global animation speed multiplier (panel slider, 0..3)
  setSpeed(speed) {
    this.speed = Math.max(0, speed);
  }

  // Ring (arc band) controls from the Reactor Spectrum panel's RINGS section.
  // Safe to call every frame; values are clamped/validated so bad input can't
  // produce NaNs in the animation.
  setRingSettings(cfg = {}) {
    const s = this.ringSettings;
    if (typeof cfg.ringsEnabled === 'boolean') s.ringsEnabled = cfg.ringsEnabled;
    if (Array.isArray(cfg.ringVisible)) {
      s.ringVisible = [!!cfg.ringVisible[0], !!cfg.ringVisible[1], !!cfg.ringVisible[2]];
    }
    if (['STEADY', 'RANDOM', 'SYNC', 'STILL'].includes(cfg.behaviour)) s.behaviour = cfg.behaviour;
    if (['NONE', 'SPIN UP', 'PULSE', 'EXPAND', 'ALIGN', 'RANDOM'].includes(cfg.speakBehaviour)) {
      s.speakBehaviour = cfg.speakBehaviour;
    }
    if (Number.isFinite(cfg.ringSpeed)) {
      s.ringSpeed = Math.min(3, Math.max(0.2, cfg.ringSpeed));
    }
  }

  // Pause/resume the external orbit layer (key O)
  toggleRingPause() {
    this.ringsPaused = !this.ringsPaused;
    return this.ringsPaused;
  }

  getDebugInfo() {
    return {
      simTime: +this.simTime.toFixed(3),
      ringTime: +this.ringTime.toFixed(3),
      speed: this.speed,
      ringsPaused: this.ringsPaused,
    };
  }

  getTelemetry() {
    return this.telemetry;
  }

  /**
   * Main per-frame update method (called by host scene)
   * @param {number} dt Delta time in seconds (clamped again to 0.05 here)
   * @param {THREE.Camera} camera Current perspective camera
   */
  update(dt, camera) {
    dt = Math.min(dt, 0.05);
    const simDt = dt * this.speed;
    const ringDt = this.ringsPaused ? 0 : simDt;
    this.accumulatedTime += dt;
    this.simTime += simDt;
    this.ringTime += ringDt;
    const t = this.simTime;
    const realT = this.accumulatedTime;

    // 1. Audio levels
    let audio = { level: 0, low: 0, mid: 0, high: 0, peak: false };
    if (typeof this.audioLevels === 'function') {
      audio = this.audioLevels();
    }
    const { level, low, mid, high, peak } = audio;

    // 2. Speaking state (uSpeak: 0 = idle, 1 = speaking)
    let targetSpeak = 0.0;
    if (this.mode === 'speaking') {
      targetSpeak = 1.0;
    } else if (this.mode === 'auto') {
      if (level > 0.0) {
        targetSpeak = 1.0;
        this.silenceTimer = 0;
      } else {
        this.silenceTimer += dt;
        targetSpeak = this.silenceTimer < 0.6 ? 1.0 : 0.0;
      }
    }
    this.uSpeak += (targetSpeak - this.uSpeak) * (1.0 - Math.exp(-6.0 * dt));
    const speak = this.uSpeak;
    // Voice drive (user's mic + Jarvis's voice): v swells the core, glow and ring speed; 0 in silence.
    const v = this.voice.level;
    const vBass = this.voice.bass;
    const vTreble = this.voice.treble;
    this.voiceCore += (1.0 + 0.45 * v - this.voiceCore) * (1.0 - Math.exp(-12.0 * dt));

    if (this.clickBurstFlash > 0) {
      this.clickBurstFlash = Math.max(0, this.clickBurstFlash - dt * 2.0);
    }
    const flash = this.clickBurstFlash;

    // 3. Shockwave on audio onset or idle interval
    if (peak) this.pulseWaveProgress = 0.0;
    if (realT >= this.nextPulseTime) {
      this.nextPulseTime = realT + PULSE_INTERVAL;
      if (this.pulseWaveProgress >= 1.0) this.pulseWaveProgress = 0.0;
    }

    let pulseRadius = -10.0;
    let pulseIntensity = 0.0;
    if (this.pulseWaveProgress <= 1.0) {
      this.pulseWaveProgress += dt / 1.4;
      // From the sphere surface out past the outer orbit
      pulseRadius = SPHERE_RADIUS + this.pulseWaveProgress * (PULSE_OUTER_RADIUS - SPHERE_RADIUS);
      pulseIntensity = Math.pow(Math.max(0, 1.0 - this.pulseWaveProgress), 1.5);
      this.pulseRingMesh.scale.set(pulseRadius, pulseRadius, 1.0);
      this.pulseRingMat.opacity = pulseIntensity * 0.6;
    } else {
      this.pulseRingMat.opacity = 0.0;
    }

    // 4. Core
    const breath = Math.sin((t / BREATH_PERIOD) * Math.PI * 2);
    const coreScale = (1.0 + breath * 0.06) * this.voiceCore * (1.0 + flash * 0.4);
    this.coreSprite.scale.setScalar(0.45 * coreScale);
    this.haloSprite.scale.setScalar(1.8 * coreScale * (1.0 + 0.25 * vBass));
    this.haloMat.opacity = Math.min(1.0, 0.45 + breath * 0.08 + 0.3 * v + 0.2 * vBass);
    this.starSprite.scale.setScalar(2.2 * coreScale * (1.0 + 0.6 * vBass)); // spikes grow longer with the bass
    this.starMat.rotation = Math.sin(t * 0.3) * 0.08;

    // 5. Geodesic sphere
    const energy = 1.0 + 1.5 * v + flash * 0.8; // core glow: base + level * 1.5
    this.sphereGroup.rotation.y += 0.12 * simDt * (1.0 + 4.0 * v);
    this.sphereGroup.rotation.x += 0.035 * simDt;
    this.wireMat.uniforms.uTime.value = t;
    this.wireMat.uniforms.uIntensity.value = energy;
    this.wireMat.uniforms.uWavePos.value = ((t * 0.45) % 3.0) - 1.5;
    this.wireMat.uniforms.uWaveDir.value.set(Math.cos(t * 0.13), Math.sin(t * 0.13), 0.4).normalize();
    this.chordMat.uniforms.uTime.value = t;
    this.chordMat.uniforms.uIntensity.value = energy;
    this.facetMat.uniforms.uTime.value = t * (1.0 + 2.0 * speak);
    this.facetMat.uniforms.uIntensity.value = energy;
    this.shellMat.uniforms.uIntensity.value = 1.0 + 0.6 * vBass + flash;

    // 6. Beams
    this.beamGroup.rotation.z += 0.04 * simDt * (1.0 + 4.0 * v);
    this.beamMat.uniforms.uTime.value = t;
    this.beamMat.uniforms.uBoost.value = 1.0 + 0.5 * vBass + 0.35 * vTreble + flash * 0.5; // inner light: longer / brighter

    // 7. Arc bands (the 3 thick segmented rings) — panel behaviours, voice reaction preserved
    // Ring speed follows the voice: quick ramp up, slow ease back to idle speed in silence.
    const targetArc = v;
    this.arcVoice += (targetArc - this.arcVoice) * (targetArc > this.arcVoice ? 0.12 : 0.04);
    // Inner ring turns the other way on loud peaks (eased through zero, never a jump).
    const innerTarget = this.voice.raw > 0.75 ? -1 : this.voice.raw < 0.5 ? 1 : Math.sign(this.innerDir) || 1;
    this.innerDir += (innerTarget - this.innerDir) * (1.0 - Math.exp(-3.0 * dt));
    const speedSlider = this.speed || 1;
    this.hudMat.uniforms.uTime.value = t;

    // --- speaking factor for the ring behaviours (fast in, ~600ms ease back out) ---
    // Existing threshold: uSpeak > 0.05, or any audio level above zero.
    const ringSpeakOn = speak > 0.05 || level > 0.02 || v > 0.03;
    const speakRate = ringSpeakOn ? 5.0 : 3.0;
    this.ringSpeakEase += ((ringSpeakOn ? 1 : 0) - this.ringSpeakEase) * (1 - Math.exp(-speakRate * dt));

    // Resolve the active "while speaking" effect; RANDOM re-rolls at each speech start.
    if (ringSpeakOn && !this.ringSpeakingPrev && this.ringSettings.speakBehaviour === 'RANDOM') {
      const speakChoices = ['NONE', 'SPIN UP', 'PULSE', 'EXPAND', 'ALIGN'];
      this.ringSpeakMode = speakChoices[Math.floor(Math.random() * speakChoices.length)];
    }
    if (this.ringSettings.speakBehaviour !== 'RANDOM') {
      this.ringSpeakMode = this.ringSettings.speakBehaviour;
    }
    this.ringSpeakingPrev = ringSpeakOn;

    // --- axis alignment factor (SYNC idle behaviour, ALIGN while speaking) ---
    const alignTarget =
      this.ringSettings.behaviour === 'SYNC' ? 1 : (this.ringSpeakMode === 'ALIGN' ? this.ringSpeakEase : 0);
    this.ringAlignEase += (alignTarget - this.ringAlignEase) * (1 - Math.exp(-3.5 * dt));

    if (this.hudArcs && this.hudArcs.length) {
      const syncBase = this.hudArcs[0].base;
      this.hudArcs.forEach((a, idx) => {
        // --- show/hide: fade opacity + scale over ~300ms; skip work while fully hidden ---
        const visible = this.ringSettings.ringsEnabled && this.ringSettings.ringVisible[idx] !== false;
        a.opacity += ((visible ? 1 : 0) - a.opacity) * (1 - Math.exp(-10 * dt));
        a.mat.uniforms.uOpacity.value = a.opacity;
        const hidden = !visible && a.opacity < 0.01;
        a.pivot.visible = !hidden;
        if (hidden) return;

        // --- idle behaviour targets (all changes are eased, never a jump) ---
        if (this.ringSettings.behaviour === 'RANDOM') {
          if (realT >= a.nextRandom) {
            a.nextRandom = realT + 3 + Math.random() * 3;
            a.targetSpeed = Math.random() * 3 - 1.5;               // -1.5..1.5 rad/s
            a.targetTilt = THREE.MathUtils.degToRad(Math.random() * 50 - 25); // ±25°
          }
        } else if (this.ringSettings.behaviour === 'STILL') {
          a.targetSpeed = 0;
          a.targetTilt = 0;
        } else if (this.ringSettings.behaviour === 'SYNC') {
          a.targetSpeed = syncBase;
          a.targetTilt = 0;
        } else { // STEADY: constant slow speed, each ring in its own direction
          a.targetSpeed = a.base * a.dir;
          a.targetTilt = 0;
        }
        const easeK = 1 - Math.exp(-2.5 * dt);
        a.speed += (a.targetSpeed - a.speed) * easeK;
        a.tilt += (a.targetTilt - a.tilt) * easeK;

        // --- spin: eased speed × ring-speed slider × preserved voice reaction ---
        // Inner ring x5 (reversing on peaks), middle x4, outer gold arcs x3.
        const voiceK = RING_VOICE_K[idx] ?? 3;
        let spinSpeed = a.speed * speedSlider * (this.ringSettings.ringSpeed || 1) * (1 + this.arcVoice * voiceK) * (idx === 0 ? this.innerDir : 1);
        if (this.ringSpeakEase > 0.01 && this.ringSpeakMode === 'SPIN UP') {
          spinSpeed *= 1 + 2.0 * v * this.ringSpeakEase; // ramps toward 3x on loud speech
        }
        a.angle += spinSpeed * dt;
        a.pivot.rotation[a.axis] = a.angle;

        // --- wrapper orientation: gentle tilt (RANDOM) + converge on one axis (SYNC/ALIGN) ---
        this._ringQuatA.slerpQuaternions(_QUAT_IDENTITY, a.alignQuat, this.ringAlignEase);
        this._ringQuatT.setFromAxisAngle(a.tiltAxis, a.tilt);
        a.wrap.quaternion.copy(this._ringQuatT).multiply(this._ringQuatA);

        // --- scale: fade shrink + PULSE / EXPAND while speaking ---
        let ringScale = 0.88 + 0.12 * a.opacity;
        if (this.ringSpeakEase > 0.01) {
          if (this.ringSpeakMode === 'PULSE') {
            ringScale *= 1 + 0.12 * v * this.ringSpeakEase; // 1.0..1.12 with the voice level
          } else if (this.ringSpeakMode === 'EXPAND') {
            ringScale *= 1 + 0.15 * this.ringSpeakEase * (0.8 + 0.2 * idx); // radius +15%, staggered so they spread apart
          }
        }
        a.pivot.scale.setScalar(ringScale);

        // --- material: preserved voice reaction + PULSE emissive rise ---
        let intensity = (1.0 + 0.15 * this.arcVoice) * (1.0 + 0.4 * v + flash * 0.5);
        if (this.ringSpeakEase > 0.01 && this.ringSpeakMode === 'PULSE') {
          intensity += 0.6 * v * this.ringSpeakEase;
        }
        a.mat.uniforms.uTime.value = t;
        a.mat.uniforms.uIntensity.value = intensity;
      });
    } else {
      this.hudMat.uniforms.uIntensity.value = 1.0 + 0.4 * v + flash * 0.5;
    }

    this.dustMat.uniforms.uTime.value = t;

    // 8. Click sparks
    if (this.sparksActive) {
      this.sparkTimer -= dt;
      this.poolMat.uniforms.uOpacity.value = Math.max(0, this.sparkTimer / 0.9) * 0.9;
      const drag = Math.max(0, 1.0 - 2.0 * dt);
      for (let i = 0; i < SPARK_POOL_COUNT * 3; i++) {
        this.poolPositions[i] += this.poolVelocities[i] * dt;
        this.poolVelocities[i] *= drag;
      }
      this.poolPosAttr.needsUpdate = true;
      if (this.sparkTimer <= 0) {
        this.sparksActive = false;
        this.poolMat.uniforms.uOpacity.value = 0;
      }
    }

    // 9. Telemetry
    const stabilityVal = (99.7 + Math.sin(t * 0.4) * 0.12 + 0.12).toFixed(1);
    const outputVal = (3.15 + this.voice.raw * 4 + Math.sin(t * 0.6) * 0.04).toFixed(2); // live voice level
    this.telemetry.uSpeak = parseFloat(speak.toFixed(2));
    this.telemetry.level = parseFloat(level.toFixed(2));
    this.telemetry.low = parseFloat(low.toFixed(2));
    this.telemetry.mid = parseFloat(mid.toFixed(2));
    this.telemetry.high = parseFloat(high.toFixed(2));
    this.telemetry.peak = peak;
    this.telemetry.stability = `${stabilityVal}%`;
    this.telemetry.output = `${outputVal} GJ/S`;
    this.telemetry.isPulseActive = this.pulseWaveProgress < 0.6;
    this.telemetry.isSpeaking = speak > 0.35 || this.voice.raw > 0.06; // a voice is heard (user or Jarvis)
  }

  dispose() {
    this.disposables.forEach((item) => {
      if (item && typeof item.dispose === 'function') item.dispose();
    });
    this.disposables = [];
    this.clear();
  }
}
