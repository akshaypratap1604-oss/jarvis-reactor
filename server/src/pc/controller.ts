/**
 * PC control for Windows. A strict WHITELIST of actions: nothing the model or the user says is
 * ever turned into a shell command. Inputs are validated, targets come from apps.ts, and
 * PowerShell scripts below are constants (the only interpolated values are integers).
 */
import { ArduinoSerial, type SerialLink } from './serial.js';
import { execFile, spawn } from 'node:child_process';
import { resolveApp } from './apps.js';
import { resolveTrack, type SpotifyCreds } from './spotify.js';
import { findSpotifyTrackKeyless, findYoutubeVideo } from './lookup.js';
import { ContactStore, maskNumber } from './contacts.js';
import { YT_QUALITIES, clampSpeed, playTuned, type YtTune, type YtTuneResult } from './youtube-player.js';

function spotifyFromEnv(): SpotifyCreds | null {
  const clientId = process.env.SPOTIFY_CLIENT_ID;
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export type PcAction =
  | { action: 'open_app'; name: string }
  | { action: 'open_url'; url: string }
  | { action: 'volume'; direction: 'up' | 'down' | 'mute'; steps?: number; level?: number }
  | { action: 'media'; command: 'play_pause' | 'next' | 'prev' }
  | { action: 'screenshot' }
  | { action: 'lock' }
  | { action: 'minimize_all' }
  | { action: 'shutdown'; confirm?: boolean }
  | { action: 'restart'; confirm?: boolean }
  | { action: 'cancel_shutdown' }
  | { action: 'spotify_play'; query: string }
  /** `speed` (0.25-2) and `quality` (height, e.g. 1080) are optional; with either, the video opens in Jarvis's own browser window. */
  | { action: 'youtube_play'; query: string; speed?: number; quality?: number }
  | { action: 'close_app'; name: string }
  | { action: 'type_text'; text: string; enter?: boolean }
  | { action: 'key'; key: KeyName }
  | { action: 'brightness'; direction?: 'up' | 'down'; level?: number }
  | { action: 'device'; target: 'light' | 'fan' | 'all'; state: 'on' | 'off' }
  | { action: 'phone_message'; text: string }
  /** WhatsApp Desktop: a text and/or a fresh screenshot to a saved contact (data/contacts.json). */
  | { action: 'whatsapp_send'; to: string; text?: string; screenshot?: boolean; confirm?: boolean };

export const KEY_NAMES = [
  'enter', 'tab', 'escape', 'backspace', 'delete', 'up', 'down', 'left', 'right', 'page_up', 'page_down',
  'select_all', 'copy', 'paste', 'cut', 'undo', 'save', 'new_tab', 'close_tab', 'switch_window', 'refresh', 'fullscreen',
] as const;
export type KeyName = (typeof KEY_NAMES)[number];

export type PcResult = {
  ok: boolean;
  /** Short machine-readable outcome: ok | needs_confirm | not_found | unsupported | failed | invalid */
  code: string;
  /** English summary for logs; the UI says its own Hindi line. */
  message: string;
  label?: string;
  path?: string;
  needsConfirm?: boolean;
};

/** The side-effecting parts, injectable so tests never touch the real machine. */
export interface Runner {
  powershell(script: string): Promise<string>;
  launch(command: string, args: string[], verbatim?: boolean): void;
  run(command: string, args: string[]): Promise<void>;
  /** True when some installed app handles `scheme:` links (spotify:, whatsapp:). */
  hasProtocol(scheme: string): Promise<boolean>;
}

/**
 * Starting powershell.exe costs ~2.5 s on many PCs, which made "volume kam karo" feel dead. So one
 * PowerShell stays running and gets each (constant) script as a base64 line on stdin; it answers with
 * "<id> <ok> <base64 output>". If it cannot start or dies, calls fall back to a fresh process.
 */
const WORKER_LOOP = `
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
while($true){
  $line=[Console]::In.ReadLine(); if($null -eq $line){break}
  $p=$line.Split(' ',2); $ok=1
  try{ $code=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($p[1])); $out=(& ([scriptblock]::Create($code)) 2>&1 | Out-String).Trim() }catch{ $out=$_.ToString(); $ok=0 }
  [Console]::Out.WriteLine($p[0]+' '+$ok+' '+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$out))); [Console]::Out.Flush()
}`;

type Pending = { resolve: (v: string) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };
let worker: ReturnType<typeof spawn> | null = null;
const pending = new Map<number, Pending>();
let nextId = 1;

function failAll(err: Error) {
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    p.reject(err);
  }
  pending.clear();
}

