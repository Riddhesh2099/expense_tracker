// Pure trip money helpers: conversion to the preferred currency, spending breakdowns, CSV. Shared by the trip
// page (balances) and the Spending page, so both always agree.
import { convert, type Rates } from "./currency.ts";
import { csvCell } from "./lib.ts";

/** `upi` (a VPA) lives inside the encrypted person record, like everything else in a trip. */
export type Person = { name: string; uid?: string; upi?: string };
export type TripExpense = {
  title: string;
  amount: number; // as entered
  currency: string; // as entered
  base: string; // trip currency when entered
  rate: number; // 1 `currency` = rate `base`, frozen at entry
  paidBy: string; // person id
  shares: Record<string, number>; // person id -> share in `base`
  date: string; // YYYY-MM-DD
};
type WithId<T> = T & { id: string };

/**
 * An expense in `currency`: shares were frozen in `base` at entry; if the preferred currency changed since,
 * they convert at today's rates. Amount = sum of the rounded shares, so each expense still nets to zero.
 * Null when a rate is missing.
 */
export function inCurrency(e: TripExpense, currency: string, rates: Rates | null) {
  const shares: Record<string, number> = {};
  for (const [id, v] of Object.entries(e.shares)) {
    const converted = convert(v, e.base, currency, rates);
    if (converted === null) return null;
    shares[id] = converted;
  }
  const amount = Math.round(Object.values(shares).reduce((a, b) => a + b, 0) * 100) / 100;
  return { amount, shares };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Per person: what they paid, and their share of what was spent (what they consumed). */
export function spendingByPerson(people: WithId<Person>[], expenses: TripExpense[], currency: string, rates: Rates | null) {
  const rows = new Map(people.map((p) => [p.id, { id: p.id, name: p.name, paid: 0, share: 0 }]));
  let unconverted = 0;
  for (const e of expenses) {
    const c = inCurrency(e, currency, rates);
    if (!c) {
      unconverted++;
      continue;
    }
    const payer = rows.get(e.paidBy);
    if (payer) payer.paid += c.amount;
    for (const [id, share] of Object.entries(c.shares)) {
      const row = rows.get(id);
      if (row) row.share += share;
    }
  }
  const list = [...rows.values()].map((r) => ({ ...r, paid: round2(r.paid), share: round2(r.share) }));
  return { rows: list.sort((a, b) => b.share - a.share || a.name.localeCompare(b.name)), unconverted };
}

/** Per calendar day (YYYY-MM-DD, oldest first): total in `currency` and the expenses that day. */
export function spendingByDay<E extends TripExpense>(expenses: E[], currency: string, rates: Rates | null) {
  const days = new Map<string, { date: string; total: number; items: (E & { converted: number })[] }>();
  for (const e of expenses) {
    const c = inCurrency(e, currency, rates);
    if (!c) continue;
    const day = days.get(e.date) ?? { date: e.date, total: 0, items: [] };
    day.total = round2(day.total + c.amount);
    day.items.push({ ...e, converted: c.amount });
    days.set(e.date, day);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function tripExpensesToCsv(
  expenses: TripExpense[],
  people: WithId<Person>[],
  currency: string,
  rates: Rates | null,
) {
  const name = (id: string) => people.find((p) => p.id === id)?.name ?? "Unknown";
  const header = ["Date", "Title", "Paid by", "Amount", "Currency", "Rate at entry", "Entry base", `Amount (${currency})`, "Split between"];
  const rows = [...expenses]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => [
      e.date,
      e.title,
      name(e.paidBy),
      e.amount,
      e.currency,
      Number(e.rate.toFixed(6)),
      e.base,
      inCurrency(e, currency, rates)?.amount ?? "",
      Object.keys(e.shares).map(name).join("; "),
    ]);
  // BOM so Excel reads UTF-8 (₹, €, non-ASCII names) correctly.
  return "﻿" + [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}
