import React from 'react';
import { ChevronDown } from 'lucide-react';
import { DASHBOARD_THEMES } from '../lib/dashboardTheme';

export default function ThemeSwitcher({ value = 'orange', onChange, className = '', id = 'hud-theme-select' }) {
  return (
    <label className={`theme-switcher ${className}`.trim()} htmlFor={id}>
      <span className="theme-switcher-label">HUD THEME</span>
      <span className="theme-switcher-control">
        <select
          id={id}
          className="theme-switcher-select"
          value={value}
          onChange={(event) => onChange?.(event.target.value)}
          aria-label="Select HUD dashboard theme"
        >
          {DASHBOARD_THEMES.map((theme) => (
            <option key={theme.id} value={theme.id}>
              {theme.label}
            </option>
          ))}
        </select>
        <ChevronDown size={13} aria-hidden="true" className="theme-switcher-chevron" />
      </span>
    </label>
  );
}
