// Today's weather + local time for a trip's destination, from Open-Meteo (free, no key, CC BY 4.0: attribution required).
// Only the place's name/coordinates go to Open-Meteo; nothing about the trip or its people does.

export type Place = { name: string; lat: number; lon: number; tz: string };
export type PlaceMatch = Place & { label: string };
export type Today = { temp: number; max: number; min: number; code: number; isDay: boolean; fetched: number };
export type Sky = "clear" | "cloudy" | "fog" | "rain" | "snow" | "storm";
export type Phase = "dawn" | "day" | "dusk" | "night";

export const WEATHER_SOURCE = { name: "Open-Meteo", url: "https://open-meteo.com/" };
const CACHE_MS = 30 * 60_000;

/** WMO weather code (what Open-Meteo returns) → a coarse sky and a short label. */
export function describeWeather(code: number): { sky: Sky; label: string } {
  if (code === 0) return { sky: "clear", label: "Clear" };
  if (code <= 2) return { sky: "cloudy", label: "Partly cloudy" };
  if (code === 3) return { sky: "cloudy", label: "Overcast" };
  if (code === 45 || code === 48) return { sky: "fog", label: "Fog" };
  if (code >= 51 && code <= 57) return { sky: "rain", label: "Drizzle" };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return { sky: "rain", label: code >= 80 ? "Showers" : "Rain" };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { sky: "snow", label: "Snow" };
  if (code >= 95) return { sky: "storm", label: "Thunderstorm" };
  return { sky: "cloudy", label: "Cloudy" };
}

/** Time of day at the destination, for the cover's colours. `isDay` (from the API) decides day vs night. */
export function phaseOf(hour: number, isDay: boolean): Phase {
  if (!isDay) return "night";
  if (hour < 8) return "dawn";
  if (hour >= 17) return "dusk";
  return "day";
}

/** Hour (0-23) and "14:05"-style time in a time zone. */
export function localTime(tz: string, now = new Date()): { hour: number; text: string } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  return { hour, text: `${String(hour).padStart(2, "0")}:${minute}` };
}

/** "Goa, India" / "Paris, Île-de-France, France": enough to tell same-named places apart. */
export function placeLabel(r: { name: string; admin1?: string; country?: string }): string {
  return [r.name, r.admin1 !== r.name ? r.admin1 : undefined, r.country].filter(Boolean).join(", ");
}

export async function searchPlaces(name: string): Promise<PlaceMatch[]> {
  const url = `https://geocoding-api.open-meteo.com/v1/search?count=6&language=en&format=json&name=${encodeURIComponent(name)}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Place search failed (${response.status})`);
  const data = (await response.json()) as {
    results?: { name: string; latitude: number; longitude: number; timezone: string; admin1?: string; country?: string }[];
  };
  return (data.results ?? []).map((r) => ({ name: r.name, lat: r.latitude, lon: r.longitude, tz: r.timezone, label: placeLabel(r) }));
}

const cacheKey = (p: Place) => `ridv-weather:${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;

export function cachedToday(place: Place, now = Date.now()): Today | null {
  try {
    const hit = JSON.parse(localStorage.getItem(cacheKey(place)) ?? "null") as Today | null;
    return hit && now - hit.fetched < CACHE_MS ? hit : null;
  } catch {
    return null;
  }
}

export async function fetchToday(place: Place): Promise<Today> {
  const cached = cachedToday(place);
  if (cached) return cached;
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}` +
    `&current=temperature_2m,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=auto`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Weather failed (${response.status})`);
  const data = (await response.json()) as {
    current: { temperature_2m: number; weather_code: number; is_day: number };
    daily: { temperature_2m_max: number[]; temperature_2m_min: number[] };
  };
  const today: Today = {
    temp: Math.round(data.current.temperature_2m),
    code: data.current.weather_code,
    isDay: data.current.is_day === 1,
    max: Math.round(data.daily.temperature_2m_max[0]),
    min: Math.round(data.daily.temperature_2m_min[0]),
    fetched: Date.now(),
  };
  try {
    localStorage.setItem(cacheKey(place), JSON.stringify(today));
  } catch {
    // private mode / full storage: just skip the cache
  }
  return today;
}
