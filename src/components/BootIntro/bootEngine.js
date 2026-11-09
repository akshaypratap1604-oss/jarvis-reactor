// J.A.R.V.I.S. V6.5 boot intro engine (vanilla JS, no dependencies).
// BootIntro.jsx renders the markup; this file drives the animation, the
// synthesized sound effects, the HUD reactor canvas and the exit transition.
// startBootEngine(root, opts) returns a destroy() function for cleanup.

export const TITLE = 'J.A.R.V.I.S.  V6.5';
export const LOG = [
  'INITIALIZING J.A.R.V.I.S. V6.5',
  'LOADING CORE SYSTEMS',
  'CONNECTING TO NETWORK',
  'SCANNING ENVIRONMENT',
  'AI MODULES ONLINE',
  'VOICE ENGINE (GEMINI) LINKED',
  'READY FOR COMMANDS.',
];
export const STATS = [
  { k: 'CPU', v: 12, u: '%' },
  { k: 'RAM', v: 38, u: '%' },
  { k: 'GPU', v: 15, u: '%' },
  { k: 'TEMP', v: 42, u: '°C' },
];

export function startBootEngine(root, opts = {}) {
  const {
    onComplete = () => {},
    greeting = 'All systems nominal. Awaiting your command.',
    requireClick = true,
    onInitialize = () => {},
  } = opts;

  const q = (s) => root.querySelector(s);
  const qa = (s) => [...root.querySelectorAll(s)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const win = q('.jb-win');
  const hud = q('.hud');
  const cv = q('.jb-cv');
  const ctx = cv.getContext('2d');
  const gate = q('.jb-gate');
  const titleEl = q('.jb-title');

  let alive = true;
  let K = 0.42;
  const intervals = [];
  const listeners = [];
  const every = (fn, ms) => intervals.push(setInterval(fn, ms));
  const on = (t, ev, fn) => { t.addEventListener(ev, fn); listeners.push([t, ev, fn]); };

  titleEl.textContent = TITLE;

  /* ---------- waveform bars ---------- */
  const mk = (el, n) => { el.innerHTML = ''; for (let i = 0; i < n; i++) el.appendChild(document.createElement('i')); };
  mk(q('.wave'), 64);
  mk(q('.mini'), 26);

  /* ---------- clock + network ---------- */
  const MON = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  const tick = () => {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    q('.when').innerHTML = `${p(d.getHours())}:${p(d.getMinutes())} &nbsp;|&nbsp; ${p(d.getDate())} ${MON[d.getMonth()]} ${d.getFullYear()}`;
    q('.jb-net').textContent = navigator.onLine ? 'Connected' : 'Offline';
  };
  tick(); every(tick, 1000);

  /* =================== SOUND ENGINE (Web Audio, all synthesized) =================== */
  const A = { c: null, out: null, hum: null, muted: false, nb: null };
  try { A.muted = localStorage.getItem('jarvis-boot-muted') === '1'; } catch (e) { /* storage blocked */ }
  function audio() {
    if (A.c) { A.c.resume && A.c.resume(); return A.c; }
    const C = window.AudioContext || window.webkitAudioContext; if (!C) return null;
    A.c = new C(); A.out = A.c.createGain(); A.out.gain.value = A.muted ? 0 : 0.55;
    const comp = A.c.createDynamicsCompressor(); A.out.connect(comp); comp.connect(A.c.destination);
    const len = A.c.sampleRate * 2; A.nb = A.c.createBuffer(1, len, A.c.sampleRate);
    const d = A.nb.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return A.c;
  }
  const now = () => A.c.currentTime;
  function env(peak, a, d, t) { const g = A.c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); g.connect(A.out); return g; }
  function osc(type, f, t, dur) { const o = A.c.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t); o.start(t); o.stop(t + dur + 0.05); return o; }
  function noise(t, dur) { const s = A.c.createBufferSource(); s.buffer = A.nb; s.start(t, Math.random()); s.stop(t + dur); return s; }
  function bq(type, f, qv = 1) { const b = A.c.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = qv; return b; }
  const S = {
    click(v = 0.5) { if (!A.c) return; const t = now(), f = bq('highpass', 2600); noise(t, 0.05).connect(f); f.connect(env(v, 0.001, 0.03, t)); osc('square', 2300, t, 0.02).connect(env(v * 0.25, 0.001, 0.015, t)); },
    tick() { S.click(0.16); },
    clunk() { if (!A.c) return; const t = now(), o = osc('sine', 130, t, 0.4); o.frequency.exponentialRampToValueAtTime(36, t + 0.32); o.connect(env(0.9, 0.003, 0.32, t));
      const f = bq('lowpass', 900); noise(t, 0.12).connect(f); f.connect(env(0.45, 0.002, 0.08, t)); S.click(0.3); },
    servo(d = 0.45) { if (!A.c) return; const t = now(), o = osc('sawtooth', 170, t, d); o.frequency.linearRampToValueAtTime(640, t + d * 0.7); o.frequency.linearRampToValueAtTime(560, t + d);
      const l = osc('sine', 36, t, d), lg = A.c.createGain(); lg.gain.value = 28; l.connect(lg); lg.connect(o.frequency);
      const f = bq('bandpass', 1300, 2.2); o.connect(f); f.connect(env(0.2, 0.04, d, t)); },
    spinUp() { if (!A.c) return; const t = now(), d = 1.4; [0, 7].forEach((det) => { const o = osc('sawtooth', 70 + det, t, d); o.frequency.exponentialRampToValueAtTime(1100 + det * 3, t + d);
      const f = bq('lowpass', 2400); o.connect(f); f.connect(env(0.12, 0.25, d - 0.2, t)); }); },
    boom() { if (!A.c) return; const t = now(), o = osc('sine', 85, t, 1.6); o.frequency.exponentialRampToValueAtTime(26, t + 1.4); o.connect(env(1, 0.005, 1.5, t));
      const f = bq('lowpass', 320); noise(t, 0.8).connect(f); f.connect(env(0.6, 0.01, 0.6, t));
      const h = osc('triangle', 1760, t, 1); h.frequency.exponentialRampToValueAtTime(3520, t + 0.9); h.connect(env(0.06, 0.05, 0.9, t)); },
    hiss() { if (!A.c) return; const t = now(), f = bq('bandpass', 5200, 0.7); noise(t, 0.45).connect(f); f.connect(env(0.28, 0.02, 0.36, t)); S.click(0.25); },
    blip(fq = 1400) { if (!A.c) return; const t = now(); osc('square', fq, t, 0.05).connect(env(0.09, 0.002, 0.045, t)); },
    ok() { S.blip(1950); },
    chirp() { if (!A.c) return; const t = now(), o = osc('sine', 520, t, 0.16); o.frequency.exponentialRampToValueAtTime(1900, t + 0.14); o.connect(env(0.13, 0.005, 0.14, t)); },
    chime() { if (!A.c) return; const t = now(); osc('sine', 880, t, 0.8).connect(env(0.22, 0.01, 0.7, t)); osc('sine', 1320, t + 0.15, 1.1).connect(env(0.22, 0.01, 1, t + 0.15)); },
    whoosh() { if (!A.c) return; const t = now(), f = bq('bandpass', 300, 1.3); f.frequency.exponentialRampToValueAtTime(3400, t + 0.7); noise(t, 0.9).connect(f); f.connect(env(0.4, 0.28, 0.55, t)); },
    crt() { if (!A.c) return; const t = now();
      const o = osc('sine', 75, t, 0.5); o.frequency.exponentialRampToValueAtTime(28, t + 0.42); o.connect(env(0.9, 0.004, 0.42, t));
      const z = osc('sawtooth', 90, t, 0.48); z.frequency.exponentialRampToValueAtTime(2400, t + 0.44); const f = bq('bandpass', 1500, 3); z.connect(f); f.connect(env(0.16, 0.02, 0.42, t));
      osc('sine', 9600, t, 1.3).connect(env(0.018, 0.05, 1.2, t));
      const f2 = bq('bandpass', 380, 1.4); f2.frequency.setValueAtTime(380, t + 0.5); f2.frequency.exponentialRampToValueAtTime(5200, t + 1.15);
      noise(t + 0.5, 0.8).connect(f2); f2.connect(env(0.5, 0.18, 0.5, t + 0.5));
      osc('square', 140, t + 0.5, 0.12).connect(env(0.06, 0.005, 0.1, t + 0.5));
      S.click(0.7); },
    humOn() { if (!A.c || A.hum) return; const t = now(), g = A.c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.07, t + 1.5);
      const f = bq('lowpass', 190); f.connect(g); g.connect(A.out);
      const os = [55, 55.6, 110.2].map((fq) => { const o = A.c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = fq; o.connect(f); o.start(t); return o; }); A.hum = { g, os }; },
    humOff() { if (!A.hum || !A.c) return; const t = now(), { g, os } = A.hum; g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.2); os.forEach((o) => o.stop(t + 1.3)); A.hum = null; },
  };

  /* ---------- voice ---------- */
  function speak(text, done) {
    let fired = false;
    const fin = () => { if (fired) return; fired = true; R.talk = 0; done && done(); };
    try {
      if (A.muted || !('speechSynthesis' in window)) { timers.push(setTimeout(fin, 1500)); return; }
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text), vs = speechSynthesis.getVoices();
      u.voice = vs.find((v) => /en-GB/i.test(v.lang) && /male|daniel|george|arthur/i.test(v.name))
        || vs.find((v) => /en-GB/i.test(v.lang)) || vs.find((v) => /^en/i.test(v.lang)) || null;
      u.rate = 0.95; u.pitch = 0.75;
      u.onstart = () => { R.talk = 1; };
      u.onend = u.onerror = fin;
      u.onboundary = () => { R.kick = 1; };
      speechSynthesis.speak(u);
      timers.push(setTimeout(fin, 7000)); // safety net if the browser never fires onend
    } catch (e) { timers.push(setTimeout(fin, 1500)); }
  }

  /* =================== HUD REACTOR (canvas) =================== */
  const R = { rev: [1, 1, 1, 1, 1, 1, 1, 1, 1], core: 1, flash: 0, talk: 0, kick: 0, t: 0, energy: 0.25 };
  const tw = [];
  const tween = (o, k, to, dur) => tw.push({ o, k, from: o[k], to, dur, st: performance.now() });
  let W = 0, H = 0, DPR = 1;
  function size() { DPR = Math.min(2, devicePixelRatio || 1); const r = cv.getBoundingClientRect(); W = r.width; H = r.height; cv.width = W * DPR; cv.height = H * DPR; }
  const ro = new ResizeObserver(size); ro.observe(cv); size();
  const TAU = Math.PI * 2;
  const PARTS = Array.from({ length: 54 }, () => ({ r: 0.55 + Math.random() * 0.17, a: Math.random() * TAU, s: (0.12 + Math.random() * 0.4) * (Math.random() < 0.5 ? -1 : 1), z: 0.6 + Math.random() * 1.5, f: Math.random() * TAU }));
  const rgba = (c, a) => `rgba(${c},${Math.max(0, Math.min(1, a))})`;
  const CY = '24,216,255', HOT = '225,250,255', MID = '40,190,255';
  function neon(cx, cy, r, a0, a1, lw, a) {
    ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1);
    ctx.lineWidth = lw * 3; ctx.strokeStyle = rgba(CY, a * 0.09); ctx.stroke();
    ctx.lineWidth = lw * 1.7; ctx.strokeStyle = rgba(CY, a * 0.18); ctx.stroke();
    ctx.lineWidth = lw; ctx.strokeStyle = rgba(MID, a * 0.8); ctx.stroke();
    ctx.lineWidth = Math.max(1, lw * 0.3); ctx.strokeStyle = rgba(HOT, a * 0.9); ctx.stroke();
  }
  function ring(cx, cy, r, a0, a1, lw, a, c = CY) { ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1); ctx.lineWidth = lw; ctx.strokeStyle = rgba(c, a); ctx.stroke(); }
  function spoke(cx, cy, a, r0, r1) { const c = Math.cos(a), s = Math.sin(a); ctx.moveTo(cx + c * r0, cy + s * r0); ctx.lineTo(cx + c * r1, cy + s * r1); }
  function glowDot(x, y, r, a) { const g = ctx.createRadialGradient(x, y, 0, x, y, r * 4); g.addColorStop(0, rgba(HOT, a)); g.addColorStop(0.3, rgba(CY, a * 0.5)); g.addColorStop(1, rgba(CY, 0)); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r * 4, 0, TAU); ctx.fill(); }

  function draw() {
    if (!alive) return;
    const n = performance.now();
    for (let i = tw.length - 1; i >= 0; i--) { const w = tw[i], p = Math.min(1, (n - w.st) / w.dur), e = 1 - Math.pow(1 - p, 3); w.o[w.k] = w.from + (w.to - w.from) * e; if (p >= 1) tw.splice(i, 1); }
    R.t = n / 1000; R.flash *= 0.92; R.kick *= 0.9;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.globalCompositeOperation = 'source-over'; ctx.clearRect(0, 0, W, H);
    const cx = W / 2, cy = H / 2, Sz = Math.min(W, H) / 2 * 0.92, t = R.t, rv = R.rev, c = R.core;
    const pulse = 1 + 0.035 * Math.sin(t * 2.2) + R.talk * 0.1 * Math.abs(Math.sin(t * 13)) + R.kick * 0.12;
    ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'butt';
    let g;

    if (c > 0) { g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Sz * 1.1);
      g.addColorStop(0, rgba('30,170,255', 0.22 * c)); g.addColorStop(0.45, rgba('10,100,210', 0.09 * c)); g.addColorStop(1, rgba('10,100,210', 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, Sz * 1.1, 0, TAU); ctx.fill(); }

    if (rv[0] > 0) { ctx.lineWidth = 1; ctx.strokeStyle = rgba(CY, 0.3 * rv[0]); ctx.beginPath();
      [[-1.14, -0.4], [0.4, 1.14]].forEach(([a, b]) => { ctx.moveTo(cx + a * Sz, cy); ctx.lineTo(cx + b * Sz, cy); ctx.moveTo(cx, cy + a * Sz); ctx.lineTo(cx, cy + b * Sz); }); ctx.stroke();
      ctx.strokeStyle = rgba(CY, 0.45 * rv[0]); ctx.beginPath();
      for (let k = 1; k <= 7; k++) { const d = Sz * (0.4 + k * 0.1), l = k % 2 ? 3 : 6;
        [d, -d].forEach((x) => { ctx.moveTo(cx + x, cy - l); ctx.lineTo(cx + x, cy + l); });
        [d, -d].forEach((y) => { ctx.moveTo(cx - l, cy + y); ctx.lineTo(cx + l, cy + y); }); }
      ctx.stroke(); }

    if (rv[1] > 0.95 && ctx.createConicGradient) { const a = t * 0.55; g = ctx.createConicGradient(a, cx, cy);
      g.addColorStop(0, rgba(CY, 0.2)); g.addColorStop(0.07, rgba(CY, 0.03)); g.addColorStop(0.12, rgba(CY, 0)); g.addColorStop(1, rgba(CY, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, Sz * 0.97, 0, TAU); ctx.arc(cx, cy, Sz * 0.44, 0, TAU, true); ctx.fill('evenodd'); }

    if (rv[0] > 0) { ring(cx, cy, Sz, -Math.PI / 2, -Math.PI / 2 + TAU * rv[0], 1.2, 0.45);
      ring(cx, cy, Sz * 1.04, -Math.PI / 2, -Math.PI / 2 + TAU * rv[0], 1, 0.14);
      for (let k = 0; k < 6; k++) { const a = k * TAU / 6 + t * 0.03; glowDot(cx + Math.cos(a) * Sz, cy + Math.sin(a) * Sz, 1.8, 0.9 * rv[0]); } }

    { const segs = 12, sp = TAU / segs, rot = t * 0.08, cnt = Math.floor(segs * rv[1]);
      for (let k = 0; k < cnt; k++) { const a = rot + k * sp; neon(cx, cy, Sz * 0.9, a, a + sp * 0.62, Sz * 0.03, 0.95); } }

    { const nT = 120, rot = -t * 0.05, cnt = Math.floor(nT * rv[2]);
      ctx.lineWidth = 1.2; ctx.strokeStyle = rgba(CY, 0.38); ctx.beginPath();
      for (let k = 0; k < cnt; k++) if (k % 8) spoke(cx, cy, rot + k * TAU / nT, Sz * 0.805, Sz * 0.83); ctx.stroke();
      ctx.lineWidth = 2.2; ctx.strokeStyle = rgba(HOT, 0.85); ctx.beginPath();
      for (let k = 0; k < cnt; k += 8) spoke(cx, cy, rot + k * TAU / nT, Sz * 0.795, Sz * 0.85); ctx.stroke(); }

    if (rv[3] > 0) { const rot = t * 0.16, sw = rv[3];
      [[0, 0.5], [0.58, 0.8]].forEach(([s, e]) => { const a0 = rot + TAU * s, a1 = rot + TAU * (s + (e - s) * sw); neon(cx, cy, Sz * 0.745, a0, a1, Sz * 0.016, 1);
        glowDot(cx + Math.cos(a1) * Sz * 0.745, cy + Math.sin(a1) * Sz * 0.745, 2.2, 0.9 * sw); });
      ring(cx, cy, Sz * 0.71, -rot * 1.3, -rot * 1.3 + TAU * 0.32 * sw, 2, 0.75);
      ring(cx, cy, Sz * 0.71, -rot * 1.3 + Math.PI, -rot * 1.3 + Math.PI + TAU * 0.12 * sw, 2, 0.55); }

    { const nD = 150, cnt = Math.floor(nD * rv[4]);
      for (let k = 0; k < cnt; k++) { const a = k * TAU / nD - t * 0.02, sh = Math.pow(Math.max(0, Math.cos(a - t * 1.3)), 6);
        ctx.fillStyle = rgba(sh > 0.3 ? HOT : CY, 0.35 + 0.65 * sh); ctx.beginPath(); ctx.arc(cx + Math.cos(a) * Sz * 0.66, cy + Math.sin(a) * Sz * 0.66, 1 + sh * 1.4, 0, TAU); ctx.fill(); } }

    if (rv[4] > 0) { PARTS.forEach((p) => { const a = p.a + t * p.s * (1 + R.talk), r = Sz * p.r, tw2 = 0.45 + 0.55 * Math.sin(t * 3 + p.f);
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      ctx.strokeStyle = rgba(CY, 0.25 * rv[4] * tw2); ctx.lineWidth = p.z * 0.8; ctx.beginPath(); ctx.arc(cx, cy, r, a - p.s * 0.25, a); ctx.stroke();
      ctx.fillStyle = rgba(HOT, 0.8 * rv[4] * tw2); ctx.beginPath(); ctx.arc(x, y, p.z, 0, TAU); ctx.fill(); }); }

    if (rv[5] > 0) { ring(cx, cy, Sz * 0.6, 0, TAU * rv[5], 1.4, 0.7);
      for (let k = 0; k < 4; k++) { const a = k * TAU / 4 - t * 0.12 + Math.PI / 4, x = cx + Math.cos(a) * Sz * 0.6, y = cy + Math.sin(a) * Sz * 0.6;
        glowDot(x, y, 3, 0.5 * rv[5]); ctx.save(); ctx.translate(x, y); ctx.rotate(a); ctx.fillStyle = rgba(HOT, rv[5]); ctx.fillRect(-5, -5, 10, 10); ctx.restore(); } }

    if (rv[6] > 0) { const nT = 180, rot = t * 0.22, cnt = Math.floor(nT * rv[6]);
      ring(cx, cy, Sz * 0.468, 0, TAU * rv[6], 1, 0.5); ring(cx, cy, Sz * 0.552, 0, TAU * rv[6], 1, 0.5);
      ctx.lineWidth = 1.3; ctx.strokeStyle = rgba(CY, 0.42); ctx.beginPath();
      for (let k = 0; k < cnt; k++) if (k % 5) spoke(cx, cy, rot + k * TAU / nT, Sz * 0.478, Sz * 0.542); ctx.stroke();
      ctx.lineWidth = 1.8; ctx.strokeStyle = rgba(HOT, 0.75); ctx.beginPath();
      for (let k = 0; k < cnt; k += 5) spoke(cx, cy, rot + k * TAU / nT, Sz * 0.474, Sz * 0.546); ctx.stroke(); }

    if (rv[7] > 0) { neon(cx, cy, Sz * 0.43, 0, TAU * rv[7], Sz * 0.009, 0.95); ring(cx, cy, Sz * 0.395, 0, TAU * rv[7], 1, 0.55);
      const rot = -t * 0.32; for (let k = 0; k < 3; k++) { const a = rot + k * TAU / 3; neon(cx, cy, Sz * 0.412, a, a + 0.55 * rv[7], Sz * 0.006, 0.8); } }

    if (rv[8] > 0) { ring(cx, cy, Sz * 0.355, 0, TAU * rv[8], Sz * 0.05, 0.08); ring(cx, cy, Sz * 0.355, 0, TAU * rv[8], 1.5, 0.7, HOT);
      const rot = t * 0.5; for (let k = 0; k < 6; k++) { const a = rot + k * TAU / 6; ring(cx, cy, Sz * 0.33, a, a + 0.35 * rv[8], 2.2, 0.6); } }

    if (c > 0) { const cr = Sz * 0.32 * c * pulse;
      g = ctx.createRadialGradient(cx, cy, 0, cx, cy, cr * 2);
      g.addColorStop(0, rgba('120,230,255', 0.55 * c)); g.addColorStop(0.35, rgba('24,190,255', 0.22 * c)); g.addColorStop(1, rgba(CY, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, cr * 2, 0, TAU); ctx.fill();
      g = ctx.createRadialGradient(cx, cy, 0, cx, cy, cr);
      g.addColorStop(0, rgba('255,255,255', c)); g.addColorStop(0.16, rgba('245,255,255', c)); g.addColorStop(0.38, rgba('140,236,255', 0.85 * c));
      g.addColorStop(0.7, rgba('24,170,240', 0.42 * c)); g.addColorStop(1, rgba('10,120,220', 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, cr, 0, TAU); ctx.fill();
      for (let k = 0; k < 2; k++) { const r = cr * (0.55 + k * 0.18), a = t * (k ? -1.4 : 1.1); ring(cx, cy, r, a, a + TAU * 0.7, 1.2, 0.35 * c, HOT); }
      ctx.save(); ctx.translate(cx, cy); ctx.scale(1, 0.045);
      g = ctx.createRadialGradient(0, 0, 0, 0, 0, Sz * 1.15); g.addColorStop(0, rgba(HOT, 0.65 * c * pulse)); g.addColorStop(0.35, rgba(CY, 0.16 * c)); g.addColorStop(1, rgba(CY, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, Sz * 1.15, 0, TAU); ctx.fill(); ctx.restore();
      ctx.save(); ctx.translate(cx, cy); ctx.scale(0.035, 1);
      g = ctx.createRadialGradient(0, 0, 0, 0, 0, Sz * 0.7); g.addColorStop(0, rgba(HOT, 0.35 * c)); g.addColorStop(1, rgba(CY, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, Sz * 0.7, 0, TAU); ctx.fill(); ctx.restore(); }

    ctx.globalCompositeOperation = 'source-over';
    if (R.flash > 0.01) { ctx.fillStyle = rgba('200,250,255', R.flash); ctx.fillRect(0, 0, W, H); }
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);

  /* ---------- waveforms ---------- */
  const wv = qa('.wave i'), mn = qa('.mini i');
  every(() => {
    const amp = R.energy + R.talk * 0.55 + R.kick * 0.3;
    wv.forEach((b, i) => { const c = 1 - Math.abs(i - wv.length / 2) / (wv.length / 2); b.style.transform = `scaleY(${Math.max(0.06, Math.min(1, (0.15 + Math.random() * 0.85) * amp * (0.4 + c * 0.8)))})`; });
    mn.forEach((b, i) => { b.style.transform = `scaleY(${Math.max(0.1, Math.min(1, (0.2 + Math.random() * 0.8) * (0.3 + amp) * (0.5 + i / mn.length * 0.6)))})`; });
  }, 90);

  /* ---------- stats ---------- */
  const statVal = qa('.st-val'), statBar = qa('.st .bar > div');
  const setStat = (i, v) => { statVal[i].textContent = v + STATS[i].u; statBar[i].style.width = v + '%'; };
  let drift = true;
  every(() => { if (!drift) return; STATS.forEach((s, i) => {
    const lo = s.k === 'TEMP' ? 38 : Math.max(3, s.v - 6), hi = s.k === 'TEMP' ? 48 : s.v + 8;
    setStat(i, Math.round(lo + Math.random() * (hi - lo))); }); }, 2200);

  /* =================== BOOT TIMELINE =================== */
  let timers = [], bootId = 0, exiting = false, OFF = 0;
  const at = (ms, fn) => timers.push(setTimeout(fn, ms + OFF));
  const show = (el) => el && el.classList.add('in');
  function clearAll() { timers.forEach(clearTimeout); timers = []; tw.length = 0; }
  function countTo(i, dur) { const st = performance.now(), v0 = STATS[i].v;
    (function f() { if (!alive) return; const p = Math.min(1, (performance.now() - st) / dur); setStat(i, Math.round(v0 * (1 - Math.pow(1 - p, 3)))); if (p < 1) requestAnimationFrame(f); })(); }
  const sfill = q('.sbar > div'), spct = q('.jb-spct');

  function finish() {
    clearAll(); OFF = 0; hud.classList.remove('crt-in'); q('.crt').classList.remove('on');
    qa('.rv').forEach(show); qa('.ok').forEach((o) => o.classList.remove('wait'));
    titleEl.textContent = TITLE;
    STATS.forEach((s, i) => setStat(i, s.v));
    sfill.style.width = '34%'; spct.textContent = '34%';
    R.rev = R.rev.map(() => 1); R.core = 1; R.energy = 0.25;
    hud.classList.remove('booting'); drift = true;
  }

  function boot() {
    clearAll(); drift = false; OFF = 0; bootId++; exiting = false;
    root.classList.remove('leave'); hud.classList.remove('exit');
    audio();
    const id = bootId;
    if (reduce) { finish(); S.chime(); timers.push(setTimeout(() => speak(greeting, () => { if (id === bootId) exit(true); }), 400)); return; }

    hud.classList.add('booting');
    qa('.rv').forEach((e) => e.classList.remove('in'));
    qa('.ok').forEach((o) => o.classList.add('wait'));
    titleEl.innerHTML = '<span class="cur">_</span>';
    STATS.forEach((s, i) => setStat(i, 0));
    sfill.style.width = '0%'; spct.textContent = '0%';
    R.rev = R.rev.map(() => 0); R.core = 0; R.energy = 0; R.flash = 0;
    try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }

    // CRT power-on: dot -> horizontal line -> stretches vertically to open the window
    show(q('.gridbg'));
    hud.classList.remove('crt-in'); void hud.offsetWidth; hud.classList.add('crt-in');
    const crt = q('.crt'); crt.classList.remove('on'); void crt.offsetWidth; crt.classList.add('on');
    S.crt();
    timers.push(setTimeout(() => crt.classList.remove('on'), 1300));
    OFF = 1200; // everything below starts after the window has opened

    at(0, () => { hud.classList.remove('flicker'); void hud.offsetWidth; hud.classList.add('flicker'); S.humOn(); S.click(0.6); });
    at(400, () => { show(q('.frame')); S.servo(0.9); });
    [600, 820, 1040, 1260].forEach((ms) => at(ms, () => S.click(0.55)));
    at(900, () => { show(q('.ruler')); show(q('.chev')); });
    at(1300, () => { show(q('.gridbg')); const sc = q('.scan'); sc.classList.remove('go'); void sc.offsetWidth; sc.classList.add('go'); S.whoosh(); });
    at(1700, () => S.spinUp());
    R.rev.forEach((_, k) => at(1700 + k * 170, () => { tween(R.rev, k, 1, 650); S.clunk(); }));
    at(3100, () => { tween(R, 'core', 1, 900); R.flash = 0.55; R.energy = 0.15; S.boom(); });
    at(3400, () => { let i = 0; const ty = setInterval(() => { i++;
      titleEl.innerHTML = TITLE.slice(0, i).replace(/ /g, '&nbsp;') + '<span class="cur">_</span>'; S.tick();
      if (i >= TITLE.length) { clearInterval(ty); titleEl.textContent = TITLE; } }, 65); timers.push(ty); });
    at(4500, () => { show(q('.sub')); S.servo(0.3); });
    at(4700, () => { show(q('.rule')); S.click(0.4); });
    qa('.ln').forEach((ln, i) => { at(4800 + i * 330, () => { show(ln); S.blip(1100 + i * 60); });
      if (!ln.classList.contains('last')) at(4800 + i * 330 + 190, () => { ln.querySelector('.ok').classList.remove('wait'); S.ok(); }); });
    qa('.menu .rv').forEach((b, i) => at(5200 + i * 230, () => { show(b); S.hiss(); }));
    qa('.st').forEach((st, i) => at(6300 + i * 180, () => { show(st); countTo(i, 700); S.chirp(); }));
    at(7100, () => { show(q('.info')); S.whoosh(); });
    at(7350, () => { show(q('.store')); S.servo(0.35);
      const st = performance.now(); (function f() { if (!alive) return; const p = Math.min(1, (performance.now() - st) / 800), v = Math.round(34 * p); sfill.style.width = v + '%'; spct.textContent = v + '%'; if (p < 1) requestAnimationFrame(f); })(); });
    at(7600, () => { show(q('.divider')); show(q('.quote')); S.click(0.3); });
    at(8000, () => { show(q('.online')); show(q('.mini')); show(q('.wave')); show(q('.stable')); R.energy = 0.25; S.chime(); });
    at(8500, () => speak(greeting, () => { if (id === bootId) timers.push(setTimeout(() => exit(false), 600)); }));
    at(9200, () => { S.humOff(); hud.classList.remove('booting'); drift = true; });
  }

  /* =================== EXIT: zoom into core, flash, reveal the app =================== */
  function exit(fast) {
    if (exiting) return; exiting = true; bootId++; clearAll();
    try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    S.humOff();
    const reveal = () => { root.classList.add('leave'); timers.push(setTimeout(() => { if (alive) onComplete(); }, 900)); };
    if (fast || reduce) { reveal(); return; }
    const r = q('.core').getBoundingClientRect(), h = hud.getBoundingClientRect();
    hud.style.transformOrigin = `${(r.left - h.left + r.width / 2) / K}px ${(r.top - h.top + r.height / 2) / K}px`;
    S.servo(0.6); S.whoosh(); tween(R, 'core', 2.4, 700);
    hud.classList.add('exit');
    timers.push(setTimeout(() => { const f = q('.jb-flash'); f.classList.remove('go'); void f.offsetWidth; f.classList.add('go'); S.boom(); reveal(); }, 600));
  }

  /* ---------- fit the fixed 1500x985 window to the screen ---------- */
  function fit() {
    K = innerWidth < 700 ? innerWidth * 0.94 / 1500 : Math.min(innerWidth * 0.6 / 1500, innerHeight * 0.74 / 985);
    win.style.setProperty('--k', K);
  }
  fit(); on(window, 'resize', fit);

  /* ---------- controls ---------- */
  const muteBtn = q('.jb-mute');
  const paintMute = () => { muteBtn.textContent = 'SOUND: ' + (A.muted ? 'OFF' : 'ON'); muteBtn.setAttribute('aria-pressed', String(A.muted)); };
  paintMute();
  const start = () => { gate.hidden = true; onInitialize(); boot(); };
  on(q('.jb-start'), 'click', start);
  on(q('.jb-reboot'), 'click', boot);
  on(muteBtn, 'click', () => {
    A.muted = !A.muted; paintMute();
    try { localStorage.setItem('jarvis-boot-muted', A.muted ? '1' : '0'); } catch (e) { /* storage blocked */ }
    if (A.out) A.out.gain.value = A.muted ? 0 : 0.55;
    if (A.muted) try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
  });
  on(window, 'keydown', (e) => {
    if (!gate.hidden && e.key === 'Enter') { e.preventDefault(); start(); }
    else if (e.key === 'Escape' && !exiting) { gate.hidden = true; finish(); exit(true); }
  });
  qa('.menu button').forEach((b) => on(b, 'click', () => { audio(); S.click(0.5); S.blip(1600); R.kick = 1; }));
  try { speechSynthesis.getVoices(); } catch (e) { /* ignore */ }

  if (requireClick) { gate.hidden = false; q('.jb-start').focus({ preventScroll: true }); }
  else { gate.hidden = true; boot(); }

  return function destroy() {
    alive = false; clearAll();
    intervals.forEach(clearInterval);
    listeners.forEach(([t, ev, fn]) => t.removeEventListener(ev, fn));
    ro.disconnect();
    try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    if (A.c) A.c.close().catch(() => {});
  };
}
