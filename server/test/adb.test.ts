import { describe, expect, it } from 'vitest';
import { AdbManager, normalizeNumber, parseDevices, parseNodes, type AdbRunner } from '../src/pc/adb.js';

const USB = 'RZCX10YX3SE            device product:a15xnndins model:SM_A156E device:a15x transport_id:2';
const WIFI = '10.39.248.244:5555     device product:a15xnndins model:SM_A156E device:a15x transport_id:4';
const SEND_XML =
  '<hierarchy><node index="0" text="" content-desc="Send" class="android.widget.ImageButton" bounds="[959,2197][1059,2297]" />' +
  '<node index="1" text="Hi" content-desc="" class="android.widget.EditText" bounds="[20,2200][940,2290]" /></hierarchy>';

/** A fake adb: `devices -l` answers with `list`; every other call is recorded. */
function fake(list: string[], extra: (args: string[]) => string | undefined = () => undefined) {
  const calls: string[][] = [];
  const runner: AdbRunner = {
    async adb(args) {
      calls.push(args);
      if (args[0] === 'devices') return `List of devices attached\n${list.join('\n')}\n\n`;
      if (args.includes('getprop')) return 'SM-A156E\n';
      return extra(args) ?? '';
    },
    sleep: async () => {},
  };
  // The commands sent to the phone itself (the model-name lookup is bookkeeping, not an action).
  return { runner, calls, commands: () => calls.filter((c) => c[0] === '-s' && !c.includes('getprop')).map((c) => c.slice(2).join(' ')) };
}

describe('parseDevices', () => {
  it('reads serial, state and model for USB and Wi-Fi phones', () => {
    const rows = parseDevices(`List of devices attached\n${USB}\n${WIFI}\nXYZ123 unauthorized transport_id:5\n* daemon started successfully\n`);
    expect(rows).toEqual([
      { serial: 'RZCX10YX3SE', state: 'device', model: 'SM A156E' },
      { serial: '10.39.248.244:5555', state: 'device', model: 'SM A156E' },
      { serial: 'XYZ123', state: 'unauthorized', model: null },
    ]);
  });

  it('returns nothing for an empty list', () => {
    expect(parseDevices('List of devices attached\n\n')).toEqual([]);
  });
});

describe('normalizeNumber', () => {
  it('turns Indian numbers into +91 form', () => {
    expect(normalizeNumber('9917793216')).toBe('+919917793216');
    expect(normalizeNumber('99177 93216')).toBe('+919917793216');
    expect(normalizeNumber('09917793216')).toBe('+919917793216');
    expect(normalizeNumber('+91 99177-93216')).toBe('+919917793216');
    expect(normalizeNumber('919917793216')).toBe('+919917793216');
  });

  it('rejects things that are not phone numbers', () => {
    expect(normalizeNumber('abc')).toBeNull();
    expect(normalizeNumber('123')).toBeNull();
    expect(normalizeNumber('9917793216; rm -rf /')).toBeNull();
    expect(normalizeNumber('')).toBeNull();
  });
});

describe('parseNodes', () => {
  it('finds the centre of a described element', () => {
    const send = parseNodes(SEND_XML).find((n) => n.desc === 'Send');
    expect(send).toMatchObject({ x: 1009, y: 2247 });
  });
});

describe('AdbManager.list', () => {
  it('makes the only connected phone the active one', async () => {
    const { runner } = fake([USB]);
    const res = await new AdbManager({ runner }).list();
    expect(res).toMatchObject({ adb: true, active: 'RZCX10YX3SE' });
    expect(res.devices[0]).toMatchObject({ transport: 'usb', model: 'SM-A156E', active: true });
  });

  it('leaves the choice open when two phones are ready, and tells Wi-Fi from USB', async () => {
    const { runner } = fake([USB, WIFI]);
    const res = await new AdbManager({ runner }).list();
    expect(res.active).toBeNull();
    expect(res.devices.map((d) => d.transport)).toEqual(['usb', 'wifi']);
  });

  it('selects a connected phone and refuses one that is not connected', async () => {
    const { runner } = fake([USB, WIFI]);
    const adb = new AdbManager({ runner });
    expect((await adb.select('10.39.248.244:5555')).active).toBe('10.39.248.244:5555');
    await expect(adb.select('NOTTHERE1')).rejects.toThrow('not connected');
    await expect(adb.select('bad serial; rm')).rejects.toThrow('Invalid');
  });
});

