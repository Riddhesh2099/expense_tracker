// Exchange rates for trips. Free, keyless, CORS-enabled source (updated daily by the provider):
// https://www.exchangerate-api.com/docs/free — its terms ask for a visible "Rates By Exchange Rate API" link.

export type Rates = { base: string; rates: Record<string, number>; updated: number; fetched: number };

const CACHE = "ridv-fx-rates";
export const RATES_SOURCE = "https://www.exchangerate-api.com";
export const COMMON_CURRENCIES = ["INR", "USD", "EUR", "GBP", "AED", "THB", "SGD", "JPY", "AUD", "CHF", "IDR", "LKR", "NPR", "VND"];

/** `amount` in `from` expressed in `to`, rounded to 2 dp; null if either currency has no rate. */
export function convert(amount: number, from: string, to: string, rates: Rates | null) {
  if (from === to) return amount;
  const a = rates?.rates[from];
  const b = rates?.rates[to];
  if (!a || !b) return null;
  return Math.round((amount / a) * b * 100) / 100;
}

/** How many `to` one `from` buys (for "1 USD = 92.38 INR" labels and per-expense rate snapshots). */
export function rateOf(from: string, to: string, rates: Rates | null) {
  if (from === to) return 1;
  const a = rates?.rates[from];
  const b = rates?.rates[to];
  return a && b ? b / a : null;
}

export function cachedRates(): Rates | null {
  try {
    return JSON.parse(localStorage.getItem(CACHE) ?? "null");
  } catch {
    return null;
  }
}

export async function fetchRates(): Promise<Rates> {
  const res = await fetch("https://open.er-api.com/v6/latest/USD");
  const body = await res.json().catch(() => null);
  if (!res.ok || body?.result !== "success" || typeof body.rates !== "object") {
    throw new Error("Couldn't refresh exchange rates. Showing the last saved ones.");
  }
  const rates: Rates = { base: "USD", rates: body.rates, updated: body.time_last_update_unix * 1000, fetched: Date.now() };
  try {
    localStorage.setItem(CACHE, JSON.stringify(rates));
  } catch {
    // storage blocked: rates still work for this visit
  }
  return rates;
}
