import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApprovalQueue } from '../src/approvals.js';
import { KillSwitch } from '../src/killswitch.js';
import { TaskRouter } from '../src/ai/router.js';
import { DEFAULT_ROUTING } from '../src/ai/settings.js';
import { AiError, type AiProvider, type ChatRequestOptions } from '../src/ai/types.js';
import { PcController } from '../src/pc/controller.js';
import { approvalCommand } from '../src/telegram/approvalCommands.js';
import { parseRemoteMessage, permissionsFor } from '../src/telegram/remote.js';

const tmp = (name: string) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ks-')), name);

describe('KillSwitch', () => {
  it('engages, releases, notifies and survives a restart', () => {
    const file = tmp('kill-switch.json');
    const ks = new KillSwitch(file);
    const seen: boolean[] = [];
    ks.onChange((s) => seen.push(s.engaged));
    ks.engage('test');
    expect(new KillSwitch(file).isEngaged()).toBe(true);
    ks.release();
    expect(new KillSwitch(file).isEngaged()).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it('blocks PC actions except lock', async () => {
    const ks = new KillSwitch(null);
    ks.engage('test');
    const pc = new PcController({ dataDir: os.tmpdir(), platform: 'linux', killSwitch: ks });
    expect(await pc.execute({ action: 'open_url', url: 'https://example.com' })).toMatchObject({ ok: false, code: 'stopped' });
    expect((await pc.execute({ action: 'lock' })).code).not.toBe('stopped');
  });

  it('makes the router refuse new chats and cancels running ones', async () => {
    const ks = new KillSwitch(null);
    let aborted = false;
    const slow = {
      id: 'gemini',
      label: 'gemini',
      capabilities: ['chat'],
      modelFor: () => 'm',
      chat: (_t: string, _turns: unknown, o: ChatRequestOptions) =>
        new Promise<string>((_resolve, reject) => {
          o.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        }),
    } as unknown as AiProvider;
    const router = new TaskRouter({
      providers: { gemini: slow } as never,
      settings: () => ({ updatedAt: '', chatAuto: false, routing: structuredClone(DEFAULT_ROUTING) }),
      hasKey: () => true,
      killSwitch: ks,
    });
    const running = router.chat('chat', [{ role: 'user', content: 'hello there friend' }], {});
    await new Promise((r) => setTimeout(r, 20));
    ks.engage('test');
    router.abortAll();
    await expect(running).rejects.toBeTruthy();
    expect(aborted).toBe(true);
    await expect(router.chat('chat', [{ role: 'user', content: 'hi' }], {})).rejects.toBeInstanceOf(AiError);
  });
});

describe('ApprovalQueue', () => {
  it('adds, lists pending first, decides once and persists', () => {
    const file = tmp('approvals.json');
    const q = new ApprovalQueue(file);
    const added: string[] = [];
    const decided: string[] = [];
    q.setOnAdd((a) => added.push(a.id));
    q.setOnDecision((a) => decided.push(`${a.id}:${a.status}`));
    const a1 = q.add({ kind: 'reel', title: 'Guitar girl reel', source: 'video-studio' });
    q.add({ kind: 'message', title: 'Outreach to @singer' });
    expect(a1.id).toBe('A1');
    expect(q.decide('a1', 'approved')?.status).toBe('approved');
    expect(q.decide('A1', 'rejected')?.status).toBe('approved'); // already decided: unchanged
    expect(q.decide('A9', 'approved')).toBeNull();
    expect(added).toEqual(['A1', 'A2']);
    expect(decided).toEqual(['A1:approved']);
    expect(q.list()[0]!.id).toBe('A2');
    const again = new ApprovalQueue(file);
    expect(again.pending().map((a) => a.id)).toEqual(['A2']);
    expect(again.add({ kind: 'x', title: 'next' }).id).toBe('A3');
  });

  it('Telegram text for list / approve / reject', () => {
    const q = new ApprovalQueue(null);
    expect(approvalCommand(q, 'list', '')).toContain('Koi approval pending nahi');
    q.add({ kind: 'reel', title: 'Reel 1' });
    expect(approvalCommand(q, 'list', '')).toContain('A1 · reel · Reel 1');
    expect(approvalCommand(q, 'approve', '')).toContain('/approve A1');
    expect(approvalCommand(q, 'approve', 'A1')).toContain('✅ A1');
    expect(approvalCommand(q, 'reject', 'A1')).toContain('pehle hi approve');
    expect(approvalCommand(q, 'reject', 'Z1')).toContain('nahi mila');
  });
});

describe('Telegram parsing', () => {
  it('parses stop / resume / approvals / report', () => {
    expect(parseRemoteMessage('/stop')).toEqual({ kind: 'stop' });
    expect(parseRemoteMessage('/resume')).toEqual({ kind: 'resume' });
    expect(parseRemoteMessage('/approvals')).toEqual({ kind: 'approvals', cmd: 'list', arg: '' });
    expect(parseRemoteMessage('/approve A2')).toEqual({ kind: 'approvals', cmd: 'approve', arg: 'A2' });
    expect(parseRemoteMessage('/report')).toMatchObject({ kind: 'router', cmd: 'report' });
    expect(permissionsFor({ kind: 'stop' })).toEqual([]);
  });
});
