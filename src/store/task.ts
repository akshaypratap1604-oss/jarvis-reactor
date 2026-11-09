import { create } from 'zustand';

/**
 * The ONE task Jarvis is executing right now, shown as a single line centred under the reactor
 * (components/TaskPill.jsx). Plain functions so non-React code (voice commands, chat) can call them:
 *
 *   setExecutingTask('Opening YouTube…')   running (spinner + text)
 *   taskDone()                             "Done" for 1.5 s, then fades out
 *   taskFailed('popup blocked')            "Failed: popup blocked" for 3 s, then fades out
 *   clearTask()                            hide at once, no message
 *
 * State changes only when the task changes (never per frame).
 */

export type TaskPhase = 'running' | 'done' | 'failed';

interface TaskState {
  text: string;
  phase: TaskPhase;
  visible: boolean;
}

const DONE_MS = 1500;
const FAILED_MS = 3000;

export const useTaskStore = create<TaskState>(() => ({ text: '', phase: 'running', visible: false }));

let hideTimer: ReturnType<typeof setTimeout> | undefined;

function show(text: string, phase: TaskPhase, hideAfterMs?: number) {
  clearTimeout(hideTimer);
  useTaskStore.setState({ text, phase, visible: true });
  if (hideAfterMs) hideTimer = setTimeout(() => useTaskStore.setState({ visible: false }), hideAfterMs);
}

export function setExecutingTask(text: string | null) {
  if (!text) return clearTask();
  const s = useTaskStore.getState();
  if (s.visible && s.phase === 'running' && s.text === text) return;
  show(text, 'running');
}

/** Finishes the running task. No-op when nothing is running, so late callbacks cannot flash "Done". */
export function taskDone() {
  const s = useTaskStore.getState();
  if (!s.visible || s.phase !== 'running') return;
  show('Done', 'done', DONE_MS);
}

export function taskFailed(reason?: string) {
  const short = String(reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  show(short ? `Failed: ${short}` : 'Failed', 'failed', FAILED_MS);
}

export function clearTask() {
  clearTimeout(hideTimer);
  if (useTaskStore.getState().visible) useTaskStore.setState({ visible: false });
}

export function isTaskRunning() {
  const s = useTaskStore.getState();
  return s.visible && s.phase === 'running';
}

/** Turns a command label from voice/commands.js ("Open YouTube", `Search "x"`) into "Opening YouTube…". */
export function friendlyTask(label: string): string {
  const l = String(label ?? '').trim();
  let m: RegExpMatchArray | null;
  if ((m = l.match(/^Open (.+)$/i))) return `Opening ${m[1]}…`;
  if ((m = l.match(/^Close (.+)$/i))) return `Closing ${m[1]}…`;
  if ((m = l.match(/^Spotify play: "(.+)"$/i))) return `Playing ${m[1]} on Spotify…`;
  if ((m = l.match(/^(.+?) search: "(.+)"$/i))) return `Searching ${m[1]} for ${m[2]}…`;
  if ((m = l.match(/^Search "(.+)"$/i))) return `Searching the web for ${m[1]}…`;
  if ((m = l.match(/^Play "(.+)"$/i))) return `Playing ${m[1]}…`;
  if (/^Time:/i.test(l)) return 'Checking the time…';
  if (/^Volume /i.test(l)) return `Adjusting volume (${l.slice(7)})…`;
  if ((m = l.match(/^Media (.+)$/i))) return `Media: ${m[1]}…`;
  if (/^Type "/i.test(l)) return 'Typing…';
  if ((m = l.match(/^Key (.+)$/i))) return `Pressing ${m[1]}…`;
  if (/^Confirm /i.test(l)) return 'Waiting for confirmation…';
  if ((m = l.match(/^(.+) (on|off)$/i))) return `Turning ${m[2]} ${m[1]}…`;
  return `${l}…`;
}

/** Same idea for a PC-control payload sent to the local server, e.g. {action:'open_app', name:'notepad'}. */
export function friendlyPcTask(payload: { action?: string; name?: string; url?: string } = {}): string {
  const name = payload.name ? payload.name.charAt(0).toUpperCase() + payload.name.slice(1) : '';
  switch (payload.action) {
    case 'open_app': return `Opening ${name || 'app'}…`;
    case 'open_url': return 'Opening website…';
    case 'close_app': return `Closing ${name || 'app'}…`;
    default: return `Running ${String(payload.action ?? 'command').replace(/_/g, ' ')}…`;
  }
}
