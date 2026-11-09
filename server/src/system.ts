import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import si from 'systeminformation';

const execFileAsync = promisify(execFile);

export type SystemStats = {
  cpu: { load: number; cores: number; model: string | null; ghz: number | null };
  /** First real GPU. load is null when the driver does not report it (only NVIDIA via nvidia-smi does here). */
  gpu: { name: string; load: number | null; memUsedMb: number | null; memTotalMb: number | null } | null;
  memory: { usedPercent: number; usedBytes: number; totalBytes: number };
  disk: { usedPercent: number; usedBytes: number; totalBytes: number };
  battery: { percent: number; charging: boolean } | null;
  network: { rxBytesPerSec: number; txBytesPerSec: number };
  uptimeSec: number;
  sampledAt: string;
};

const clampPct = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(Math.min(100, Math.max(0, n)) * 10) / 10 : 0;
};
const nonNeg = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

// ---- Fast metrics: pure Node, no child processes, safe to compute on every request.

let lastCpu = cpuTimes();
let lastCpuLoad = 0;

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.irq + t.idle;
  }
  return { idle, total, at: Date.now() };
}

function cpuLoad() {
  const now = cpuTimes();
  // Need a meaningful window; otherwise reuse the previous reading.
  if (now.at - lastCpu.at >= 500) {
    const total = now.total - lastCpu.total;
    const idle = now.idle - lastCpu.idle;
    lastCpuLoad = total > 0 ? (1 - idle / total) * 100 : 0;
    lastCpu = now;
  }
  return clampPct(lastCpuLoad);
}

// ---- Slow metrics: systeminformation shells out (PowerShell on Windows, seconds per call).
// A single background loop refreshes them, never overlapping itself, and only while
// someone has asked for stats recently. Requests always read the last good values.

type Slow = Pick<SystemStats, 'disk' | 'battery' | 'network' | 'gpu'>;
const slow: Slow = {
  disk: { usedPercent: 0, usedBytes: 0, totalBytes: 0 },
  battery: null,
  network: { rxBytesPerSec: 0, txBytesPerSec: 0 },
  gpu: null,
};

// ---- Hardware names: read once (they do not change while running).
let hardware: { cpuModel: string | null; ghz: number | null } = { cpuModel: os.cpus()[0]?.model?.trim() || null, ghz: null };
let hardwareRead = false;

async function readHardware() {
  if (hardwareRead) return;
  hardwareRead = true;
  const [cpu, graphics] = await Promise.all([si.cpu().catch(() => null), si.graphics().catch(() => null)]);
  if (cpu) {
    const name = `${cpu.manufacturer ?? ''} ${cpu.brand ?? ''}`.replace(/\s+/g, ' ').trim();
    hardware = { cpuModel: name || hardware.cpuModel, ghz: Number(cpu.speedMax || cpu.speed) || null };
  }
  // Skip virtual / basic display adapters; prefer the card with the most memory.
  const real = (graphics?.controllers ?? [])
    .filter((c) => c.model && !/basic display|virtual|remote|parsec|meta|citrix/i.test(c.model))
    .sort((a, b) => (b.vram ?? 0) - (a.vram ?? 0))[0];
  if (real) slow.gpu = { name: real.model.replace(/\(R\)|\(TM\)/gi, '').replace(/\s+/g, ' ').trim(), load: null, memUsedMb: null, memTotalMb: real.vram || null };
}

// GPU load: nvidia-smi is the one cheap, reliable source (~50 ms). Not found once = not asked again.
let nvidiaSmi: boolean | null = null;
async function refreshGpuLoad() {
  if (nvidiaSmi === false || !slow.gpu) return;
  try {
    const { stdout } = await execFileAsync('nvidia-smi', ['--query-gpu=utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], {
      timeout: 3000,
      windowsHide: true,
    });
    const [load, used, total] = stdout.split(/\r?\n/)[0]!.split(',').map((v) => Number(v.trim()));
    nvidiaSmi = true;
    slow.gpu = { ...slow.gpu, load: Number.isFinite(load) ? clampPct(load) : null, memUsedMb: Number.isFinite(used) ? used! : null, memTotalMb: Number.isFinite(total) ? total! : slow.gpu.memTotalMb };
  } catch {
    if (nvidiaSmi === null) nvidiaSmi = false;
  }
}

const NETWORK_EVERY_MS = 2000;
const DISK_BATTERY_EVERY_MS = 60_000;
const IDLE_STOP_MS = 30_000;

