import { test } from "node:test";
import assert from "node:assert/strict";
import {
  lookupId,
  newTripCode,
  newTripKey,
  normalizeCode,
  open,
  openBytes,
  safeUrl,
  seal,
  sealBytes,
  unwrapTripKey,
  wrapTripKey,
} from "../src/tripCrypto.ts";
import { convert, rateOf, type Rates } from "../src/currency.ts";
import { inCurrency, spendingByDay, spendingByPerson, tripExpensesToCsv, type TripExpense } from "../src/tripReport.ts";
import { NOTE_LIMITS, noteProblem, toBody, toItems } from "../src/notes.ts";
import { seal as sealForSize } from "../src/tripCrypto.ts";

const fx: Rates = { base: "USD", rates: { USD: 1, INR: 92, EUR: 0.92 }, updated: 0, fetched: 0 };
const people = [
  { id: "a", name: "Asha" },
  { id: "b", name: "Ben" },
];
const exp = (over: Partial<TripExpense>): TripExpense => ({
  title: "Dinner",
  amount: 100,
  currency: "INR",
  base: "INR",
  rate: 1,
  paidBy: "a",
  shares: { a: 50, b: 50 },
  date: "2027-01-10",
  ...over,
});

test("inCurrency keeps base shares, converts when the preferred currency changed, null without a rate", () => {
  assert.deepEqual(inCurrency(exp({}), "INR", null), { amount: 100, shares: { a: 50, b: 50 } });
  assert.deepEqual(inCurrency(exp({ base: "EUR", shares: { a: 4.6, b: 4.6 } }), "INR", fx), { amount: 920, shares: { a: 460, b: 460 } });
  assert.equal(inCurrency(exp({ base: "XYZ" }), "INR", fx), null);
});

test("spendingByPerson: paid vs share, and counts what couldn't convert", () => {
  const { rows, unconverted } = spendingByPerson(
    people,
    [exp({}), exp({ paidBy: "b", amount: 30, shares: { b: 30 } }), exp({ base: "XYZ" })],
    "INR",
    fx,
  );
  assert.deepEqual(rows, [
    { id: "b", name: "Ben", paid: 30, share: 80 },
    { id: "a", name: "Asha", paid: 100, share: 50 },
  ]);
  assert.equal(unconverted, 1);
});

test("spendingByDay groups by date, oldest first, with totals", () => {
  const days = spendingByDay([exp({ date: "2027-01-11" }), exp({ amount: 40, shares: { a: 40 } }), exp({})], "INR", fx);
  assert.deepEqual(days.map((d) => [d.date, d.total, d.items.length]), [["2027-01-10", 140, 2], ["2027-01-11", 100, 1]]);
});

test("tripExpensesToCsv: original + converted amounts, names, safe cells", () => {
  const csv = tripExpensesToCsv([exp({ title: "=SUM(A1)", currency: "USD", amount: 1.09, rate: 92, shares: { a: 50.14, b: 50.14 } })], people, "INR", fx);
  const [header, row] = csv.split("\r\n");
  assert.ok(header.startsWith("﻿Date,Title,Paid by,Amount,Currency"));
  assert.equal(row, "2027-01-10,'=SUM(A1),Asha,1.09,USD,92,INR,100.28,Asha; Ben");
});

test("note limits: conversions trim to the limits; noteProblem flags oversize notes", () => {
  const many = Array.from({ length: 80 }, (_, i) => `item ${i} ${"x".repeat(300)}`).join("\n");
  const items = toItems(many);
  assert.equal(items.length, NOTE_LIMITS.items);
  assert.ok(items.every((i) => i.text.length <= NOTE_LIMITS.itemText));
  assert.ok(toBody(items).length <= NOTE_LIMITS.body);
  assert.equal(noteProblem({ title: "ok", body: "ok", items: null }), null);
  assert.match(noteProblem({ title: "t".repeat(101), body: "", items: null }) ?? "", /Title/);
  assert.match(noteProblem({ title: "", body: "b".repeat(5001), items: null }) ?? "", /5,000/);
});

test("the largest note the editor allows still fits the 100k-char rules cap once sealed", async () => {
  const worst = "\u0001".repeat(NOTE_LIMITS.itemText); // control chars JSON-escape to 6 bytes each
  const note = {
    title: "\u0001".repeat(NOTE_LIMITS.title),
    body: "",
    items: Array.from({ length: NOTE_LIMITS.items }, (_, i) => ({ id: `id${String(i).padStart(6, "0")}`, text: worst, done: true })),
    color: "purple",
    pinned: true,
  };
  const sealed = await sealForSize(await newTripKey(), note, "trips/T/notes/N");
  assert.ok(sealed.c.length < 100_000, `sealed size ${sealed.c.length}`);
});

