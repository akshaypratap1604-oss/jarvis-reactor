import { memo, useEffect, useState } from 'react';
import { BatteryCharging, BatteryMedium, Clock3, CloudSun, Gauge as GaugeIcon, Loader2, Wifi, WifiOff } from 'lucide-react';
import { api, type Weather } from '../../lib/api';
import { useJarvisStore } from '../../store/jarvis';
import { pad2, useNow } from '../hooks';
import Panel from '../Panel';

const WEATHER_REFRESH_MS = 10 * 60_000;
// ~5 MB from Cloudflare's public speed-test endpoint, only when "Test" is pressed.
const SPEED_URL = 'https://speed.cloudflare.com/__down?bytes=5000000';

function BigClock() {
  const now = useNow(1000);
  return (
    <div className="dp-info2__clock">
      <span className="dp-info2__time dp-num">
        {pad2(now.getHours())}:{pad2(now.getMinutes())}
        <small>:{pad2(now.getSeconds())}</small>
      </span>
      <span className="dp-info2__date">
        {now.toLocaleDateString('en-GB', { weekday: 'short' })}, {now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
      </span>
    </div>
  );
}

function WeatherLine() {
  const [weather, setWeather] = useState<Weather | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const load = () =>
      api
        .weather()
        .then((w) => {
          setWeather(w);
          setFailed(false);
        })
        .catch(() => setFailed(true));
    void load();
    const t = window.setInterval(load, WEATHER_REFRESH_MS);
    return () => window.clearInterval(t);
  }, []);

  if (weather?.available && weather.temperatureC !== null)
    return (
      <div className="dp-info2__weather" title={weather.updatedAt ? `Updated ${new Date(weather.updatedAt).toLocaleTimeString()}` : undefined}>
        <span className="dp-info2__temp dp-num">
          <CloudSun size={18} aria-hidden="true" />
          {Math.round(weather.temperatureC)}°C
        </span>
        <span className="dp-info2__cond">
          {weather.condition}
          <small>{weather.location}</small>
        </span>
      </div>
    );
  return (
    <div className="dp-info2__weather is-empty">
      <CloudSun size={18} aria-hidden="true" />
      <span className="dp-info2__cond">
        {failed || weather ? 'Weather not set up' : 'Loading weather…'}
        {failed || weather ? <small>Add WEATHER_LAT / WEATHER_LON to server/.env</small> : null}
      </span>
    </div>
  );
}

const uptimeText = (sec: number) => {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : `${h}h ${pad2(m)}m`;
};

/** REAL-TIME INFO: weather (Open-Meteo for the configured place), clock, internet, battery, uptime. */
function InfoPanel({ order }: { order: number }) {
  const battery = useJarvisStore((s) => s.system?.battery ?? null);
  const uptime = useJarvisStore((s) => s.system?.uptimeSec ?? null);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [speed, setSpeed] = useState<{ state: 'idle' | 'testing' | 'done' | 'failed'; mbps?: number }>({ state: 'idle' });
  const [browserBattery, setBrowserBattery] = useState<{ percent: number; charging: boolean } | null>(null);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  // The server reports the battery; the browser's Battery API is the fallback.
  useEffect(() => {
    if (battery) return;
    const nav = navigator as Navigator & { getBattery?: () => Promise<{ level: number; charging: boolean }> };
    nav
      .getBattery?.()
      .then((b) => setBrowserBattery({ percent: Math.round(b.level * 100), charging: b.charging }))
      .catch(() => {});
  }, [battery]);

  const testSpeed = async () => {
    setSpeed({ state: 'testing' });
    try {
      const t0 = performance.now();
      const res = await fetch(`${SPEED_URL}&r=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
      const bytes = (await res.arrayBuffer()).byteLength;
      const secs = (performance.now() - t0) / 1000;
      setSpeed({ state: 'done', mbps: (bytes * 8) / secs / 1e6 });
    } catch {
      setSpeed({ state: 'failed' });
    }
  };

  const bat = battery ?? browserBattery;
  const BatIcon = bat?.charging ? BatteryCharging : BatteryMedium;

  return (
    <Panel id="info" icon={Clock3} title="Real-Time Info" order={order} className="dp-info2">
      <div className="dp-info2__top">
        <BigClock />
        <WeatherLine />
      </div>
      <ul className="dp-info2__stats">
        <li title={online ? 'Internet: online' : 'Internet: offline'}>
          {online ? <Wifi size={13} aria-hidden="true" /> : <WifiOff size={13} aria-hidden="true" />}
          <span className="dp-sr">Internet</span>
          <strong className={online ? 'is-ok' : 'is-bad'}>
            {online ? (speed.state === 'done' ? `${speed.mbps!.toFixed(1)} Mbps` : speed.state === 'failed' ? 'Test failed' : 'Online') : 'Offline'}
          </strong>
          <button type="button" className="dp-chip-btn dp-chip-btn--xs" onClick={() => void testSpeed()} disabled={!online || speed.state === 'testing'} title="Measure download speed (~5 MB)">
            {speed.state === 'testing' ? <Loader2 size={11} className="dp-spin" aria-hidden="true" /> : 'Test'}
          </button>
        </li>
        <li title={bat ? `Battery ${Math.round(bat.percent)}%${bat.charging ? ', charging' : ''}` : 'No battery'}>
          <BatIcon size={13} aria-hidden="true" className={bat?.charging ? 'is-ok' : undefined} />
          <span className="dp-sr">Battery</span>
          <strong className="dp-num">{bat ? `${Math.round(bat.percent)}%` : '—'}</strong>
        </li>
        <li title="Computer uptime">
          <GaugeIcon size={13} aria-hidden="true" />
          <span className="dp-sr">Uptime</span>
          <strong className="dp-num">{uptime !== null ? uptimeText(uptime) : '—'}</strong>
        </li>
      </ul>
    </Panel>
  );
}

export default memo(InfoPanel);
