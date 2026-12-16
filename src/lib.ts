import type { Category, Expense } from "./types";

const currencyFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
});
const wholeCurrencyFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

/** ₹1,250 for whole rupees, ₹12.50 when there are paise. */
export function formatMoney(amount: number) {
  return (Number.isInteger(amount) ? wholeCurrencyFormatter : currencyFormatter).format(amount);
}

/** Short axis labels: ₹950, ₹12k, ₹1.2L (lakh), ₹3.4Cr. */
export function formatCompactMoney(amount: number) {
  const abs = Math.abs(amount);
  const short = (value: number, unit: string) => `₹${Number(value.toFixed(value < 10 ? 1 : 0))}${unit}`;
  if (abs >= 1e7) return short(amount / 1e7, "Cr");
  if (abs >= 1e5) return short(amount / 1e5, "L");
  if (abs >= 1e3) return short(amount / 1e3, "k");
  return `₹${Math.round(amount)}`;
}

/** "Today", "Yesterday", else "Sat, 28 Nov" (year added when it isn't this year). */
export function dayLabel(date: Date, now = new Date()) {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(now) - start(date)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Consecutive expenses on the same calendar day, in the order given, with each day's total. */
export function groupByDay(expenses: Expense[]) {
  const groups: { key: string; date: Date; total: number; items: Expense[] }[] = [];
  for (const expense of expenses) {
    const key = formatInputDate(expense.expenseDate);
    const last = groups[groups.length - 1];
    if (last?.key === key) {
      last.items.push(expense);
      last.total += expense.amount;
    } else {
      groups.push({ key, date: expense.expenseDate, total: expense.amount, items: [expense] });
    }
  }
  return groups;
}

export function formatInputDate(date: Date) {
  // toISOString would shift to UTC and show yesterday's date for
  // timezones ahead of UTC in the early morning.
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function isSameMonth(date: Date, now: Date) {
  return date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear();
}

/**
 * Monthly spend for the last `months` calendar months up to the latest month with spend, oldest first,
 * labelled like "Oct 26". Months in between with no spend are included as 0 so the axis stays honest.
 */
export function monthlyTotals(expenses: Expense[], months = 12) {
  const index = (d: Date) => d.getFullYear() * 12 + d.getMonth();
  const sums = new Map<number, number>();
  for (const expense of expenses) {
    const i = index(expense.expenseDate);
    sums.set(i, (sums.get(i) ?? 0) + expense.amount);
  }
  if (!sums.size) return [];
  const last = Math.max(...sums.keys());
  const first = Math.max(Math.min(...sums.keys()), last - months + 1);
  const rows = [];
  for (let i = first; i <= last; i++) {
    const label = new Date(Math.floor(i / 12), i % 12, 1).toLocaleDateString("en-IN", { month: "short", year: "2-digit" });
    rows.push({ month: label, amount: sums.get(i) ?? 0 });
  }
  return rows;
}

/** This month's spend per category against its monthly budget. Only categories with a budget. */
export function budgetStatus(categories: Category[], expenses: Expense[], now = new Date()) {
  return categories
    .filter((category) => (category.budget ?? 0) > 0)
    .map((category) => {
      const spent = expenses
        .filter((expense) => expense.categoryId === category.id && isSameMonth(expense.expenseDate, now))
        .reduce((sum, expense) => sum + expense.amount, 0);
      const budget = category.budget ?? 0;
      return { category, spent, budget, ratio: spent / budget };
    });
}

export function csvCell(value: string | number) {
  // Text starting with = + - @ is run as a formula by Excel/Sheets; a leading ' keeps it literal.
  const text = typeof value === "string" && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function expensesToCsv(expenses: Expense[], categoryName: (id: string) => string) {
  const header = ["Date", "Title", "Merchant", "Category", "Payment method", "Amount (INR)", "Notes"];
  const rows = expenses.map((expense) => [
    formatInputDate(expense.expenseDate),
    expense.title,
    expense.merchant,
    categoryName(expense.categoryId),
    expense.paymentMethod,
    expense.amount,
    expense.notes,
  ]);
  // BOM so Excel reads UTF-8 (₹, non-ASCII titles) instead of the local ANSI code page.
  return "﻿" + [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}

/**
 * A flight number as people type it ("6e 2134", "AI-101", "BAW 117") → "6E2134", or null if it isn't one.
 * Airline: 2-char IATA (letters/digits, at least one letter) or 3-letter ICAO; then 1-4 digits and an optional suffix.
 */
export function normalizeFlightNumber(input: string): string | null {
  const match = /^([A-Z\d]{2}|[A-Z]{3})[\s-]*(\d{1,4}[A-Z]?)$/.exec(input.trim().toUpperCase());
  if (!match || !/[A-Z]/.test(match[1])) return null;
  return match[1] + match[2];
}

/** Live status for a flight: Google's flight card, which covers most airlines with no API key. */
export function flightStatusUrl(flight: string) {
  return `https://www.google.com/search?q=${encodeURIComponent(`${flight} flight status`)}`;
}

/** `ridv login` codes: 48 hex chars, pasted from the web page into the terminal. Spaces/dashes and case are ignored. */
export function normalizeLoginCode(input: string): string | null {
  const code = input.replace(/[\s-]/g, "").toLowerCase();
  return /^[0-9a-f]{48}$/.test(code) ? code : null;
}

/**
 * Where the handoff lives: cliLogins/{SHA-256("ridv-cli-login:" + code)}. The code itself never reaches the
 * server or a URL, so a link someone sends you can't log them in. Must match bin/ridv.mjs `loginLookup`.
 */
export async function cliLoginLookup(code: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ridv-cli-login:${code}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