function startWorker(): ReturnType<typeof spawn> {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WORKER_LOOP, 'utf16le').toString('base64')],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
  );
  let buf = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      const [id, ok, b64 = ''] = line.split(' ');
      const p = pending.get(Number(id));
      if (!p) continue;
      pending.delete(Number(id));
      clearTimeout(p.timer);
      const out = Buffer.from(b64, 'base64').toString('utf8');
      if (ok === '1') p.resolve(out.trim());
      else p.reject(new Error(out.trim() || 'PowerShell script failed'));
    }
  });
  const dead = () => {
    if (worker === child) {
      worker = null;
    }
    failAll(new Error('PowerShell worker stopped'));
  };
  child.on('exit', dead);
  child.on('error', dead);
  child.stdin?.on('error', () => { });
  process.once('exit', () => child.kill());
  child.unref(); // an idle worker must not keep the server process alive
  (child.stdout as unknown as { unref?: () => void } | null)?.unref?.();
  return child;
}

function runInWorker(script: string): Promise<string> {
  if (!worker) worker = startWorker();
  const child = worker;
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('PowerShell script timed out'));
    }, 15_000);
    pending.set(id, { resolve, reject, timer });
    child.stdin?.write(`${id} ${Buffer.from(script, 'utf16le').toString('base64')}\n`, (err) => {
      if (err) {
        pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

function runFresh(script: string): Promise<string> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout: 15_000, windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout).trim())),
    );
  });
}

export const realRunner: Runner = {
  async powershell(script) {
    try {
      return await runInWorker(script);
    } catch (err) {
      // A script that really failed (or timed out) is reported as is; only an unusable worker falls back.
      if (err instanceof Error && /worker stopped|EPIPE|write after end|ERR_STREAM/i.test(err.message)) return runFresh(script);
      throw err;
    }
  },
  launch(command, args, verbatim = false) {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: verbatim });
    child.on('error', () => { });
    child.unref();
  },
  run(command, args) {
    return new Promise((resolve, reject) => {
      execFile(command, args, { timeout: 10_000, windowsHide: true }, (err) => (err ? reject(err) : resolve()));
    });
  },
  hasProtocol(scheme) {
    if (!/^[a-z][a-z0-9.+-]{0,40}$/i.test(scheme)) return Promise.resolve(false);
    // HKEY_CLASSES_ROOT\<scheme> exists only when an app registered it.
    return new Promise((resolve) => {
      execFile('reg', ['query', `HKCR\\${scheme}`], { timeout: 5_000, windowsHide: true }, (err) => resolve(!err));
    });
  },
};

const VK = { volUp: 0xaf, volDown: 0xae, mute: 0xad, next: 0xb0, prev: 0xb1, playPause: 0xb3, lwin: 0x5b, d: 0x44 } as const;

/** Presses (and releases) virtual keys in order; `chord` holds the first key while the rest are tapped. */
function keysScript(keys: number[], repeat = 1, chord = false): string {
  const safe = keys.map((k) => Math.trunc(k) & 0xff);
  const rep = Math.min(Math.max(Math.trunc(repeat), 1), 25);
  const tap = (k: number) => `[J.K]::keybd_event(${k},0,0,[UIntPtr]::Zero);[J.K]::keybd_event(${k},0,2,[UIntPtr]::Zero);`;
  const body = chord
    ? `[J.K]::keybd_event(${safe[0]},0,0,[UIntPtr]::Zero);${safe.slice(1).map(tap).join('')}[J.K]::keybd_event(${safe[0]},0,2,[UIntPtr]::Zero);`
    : safe.map(tap).join('');
  return [
    `if(-not ('J.K' -as [type])){Add-Type -Namespace J -Name K -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);'}`,
    `1..${rep} | ForEach-Object { ${body} Start-Sleep -Milliseconds 20 }`,
  ].join('\n');
}

/**
 * Volume / media keys without Add-Type (no C# compile step): WScript.Shell SendKeys understands the
 * media virtual keys and is instant.
 */
function mediaKeysScript(key: number, repeat = 1): string {
  const k = Math.trunc(key) & 0xff;
  const rep = Math.min(Math.max(Math.trunc(repeat), 1), 25);
  return `$s=New-Object -ComObject WScript.Shell;1..${rep}|ForEach-Object{$s.SendKeys([char]${k})}`;
}

