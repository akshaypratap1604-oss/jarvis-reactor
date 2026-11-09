import { useEffect, useRef } from 'react';

/** Matches the background grid in layout.css (28 px cells from the top-left of the dashboard). */
const CELL = 28;
const PACKETS = 30;
const FRAME_MS = 1000 / 30; // 30 fps cap
const BASE_SPEED = 70; // px per second at speed 1x
const TURN_CHANCE = 0.3;

type Packet = { x: number; y: number; dx: number; dy: number; life: number };

/**
 * "Data Flow" neon pattern: one full-screen canvas behind the cards. Short glowing packets run
 * along the grid lines, turn at 90° on grid crossings and leave fading tails (the canvas is faded a
 * little every frame instead of storing trails). Color, brightness and speed are read from the
 * dashboard's CSS variables twice a second, so slider changes apply live without React updates.
 */
export default function NeonFlow({ rootRef }: { rootRef: React.RefObject<HTMLElement> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !root || !ctx) return;

    let w = 0;
    let h = 0;
    let dpr = 1;
    let raf = 0;
    let last = 0;
    let lastRead = 0;
    let color = '#19d3ff';
    let intensity = 1;
    let speed = 1;
    let glow = 10;

    const readVars = () => {
      const css = getComputedStyle(root);
      color = css.getPropertyValue('--neon').trim() || color;
      intensity = Number(css.getPropertyValue('--neon-intensity')) || 0;
      speed = Number(css.getPropertyValue('--neon-speed')) || 1;
      glow = parseFloat(css.getPropertyValue('--neon-glow')) || 0;
    };

    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const spawn = (p?: Packet): Packet => {
      const horizontal = Math.random() < 0.5;
      const dir = Math.random() < 0.5 ? -1 : 1;
      const packet = p ?? ({} as Packet);
      packet.x = Math.floor(Math.random() * (w / CELL)) * CELL;
      packet.y = Math.floor(Math.random() * (h / CELL)) * CELL;
      packet.dx = horizontal ? dir : 0;
      packet.dy = horizontal ? 0 : dir;
      packet.life = 3 + Math.random() * 5; // seconds
      return packet;
    };

    resize();
    readVars();
    const packets = Array.from({ length: PACKETS }, () => spawn());

    const step = (now: number) => {
      raf = requestAnimationFrame(step);
      if (now - last < FRAME_MS) return;
      const dt = Math.min(0.1, (now - (last || now)) / 1000);
      last = now;
      if (now - lastRead > 500) {
        lastRead = now;
        readVars();
      }

      // Fade what was drawn before: that is the tail.
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'lighter';

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      ctx.globalAlpha = Math.min(1, 0.25 + 0.6 * intensity);
      ctx.shadowColor = color;
      ctx.shadowBlur = Math.min(12, glow * 0.6);

      const move = BASE_SPEED * speed * dt;
      ctx.beginPath();
      for (const p of packets) {
        const x0 = p.x;
        const y0 = p.y;
        let nx = p.x + p.dx * move;
        let ny = p.y + p.dy * move;
        // Crossed a grid line: snap to it and maybe turn 90°.
        const cell = p.dx ? Math.floor(x0 / CELL) !== Math.floor(nx / CELL) : Math.floor(y0 / CELL) !== Math.floor(ny / CELL);
        if (cell && Math.random() < TURN_CHANCE) {
          if (p.dx) {
            nx = Math.round(nx / CELL) * CELL;
            p.dy = Math.random() < 0.5 ? -1 : 1;
            p.dx = 0;
          } else {
            ny = Math.round(ny / CELL) * CELL;
            p.dx = Math.random() < 0.5 ? -1 : 1;
            p.dy = 0;
          }
        }
        ctx.moveTo(x0, y0);
        ctx.lineTo(nx, ny);
        p.x = nx;
        p.y = ny;
        p.life -= dt;
        if (p.life <= 0 || p.x < -CELL || p.y < -CELL || p.x > w + CELL || p.y > h + CELL) spawn(p);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
    };

    const start = () => {
      if (!raf && !document.hidden) {
        last = 0;
        raf = requestAnimationFrame(step);
      }
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    const ro = new ResizeObserver(() => {
      resize();
      for (const p of packets) if (p.x > w || p.y > h) spawn(p);
    });
    ro.observe(canvas);
    document.addEventListener('visibilitychange', onVisibility);
    start();
    return () => {
      stop();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [rootRef]);

  return <canvas ref={canvasRef} className="dp-neon-flow" aria-hidden="true" />;
}
