import { describe, expect, it } from 'vitest';
import { faqNeedsSystem, matchFaq } from '../src/ai/faq.js';
import type { SystemStats } from '../src/system.js';

const id = (s: string) => matchFaq(s)?.id ?? null;

const SAMPLE_STATS: SystemStats = {
  cpu: { load: 22.4, cores: 8, model: 'Intel Core i5', ghz: 2.6 },
  gpu: { name: 'NVIDIA RTX 4050', load: 12, memUsedMb: 1800, memTotalMb: 6144 },
  memory: { usedPercent: 64.2, usedBytes: 10 * 1024 ** 3, totalBytes: 16 * 1024 ** 3 },
  disk: { usedPercent: 48.1, usedBytes: 240 * 1024 ** 3, totalBytes: 500 * 1024 ** 3 },
  battery: { percent: 84.6, charging: true },
  network: { rxBytesPerSec: 1200, txBytesPerSec: 400 },
  uptimeSec: 7200,
  sampledAt: '2026-11-04T16:30:00.000Z',
};

describe('built-in FAQ answers', () => {
  it('answers "what can you do" in English, Hinglish and Hindi', () => {
    for (const q of ['What can you do?', 'what all can you do', 'tum kya kya kar sakte ho', 'aap kya kar sakte hain', 'Jarvis, tum kya kya kar sakte ho?', 'तुम क्या क्या कर सकते हो', 'help', 'your features']) {
      expect(id(q), q).toBe('capabilities');
    }
  });

  it('replies in Devanagari for Hindi / Hinglish questions and English otherwise', () => {
    expect(matchFaq('tum kya kya kar sakte ho')?.hindi).toBe(true);
    expect(matchFaq('तुम कौन हो')?.hindi).toBe(true);
    expect(matchFaq('What can you do?')?.hindi).toBe(false);
    expect(matchFaq('tum kya kya kar sakte ho')?.text).toMatch(/\p{Script=Devanagari}/u);
    expect(matchFaq('What can you do?')?.text).not.toMatch(/\p{Script=Devanagari}/u);
  });

  it('answers who / how are you / greeting / thanks / user-name', () => {
    expect(id('who are you')).toBe('who');
    expect(id('tum kaun ho')).toBe('who');
    expect(id('तुम्हारा नाम क्या है')).toBe('who');
    expect(id('how are you')).toBe('how-are-you');
    expect(id('kaise ho')).toBe('how-are-you');
    expect(id('कैसा है')).toBe('how-are-you');
    expect(id('hello')).toBe('greeting');
    expect(id('हैलो')).toBe('greeting');
    expect(id('hey jarvis')).toBe('greeting');
    expect(id('thank you')).toBe('thanks');
    expect(id('शुक्रिया')).toBe('thanks');

    // Owner name check (always Akshay, sanitizes stale "Ankit")
    expect(id('what is my name')).toBe('user-name');
    expect(id('mera naam kya hai')).toBe('user-name');
    expect(id('मेरा नाम क्या है')).toBe('user-name');
    expect(matchFaq('what is my name', { userName: 'Ankit' })?.text).toBe('Your name is Akshay.');
    expect(matchFaq('mera naam kya hai', { userName: 'Ankit' })?.text).toBe('आपका नाम अक्षय है।');
  });

  it('answers "can you open apps" and how-to questions', () => {
    expect(id('can you open apps')).toBe('open-apps');
    expect(id('kya tum app khol sakte ho')).toBe('open-apps');
    expect(id('how do I open youtube')).toBe('open-apps');
    expect(id('how do i wake you')).toBe('voice-help');
    expect(id('tumse baat kaise karun')).toBe('voice-help');
    expect(id('light fan kaise on kar sakte hain')).toBe('device-help');
    expect(id('can you turn on the fan')).toBe('device-help');
  });

  it('answers time and date from the local clock in English and Devanagari Hindi', () => {
    const fixedNow = new Date(2026, 10, 4, 14, 35); // Wednesday, 4 November 2026, 2:35 PM
    for (const q of ["what's the time", 'what time is it', 'what is the date today', 'what day is it', 'time kya hua hai', 'kitne baje hain', 'aaj kaunsa din hai', 'आज कौन सा दिन है', 'समय क्या है']) {
      expect(id(q), q).toBe('time-date');
    }
    const en = matchFaq('What time is it?', { now: fixedNow });
    expect(en?.hindi).toBe(false);
    expect(en?.text).toBe('It is 2:35 PM on Wednesday, 4 November 2026.');

    const hi = matchFaq('abhi kitne baje hain', { now: fixedNow });
    expect(hi?.hindi).toBe(true);
    expect(hi?.text).toBe('अभी दोपहर के 2 बजकर 35 मिनट हुए हैं, और आज बुधवार, 4 नवंबर 2026 है।');
  });

  it('answers battery and system stats via the system() helper in English and Devanagari Hindi', () => {
    for (const q of ['what is my battery level', 'how much battery is left', 'check my system status', 'system status', 'battery kitni hai', 'बैटरी कितनी है', 'system kaisa chal raha hai', 'सिस्टम स्टेटस']) {
      expect(faqNeedsSystem(q), q).toBe(true);
      expect(id(q), q).toBe('system-stats');
    }
    const en = matchFaq('What is my battery level?', { system: SAMPLE_STATS });
    expect(en?.hindi).toBe(false);
    expect(en?.text).toBe('Battery is at 85% and charging. CPU load is 22%, RAM is at 64%, and disk is 48% used.');

    const hi = matchFaq('battery kitni hai', { system: SAMPLE_STATS });
    expect(hi?.hindi).toBe(true);
    expect(hi?.text).toBe('बैटरी 85 प्रतिशत है और चार्ज हो रही है। सीपीयू लोड 22 प्रतिशत, रैम 64 प्रतिशत और डिस्क 48 प्रतिशत इस्तेमाल हो रही है।');
  });

  it('answers list of voice commands, how to switch reply mode, and how to use Telegram remote', () => {
    for (const q of ['what are the voice commands', 'list of voice commands', 'what can i say by voice', 'voice commands batao', 'वॉइस कमांड बताओ', 'आवाज़ से क्या कमांड दे सकते हैं']) {
      expect(id(q), q).toBe('voice-commands');
    }
    expect(matchFaq('list of voice commands')?.text).toContain('open YouTube');
    expect(matchFaq('वॉइस कमांड बताओ')?.text).toMatch(/\p{Script=Devanagari}/u);

    for (const q of ['how to switch reply mode', 'how do i change reply mode', 'always reply mode kaise badle', 'reply mode kaise change kare', 'रिप्लाई मोड कैसे बदलें']) {
      expect(id(q), q).toBe('reply-mode');
    }
    expect(matchFaq('how to switch reply mode')?.text).toContain('Always reply');
    expect(matchFaq('रिप्लाई मोड कैसे बदलें')?.text).toMatch(/\p{Script=Devanagari}/u);

    for (const q of ['how to use telegram remote', 'how do i use telegram bot', 'telegram remote kaise use kare', 'telegram se kaise chalaye', 'टेलीग्राम रिमोट कैसे इस्तेमाल करें']) {
      expect(id(q), q).toBe('telegram-help');
    }
    expect(matchFaq('how to use telegram remote')?.text).toContain('/status');
    expect(matchFaq('टेलीग्राम रिमोट कैसे इस्तेमाल करें')?.text).toMatch(/\p{Script=Devanagari}/u);
  });

  it('never swallows a real command or an ordinary question', () => {
    for (const q of [
      'open youtube',
      'youtube kholo',
      'chrome kholo',
      'chrome open karo',
      'fan on',
      'light on',
      'fan on karo',
      'पंखा चालू करो',
      'play believer on spotify',
      'Mere Telegram pe bhej do ki doodh lana hai',
      'Kal subah 7 baje ka reminder laga do',
      'add task study at 7 pm',
      'kya brightness kam karne se battery bachti hai?',
      'phone ki battery kya hoti hai',
      'what is the capital of Australia',
      'भारत की राजधानी क्या है',
      'aaj mausam kaisa hai',
      'what can I do about a headache and a very long question that keeps going on and on and on',
      '',
    ]) {
      expect(id(q), q).toBeNull();
    }
  });

  it('answers without any network or model (pure function)', () => {
    const hit = matchFaq('What can you do?');
    expect(hit?.text.length).toBeGreaterThan(40);
  });
});
