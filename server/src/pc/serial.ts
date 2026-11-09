/**
 * Arduino serial service (Stage 4: "simple device command <= 3 s").
 *
 * Before: every "light on" started PowerShell, looked for the board, opened the COM port (which RESETS the Nano),
 * waited up to 3.5 s for "READY", wrote the command and closed the port again: 5-6 s per command.
 * Now: ONE PowerShell process keeps the port open. The first command opens it and waits for READY once; every
 * command after that is one line written to an open port and the "OK ..." read back (~0.1-0.3 s).
 *
 * Protocol with the PowerShell loop (stdin / stdout, one line each):
 *   ->  "<id> <COMMAND>"            e.g. "7 LIGHT_ON"
 *   <-  "<id> ok <port> <reply>"    or "<id> no_device" / "<id> error <message>"
 * After IDLE_CLOSE_MS without a command the process is ended, which frees the port (so the Arduino IDE can
 * upload); the next command starts it again. If the board is unplugged the next command reopens it. Any failure falls back to the old one-shot path.
 */
import { spawn, type ChildProcess } from 'node:child_process';

const IDLE_CLOSE_MS = 10 * 60_000;
const OPEN_TIMEOUT_MS = 12_000; // first command: PowerShell start + port search + the Nano's reset (~4-8 s)
const COMMAND_TIMEOUT_MS = 3000; // the port is open: the board answers in ~0.1 s

/** PowerShell loop: opens the port lazily, keeps it open, answers one line per command. */
export function serialLoopScript(preferredPort: string): string {
  return `
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
$pref='${preferredPort.replace(/[^A-Za-z0-9]/g, '')}'
$s=$null
function Find-Port {
  $all=@([System.IO.Ports.SerialPort]::GetPortNames())
  if($all.Count -eq 0){ return $null }
  if($pref -and ($all -contains $pref)){ return $pref }
  if(-not $pref -and $all.Count -eq 1){ return $all[0] } # one port: no slow hardware scan
  $u=Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue|Where-Object{$_.Name -match '(CH340|CH341|Arduino|USB-SERIAL).*\\((COM\\d+)\\)'}|Select-Object -First 1
  if($u){ return [regex]::Match($u.Name,'COM\\d+').Value }
  if($pref){ return $null }
  return ($all|Sort-Object|Select-Object -First 1)
}
function Open-Port {
  $p=Find-Port
  if(-not $p){ return $false }
  $script:s=New-Object System.IO.Ports.SerialPort $p,9600
  $script:s.ReadTimeout=200
  $script:s.Open()
  $script:s.DtrEnable=$false;$script:s.RtsEnable=$false;Start-Sleep -Milliseconds 100
  $script:s.DtrEnable=$true;$script:s.RtsEnable=$true;Start-Sleep -Milliseconds 250
  $script:s.DtrEnable=$false;$script:s.RtsEnable=$false
  $b='';$t=0
  while($t -lt 3500 -and $b -notmatch 'READY'){ Start-Sleep -Milliseconds 50; $t+=50; $b+=$script:s.ReadExisting() }
  return $true
}
function Close-Port { if($script:s){ try{ $script:s.Close() }catch{}; $script:s=$null } }
while($true){
  $line=[Console]::In.ReadLine()
  if($null -eq $line){ Close-Port; break }
  $parts=$line.Split(' ',2)
  $id=$parts[0]; $cmd=$parts[1]
  try{
    if(-not $script:s -or -not $script:s.IsOpen){ Close-Port; if(-not (Open-Port)){ [Console]::Out.WriteLine("$id no_device"); [Console]::Out.Flush(); continue } }
    $null=$script:s.ReadExisting()
    try{ $script:s.WriteLine($cmd) }catch{ Close-Port; if(-not (Open-Port)){ throw 'no_device' }; $script:s.WriteLine($cmd) }
    $r='';$t=0
    while($t -lt 1500 -and $r -notmatch '\\bOK\\b|LIGHT='){ Start-Sleep -Milliseconds 20; $t+=20; $r+=$script:s.ReadExisting() }
    $r=($r -replace '\\s+',' ').Trim()
    if($r -match '\\bOK\\b' -or ($cmd -eq 'STATUS' -and $r -match 'LIGHT=')){
      [Console]::Out.WriteLine("$id ok $($script:s.PortName) $r")
    } else {
      [Console]::Out.WriteLine("$id no_reply $($script:s.PortName) $r")
    }
  }catch{
    $m=$_.Exception.Message -replace '\\s+',' '
    Close-Port
    if($m -match 'no_device'){ [Console]::Out.WriteLine("$id no_device") } else { [Console]::Out.WriteLine("$id error $m") }
  }
  [Console]::Out.Flush()
}
`;
}