let lastDemand = 0;
let loopRunning = false;
let lastDiskBattery = 0;

async function refreshDiskAndBattery() {
  const [disks, battery] = await Promise.all([si.fsSize().catch(() => null), si.battery().catch(() => null)]);
  if (disks) {
    // Sum real filesystems once each (dedupe by mount).
    const seen = new Set<string>();
    let size = 0;
    let used = 0;
    for (const d of disks) {
      if (!d.size || seen.has(d.mount)) continue;
      seen.add(d.mount);
      size += d.size;
      used += d.used;
    }
    slow.disk = { usedPercent: size ? clampPct((used / size) * 100) : 0, usedBytes: nonNeg(used), totalBytes: nonNeg(size) };
  }
  if (battery) {
    slow.battery = battery.hasBattery ? { percent: clampPct(battery.percent), charging: Boolean(battery.isCharging) } : null;
  }
}

// On some Windows builds systeminformation reports 0 bytes for every adapter, so
// Windows uses the totals from the native `netstat -e` (~0.2s, no PowerShell).
let lastNetTotals: { rx: number; tx: number; at: number } | null = null;

async function windowsNetTotals(): Promise<{ rx: number; tx: number } | null> {
  const { stdout } = await execFileAsync('netstat', ['-e'], { timeout: 5000, windowsHide: true });
  // The "Bytes" row is the first one with two large integers.
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*\S+\s+(\d{3,})\s+(\d{3,})\s*$/.exec(line);
    if (m) return { rx: Number(m[1]), tx: Number(m[2]) };
  }
  return null;
}

async function refreshNetwork() {
  if (process.platform === 'win32') {
    const totals = await windowsNetTotals().catch(() => null);
    if (!totals) return;
    const now = Date.now();
    if (lastNetTotals && now > lastNetTotals.at) {
      const secs = (now - lastNetTotals.at) / 1000;
      slow.network = {
        rxBytesPerSec: nonNeg((totals.rx - lastNetTotals.rx) / secs),
        txBytesPerSec: nonNeg((totals.tx - lastNetTotals.tx) / secs),
      };
    }
    lastNetTotals = { ...totals, at: now };
    return;
  }
  const net = await si.networkStats('*').catch(() => null);
  if (!net) return;
  slow.network = {
    rxBytesPerSec: nonNeg(net.reduce((s, n) => s + (n.rx_sec ?? 0), 0)),
    txBytesPerSec: nonNeg(net.reduce((s, n) => s + (n.tx_sec ?? 0), 0)),
  };
}

async function slowLoop() {
  if (loopRunning) return;
  loopRunning = true;
  try {
    while (Date.now() - lastDemand < IDLE_STOP_MS) {
      const started = Date.now();
      if (started - lastDiskBattery >= DISK_BATTERY_EVERY_MS) {
        lastDiskBattery = started;
        await refreshDiskAndBattery();
      }
      await refreshNetwork();
      await refreshGpuLoad();
      const wait = Math.max(250, NETWORK_EVERY_MS - (Date.now() - started));
      await new Promise((r) => setTimeout(r, wait).unref());
    }
  } finally {
    loopRunning = false;
  }
}

let firstSlowSample: Promise<void> | null = null;

/** Host stats. Fast after the first call; slow metrics may lag by a few seconds. */
export async function getSystemStats(): Promise<SystemStats> {
  lastDemand = Date.now();
  if (!firstSlowSample) {
    lastDiskBattery = Date.now();
    firstSlowSample = Promise.all([refreshDiskAndBattery(), readHardware().then(refreshGpuLoad)]).then(() => undefined);
  }
  void slowLoop();
  // Wait (bounded) for disk/battery on the very first call so the panel isn't empty.
  await Promise.race([firstSlowSample, new Promise((r) => setTimeout(r, 4000))]);

  const total = os.totalmem();
  const used = total - os.freemem();
  return {
    cpu: { load: cpuLoad(), cores: os.cpus().length, model: hardware.cpuModel, ghz: hardware.ghz },
    gpu: slow.gpu,
    memory: { usedPercent: total ? clampPct((used / total) * 100) : 0, usedBytes: nonNeg(used), totalBytes: nonNeg(total) },
    disk: slow.disk,
    battery: slow.battery,
    network: slow.network,
    uptimeSec: nonNeg(os.uptime()),
    sampledAt: new Date().toISOString(),
  };
}
