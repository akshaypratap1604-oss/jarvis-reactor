import { memo, useEffect, useRef, useState } from 'react';
import { Activity } from 'lucide-react';
import { api, formatBytes, type SystemStats } from '../../lib/api';
import { useJarvisStore } from '../../store/jarvis';
import { useReducedMotion } from '../hooks';
import Panel, { Badge } from '../Panel';
import Gauge from './Gauge';
import LiveChart, { SampleRing, type Series } from './LiveChart';

type Key = 'cpu' | 'gpu' | 'ram';
const WINDOW_MS = 60_000;
const SERIES: Series<Key>[] = [
  { key: 'cpu', label: 'CPU', color: 'var(--accent)' },
  { key: 'gpu', label: 'GPU', color: '#b07cff' },
  { key: 'ram', label: 'RAM', color: '#3dfc8a' },
];
// Module level, so the last minute survives switching to the reactor and back.
// 2 s samples: 40 slots cover the window plus the sample before it.
const history = new SampleRing<Key>(40, ['cpu', 'gpu', 'ram']);

const gb = (bytes: number) => formatBytes(bytes).replace(/\.0 /, ' ');
/** "AMD Ryzen 7 7840HS w/ Radeon 780M Graphics" -> "Ryzen 7 7840HS". */
const shortCpu = (model: string | null) =>
  model
    ? model
        .replace(/\s+w\/.*$/i, '')
        .replace(/\b(AMD|Intel\(R\)|Intel|Core\(TM\)|\(R\)|\(TM\)|CPU|Processor|with.*$)\b/gi, '')
        .replace(/@.*$/, '')
        .replace(/\s+/g, ' ')
        .trim()
    : null;
const shortGpu = (name: string) => name.replace(/^(NVIDIA|AMD|Intel)\s+/i, '').replace(/\s*Laptop GPU$/i, ' Laptop').trim();

function details(s: SystemStats | null) {
  if (!s) return { cpu: '', gpu: '', ram: '', disk: '' };
  const cpuName = shortCpu(s.cpu.model);
  return {
    cpu: [cpuName, s.cpu.ghz ? `${s.cpu.ghz.toFixed(1)} GHz` : null].filter(Boolean).join(' · ') || `${s.cpu.cores} cores`,
    gpu: s.gpu ? shortGpu(s.gpu.name) : 'Not detected',
    ram: `${gb(s.memory.usedBytes)} / ${gb(s.memory.totalBytes)}`,
    disk: s.disk.totalBytes ? `${gb(s.disk.usedBytes)} / ${gb(s.disk.totalBytes)}` : '',
  };
}

/** SYSTEM PERFORMANCE: real host stats (systeminformation on the server), pushed every 2 s over /ws. */
function PerformancePanel({ order }: { order: number }) {
  const system = useJarvisStore((s) => s.system);
  const connection = useJarvisStore((s) => s.connection);
  const setSystem = useJarvisStore((s) => s.setSystem);
  const reduced = useReducedMotion();
  const [version, setVersion] = useState(0);
  const [hidden, setHidden] = useState(() => document.hidden);
  const lastSample = useRef<string | null>(null);

  // Fill at once instead of waiting for the first push.
  useEffect(() => {
    if (connection !== 'online' || useJarvisStore.getState().system) return;
    const ac = new AbortController();
    api.system(ac.signal).then(setSystem).catch(() => {});
    return () => ac.abort();
  }, [connection, setSystem]);

  useEffect(() => {
    if (!system || system.sampledAt === lastSample.current) return;
    lastSample.current = system.sampledAt;
    history.push(Date.parse(system.sampledAt) || Date.now(), { cpu: system.cpu.load, gpu: system.gpu?.load ?? null, ram: system.memory.usedPercent });
    setVersion((n) => n + 1);
  }, [system]);

  useEffect(() => {
    const onVis = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const live = connection === 'online' && Boolean(system);
  const d = details(system);
  const gpuLoad = system?.gpu ? system.gpu.load : null;
  // GPU line only when the driver reports a load.
  const series = gpuLoad === null ? SERIES.filter((s) => s.key !== 'gpu') : SERIES;

  return (
    <Panel
      id="performance"
      icon={Activity}
      title="System Performance"
      area="perf"
      order={order}
      className="dp-perf2"
      badge={
        live ? (
          <Badge tone="ok" pulse>
            Live
          </Badge>
        ) : (
          <Badge tone="muted">{connection === 'offline' ? 'Offline' : 'Connecting'}</Badge>
        )
      }
    >
      <div className="dp-perf2__gauges">
        <Gauge label="CPU" value={system ? system.cpu.load : null} detail={d.cpu} title={system?.cpu.model ?? undefined} />
        <Gauge label="GPU" value={gpuLoad} detail={d.gpu} title={system?.gpu ? `${system.gpu.name}${gpuLoad === null ? ' (load not reported by the driver)' : ''}` : 'No GPU detected'} />
        <Gauge label="RAM" value={system ? system.memory.usedPercent : null} detail={d.ram} />
        <Gauge label="Storage" value={system?.disk.totalBytes ? system.disk.usedPercent : null} detail={d.disk} />
      </div>

      <div className="dp-perf2__chart">
        <div className="dp-perf2__chart-head">
          <span className="dp-perf2__chart-title">Usage · last 60 s</span>
          <ul className="dp-legend2" aria-label="Legend">
            {series.map((s) => (
              <li key={s.key}>
                <span style={{ background: s.color }} aria-hidden="true" />
                {s.label}
              </li>
            ))}
          </ul>
        </div>
        <LiveChart samples={history} series={series} version={version} windowMs={WINDOW_MS} animate={!reduced && !hidden && live} label="CPU, GPU and RAM usage over the last 60 seconds" />
      </div>
    </Panel>
  );
}

export default memo(PerformancePanel);
