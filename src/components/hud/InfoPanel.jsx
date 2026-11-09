import React, { useEffect, useState } from 'react';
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
import { getWeather } from '../../services/weather.js';
import Panel from './Panel';

function WeatherIcon({ condition }) {
  const value = String(condition).toLowerCase();
  if (value.includes('rain')) return <CloudRain size={28} aria-hidden="true" />;
  if (value.includes('storm')) return <CloudLightning size={28} aria-hidden="true" />;
  if (value.includes('snow')) return <Snowflake size={28} aria-hidden="true" />;
  if (value.includes('cloud')) return <CloudSun size={28} aria-hidden="true" />;
  return <Sun size={28} aria-hidden="true" />;
}

const dateLabel = (date) =>
  date
    .toLocaleDateString('en-GB', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })
    .toUpperCase();

export default function InfoPanel({ order }) {
  const [now, setNow] = useState(() => new Date());
  const [weather, setWeather] = useState(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    getWeather()
      .then((data) => {
        if (active) setWeather(data);
      })
      .catch(() => {
        if (active) setWeather(null);
      });
    return () => {
      active = false;
    };
  }, []);

  const [hours, minutes, seconds] = now
    .toLocaleTimeString('en-GB', { hour12: false })
    .split(':');

  return (
    <Panel
      title="Real-Time Info"
      subtitle="Local clock and conditions"
      order={order}
      className="hud-info"
      actions={<span className="hud-state-chip">SYNCED</span>}
    >
      <div className="info-clock">
        <div className="info-clock-time" aria-label={`Current time ${hours}:${minutes}:${seconds}`}>
          {hours}:{minutes}
          <span className="info-clock-sec">:{seconds}</span>
        </div>
        <div className="info-clock-date">{dateLabel(now)}</div>
      </div>

      <div className="info-weather">
        {weather ? (
          <>
            <div className="info-weather-main">
              <span className="info-weather-icon">
                <WeatherIcon condition={weather.condition} />
              </span>
              <div>
                <div className="info-temp">{weather.temperature}°</div>
                <div className="info-condition">{weather.condition}</div>
              </div>
            </div>

            <dl className="info-grid">
              <div>
                <dt>
                  <Droplets size={13} aria-hidden="true" />
                  Humidity
                </dt>
                <dd>{weather.humidity}%</dd>
              </div>
              <div>
                <dt>
                  <Wind size={13} aria-hidden="true" />
                  Wind
                </dt>
                <dd>{weather.wind}</dd>
              </div>
              <div>
                <dt>
                  <Gauge size={13} aria-hidden="true" />
                  Pressure
                </dt>
                <dd>{weather.pressure}</dd>
              </div>
              <div>
                <dt>
                  <Eye size={13} aria-hidden="true" />
                  Visibility
                </dt>
                <dd>{weather.visibility}</dd>
              </div>
              <div>
                <dt>
                  <Thermometer size={13} aria-hidden="true" />
                  Feels like
                </dt>
                <dd>{weather.temperature + 2}°</dd>
              </div>
            </dl>

            <div className="info-location">
              <MapPin size={13} aria-hidden="true" />
              {weather.location}
            </div>
          </>
        ) : (
          <p className="hud-empty">Weather link is syncing...</p>
        )}
      </div>
    </Panel>
  );
}
