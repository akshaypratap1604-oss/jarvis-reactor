import { useEffect, useRef, useState } from 'react';
import { getSystemStats, sampleSystemStats } from '../services/system.js';

const HISTORY_LENGTH = 60;
const clamp = (value, min = 0, max = 100) => Math.min(max, Math.max(min, value));

function buildSeedHistory(base) {
  return Array.from({ length: HISTORY_LENGTH }, (_, index) => {
    const wave = Math.sin((index / HISTORY_LENGTH) * Math.PI * 3.2) * 9;
    const ripple = Math.sin(index * 1.7) * 3.5;
    return Math.round(clamp(base + wave + ripple, 8, 92));
  });
}

export default function useSystemTelemetry(intervalMs = 1000) {
  const [telemetry, setTelemetry] = useState(() => {
    const base = getSystemStats();
    const cpu = clamp(base.cpu ?? 34);
    return {
      cpu,
      gpu: clamp(cpu + 8),
      ram: clamp(base.memory ?? 62),
      storage: clamp(base.disk ?? 47),
      battery: clamp(base.battery ?? 86),
      network: base.network ?? 124,
      uptime: base.uptime ?? '---',
      cpuHistory: buildSeedHistory(cpu),
    };
  });

  const driftRef = useRef(0);

  useEffect(() => {
    const timer = setInterval(() => {
      const sampled = sampleSystemStats();
      setTelemetry((current) => {
        driftRef.current = (driftRef.current + 1) % 30;
        const gpuTarget = clamp(sampled.cpu + 7 + Math.sin(driftRef.current / 3) * 11, 6, 98);
        const cpu = clamp(sampled.cpu);
        return {
          cpu,
          gpu: Math.round(gpuTarget),
          ram: clamp(sampled.memory),
          storage: clamp(sampled.disk),
          battery: clamp(sampled.battery),
          network: sampled.network,
          uptime: sampled.uptime,
          cpuHistory: [...current.cpuHistory.slice(-(HISTORY_LENGTH - 1)), cpu],
        };
      });
    }, intervalMs);

    return () => clearInterval(timer);
  }, [intervalMs]);

  return telemetry;
}
