// Placeholder dashboard data. All names and messages are fictional and safe to replace.
//
// The JARVIS AI dashboard reads real data from the backend (server/) through src/services/.
// The MOCK_* values below are what the services fall back to when the backend is offline,
// plus the few widgets that have no real source yet (brain statuses, GPU).

const daysAgo = (days, hour = 9) => {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

/** @type {{ id: number, title: string, status: 'pending'|'in_progress'|'completed', estimate: string|null, done: boolean, createdAt: string }[]} */
export const MOCK_TASKS = [
  { id: -1, title: 'Finish project', status: 'completed', estimate: '1h', done: true, createdAt: daysAgo(0) },
  { id: -2, title: 'Read a book', status: 'in_progress', estimate: '2h', done: false, createdAt: daysAgo(0) },
  { id: -3, title: 'Workout', status: 'pending', estimate: '1h', done: false, createdAt: daysAgo(0) },
  { id: -4, title: 'Learn a new skill', status: 'pending', estimate: '5h', done: false, createdAt: daysAgo(1) },
  { id: -5, title: 'Plan tomorrow', status: 'pending', estimate: '30m', done: false, createdAt: daysAgo(1) },
];

/** @type {{ id: number, title: string, text: string, createdAt: string, updatedAt: string }[]} */
export const MOCK_NOTES = [
  { id: -1, title: 'Project ideas', text: 'Build something great. Start with a small prototype.', createdAt: daysAgo(0), updatedAt: daysAgo(0) },
  { id: -2, title: 'Personal goals', text: 'Health, learning and time outdoors.', createdAt: daysAgo(1), updatedAt: daysAgo(1) },
  { id: -3, title: 'Important', text: 'Team meeting at 10 AM.', createdAt: daysAgo(2), updatedAt: daysAgo(2) },
  { id: -4, title: 'Random thoughts', text: 'The future is built by dreamers.', createdAt: daysAgo(4), updatedAt: daysAgo(4) },
];

/** Status rows in the AI BRAIN panel. `tone` picks the colour: ok | info | warn. */
export const MOCK_BRAIN_STATUSES = [
  { id: 'voice', label: 'Voice Recognition', value: 'Online', tone: 'ok' },
  { id: 'data', label: 'Data Analysis', value: 'Online', tone: 'ok' },
  { id: 'model', label: 'Learning Model', value: 'Running', tone: 'ok' },
  { id: 'health', label: 'System Health', value: 'Optimal', tone: 'ok' },
];

export const MOCK_WEATHER = {
  available: true,
  stale: false,
  location: 'Sample City',
  temperatureC: 24,
  condition: 'Clear sky',
  humidity: 43,
  windKph: 12,
  pressureHpa: 1013,
  visibilityKm: 10,
  isDay: true,
  updatedAt: null,
};

/** Bytes, like the /api/files storage block. */
export const MOCK_STORAGE = {
  totalBytes: 1024 ** 4,
  usedBytes: 640 * 1024 ** 3,
  freeBytes: 384 * 1024 ** 3,
};

export const MOCK_CHAT_REPLIES = [
  'All systems are nominal. The reactor is holding steady.',
  'I have queued that request and will report back shortly.',
  'Diagnostics are clean. No anomalies detected in the current cycle.',
  'Understood. I am updating the task board now.',
];

// ---------------------------------------------------------------------------
// Legacy shapes used by the older, unrouted prototypes in src/components/hud,
// src/components/cyan and src/hooks. Safe to delete together with them.
// ---------------------------------------------------------------------------
export const mockTasks = [
  { id: 'task-1', text: 'Run arc reactor calibration sweep', done: false },
  { id: 'task-2', text: 'Review overnight diagnostics', done: true },
  { id: 'task-3', text: 'Update perimeter sensor map', done: false },
  { id: 'task-4', text: 'Archive weekly telemetry logs', done: false },
  { id: 'task-5', text: 'Test voice uplink latency', done: true },
  { id: 'task-6', text: 'Patch navigation firmware', done: false },
];

export const mockNotes = [
  {
    id: 'note-1',
    title: 'Reactor warm-up',
    body: 'Run a low-power calibration sweep before the morning briefing.',
    updated: '08:40',
  },
  {
    id: 'note-2',
    title: 'Uplink noise',
    body: 'Check channel four if voice latency climbs above 120 ms.',
    updated: '08:12',
  },
  {
    id: 'note-3',
    title: 'Maintenance',
    body: 'Schedule the west array inspection for Thursday.',
    updated: '07:55',
  },
  {
    id: 'note-4',
    title: 'Gesture set',
    body: 'Register the two-finger confirm gesture on the primary camera.',
    updated: '07:20',
  },
  {
    id: 'note-5',
    title: 'Signal drift',
    body: 'Recalibrate the gyro array after the next firmware patch.',
    updated: 'Yesterday',
  },
];

export const mockEmails = [
  {
    id: 'mail-1',
    sender: 'System Monitor',
    subject: 'Nightly diagnostics complete',
    time: '07:12',
    unread: true,
  },
  {
    id: 'mail-2',
    sender: 'Operations Desk',
    subject: 'Maintenance window confirmed',
    time: '06:48',
    unread: true,
  },
  {
    id: 'mail-3',
    sender: 'Analytics',
    subject: 'Weekly telemetry digest ready',
    time: '06:20',
    unread: false,
  },
  {
    id: 'mail-4',
    sender: 'Security Layer',
    subject: 'Perimeter scan returned clear',
    time: '05:55',
    unread: true,
  },
  {
    id: 'mail-5',
    sender: 'Fabrication Lab',
    subject: 'Component inventory synced',
    time: 'Yesterday',
    unread: false,
  },
];

export const mockFiles = [
  { id: 'file-1', name: 'reactor_telemetry.csv', size: '18.4 MB', type: 'CSV' },
  { id: 'file-2', name: 'gesture_index.json', size: '2.1 MB', type: 'JSON' },
  { id: 'file-3', name: 'hud_theme_pack.zip', size: '8.6 MB', type: 'ZIP' },
  { id: 'file-4', name: 'calibration_log.txt', size: '640 KB', type: 'TXT' },
  { id: 'file-5', name: 'face_mesh_v2.bin', size: '24.8 MB', type: 'BIN' },
  { id: 'file-6', name: 'mission_archive.tar', size: '312 MB', type: 'TAR' },
];

export const mockSystem = {
  cpu: 34,
  memory: 62,
  disk: 47,
  battery: 86,
  network: 124,
  uptime: '13d 07h',
};

export const mockWeather = {
  temperature: 24,
  condition: 'Clear',
  humidity: 41,
  wind: '12 km/h',
  pressure: '1013 hPa',
  visibility: '10 km',
  location: 'Local Station · Sector 7',
};

export const mockDrive = {
  used: 6.0,
  total: 15.0,
};

export const mockBrain = {
  status: 'READY',
  confidence: 92,
  modes: ['IDLE', 'ASSIST', 'VISION', 'VOICE', 'AUTO'],
  activeMode: 'ASSIST',
};
