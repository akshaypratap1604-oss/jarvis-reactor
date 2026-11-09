import { describe, expect, it } from 'vitest';
import { AdbManager, type AdbRunner } from '../src/pc/adb.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A scripted adb: `devices` and `mdns` answers can change between calls; every call is recorded. */
function fakeRunner(script: { devices: () => string; mdns: () => string; connectOk?: boolean }) {
  const calls: string[][] = [];
  const runner: AdbRunner = {
    async adb(args) {
      calls.push(args);
      if (args[0] === 'devices') return script.devices();
      if (args[0] === 'mdns') return script.mdns();
      if (args[0] === 'connect') return script.connectOk === false ? `failed to connect to ${args[1]}` : `connected to ${args[1]}`;
      if (args[0] === 'disconnect') return '';
      if (args.includes('ro.serialno')) return 'RZCX10YX3SE\n';
      if (args.includes('ro.product.model')) return 'SM-A156E\n';
      return '';
    },
    async sleep() {},
  };
  return { runner, calls };
}

const READY = 'List of devices attached\n10.0.0.5:41277\tdevice product:a15 model:SM_A156E device:a15 transport_id:1\n';
const OFFLINE = 'List of devices attached\n10.0.0.5:41277\toffline product:a15 model:SM_A156E device:a15 transport_id:1\n';
const EMPTY = 'List of devices attached\n\n';
const MDNS = 'List of discovered mdns services\nadb-RZCX10YX3SE-09PK1s\t_adb-tls-connect._tcp\t10.0.0.5:43549\n';
const MDNS_OTHER = 'List of discovered mdns services\nadb-STRANGER999-AbCdEf\t_adb-tls-connect._tcp\t10.0.0.9:40000\n';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-adb-'));
}

describe('phone auto-reconnect', () => {
  it('learns the phone when it is ready and reconnects to its NEW port after it went offline', async () => {
    const dir = tmp();
    let state = READY;
    const { runner, calls } = fakeRunner({ devices: () => state, mdns: () => MDNS });
    const m = new AdbManager({ dataDir: dir, runner });
    await m.list(); // phone ready: its serial and Wi-Fi address are remembered
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'phone-known.json'), 'utf8'))).toMatchObject({ serials: ['RZCX10YX3SE'], last: '10.0.0.5:41277' });

    state = OFFLINE; // the wireless-debugging port changed: the old entry is dead
    const logs: string[] = [];
    const target = await m.reconnectOnce((s) => logs.push(s));
    expect(target).toBe('10.0.0.5:43549');
    expect(calls).toContainEqual(['disconnect', '10.0.0.5:41277']);
    expect(calls).toContainEqual(['connect', '10.0.0.5:43549']);
    expect(logs[0]).toMatch(/reconnected/i);
  });

  it('does nothing while a phone is already ready', async () => {
    const dir = tmp();
    const { runner, calls } = fakeRunner({ devices: () => READY, mdns: () => MDNS });
    const m = new AdbManager({ dataDir: dir, runner });
    await m.list();
    calls.length = 0;
    expect(await m.reconnectOnce()).toBeNull();
    expect(calls.some((c) => c[0] === 'connect')).toBe(false);
  });

  it('never connects to a phone it has not seen before', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'phone-known.json'), JSON.stringify({ serials: ['RZCX10YX3SE'], last: null }));
    const { runner, calls } = fakeRunner({ devices: () => EMPTY, mdns: () => MDNS_OTHER });
    const m = new AdbManager({ dataDir: dir, runner });
    expect(await m.reconnectOnce()).toBeNull();
    expect(calls.some((c) => c[0] === 'connect')).toBe(false);
  });

  it('connects a known phone found by mDNS when nothing is attached, and stays quiet with nothing known', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'phone-known.json'), JSON.stringify({ serials: ['RZCX10YX3SE'], last: null }));
    const known = fakeRunner({ devices: () => EMPTY, mdns: () => MDNS });
    expect(await new AdbManager({ dataDir: dir, runner: known.runner }).reconnectOnce()).toBe('10.0.0.5:43549');

    const none = fakeRunner({ devices: () => EMPTY, mdns: () => MDNS });
    expect(await new AdbManager({ dataDir: tmp(), runner: none.runner }).reconnectOnce()).toBeNull();
    expect(none.calls).toHaveLength(0);
  });

  it('retries a fixed 5555 address when mDNS finds nothing', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'phone-known.json'), JSON.stringify({ serials: [], last: '10.0.0.5:5555' }));
    const { runner, calls } = fakeRunner({ devices: () => EMPTY, mdns: () => 'List of discovered mdns services\n' });
    expect(await new AdbManager({ dataDir: dir, runner }).reconnectOnce()).toBe('10.0.0.5:5555');
    expect(calls).toContainEqual(['connect', '10.0.0.5:5555']);
  });
});