export type SerialReply = { ok: boolean; code: 'ok' | 'no_device' | 'no_reply' | 'error' | 'timeout'; port?: string; reply?: string; message?: string };

export interface SerialLink {
  send(command: string): Promise<SerialReply>;
  close(): void;
}

/** Spawner injectable for tests. */
export type Spawner = (script: string) => ChildProcess;

const realSpawner: Spawner = (script) =>
  spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });

export class ArduinoSerial implements SerialLink {
  private child: ChildProcess | null = null;
  private next = 1;
  private waiting = new Map<number, (r: SerialReply) => void>();
  private buf = '';
  private queue: Promise<unknown> = Promise.resolve();
  private idle: NodeJS.Timeout | undefined;

  constructor(
    private readonly port: string,
    private readonly spawner: Spawner = realSpawner,
    private readonly timeoutMs = COMMAND_TIMEOUT_MS,
    private readonly openTimeoutMs = OPEN_TIMEOUT_MS,
  ) {}

  private opened = false; // the first answer came back: the port is open

  private ensure(): ChildProcess {
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
    const child = this.spawner(serialLoopScript(this.port));
    this.child = child;
    this.buf = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      this.buf += chunk;
      let nl: number;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        const m = /^(\d+) (ok|no_device|no_reply|error)\s*(.*)$/.exec(line);
        if (!m) continue;
        const done = this.waiting.get(Number(m[1]));
        if (!done) continue;
        this.waiting.delete(Number(m[1]));
        const rest = m[3] ?? '';
        if (m[2] === 'ok') {
          const [port, ...reply] = rest.split(' ');
          done({ ok: true, code: 'ok', port, reply: reply.join(' ') });
        } else if (m[2] === 'no_reply') {
          const [port, ...reply] = rest.split(' ');
          done({ ok: false, code: 'no_reply', port, reply: reply.join(' '), message: 'Arduino did not reply with OK' });
        } else if (m[2] === 'no_device') done({ ok: false, code: 'no_device' });
        else done({ ok: false, code: 'error', message: rest.slice(0, 200) });
      }
    });
    child.stdin?.on('error', () => {});
    child.on('exit', () => {
      if (this.child === child) this.child = null;
      this.opened = false;
      for (const [, done] of this.waiting) done({ ok: false, code: 'error', message: 'serial service stopped' });
      this.waiting.clear();
    });
    return child;
  }

  /** One command at a time (the board answers in order); never waits longer than timeoutMs. */
  send(command: string): Promise<SerialReply> {
    const run = () =>
      new Promise<SerialReply>((resolve) => {
        let child: ChildProcess;
        try {
          child = this.ensure();
        } catch {
          resolve({ ok: false, code: 'error', message: 'could not start the serial service' });
          return;
        }
        const id = this.next++;
        const limit = this.opened ? this.timeoutMs : this.openTimeoutMs;
        const timer = setTimeout(() => {
          this.waiting.delete(id);
          resolve({ ok: false, code: 'timeout' });
          // A stuck loop is restarted on the next command.
          try {
            child.kill();
          } catch {
            /* already gone */
          }
        }, limit);
        this.waiting.set(id, (r) => {
          clearTimeout(timer);
          if (r.ok || r.code === 'no_reply') this.opened = true;
          resolve(r);
        });
        child.stdin?.write(`${id} ${command.replace(/[^A-Z0-9_]/g, '')}\n`);
      });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    // Free the COM port after a quiet while; the next command reopens it.
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), IDLE_CLOSE_MS);
    this.idle.unref?.();
    return p;
  }

  close(): void {
    clearTimeout(this.idle);
    const child = this.child;
    this.child = null;
    try {
      child?.stdin?.end();
      child?.kill();
    } catch {
      /* already gone */
    }
  }
}
