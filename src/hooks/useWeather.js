import { useEffect, useState } from 'react';
import { getWeather } from '../services/weather.js';

export default function useWeather() {
  const [weather, setWeather] = useState(null);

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

  return weather;
}
