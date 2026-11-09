import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PcController, type Runner } from '../src/pc/controller.js';
import { clampSpeed, findBrowser, pageScript } from '../src/pc/youtube-player.js';
import { parseRemoteMessage, youtubeOptions } from '../src/telegram/remote.js';

describe('youtubeOptions', () => {
  it('splits the song from speed and quality', () => {
    expect(youtubeOptions('faded alan walker 1.5x 1080p')).toEqual({ query: 'faded alan walker', speed: 1.5, quality: 1080 });
    expect(youtubeOptions('faded 2x')).toEqual({ query: 'faded', speed: 2 });
    expect(youtubeOptions('faded 720p')).toEqual({ query: 'faded', quality: 720 });
    expect(youtubeOptions('faded 4k')).toEqual({ query: 'faded', quality: 2160 });
    expect(youtubeOptions('faded full hd speed 1.25')).toEqual({ query: 'faded', speed: 1.25, quality: 1080 });
    expect(youtubeOptions('faded double speed')).toEqual({ query: 'faded', speed: 2 });
    expect(youtubeOptions('faded .5x')).toEqual({ query: 'faded', speed: 0.5 });
  });
  it('leaves numbers that belong to the title alone', () => {
    expect(youtubeOptions('blink 182 all the small things')).toEqual({ query: 'blink 182 all the small things' });
    expect(youtubeOptions('apna time aayega 2019')).toEqual({ query: 'apna time aayega 2019' });
    expect(youtubeOptions('faded')).toEqual({ query: 'faded' });
  });
  it('ignores a speed YouTube cannot play', () => {
    expect(youtubeOptions('faded 5x')).toEqual({ query: 'faded 5x' });
  });
});

describe('youtube commands carry the settings', () => {
  const expected = { kind: 'pc', action: { action: 'youtube_play', query: 'faded alan walker', speed: 1.5, quality: 1080 } };
  it('/youtube, /pc youtube and plain sentences', () => {
    expect(parseRemoteMessage('/youtube faded alan walker 1.5x 1080p')).toEqual(expected);
    expect(parseRemoteMessage('/pc youtube faded alan walker 1.5x 1080p')).toEqual(expected);
    expect(parseRemoteMessage('play faded alan walker 1.5x 1080p')).toEqual(expected);
    expect(parseRemoteMessage('youtube pe faded alan walker 1.5x 1080p chalao')).toEqual(expected);
  });
  it('without settings nothing changes', () => {
    expect(parseRemoteMessage('/youtube faded')).toEqual({ kind: 'pc', action: { action: 'youtube_play', query: 'faded' } });
  });
});

describe('messages that used to reach the chat AI', () => {
  it('"phone ma kr" explains /phone', () => {
    expect(parseRemoteMessage('Phone ma kr')).toMatchObject({ kind: 'say' });
  });
  it('a question about the phone still goes to the AI', () => {
    expect(parseRemoteMessage('phone ki battery kya hoti hai').kind).toBe('ask');
  });
  it('Instagram reels / like / comment get a straight answer', () => {
    const r = parseRemoteMessage('Instagram ma 2 reel dek like or comment kr');
    expect(r.kind).toBe('say');
  });
  it('an Instagram DM is not caught by that', () => {
    expect(parseRemoteMessage('instagram pa akshay ko message kr "hello"').kind).toBe('insta_message');
  });
});

describe('player helpers', () => {
  it('clamps the speed to what YouTube plays', () => {
    expect(clampSpeed(5)).toBe(2);
    expect(clampSpeed(0.1)).toBe(0.25);
    expect(clampSpeed(1.5)).toBe(1.5);
  });
  it('the page script only contains validated values', () => {
    const s = pageScript(1.5, 1080);
    expect(s).toContain('const speed = 1.5;');
    expect(s).toContain('"hd1080"');
    expect(pageScript(null, null)).toContain('const speed = null;');
    expect(() => pageScript(1, 999)).toThrow();
  });
  it('finds Chrome before Edge', () => {
    const env = { ProgramFiles: 'C:\\PF', LOCALAPPDATA: 'C:\\L' } as NodeJS.ProcessEnv;
    expect(findBrowser(env, (p) => p.endsWith('msedge.exe') || p.endsWith('chrome.exe'))).toBe('C:\\PF\\Google\\Chrome\\Application\\chrome.exe');
    expect(findBrowser(env, (p) => p.endsWith('msedge.exe'))).toBe('C:\\PF\\Microsoft\\Edge\\Application\\msedge.exe');
    expect(findBrowser(env, () => false)).toBeNull();
  });
});

describe('PcController youtube_play with settings', () => {
  const html = '..."videoRenderer":{"videoId":"abcdefghijk","x":1}...';
  const make = (youtubeTuner: (id: string, t: object) => Promise<object>) => {
    const launch = vi.fn();
    const runner = { powershell: async () => '', launch, run: async () => {}, hasProtocol: async () => true } as unknown as Runner;
    const fetch = (async () => new Response(html)) as unknown as typeof globalThis.fetch;
    const pc = new PcController({ dataDir: mkdtempSync(path.join(tmpdir(), 'yt-')), platform: 'win32', runner, fetch, youtubeTuner: youtubeTuner as never });
    return { pc, launch };
  };

  it('hands the video id and settings to the player and says what was set', async () => {
    const tuner = vi.fn(async () => ({ ok: true, speed: 1.5, quality: '1080p' }));
    const { pc, launch } = make(tuner);
    const r = await pc.execute({ action: 'youtube_play', query: 'faded', speed: 1.5, quality: 1080 });
    expect(tuner).toHaveBeenCalledWith('abcdefghijk', { speed: 1.5, quality: 1080 });
    expect(r.ok).toBe(true);
    expect(r.message).toContain('1.5x');
    expect(r.message).toContain('1080p');
    expect(launch).not.toHaveBeenCalled();
  });
  it('says so when the video does not have that quality', async () => {
    const { pc } = make(async () => ({ ok: true, quality: '720p', note: '1080p is video me nahi hai, 720p laga diya' }));
    const r = await pc.execute({ action: 'youtube_play', query: 'faded', quality: 1080 });
    expect(r.message).toContain('720p laga diya');
  });
  it('still plays the video when the settings cannot be applied', async () => {
    const { pc, launch } = make(async () => ({ ok: false, error: 'Chrome ya Edge nahi mila' }));
    const r = await pc.execute({ action: 'youtube_play', query: 'faded', speed: 2 });
    expect(r.ok).toBe(true);
    expect(r.code).toBe('tune_failed');
    expect(launch).toHaveBeenCalledOnce();
  });
  it('refuses a quality YouTube does not have', async () => {
    const tuner = vi.fn();
    const { pc } = make(tuner as never);
    const r = await pc.execute({ action: 'youtube_play', query: 'faded', quality: 999 });
    expect(r.ok).toBe(false);
    expect(tuner).not.toHaveBeenCalled();
  });
  it('without settings it opens the link as before', async () => {
    const tuner = vi.fn();
    const { pc, launch } = make(tuner as never);
    const r = await pc.execute({ action: 'youtube_play', query: 'faded' });
    expect(r.ok).toBe(true);
    expect(launch).toHaveBeenCalledOnce();
    expect(tuner).not.toHaveBeenCalled();
  });
});