describe('AdbManager.act', () => {
  it('says so when no phone is connected', async () => {
    const { runner } = fake([]);
    expect(await new AdbManager({ runner }).act({ action: 'key', key: 'home' })).toMatchObject({ ok: false, code: 'no_device' });
  });

  it('does not call anyone without confirm', async () => {
    const { runner, commands } = fake([USB]);
    const res = await new AdbManager({ runner }).act({ action: 'call', number: '9917793216' });
    expect(res).toMatchObject({ ok: false, code: 'needs_confirm', needsConfirm: true });
    expect(commands()).toEqual([]);
  });

  it('places a call on the active phone once confirmed', async () => {
    const { runner, commands } = fake([USB]);
    const res = await new AdbManager({ runner }).act({ action: 'call', number: '99177 93216', confirm: true });
    expect(res.ok).toBe(true);
    expect(commands()).toEqual(['shell am start -a android.intent.action.CALL -d tel:+919917793216']);
  });

  it('refuses a bad number before touching the phone', async () => {
    const { runner, commands } = fake([USB]);
    const res = await new AdbManager({ runner }).act({ action: 'call', number: '12; reboot', confirm: true });
    expect(res.code).toBe('invalid');
    expect(commands()).toEqual([]);
  });

  it('sends a WhatsApp message: opens the chat with the text, then taps Send', async () => {
    const { runner, commands } = fake([USB], (args) => (args.includes('cat') ? SEND_XML : undefined));
    const res = await new AdbManager({ runner }).act({ action: 'whatsapp_message', number: '9917793216', text: 'main kam kr diya', confirm: true });
    expect(res.ok).toBe(true);
    const cmds = commands();
    expect(cmds[0]).toBe("shell am start -a android.intent.action.VIEW -d 'https://wa.me/919917793216?text=main%20kam%20kr%20diya' -p com.whatsapp");
    expect(cmds).toContain('shell input tap 1009 2247');
  });

  it('keeps quotes in a message from escaping the phone shell', async () => {
    const { runner, commands } = fake([USB], (args) => (args.includes('cat') ? SEND_XML : undefined));
    await new AdbManager({ runner }).act({ action: 'whatsapp_message', number: '9917793216', text: "it's'; reboot; '", confirm: true });
    const open = commands()[0];
    const url = /-d '(.*)' -p/.exec(open)![1];
    expect(url).not.toContain("'");
    expect(url).toContain('%27');
  });

  it('falls back to a screen-ratio tap when the Send button is not in the dump', async () => {
    const { runner, commands } = fake([USB], (args) => (args.includes('wm') ? 'Physical size: 1080x2340' : undefined));
    const res = await new AdbManager({ runner }).act({ action: 'whatsapp_message', number: '9917793216', text: 'hi', confirm: true });
    expect(res.ok).toBe(true);
    expect(commands()).toContain('shell input tap 1009 2246');
  });

  it('takes a phone screenshot and pulls it to the PC', async () => {
    const { runner, commands } = fake([USB]);
    const res = await new AdbManager({ runner, dataDir: 'D:\\data' }).act({ action: 'screenshot' });
    expect(res).toMatchObject({ ok: true, code: 'ok' });
    expect(res.path).toMatch(/phone-screenshot\.png$/);
    expect(commands()).toEqual([
      'shell input keyevent KEYCODE_WAKEUP',
      'shell screencap -p /sdcard/jarvis_shot.png',
      `pull /sdcard/jarvis_shot.png ${res.path}`,
      'shell rm /sdcard/jarvis_shot.png',
    ]);
  });

  describe('instagram_message', () => {
    // The bottom tab bar also has a "Message" item: only the one in the upper part (the profile button) may be tapped.
    const DUMP =
      '<hierarchy><node text="" content-desc="Message" bounds="[432,2207][648,2308]" />' +
      '<node text="Message" content-desc="" bounds="[546,540][1054,614]" />' +
      '<node text="" content-desc="Send" bounds="[938,1290][1048,1366]" /></hierarchy>';
    const flow = (args: string[]) => (args.includes('cat') ? DUMP : args.includes('wm') ? 'Physical size: 1080x2340' : undefined);

    it('does nothing without confirm, and refuses text that is not plain ASCII', async () => {
      const { runner, commands } = fake([USB], flow);
      const adb = new AdbManager({ runner });
      expect(await adb.act({ action: 'instagram_message', username: '_akshay1604', text: 'hello' })).toMatchObject({ ok: false, code: 'needs_confirm' });
      for (const text of ["it's", 'say "hi"', 'a;b`c', 'hello %s', '१२३', 'ok 🙂', '   ']) {
        expect((await adb.act({ action: 'instagram_message', username: '_akshay1604', text, confirm: true })).code).toBe('invalid');
      }
      expect((await adb.act({ action: 'instagram_message', username: 'bad name; reboot', text: 'hello', confirm: true })).code).toBe('invalid');
      expect(commands()).toEqual([]);
    });

    it('opens the profile, taps Message, types the text and taps Send', async () => {
      const { runner, commands } = fake([USB], flow);
      const res = await new AdbManager({ runner }).act({ action: 'instagram_message', username: '_akshay1604', text: 'ma Jarvis hu', confirm: true });
      expect(res).toMatchObject({ ok: true, code: 'ok' });
      const cmds = commands();
      expect(cmds).toContain("shell am start -a android.intent.action.VIEW -d 'https://www.instagram.com/_akshay1604' -p com.instagram.android");
      expect(cmds).toContain('shell input tap 800 577'); // the profile's Message button, not the tab bar's
      expect(cmds).not.toContain('shell input tap 540 2257');
      expect(cmds).toContain("shell input text 'ma%sJarvis%shu'");
      expect(cmds).toContain('shell input tap 993 1328'); // Send
      expect(cmds.indexOf('shell input tap 800 577')).toBeLessThan(cmds.indexOf("shell input text 'ma%sJarvis%shu'"));
      expect(cmds.indexOf("shell input text 'ma%sJarvis%shu'")).toBeLessThan(cmds.indexOf('shell input tap 993 1328'));
    });

    it('stops (and types nothing) when the Message button is not there', async () => {
      const { runner, commands } = fake([USB], (args) => (args.includes('cat') ? '<hierarchy></hierarchy>' : undefined));
      const res = await new AdbManager({ runner }).act({ action: 'instagram_message', username: '_akshay1604', text: 'hello', confirm: true });
      expect(res).toMatchObject({ ok: false, code: 'failed' });
      expect(commands().some((c) => c.startsWith('shell input text'))).toBe(false);
    });
  });

  it('opens only http(s) links', async () => {
    const { runner, commands } = fake([USB]);
    const adb = new AdbManager({ runner });
    expect((await adb.act({ action: 'open_url', url: 'javascript:alert(1)' })).code).toBe('invalid');
    expect((await adb.act({ action: 'open_url', url: 'https://example.com/a' })).ok).toBe(true);
    expect(commands().at(-1)).toBe("shell am start -a android.intent.action.VIEW -d 'https://example.com/a'");
  });

  it('opens a known app and reports one that is not installed', async () => {
    const ok = fake([USB]);
    expect((await new AdbManager({ runner: ok.runner }).act({ action: 'open_app', name: 'YouTube' })).ok).toBe(true);
    expect(ok.commands()[0]).toBe('shell monkey -p com.google.android.youtube -c android.intent.category.LAUNCHER 1');

    const missing = fake([USB], (args) => (args.includes('monkey') ? '** No activities found to run, monkey aborted.' : undefined));
    expect(await new AdbManager({ runner: missing.runner }).act({ action: 'open_app', name: 'instagram' })).toMatchObject({ ok: false, code: 'not_found' });

    expect((await new AdbManager({ runner: ok.runner }).act({ action: 'open_app', name: 'rm -rf /' })).code).toBe('not_found');
  });
});

describe('AdbManager.connect / goWireless', () => {
  it('only connects to an IP address', async () => {
    const { runner, calls } = fake([]);
    const adb = new AdbManager({ runner });
    expect((await adb.connect('evil.com:5555')).code).toBe('invalid');
    expect(calls).toEqual([]);
  });

  it('switches a USB phone to Wi-Fi using the phone address', async () => {
    const { runner, calls } = fake([USB], (args) => {
      if (args.includes('wlan0')) return '    inet 10.39.248.244/24 brd 10.39.248.255 scope global wlan0';
      if (args[0] === 'connect') return 'connected to 10.39.248.244:5555';
      return undefined;
    });
    const res = await new AdbManager({ runner }).goWireless('RZCX10YX3SE');
    expect(res).toMatchObject({ ok: true, address: '10.39.248.244:5555' });
    expect(calls).toContainEqual(['-s', 'RZCX10YX3SE', 'tcpip', '5555']);
    expect(calls).toContainEqual(['connect', '10.39.248.244:5555']);
  });
});
