export const DASHBOARD_THEME_KEY = 'jarvis-dashboard-theme';

export const DASHBOARD_THEMES = [
  {
    id: 'orange',
    name: 'Orange',
    label: 'Orange (Mark VII)',
    shortLabel: 'Orange',
    description: 'Mark VII command interface',
    path: '/dashboard',
  },
  {
    id: 'cyan',
    name: 'Cyan',
    label: 'Cyan (AI Dashboard)',
    shortLabel: 'Cyan',
    description: 'Holographic AI dashboard',
    path: '/dashboard/cyan',
  },
];

export function normalizeDashboardTheme(value) {
  return value === 'cyan' ? 'cyan' : 'orange';
}

export function readDashboardTheme() {
  try {
    return normalizeDashboardTheme(localStorage.getItem(DASHBOARD_THEME_KEY));
  } catch {
    return 'orange';
  }
}

export function saveDashboardTheme(theme) {
  const normalized = normalizeDashboardTheme(theme);
  try {
    localStorage.setItem(DASHBOARD_THEME_KEY, normalized);
  } catch {
    // Persistence can be blocked in private mode. The switch still works for the session.
  }
  return normalized;
}

export function getDashboardPath(theme) {
  return normalizeDashboardTheme(theme) === 'cyan' ? '/dashboard/cyan' : '/dashboard';
}

export function getDashboardThemeFromPath(pathname = '') {
  return String(pathname).startsWith('/dashboard/cyan') ? 'cyan' : 'orange';
}
