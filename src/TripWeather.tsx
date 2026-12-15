import { useEffect, useId, useState } from "react";
import { Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, Moon, Sun } from "lucide-react";
import {
  cachedToday,
  describeWeather,
  fetchToday,
  localTime,
  phaseOf,
  type Phase,
  type Place,
  type PlaceMatch,
  searchPlaces,
  type Sky,
  type Today,
  WEATHER_SOURCE,
} from "./weather";

/** Today's weather and the ticking local time at `place`; `phase`/`sky` drive the default cover's colours. */
// eslint-disable-next-line react-refresh/only-export-components -- hook lives with the widget it feeds
export function useTripWeather(place: Place | undefined) {
  const [today, setToday] = useState<Today | null>(place ? cachedToday(place) : null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!place) return setToday(null);
    let alive = true;
    const load = () =>
      fetchToday(place)
        .then((t) => alive && setToday(t))
        .catch(() => alive && setToday(null)); // a widget: if the weather is unavailable, just don't show it
    void load();
    const refresh = setInterval(load, 30 * 60_000);
    return () => {
      alive = false;
      clearInterval(refresh);
    };
  }, [place?.lat, place?.lon]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(tick);
  }, []);

  if (!place) return null;
  const time = localTime(place.tz, now);
  const sky: Sky | null = today ? describeWeather(today.code).sky : null;
  const phase: Phase = phaseOf(time.hour, today ? today.isDay : time.hour >= 6 && time.hour < 18);
  return { place, today, time, sky, phase };
}

const SKY_ICON = { clear: Sun, cloudy: Cloud, fog: CloudFog, rain: CloudRain, snow: CloudSnow, storm: CloudLightning };

export function WeatherWidget({ weather, compact }: { weather: NonNullable<ReturnType<typeof useTripWeather>>; compact: boolean }) {
  const { place, today, time } = weather;
  const Icon = today ? (today.code === 0 && !today.isDay ? Moon : SKY_ICON[describeWeather(today.code).sky]) : null;
  return (
    <div className={`weather-widget ${compact ? "compact" : ""}`} role="group" aria-label={`Local time and weather in ${place.name}`}>
      <span className="weather-time">
        <strong>{time.text}</strong> in {place.name}
      </span>
      {today && Icon && (
        <span className="weather-now">
          <Icon size={compact ? 16 : 22} aria-hidden="true" />
          <strong>{today.temp}°</strong>
          <span>
            {describeWeather(today.code).label} · H {today.max}° L {today.min}°
          </span>
          {!compact && (
            <a className="weather-source" href={WEATHER_SOURCE.url} target="_blank" rel="noreferrer">
              {WEATHER_SOURCE.name}
            </a>
          )}
        </span>
      )}
    </div>
  );
}

/** Destination search: type a city, pick it from the suggestions (a native datalist). */
export function PlacePicker({ value, onPick, label = "Destination" }: { value?: Place; onPick: (place: Place | undefined) => void; label?: string }) {
  const listId = useId();
  const [text, setText] = useState(value?.name ?? "");
  const [matches, setMatches] = useState<PlaceMatch[]>([]);

  useEffect(() => {
    const term = text.trim();
    if (term.length < 2 || matches.some((m) => m.label === text)) return;
    const timer = setTimeout(() => {
      searchPlaces(term)
        .then(setMatches)
        .catch(() => setMatches([]));
    }, 300);
    return () => clearTimeout(timer);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  function change(next: string) {
    setText(next);
    const match = matches.find((m) => m.label === next);
    if (match) onPick({ name: match.name, lat: match.lat, lon: match.lon, tz: match.tz });
  }

  // Emptying the box removes the destination, but only once they leave it (not while retyping a new one).
  function leave() {
    if (!text.trim() && value) onPick(undefined);
  }

  return (
    <label className="field-label place-picker">
      {label}
      <input
        value={text}
        onChange={(e) => change(e.target.value)}
        onBlur={leave}
        list={listId}
        placeholder="City or town, e.g. Calangute"
        autoComplete="off"
        spellCheck={false}
      />
      <datalist id={listId}>
        {matches.map((m) => (
          <option key={`${m.lat},${m.lon}`} value={m.label} />
        ))}
      </datalist>
    </label>
  );
}