test("trip key round-trips through the code; a wrong code is rejected", async () => {
  const code = newTripCode();
  const key = await newTripKey();
  const stored = await wrapTripKey(key, code);
  const opened = await unwrapTripKey(stored, code);
  const sealed = await seal(key, { name: "Goa", amount: 12.5 }, "trips/T");
  assert.deepEqual(await open(opened, sealed, "trips/T"), { name: "Goa", amount: 12.5 });
  await assert.rejects(unwrapTripKey(stored, newTripCode()), /doesn't open/);
});

test("ciphertext hides the content and uses a fresh IV each time", async () => {
  const key = await newTripKey();
  const a = await seal(key, { title: "Secret dinner" }, "trips/T/expenses/X");
  const b = await seal(key, { title: "Secret dinner" }, "trips/T/expenses/X");
  assert.notEqual(a.c, b.c);
  assert.ok(!atob(a.c).includes("Secret"));
  const tampered = { ...a, c: btoa("x" + atob(a.c).slice(1)) };
  await assert.rejects(open(key, tampered, "trips/T/expenses/X"));
});

test("photo bytes round-trip and need the trip key", async () => {
  const key = await newTripKey();
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const sealed = await sealBytes(key, jpeg, "trips/T/media/banner");
  assert.deepEqual(await openBytes(key, sealed, "trips/T/media/banner"), jpeg);
  await assert.rejects(openBytes(await newTripKey(), sealed, "trips/T/media/banner"));
});

test("a ciphertext is bound to its document: moving or replaying it elsewhere fails; legacy items still open", async () => {
  const key = await newTripKey();
  const settlement = await seal(key, { from: "a", to: "b", amount: 50 }, "trips/T/settlements/S1");
  assert.deepEqual(await open(key, settlement, "trips/T/settlements/S1"), { from: "a", to: "b", amount: 50 });
  await assert.rejects(open(key, settlement, "trips/T/expenses/S1"), "swapped into another collection");
  await assert.rejects(open(key, settlement, "trips/T/settlements/S2"), "replayed into another document");
  await assert.rejects(open(key, settlement, "trips/OTHER/settlements/S1"), "moved to another trip");
  // Items sealed before binding existed (no additional data) still open under their path.
  const { webcrypto } = await import("node:crypto");
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const c = await webcrypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify({ old: true })));
  const b64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const legacy = { iv: b64(iv), c: b64(c) };
  assert.deepEqual(await open(key, legacy, "trips/T/expenses/OLD"), { old: true });
});

test("lookupId is a stable 64-hex hash that differs from the code", async () => {
  const code = newTripCode();
  const id = await lookupId(code);
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(id, await lookupId(code));
  assert.ok(!id.includes(code.replace(/-/g, "")));
});

test("normalizeCode accepts codes and join links, rejects junk", () => {
  const code = "0f8fad5b-d9cb-469f-a165-70867728950e";
  assert.equal(normalizeCode(`  ${code.toUpperCase()} `), code);
  assert.equal(normalizeCode(`https://travel.ridventure.com/join#${code}`), code);
  assert.equal(normalizeCode("not-a-code"), null);
});

test("safeUrl keeps http(s) only", () => {
  assert.equal(safeUrl("https://photos.app.goo.gl/abc"), "https://photos.app.goo.gl/abc");
  assert.equal(safeUrl("javascript:alert(1)"), null);
  assert.equal(safeUrl("data:text/html,hi"), null);
  assert.equal(safeUrl("nope"), null);
});

test("convert and rateOf go through the USD base, 2 dp, null when a rate is missing", () => {
  const rates: Rates = { base: "USD", rates: { USD: 1, INR: 92, EUR: 0.92 }, updated: 0, fetched: 0 };
  assert.equal(convert(10, "USD", "INR", rates), 920);
  assert.equal(convert(9.2, "EUR", "INR", rates), 920);
  assert.equal(convert(5, "INR", "INR", null), 5);
  assert.equal(convert(5, "XYZ", "INR", rates), null);
  assert.equal(rateOf("EUR", "INR", rates), 100);
});

test("packing templates: every template fits the note limits and starts unticked", async () => {
  const { PACKING_TEMPLATES, packingChecklist, noteProblem, NOTE_LIMITS } = await import("../src/notes.ts");
  for (const name of Object.keys(PACKING_TEMPLATES)) {
    const { title, items } = packingChecklist(name);
    assert.ok(items.length > 0 && items.length <= NOTE_LIMITS.items, name);
    assert.ok(items.every((i) => !i.done && i.text.length <= NOTE_LIMITS.itemText), name);
    assert.equal(noteProblem({ title, body: "", items }), null, name);
    assert.equal(new Set(items.map((i) => i.id)).size, items.length, "unique item ids");
  }
});
