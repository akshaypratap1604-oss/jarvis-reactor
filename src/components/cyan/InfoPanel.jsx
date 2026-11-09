import React from 'react';
import {
  CloudLightning,
  CloudRain,
  CloudSun,
  Droplets,
  Eye,
  Gauge,
  MapPin,
  Snowflake,
  Sun,
  Thermometer,
  Wind,
} from 'lucide-react';
import CyanPanel from './CyanPanel';

function WeatherIcon({ condition }) {
  const value = String(condition ?? '').toLowerCase();
  if (value.includes('rain')) return <CloudRain size={30} aria-hidden="true" />;
  if (value.includes('storm')) return <CloudLightning size={30} aria-hidden="true" />;
  if (value.includes('snow')) return <Snowflake size={30} aria-hidden="true" />;
  if (value.includes('cloud')) return <CloudSun size={30} aria-hidden="true" />;
  return <Sun size={30} aria-hidden="true" />;
}

const dateLabel = (date) =>
  date
    .toLocaleDateString('en-GB', {
      weekday: 'long',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    })
    .toUpperCase();

export default function InfoPanel({ now, weather }) {
  const [hours, minutes, seconds] = now
    .toLocaleTimeString('en-GB', { hour12: false })
    .split(':');

  return (
    <CyanPanel
      title="Real-Time Info"
      subtitle="Local clock and conditions"
      badge="SYNCED"
      badgeTone="ok"
      className="cyan-info-panel"
    >
      <div className="cyan-clock">
        <div className="cyan-clock-time" aria-label={`Current time ${hours}:${minutes}:${seconds}`}>
          {hours}:{minutes}
          <span>:{seconds}</span>
        </div>
        <div className="cyan-clock-date">{dateLabel(now)}</div>
      </div>

      {weather ? (
        <div className="cyan-weather">
          <div className="cyan-weather-top">
            <span className="cyan-weather-icon">
              <WeatherIcon condition={weather.condition} />
            </span>
            <div className="cyan-weather-temp">
              {weather.temperature}
              <sup>°</sup>
            </div>
            <div className="cyan-weather-condition">
              <strong>{weather.condition}</strong>
              <span>Feels like {weather.temperature + 2}°</span>
            </div>
          </div>

          <dl className="cyan-weather-grid">
            <div>
              <dt>
                <Droplets size={12} aria-hidden="true" />
                Humidity
              </dt>
              <dd>{weather.humidity}%</dd>
            </div>
            <div>
              <dt>
                <Wind size={12} aria-hidden="true" />
                Wind
              </dt>
              <dd>{weather.wind}</dd>
            </div>
            <div>
              <dt>
                <Gauge size={12} aria-hidden="true" />
                Pressure
              </dt>
              <dd>{weather.pressure}</dd>
            </div>
            <div>
              <dt>
                <Eye size={12} aria-hidden="true" />
                Visibility
              </dt>
              <dd>{weather.visibility}</dd>
            </div>
          </dl>

          <div className="cyan-location">
            <MapPin size={12} aria-hidden="true" />
            {weather.location}
            <Thermometer size={12} aria-hidden="true" className="cyan-location-temp" />
          </div>
        </div>
      ) : (
        <p className="cyan-empty">Weather link is syncing...</p>
      )}
    </CyanPanel>
  );
}