// SetProcessDPIAware: without it, on a 125 % / 150 % scaled display the screen size comes back scaled down
// and only the top-left part of the screen is captured.
const SCREENSHOT_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
if(-not ('JD.P' -as [type])){Add-Type -Namespace JD -Name P -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'}
[JD.P]::SetProcessDPIAware()|Out-Null
$b=[System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height
$g=[System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size)
$dir=Join-Path $env:USERPROFILE 'Pictures\\Jarvis'
New-Item -ItemType Directory -Force $dir | Out-Null
$f=Join-Path $dir ('screenshot-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'.png')
$bmp.Save($f,[System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose();$bmp.Dispose()
Write-Output $f`;

const KEY_COMBOS: Record<KeyName, { keys: number[]; chord: boolean }> = {
  enter: { keys: [0x0d], chord: false },
  tab: { keys: [0x09], chord: false },
  escape: { keys: [0x1b], chord: false },
  backspace: { keys: [0x08], chord: false },
  delete: { keys: [0x2e], chord: false },
  up: { keys: [0x26], chord: false },
  down: { keys: [0x28], chord: false },
  left: { keys: [0x25], chord: false },
  right: { keys: [0x27], chord: false },
  page_up: { keys: [0x21], chord: false },
  page_down: { keys: [0x22], chord: false },
  select_all: { keys: [0x11, 0x41], chord: true },
  copy: { keys: [0x11, 0x43], chord: true },
  paste: { keys: [0x11, 0x56], chord: true },
  cut: { keys: [0x11, 0x58], chord: true },
  undo: { keys: [0x11, 0x5a], chord: true },
  save: { keys: [0x11, 0x53], chord: true },
  new_tab: { keys: [0x11, 0x54], chord: true },
  close_tab: { keys: [0x11, 0x57], chord: true },
  switch_window: { keys: [0x12, 0x09], chord: true },
  refresh: { keys: [0x74], chord: false },
  fullscreen: { keys: [0x7a], chord: false },
};

/** Spoken name -> process name, for apps whose process differs from what people say. */
const CLOSE_PROCESS: Record<string, string> = {
  chrome: 'chrome', 'google chrome': 'chrome', edge: 'msedge', 'microsoft edge': 'msedge', spotify: 'spotify',
  notepad: 'notepad', 'note pad': 'notepad', calculator: 'calculator', calc: 'calculator', paint: 'mspaint',
  vscode: 'code', 'vs code': 'code', code: 'code', whatsapp: 'whatsapp', telegram: 'telegram', discord: 'discord',
  word: 'winword', excel: 'excel', powerpoint: 'powerpnt', vlc: 'vlc', steam: 'steam', zoom: 'zoom',
  'file explorer': 'explorer-window', explorer: 'explorer-window',
};
/** Never closed by voice: the shell, the Jarvis server itself, security and terminals running it. */
const PROTECTED = ['winlogon', 'csrss', 'system', 'node', 'powershell', 'cmd', 'conhost', 'wt', 'antigravity', 'svchost', 'lsass', 'taskmgr'];

function closeScript(proc: string): string {
  // proc is [a-z0-9 \p{L}] only (sanitised above), so it is safe inside single quotes.
  const p = proc.replace(/'/g, '');
  if (proc === 'explorer-window') {
    return `$n=0;(New-Object -ComObject Shell.Application).Windows()|ForEach-Object{$_.Quit();$n++};Write-Output $n`;
  }
  // Process name only: matching window titles could close a browser tab whose title merely says "Spotify".
  return `$n=0;Get-Process|Where-Object{$_.MainWindowHandle -ne 0 -and $_.ProcessName -like '*${p}*'}|ForEach-Object{if($_.CloseMainWindow()){$n++}};Write-Output $n`;
}

function typeScript(text: string, enter: boolean): string {
  const b64 = Buffer.from(text, 'utf8').toString('base64');
  return [
    `Add-Type -AssemblyName System.Windows.Forms`,
    `$old=$null;try{$old=Get-Clipboard -Raw}catch{}`,
    `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')))`,
    `Start-Sleep -Milliseconds 120`,
    `[System.Windows.Forms.SendKeys]::SendWait('^v')`,
    enter ? `Start-Sleep -Milliseconds 150;[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')` : '',
    `Start-Sleep -Milliseconds 250`,
    `if($null -ne $old){Set-Clipboard -Value $old}`,
  ].join('\n');
}

function brightnessScript(direction?: 'up' | 'down', level?: number): string {
  const set = Number.isFinite(level) ? Math.min(Math.max(Math.trunc(level as number), 0), 100) : null;
  const delta = direction === 'up' ? 15 : direction === 'down' ? -15 : 0;
  return [
    `$m=Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue|Select-Object -First 1`,
    `if(-not $m){Write-Output 'unsupported'}else{`,
    set !== null ? `$t=${set}` : `$t=[Math]::Min(100,[Math]::Max(0,[int]$m.CurrentBrightness+(${delta})))`,
    // WmiSetBrightness is an instance method and wants a uint32 Timeout (a plain 1 gave "Type mismatch for parameter Timeout").
    `Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods|Select-Object -First 1|Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{Timeout=[uint32]1;Brightness=[byte]$t}|Out-Null`,
    `Write-Output $t}`,
  ].join('\n');
}

/**
 * Sends one fixed command line (LIGHT_ON, FAN_OFF, ...) to an Arduino over a COM port.
 * If ARDUINO_PORT is empty or not present (for example the Nano came back on another COM number after a replug),
 * a USB Arduino (CH340 / Arduino / USB-SERIAL) is used instead, then the first port.
 * A clean reset pulse on DTR/RTS starts the sketch (it restores the last state from EEPROM and prints READY),
 * then the command goes out and the board's "OK ..." reply is passed back.
 */
function serialScript(cmd: string, port: string): string {
  return [
    `$p='${port}'`,
    `$all=@([System.IO.Ports.SerialPort]::GetPortNames())`,
    `if(-not $p -or ($all -notcontains $p)){$u=Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue|Where-Object{$_.Name -match '(CH340|CH341|Arduino|USB-SERIAL).*\\((COM\\d+)\\)'}|Select-Object -First 1`,
    `if($u){$p=[regex]::Match($u.Name,'COM\\d+').Value}elseif(-not $p){$p=$all|Sort-Object|Select-Object -First 1}}`,
    `if(-not $p){Write-Output 'no_device'}else{`,
    `try{$s=New-Object System.IO.Ports.SerialPort $p,9600;$s.Open()`,
    `$s.DtrEnable=$false;$s.RtsEnable=$false;Start-Sleep -Milliseconds 100;$s.DtrEnable=$true;$s.RtsEnable=$true;Start-Sleep -Milliseconds 250;$s.DtrEnable=$false;$s.RtsEnable=$false`,
    `$b='';$t=0;while($t -lt 3500 -and $b -notmatch 'READY'){Start-Sleep -Milliseconds 100;$t+=100;$b+=$s.ReadExisting()}`,
    `$s.WriteLine('${cmd}');$r='';$t=0;while($t -lt 1000 -and $r -notmatch 'OK|LIGHT='){Start-Sleep -Milliseconds 100;$t+=100;$r+=$s.ReadExisting()}`,
    `$s.Close();Write-Output ('sent '+$p+' '+$r.Trim())}catch{Write-Output 'no_device'}}`,
  ].join('\n');
}

/**
 * Sends through WhatsApp Desktop like a person would: the whatsapp://send link opens the right chat
 * (by number, so it can never pick the wrong person), then Enter sends the pre-filled text and Ctrl+V + Enter
 * sends the screenshot. The number is digits only and the text/path travel base64-encoded, so nothing is
 * interpolated into the script as code.
 */
function whatsappScript(number: string, text: string, image: string): string {
  const n = number.replace(/\D/g, '');
  const t = Buffer.from(text, 'utf8').toString('base64');
  const i = Buffer.from(image, 'utf8').toString('base64');
  return [
    `Add-Type -AssemblyName System.Windows.Forms,System.Drawing`,
    `if(Get-Process LogonUI -ErrorAction SilentlyContinue){Write-Output 'locked';return}`,
    `$txt=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${t}'))`,
    `$img=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${i}'))`,
    // Windows blocks background programs from taking focus; a tapped Alt key lifts that lock for one call.
    `if(-not ('JW.F' -as [type])){Add-Type -Namespace JW -Name F -MemberDefinition @'`,
    `[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);`,
    `[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();`,
    `[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);`,
    `[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);`,
    `[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);`,
    `'@}`,
    `function WaWin { (Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -like 'WhatsApp*' } | Select-Object -First 1).MainWindowHandle }`,
    `function Focus-Wa { for($k=0;$k -lt 6;$k++){ $h=WaWin; if($h){ if([JW.F]::IsIconic($h)){[JW.F]::ShowWindow($h,9)|Out-Null}; [JW.F]::keybd_event(0x12,0,0,[UIntPtr]::Zero); [JW.F]::keybd_event(0x12,0,2,[UIntPtr]::Zero); [JW.F]::SetForegroundWindow($h)|Out-Null; Start-Sleep -Milliseconds 300; if([JW.F]::GetForegroundWindow() -eq $h){return $true} }; Start-Sleep -Milliseconds 500 }; return $false }`,
    // The link only opens the chat; the text goes in by clipboard, because a link's text is appended to any old
    // draft already sitting in that chat and both would be sent together.
    `Start-Process 'whatsapp://send?phone=${n}'`,
    `Start-Sleep -Milliseconds 3500`,
    // Never press a key unless WhatsApp is really the window in front (it could land in another app).
    `if(-not (Focus-Wa)){Write-Output 'focus_failed';return}`,
    `Start-Sleep -Milliseconds 300`,
    `$old=$null;try{$old=Get-Clipboard -Raw}catch{}`,
    `function Clear-Box { [System.Windows.Forms.SendKeys]::SendWait('^a'); Start-Sleep -Milliseconds 120; [System.Windows.Forms.SendKeys]::SendWait('{BACKSPACE}'); Start-Sleep -Milliseconds 150 }`,
    `if($txt){`,
    `  Clear-Box`,
    `  Set-Clipboard -Value $txt; Start-Sleep -Milliseconds 150`,
    `  if(-not (Focus-Wa)){Write-Output 'focus_failed';return}`,
    `  [System.Windows.Forms.SendKeys]::SendWait('^v'); Start-Sleep -Milliseconds 400`,
    `  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}'); Start-Sleep -Milliseconds 900`,
    `}`,
    `if($img){`,
    `  if(-not $txt){Clear-Box}`,
    `  $bmp=[System.Drawing.Image]::FromFile($img); [System.Windows.Forms.Clipboard]::SetImage($bmp); $bmp.Dispose()`,
    `  Start-Sleep -Milliseconds 300`,
    `  if(-not (Focus-Wa)){Write-Output 'focus_failed';return}`,
    `  [System.Windows.Forms.SendKeys]::SendWait('^v'); Start-Sleep -Milliseconds 2200`,
    `  if(-not (Focus-Wa)){Write-Output 'focus_failed';return}`,
    `  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}'); Start-Sleep -Milliseconds 1500`,
    `}`,
    `if($null -ne $old){Set-Clipboard -Value $old}`,
    `Write-Output 'sent'`,
  ].join('\n');
}

const MEDIA_STATE_SCRIPT = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask=([System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'})[0]
function Await($op,$t){$m=$asTask.MakeGenericMethod($t);$k=$m.Invoke($null,@($op));$k.Wait(-1)|Out-Null;$k.Result}
$null=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
$mgr=Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
foreach($s in $mgr.GetSessions()){"$($s.SourceAppUserModelId) | $($s.GetPlaybackInfo().PlaybackStatus) |"}`;

const fail = (code: string, message: string): PcResult => ({ ok: false, code, message });
const done = (message: string, extra: Partial<PcResult> = {}): PcResult => ({ ok: true, code: 'ok', message, ...extra });

export type LogEntry = { at: string; action: string; ok: boolean; message: string };

export class PcController {
  private log: LogEntry[] = [];

  constructor(
    private readonly opts: {
      dataDir: string;
      platform?: NodeJS.Platform;
      runner?: Runner;
      spotify?: SpotifyCreds | null;
      fetch?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
      arduinoPort?: string;
      /** Sends a text to the owner's phone (Telegram bot). Absent = phone messages are not set up. */
      notify?: (text: string) => Promise<void>;
      /** Plays a video at a chosen speed/quality (default: Jarvis's own Chrome/Edge window). Injectable for tests. */
      youtubeTuner?: (videoId: string, tune: YtTune) => Promise<YtTuneResult>;
      /** While engaged, every action except lock / cancel_shutdown is refused. */
      killSwitch?: { isEngaged(): boolean };
      /** Keeps the Arduino's COM port open between commands (pc/serial.ts). Default: on for the real PC. */
      serial?: SerialLink | null;
    },
  ) { }

  private serialLink: SerialLink | null = null;

  /** The persistent serial service: injected in tests, real on Windows when no fake runner is used. */
  private serial(): SerialLink | null {
    if (this.opts.serial !== undefined) return this.opts.serial;
    if (this.opts.runner || (this.opts.platform ?? process.platform) !== 'win32') return null;
    const port = (this.opts.arduinoPort ?? process.env.ARDUINO_PORT ?? '').toUpperCase();
    if (port && !/^COM\d{1,3}$/.test(port)) return null;
    this.serialLink ??= new ArduinoSerial(port);
    return this.serialLink;
  }

  /**
   * Opens the Arduino's port ahead of time (read-only STATUS), so the first spoken "light on" is fast.
   * Only on the real PC and only when a COM port exists.
   */
  async warmSerial(): Promise<string | null> {
    const link = this.serial();
    if (!link) return null;
    const r = await link.send('STATUS');
    return r.ok ? `${r.port} ${r.reply ?? ''}`.trim() : r.code;
  }

  /** Frees the COM port (server shutdown). */
  close(): void {
    this.serialLink?.close();
    this.serialLink = null;
  }

  private get runner(): Runner {
    return this.opts.runner ?? realRunner;
  }

  recent(): LogEntry[] {
    return [...this.log].reverse();
  }

  private waReady: { at: number; ok: boolean } | null = null;

  /** WhatsApp Desktop is installed (the agent offers Telegram / clipboard otherwise). Cached for a minute. */
  async whatsappReady(): Promise<boolean> {
    if ((this.opts.platform ?? process.platform) !== 'win32') return false;
    if (this.waReady && Date.now() - this.waReady.at < 60_000) return this.waReady.ok;
    const ok = await this.runner.hasProtocol('whatsapp').catch(() => false);
    this.waReady = { at: Date.now(), ok };
    return ok;
  }

  /** Puts a text on the Windows clipboard (base64 in the script: nothing is interpolated as code). */
  async copyText(text: string): Promise<boolean> {
    if ((this.opts.platform ?? process.platform) !== 'win32') return false;
    const b64 = Buffer.from(text.slice(0, 2000), 'utf8').toString('base64');
    const out = await this.runner
      .powershell(`Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')));Write-Output 'copied'`)
      .catch(() => '');
    return /copied/.test(out);
  }

  async execute(req: PcAction): Promise<PcResult> {
    let result: PcResult;
    if (this.opts.killSwitch?.isEngaged() && req.action !== 'lock' && req.action !== 'cancel_shutdown') {
      result = fail('stopped', 'Jarvis is stopped (kill switch). Use /resume to continue.');
    } else if ((this.opts.platform ?? process.platform) !== 'win32') {
      result = fail('unsupported', 'PC control is only implemented for Windows.');
    } else {
      try {
        result = await this.dispatch(req);
      } catch (err) {
        result = fail('failed', err instanceof Error ? err.message : 'Action failed');
      }
    }
    this.log.push({ at: new Date().toISOString(), action: req.action, ok: result.ok, message: result.message });
    if (this.log.length > 50) this.log.shift();
    return result;
  }

  private async dispatch(req: PcAction): Promise<PcResult> {
    switch (req.action) {
      case 'open_app':
        return this.openApp(req.name);
      case 'open_url':
        return this.openUrl(req.url);
      case 'volume': {
        if (typeof req.level === 'number') {
          // Exact level: all the way down (2 x 25 steps of ~2 %), then up to the wanted level.
          const level = Math.min(Math.max(Math.round(req.level), 0), 100);
          await this.runner.powershell(mediaKeysScript(VK.volDown, 25));
          await this.runner.powershell(mediaKeysScript(VK.volDown, 25));
          const up = Math.min(Math.round(level / 2), 25 * 2);
          if (up > 0) await this.runner.powershell(mediaKeysScript(VK.volUp, Math.min(up, 25)));
          if (up > 25) await this.runner.powershell(mediaKeysScript(VK.volUp, up - 25));
          return done(`Volume set to ${level}%`);
        }
        const steps = Math.min(Math.max(Math.trunc(req.steps ?? 5), 1), 25); // each step is about 2 %
        const key = req.direction === 'up' ? VK.volUp : req.direction === 'down' ? VK.volDown : VK.mute;
        await this.runner.powershell(mediaKeysScript(key, req.direction === 'mute' ? 1 : steps));
        return done(`Volume ${req.direction}`);
      }
      case 'media': {
        const key = req.command === 'next' ? VK.next : req.command === 'prev' ? VK.prev : VK.playPause;
        await this.runner.powershell(mediaKeysScript(key));
        return done(`Media ${req.command}`);
      }
      case 'screenshot': {
        const file = await this.runner.powershell(SCREENSHOT_SCRIPT);
        return done('Screenshot saved', { path: file });
      }
      case 'lock':
        await this.runner.run('rundll32.exe', ['user32.dll,LockWorkStation']);
        return done('Locked');
      case 'minimize_all':
        await this.runner.powershell(keysScript([VK.lwin, VK.d], 1, true));
        return done('Desktop shown');
      case 'shutdown':
      case 'restart': {
        if (!req.confirm) return { ok: false, code: 'needs_confirm', needsConfirm: true, message: `${req.action} needs confirmation` };
        // 30 s grace so a mistaken confirmation can still be cancelled ("cancel shutdown").
        await this.runner.run('shutdown', [req.action === 'shutdown' ? '/s' : '/r', '/t', '30']);
        return done(`${req.action} in 30 seconds`);
      }
      case 'cancel_shutdown':
        await this.runner.run('shutdown', ['/a']).catch(() => undefined); // errors when nothing is pending
        return done('Shutdown cancelled');
      case 'spotify_play':
        return this.spotifyPlay(req.query);
      case 'youtube_play':
        return this.youtubePlay(req.query, req.speed, req.quality);
      case 'close_app':
        return this.closeApp(req.name);
      case 'type_text':
        return this.typeText(req.text, Boolean(req.enter));
      case 'key': {
        const combo = KEY_COMBOS[req.key];
        if (!combo) return fail('invalid', 'Unknown key');
        await this.runner.powershell(keysScript(combo.keys, 1, combo.chord));
        return done(`Key ${req.key}`);
      }
      case 'brightness':
        return this.brightness(req.direction, req.level);
      case 'device':
        return this.device(req.target, req.state);
      case 'phone_message':
        return this.phoneMessage(req.text);
      case 'whatsapp_send':
        return this.whatsappSend(req);
    }
  }

  private async whatsappSend(req: Extract<PcAction, { action: 'whatsapp_send' }>): Promise<PcResult> {
    const text = (req.text ?? '').replace(/\u0000/g, '').trim().slice(0, 1000);
    if (!text && !req.screenshot) return fail('invalid', 'Nothing to send');
    const contact = ContactStore.inDir(this.opts.dataDir).get(req.to);
    if (!contact) return { ok: false, code: 'no_contact', message: `No WhatsApp number saved for "${req.to}"`, label: req.to };
    // Sending to a person cannot be undone: callers must ask first and pass confirm: true.
    if (!req.confirm) return { ok: false, code: 'needs_confirm', needsConfirm: true, message: 'WhatsApp send needs confirmation', label: `${contact.name} (${maskNumber(contact.number)})` };
    if (!(await this.runner.hasProtocol('whatsapp'))) return fail('not_installed', 'WhatsApp Desktop is not installed');
    const image = req.screenshot ? await this.runner.powershell(SCREENSHOT_SCRIPT) : '';
    const out = await this.runner.powershell(whatsappScript(contact.number, text, image));
    if (/locked/.test(out)) return fail('locked', 'PC is locked, so WhatsApp cannot be used. Unlock it first.');
    if (/focus_failed/.test(out)) return fail('focus_failed', 'Could not bring WhatsApp to the front, so nothing was pressed.');
    // A picture of the screen afterwards, so the phone can see that it really went.
    const proof = await this.runner.powershell(SCREENSHOT_SCRIPT).catch(() => '');
    return done(`Sent on WhatsApp to ${contact.name}`, { label: contact.name, ...(proof ? { path: proof } : {}) });
  }

  private async spotifyPlay(raw: string): Promise<PcResult> {
    const query = raw.replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
    if (!query) return fail('invalid', 'Empty song name');
    let track = await resolveTrack(query, this.opts.spotify ?? spotifyFromEnv(), this.opts.fetch);
    if (!track && !this.opts.spotify) {
      // No API keys (or no match there): find the track id with a plain web search instead.
      const found = await findSpotifyTrackKeyless(query, this.opts.fetch);
      if (found) track = { id: found.id, name: query, artist: '' };
    }
    if (!track) {
      // No API keys (or no match): at least show the search results in the app.
      const hasKeys = Boolean(this.opts.spotify ?? spotifyFromEnv());
      this.runner.launch('cmd.exe', ['/d', '/s', '/c', `start "" "spotify:search:${encodeURIComponent(query)}"`], true);
      return { ok: true, code: hasKeys ? 'search_only' : 'no_keys', message: 'Opened Spotify search (could not pick a track)', label: query };
    }
    if (!(await this.runner.hasProtocol('spotify'))) return fail('not_installed', 'Spotify is not installed');
    this.runner.launch('cmd.exe', ['/d', '/s', '/c', `start "" "spotify:track:${track.id}:play"`], true);
    // Spotify Free sometimes loads the track paused: check and nudge once.
    const wait = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    await wait(3500);
    const state = await this.runner.powershell(MEDIA_STATE_SCRIPT).catch(() => '');
    if (/\|\s*Paused\s*\|/i.test(state) && /spotify/i.test(state)) {
      await this.runner.powershell(mediaKeysScript(VK.playPause)).catch(() => undefined);
    }
    return done(`Playing ${track.name}`, { label: `${track.name} - ${track.artist}`.replace(/ - $/, '') });
  }

  /** Opens the first YouTube result for the song directly (it autoplays); falls back to the search page. */
  private async youtubePlay(raw: string, speed?: number, quality?: number): Promise<PcResult> {
    const query = raw.replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
    if (!query) return fail('invalid', 'Empty song name');
    if (speed !== undefined && !Number.isFinite(speed)) return fail('invalid', 'Speed must be a number between 0.25 and 2');
    if (quality !== undefined && !(YT_QUALITIES as readonly number[]).includes(quality)) {
      return fail('invalid', `Quality must be one of ${YT_QUALITIES.map((q) => `${q}p`).join(', ')}`);
    }
    const video = await findYoutubeVideo(query, this.opts.fetch);
    if (!video) {
      this.openUrl(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`);
      return { ok: true, code: 'search_only', message: 'Opened YouTube search (could not pick a video)', label: query };
    }
    const link = `https://www.youtube.com/watch?v=${video.id}`;
    if (speed === undefined && quality === undefined) {
      const opened = this.openUrl(link);
      return opened.ok ? done('Playing on YouTube', { label: query }) : opened;
    }
    const tune: YtTune = { ...(speed !== undefined ? { speed: clampSpeed(speed) } : {}), ...(quality !== undefined ? { quality } : {}) };
    const tuner = this.opts.youtubeTuner ?? ((id: string, t: YtTune) => playTuned(id, t, { dataDir: this.opts.dataDir }));
    let result: YtTuneResult;
    try {
      result = await tuner(video.id, tune);
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : 'failed' };
    }
    if (!result.ok) {
      // Still play it, just with YouTube's own settings.
      this.openUrl(link);
      return { ok: true, code: 'tune_failed', message: `Playing on YouTube, but speed/quality set nahi ho paya (${result.error ?? 'unknown'})`, label: query };
    }
    const bits = [result.speed ? `${result.speed}x` : '', result.quality ?? ''].filter(Boolean).join(', ');
    return done(`Playing on YouTube${bits ? ` (${bits})` : ''}${result.note ? `. ${result.note}` : ''}`, { label: query });
  }

  private async closeApp(raw: string): Promise<PcResult> {
    const name = raw.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!name) return fail('invalid', 'Empty app name');
    const known = CLOSE_PROCESS[name] ?? name;
    if (PROTECTED.some((p) => known.includes(p))) return fail('protected', `Not closing ${known}`);
    // CloseMainWindow() = same as pressing the X: apps still ask about unsaved work.
    const out = await this.runner.powershell(closeScript(known));
    return Number(out.split(/\s+/).pop()) > 0 ? done(`Closed ${known}`, { label: known }) : fail('not_running', `${known} is not running`);
  }

  private async typeText(raw: string, enter: boolean): Promise<PcResult> {
    const text = raw.replace(/\u0000/g, '').slice(0, 500);
    if (!text.trim()) return fail('invalid', 'Nothing to type');
    await this.runner.powershell(typeScript(text, enter));
    return done(`Typed ${text.length} characters`);
  }

  private async brightness(direction?: 'up' | 'down', level?: number): Promise<PcResult> {
    const out = await this.runner.powershell(brightnessScript(direction, level));
    if (/^unsupported/i.test(out)) return fail('unsupported', 'This display does not support software brightness');
    return done(`Brightness ${out}%`, { label: out });
  }

  private async phoneMessage(text: string): Promise<PcResult> {
    const notify = this.opts.notify;
    if (!notify) return fail('no_key', 'Phone messages are not set up.');
    try {
      await notify(text);
      return { ok: true, code: 'ok', message: 'Message sent to the phone.' };
    } catch (err) {
      const code = (err as { code?: string }).code;
      const message = err instanceof Error ? err.message : 'Could not send the message.';
      if (code === 'MISSING_KEY' || code === 'INVALID_KEY') return fail('no_key', message);
      if (/press START/i.test(message)) return fail('not_linked', message);
      return fail('failed', message);
    }
  }

  private async device(target: 'light' | 'fan' | 'all', state: 'on' | 'off'): Promise<PcResult> {
    const port = this.opts.arduinoPort ?? process.env.ARDUINO_PORT ?? '';
    if (port && !/^COM\d{1,3}$/i.test(port)) return fail('invalid', 'ARDUINO_PORT must look like COM3');
    const cmd = `${target.toUpperCase()}_${state.toUpperCase()}`;
    // Fast path: the port stays open (no board reset, no PowerShell start): ~0.1-0.3 s.
    const link = this.serial();
    if (link) {
      const r = await link.send(cmd);
      if (r.ok) {
        if (r.reply !== undefined && !/\bOK\b/i.test(r.reply)) {
          return fail('no_reply', 'Arduino did not reply with OK');
        }
        return done(`Device ${cmd}`, { label: cmd });
      }
      if (r.code === 'no_device') return fail('no_device', 'No Arduino found on a COM port');
      if (r.code === 'no_reply') return fail('no_reply', 'Arduino did not reply with OK');
      // error / timeout: try the old one-shot way once.
    }
    const out = await this.runner.powershell(serialScript(cmd, port.toUpperCase()));
    if (/^no_device/.test(out)) return fail('no_device', 'No Arduino found on a COM port');
    if (!/\bOK\b/i.test(out)) return fail('no_reply', 'Arduino did not reply with OK');
    return done(`Device ${cmd}`, { label: cmd });
  }

  private async openApp(name: string): Promise<PcResult> {
    const target = resolveApp(name, this.opts.dataDir);
    if (!target) return fail('not_found', `No app matches "${name}"`);
    if (target.kind === 'file') {
      this.runner.launch('explorer.exe', [target.target]);
    } else {
      if (/["%\r\n]/.test(target.target)) return fail('invalid', 'Unsafe app target in apps.json');
      // A link like whatsapp: with no app behind it makes Windows pop a "get an app" dialog.
      // Check the registration first so the caller can fall back to the website instead.
      const scheme = /^([a-z][a-z0-9.+-]+):/i.exec(target.target)?.[1];
      if (scheme && scheme.toLowerCase() !== 'shell' && !(await this.runner.hasProtocol(scheme))) {
        return fail('not_installed', `${target.label} is not installed`);
      }
      // `start` resolves App Paths (chrome, code), protocols (spotify:) and shell: folders.
      this.runner.launch('cmd.exe', ['/d', '/s', '/c', `start "" "${target.target}"`], true);
    }
    return done(`Opening ${target.label}`, { label: target.label });
  }

  private openUrl(raw: string): PcResult {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return fail('invalid', 'Not a valid URL');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return fail('invalid', 'Only http(s) links can be opened');
    // `start` hands the link to the default browser and brings it to the front; explorer.exe often
    // opened it silently in a background tab or not at all. URL.href has no quotes or spaces (percent-encoded).
    this.runner.launch('cmd.exe', ['/d', '/s', '/c', `start "" "${url.href}"`], true);
    return done('Opening link', { label: url.hostname });
  }
}
