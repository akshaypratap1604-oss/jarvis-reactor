import { api } from '../lib/api';
import { MOCK_STORAGE } from '../data/mock.js';

/**
 * @typedef {{ cpu: number, gpu: number, ram: number, storage: number,
 *   gpuSimulated: boolean, source: 'live' | 'browser' }} Gauges
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// Random walk toward a target so simulated values move smoothly rather than flicker.
const walk = (value, target, step) => clamp(value + (target - value) * 0.15 + (Math.random() * 2 - 1) * step, 0, 100);

let gpu = 35;
let simCpu = 24;
let simRam = 52;

/**
 * Maps backend stats (or nothing, when offline) to the four gauge values.
 *
 * CPU, RAM and STORAGE come from the backend (/api/system and the /ws push).
 * GPU has no cheap cross-platform source, so it is always simulated and flagged.
 * Offline, CPU and RAM are a jittered simulation (CPU scaled by navigator.hardwareConcurrency).
 * performance.memory is deliberately not used: it only measures this tab's JS heap, which
 * reads as ~0% and would look like a broken gauge.
 *
 * TODO: For real GPU load, add a server-side sampler (e.g. nvidia-smi) and map it here.
 *
 * @param {import('../lib/api').SystemStats | null} stats
 * @returns {Gauges}
 */
export function toGauges(stats) {
  gpu = walk(gpu, 30 + (stats?.cpu.load ?? simCpu) * 0.4, 3);
  if (stats) {
    return {
      cpu: stats.cpu.load,
      gpu: Math.round(gpu),
      ram: stats.memory.usedPercent,
      storage: stats.disk.usedPercent,
      gpuSimulated: true,
      source: 'live',
    };
  }
  const cores = navigator.hardwareConcurrency || 4;
  simCpu = walk(simCpu, 18 + 24 / Math.sqrt(cores), 4);
  simRam = walk(simRam, 52, 1.5);
  return {
    cpu: Math.round(simCpu),
    gpu: Math.round(gpu),
    ram: Math.round(simRam),
    storage: Math.round((MOCK_STORAGE.usedBytes / MOCK_STORAGE.totalBytes) * 100),
    gpuSimulated: true,
    source: 'browser',
  };
}

/**
 * Disk usage for the STORAGE panel, from GET /api/files (the drive folder's disk).
 * Falls back to MOCK_STORAGE when the backend is offline.
 *
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ totalBytes: number, usedBytes: number, freeBytes: number, source: 'live' | 'mock' }>}
 */
export async function getStorage(signal) {
  try {
    const { storage } = await api.files.list(signal);
    return { totalBytes: storage.totalBytes, usedBytes: storage.usedBytes, freeBytes: storage.freeBytes, source: 'live' };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { ...MOCK_STORAGE, source: 'mock' };
  }
}
