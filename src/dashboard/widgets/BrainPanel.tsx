import { memo, useEffect, useRef } from 'react';
import { Brain, Check, TriangleAlert } from 'lucide-react';
import { useGesture } from '../../context/GestureContext';
import { useKeysStore } from '../../store/keys';
import { useScreenStore } from '../../store/screen';
import { useChatStore } from '../../store/chat';
import { THEMES, useJarvisStore } from '../../store/jarvis';
import { useSettingsStore } from '../../store/settings';
import { useReducedMotion, useVoiceState, VOICE_LABEL } from '../hooks';
import Panel from '../Panel';

type P3 = { x: number; y: number; z: number };

/**
 * Head profile, sampled from crown (y = 1) to the base of the neck (y = -1.2), face toward +z.
 * Per height: half-width, depth of the face and of the back of the skull, extra protrusion on
 * the centre line (brow, nose, lips, chin), and a z shift that sets the neck behind the jaw.
 */
const PROFILE: { y: number; w: number; face: number; back: number; mid: number; shift: number }[] = [
  { y: 1.0, w: 0.12, face: 0.12, back: 0.2, mid: 0, shift: -0.05 },
  { y: 0.9, w: 0.42, face: 0.36, back: 0.58, mid: 0, shift: -0.05 },
  { y: 0.7, w: 0.6, face: 0.54, back: 0.8, mid: 0, shift: -0.05 },
  { y: 0.5, w: 0.66, face: 0.6, back: 0.88, mid: 0, shift: -0.05 },
  { y: 0.32, w: 0.67, face: 0.62, back: 0.86, mid: 0.06, shift: -0.05 }, // brow
  { y: 0.18, w: 0.65, face: 0.58, back: 0.8, mid: 0.0, shift: -0.05 }, // eyes
  { y: 0.04, w: 0.62, face: 0.58, back: 0.66, mid: 0.08, shift: -0.05 },
  { y: -0.1, w: 0.58, face: 0.56, back: 0.5, mid: 0.2, shift: -0.05 }, // nose tip
  { y: -0.22, w: 0.54, face: 0.54, back: 0.38, mid: 0.03, shift: -0.05 },
  { y: -0.36, w: 0.48, face: 0.5, back: 0.3, mid: 0.06, shift: -0.05 }, // lips
  { y: -0.5, w: 0.4, face: 0.44, back: 0.26, mid: 0.02, shift: -0.05 },
  { y: -0.62, w: 0.3, face: 0.4, back: 0.24, mid: 0.08, shift: -0.05 }, // chin
  { y: -0.72, w: 0.26, face: 0.16, back: 0.26, mid: 0, shift: -0.18 },
  { y: -0.95, w: 0.27, face: 0.22, back: 0.26, mid: 0, shift: -0.2 },
  { y: -1.2, w: 0.32, face: 0.26, back: 0.3, mid: 0, shift: -0.22 },
];
const NECK_FROM = -0.7;

/** Smooth (cosine) interpolation of the profile at height y. */
function profileAt(y: number) {
  const i = Math.max(0, PROFILE.findIndex((p) => p.y <= y) - 1);
  const a = PROFILE[i];
  const b = PROFILE[Math.min(PROFILE.length - 1, i + 1)];
  const t = a.y === b.y ? 0 : (a.y - y) / (a.y - b.y);
  const k = (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, t)))) / 2;
  const mix = (key: 'w' | 'face' | 'back' | 'mid' | 'shift') => a[key] + (b[key] - a[key]) * k;
  return { w: mix('w'), face: mix('face'), back: mix('back'), mid: mix('mid'), shift: mix('shift') };
}

/** Wireframe head: horizontal cross-sections of PROFILE plus inner "neurons". */
function buildHead() {
  const rings: P3[][] = [];
  const LON = 48;
  for (let y = 0.97; y >= -1.2; y -= 0.075) {
    const p = profileAt(y);
    rings.push(
      Array.from({ length: LON }, (_, j) => {
        const a = (j / LON) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        // Front half: face depth plus a narrow centre-line ridge (nose, lips, chin).
        const z = s >= 0 ? s * p.face + p.mid * Math.exp(-(c * c) / 0.015) * s ** 6 : s * p.back;
        return { x: c * p.w, y, z: z + p.shift };
      }),
    );
  }
  // "Neurons" inside the upper skull, linked to their nearest neighbours.
  let seed = 11;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const nodes: P3[] = Array.from({ length: 20 }, () => ({
    x: (rand() - 0.5) * 0.8,
    y: 0.25 + rand() * 0.6,
    z: (rand() - 0.5) * 1.0 - 0.15,
  }));
  const links: [number, number][] = [];
  nodes.forEach((a, i) => {
    nodes
      .map((b, j) => ({ j, d: (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2 }))
      .filter((e) => e.j > i)
      .sort((p, q) => p.d - q.d)
      .slice(0, 2)
      .forEach(({ j }) => links.push([i, j]));
  });
  return { rings, headRings: rings.filter((r) => r[0].y > NECK_FROM), nodes, links };
}

const HEAD = buildHead();

function HeadCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const theme = useJarvisStore((s) => s.theme);
  const standby = useJarvisStore((s) => s.standby);
  const reduced = useReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const accent = THEMES[theme].accent;
    let w = 0;
    let h = 0;
    let raf = 0;
    let activity = 0;
    let last = performance.now();
    let elapsed = 0;

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = r.width;
      h = r.height;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      // Slow sway around a three-quarter view, face turned to the right.
      const angle = 1.2 + Math.sin(t * 0.00025) * 0.4;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const scale = Math.min(w * 0.5, h * 0.37);
      const cx = w * 0.52;
      const cy = h * 0.43;
      const project = (p: P3) => {
        const x = p.x * cos + p.z * sin;
        const z = -p.x * sin + p.z * cos;
        const persp = 1 / (1 + z * -0.18);
        return { x: cx + x * scale * persp, y: cy - p.y * scale * persp, z };
      };

      // Base rings under the head.
      ctx.strokeStyle = accent;
      for (let i = 0; i < 3; i++) {
        ctx.globalAlpha = 0.28 - i * 0.07;
        ctx.beginPath();
        ctx.ellipse(cx, cy + scale * 1.22, w * (0.16 + i * 0.09), h * (0.03 + i * 0.012), 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Wireframe rings: brighter when facing the viewer.
      ctx.lineWidth = 0.8;
      for (const ring of HEAD.rings) {
        const pts = ring.map(project);
        for (let j = 0; j < pts.length; j++) {
          const a = pts[j];
          const b = pts[(j + 1) % pts.length];
          ctx.globalAlpha = 0.12 + Math.max(0, (a.z + 1) / 2) * 0.38;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
      // Meridians (every 4th column) for the mesh look.
      for (let j = 0; j < HEAD.rings[0].length; j += 4) {
        ctx.beginPath();
        HEAD.headRings.forEach((ring, i) => {
          const p = project(ring[j]);
          ctx.globalAlpha = 0.08 + Math.max(0, (p.z + 1) / 2) * 0.22;
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();
      }

      // Neurons and synapses pulse with activity.
      const nodes = HEAD.nodes.map(project);
      ctx.lineWidth = 1;
      HEAD.links.forEach(([a, b], k) => {
        ctx.globalAlpha = 0.25 + 0.5 * activity * (0.5 + 0.5 * Math.sin(t * 0.006 + k));
        ctx.beginPath();
        ctx.moveTo(nodes[a].x, nodes[a].y);
        ctx.lineTo(nodes[b].x, nodes[b].y);
        ctx.stroke();
      });
      ctx.fillStyle = accent;
      nodes.forEach((n, k) => {
        const pulse = 0.5 + 0.5 * Math.sin(t * (0.002 + activity * 0.006) + k * 1.7);
        ctx.globalAlpha = 0.55 + 0.45 * pulse;
        ctx.beginPath();
        ctx.arc(n.x, n.y, 1.4 + pulse * (1 + activity * 1.6), 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;
    };

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (document.hidden) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      elapsed += dt * 1000;
      const s = useJarvisStore.getState();
      const target = s.speaking ? 0.6 + 0.4 * s.audioLevel : useChatStore.getState().waiting ? 0.7 : 0.15;
      activity += (target - activity) * Math.min(1, dt * 3);
      draw(elapsed);
    };

    resize();
    const observer = new ResizeObserver(() => {
      resize();
      if (reduced || standby) draw(elapsed);
    });
    observer.observe(canvas);
    if (reduced || standby) draw(0);
    else raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [theme, reduced, standby]);

  return <canvas ref={canvasRef} className="dp-brain__canvas" role="img" aria-label="Rotating wireframe head with pulsing neural nodes" />;
}

const voiceSupported = () =>
  typeof window !== 'undefined' && Boolean((window as unknown as Record<string, unknown>).SpeechRecognition ?? (window as unknown as Record<string, unknown>).webkitSpeechRecognition);
const SYSTEM_STALE_MS = 10_000;

/** Last thing the user asked (or "processing" while the reply is on its way). */
function LastCommand() {
  const waiting = useChatStore((s) => s.waiting);
  const last = useChatStore((s) => {
    for (let i = s.messages.length - 1; i >= 0; i--) if (s.messages[i].role === 'user') return s.messages[i].content;
    return '';
  });
  return (
    <p className="dp-core__last" title={last || undefined}>
      <span className="dp-core__last-label">Last command</span>
      <span className="dp-core__last-text">{waiting ? 'Command received. Processing…' : last ? `“${last}”` : 'No commands yet.'}</span>
    </p>
  );
}

function BrainPanel({ order }: { order: number }) {
  const voice = useVoiceState();
  const assistantName = useSettingsStore((s) => s.assistantName);
  const connection = useJarvisStore((s) => s.connection);
  const sampledAt = useJarvisStore((s) => s.system?.sampledAt ?? null);
  const gemini = useKeysStore((s) => s.listing?.keys.find((k) => k.provider === 'gemini') ?? null);
  const camLive = useScreenStore((s) => s.camOn || s.status === 'on');
  const { gestureEnabled } = useGesture() as { gestureEnabled: boolean };

  const geminiOk = connection === 'online' && Boolean(gemini?.configured && gemini.enabled && gemini.status !== 'failed');
  const monitorOk = connection === 'online' && sampledAt !== null && Date.now() - new Date(sampledAt).getTime() < SYSTEM_STALE_MS;
  const modules = [
    { label: 'Voice Recognition', ok: voiceSupported(), value: voiceSupported() ? (voice === 'listening' ? 'Listening' : 'Ready') : 'Unsupported' },
    { label: 'Gemini AI', ok: geminiOk, value: geminiOk ? (voice === 'thinking' ? 'Processing' : 'Online') : connection !== 'online' ? 'Offline' : 'No key' },
    { label: 'Camera', ok: camLive, value: camLive ? 'Live' : 'Off' },
    { label: 'Gesture Control', ok: gestureEnabled, value: gestureEnabled ? 'On' : 'Off' },
    { label: 'System Monitor', ok: monitorOk, value: monitorOk ? 'Live' : 'Waiting' },
  ];

  return (
    <Panel id="brain" icon={Brain} title="AI Brain" order={order} area="brain" className="dp-brain2">
      <div className="dp-brain2__main">
        <HeadCanvas />
        <div className="dp-core">
          <span className="dp-core__name">{assistantName.toUpperCase()} CORE</span>
          <span className={`dp-core__state is-${voice}`}>
            <span className="dp-dot" aria-hidden="true" /> {VOICE_LABEL[voice]}
          </span>
          <ul className="dp-core__mods">
            {modules.map((m) => (
              <li key={m.label} className={m.ok ? 'is-ok' : 'is-warn'}>
                {m.ok ? <Check size={12} aria-hidden="true" /> : <TriangleAlert size={12} aria-hidden="true" />}
                <span>{m.label}</span>
                <em>{m.value}</em>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <LastCommand />
    </Panel>
  );
}

export default memo(BrainPanel);
