import { test } from "node:test";
import assert from "node:assert/strict";
import { budgetStatus, dayLabel, expensesToCsv, formatCompactMoney, formatMoney, groupByDay, monthlyTotals } from "../src/lib.ts";
import type { Category, Expense } from "../src/types.ts";

const expense = (over: Partial<Expense>): Expense => ({
  id: "e",
  title: "Lunch",
  merchant: "",
  amount: 100,
  currency: "INR",
  categoryId: "food",
  paymentMethod: "UPI",
  notes: "",
  expenseDate: new Date(2026, 9, 10),
  createdAt: new Date(),
  ...over,
});
const food: Category = { id: "food", name: "Food", color: "#f00", budget: 400, createdAt: new Date() };
const travel: Category = { id: "travel", name: "Travel", color: "#00f", createdAt: new Date() };

test("monthlyTotals sorts chronologically across years and keeps the last N", () => {
  const rows = monthlyTotals(
    [
      expense({ expenseDate: new Date(2026, 0, 5), amount: 10 }),
      expense({ expenseDate: new Date(2025, 11, 5), amount: 20 }),
      expense({ expenseDate: new Date(2026, 0, 20), amount: 5 }),
      expense({ expenseDate: new Date(2025, 10, 5), amount: 1 }),
    ],
    2,
  );
  assert.deepEqual(rows.map((r) => r.amount), [20, 15]);
});

test("monthlyTotals fills months with no spend as zero", () => {
  const rows = monthlyTotals([
    expense({ expenseDate: new Date(2026, 7, 5), amount: 10 }),
    expense({ expenseDate: new Date(2026, 9, 5), amount: 30 }),
  ]);
  assert.deepEqual(rows.map((r) => r.amount), [10, 0, 30]);
  assert.deepEqual(monthlyTotals([]), []);
});

test("formatMoney drops paise only for whole rupees", () => {
  assert.equal(formatMoney(1250), "₹1,250");
  assert.equal(formatMoney(12.5), "₹12.50");
  assert.equal(formatMoney(150000), "₹1,50,000");
});

test("formatCompactMoney uses k, lakh and crore", () => {
  assert.deepEqual([950, 1500, 12000, 150000, 25000000].map(formatCompactMoney), ["₹950", "₹1.5k", "₹12k", "₹1.5L", "₹2.5Cr"]);
});

test("dayLabel says Today/Yesterday, else a short date with the year only when it differs", () => {
  const now = new Date(2026, 10, 28, 9);
  assert.equal(dayLabel(new Date(2026, 10, 28, 12), now), "Today");
  assert.equal(dayLabel(new Date(2026, 10, 27, 12), now), "Yesterday");
  assert.match(dayLabel(new Date(2026, 10, 20, 12), now), /20 Nov/);
  assert.match(dayLabel(new Date(2025, 10, 20, 12), now), /2025/);
});

test("groupByDay groups consecutive same-day expenses and totals them", () => {
  const groups = groupByDay([
    expense({ id: "a", amount: 100, expenseDate: new Date(2026, 9, 10, 12) }),
    expense({ id: "b", amount: 50, expenseDate: new Date(2026, 9, 10, 12) }),
    expense({ id: "c", amount: 7, expenseDate: new Date(2026, 9, 9, 12) }),
  ]);
  assert.deepEqual(groups.map((g) => [g.key, g.total, g.items.length]), [["2026-10-10", 150, 2], ["2026-10-09", 7, 1]]);
});

test("budgetStatus counts only this month and only budgeted categories", () => {
  const now = new Date(2026, 9, 18);
  const rows = budgetStatus(
    [food, travel],
    [expense({ amount: 300 }), expense({ amount: 999, expenseDate: new Date(2026, 8, 30) }), expense({ categoryId: "travel" })],
    now,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].spent, 300);
  assert.equal(rows[0].ratio, 0.75);
});

test("expensesToCsv escapes commas, quotes and newlines", () => {
  const csv = expensesToCsv([expense({ title: 'Dinner, "fancy"', notes: "two\nlines" })], () => "Food");
  const [header, row] = csv.split("\r\n");
  assert.ok(header.startsWith("﻿Date,"), "starts with a UTF-8 BOM for Excel");
  assert.equal(row, '2026-10-10,"Dinner, ""fancy""",,Food,UPI,100,"two\nlines"');
});

test("expensesToCsv defuses spreadsheet formulas in text but not in amounts", () => {
  const csv = expensesToCsv([expense({ title: "=HYPERLINK(1)", merchant: "@x", amount: -5 })], () => "Food");
  const [, row] = csv.split("\r\n");
  assert.equal(row, "2026-10-10,'=HYPERLINK(1),'@x,Food,UPI,-5,");
});

test("normalizeFlightNumber accepts what people type and rejects the rest", async () => {
  const { normalizeFlightNumber, flightStatusUrl } = await import("../src/lib.ts");
  assert.equal(normalizeFlightNumber("6e 2134"), "6E2134");
  assert.equal(normalizeFlightNumber(" AI-101 "), "AI101");
  assert.equal(normalizeFlightNumber("BAW117"), "BAW117");
  assert.equal(normalizeFlightNumber("UK 811A"), "UK811A");
  assert.equal(normalizeFlightNumber("12 345"), null); // airline code needs a letter
  assert.equal(normalizeFlightNumber("AI"), null);
  assert.equal(normalizeFlightNumber("AI 12345"), null);
  assert.equal(normalizeFlightNumber("hello world"), null);
  assert.equal(flightStatusUrl("6E2134"), "https://www.google.com/search?q=6E2134%20flight%20status");
});

test("parseSharedPayment reads amount, payee, method and date from common SMS/UPI texts (no raw text kept)", async () => {
  const { parseSharedPayment } = await import("../src/lib.ts");
  assert.deepEqual(
    parseSharedPayment("Rs.450.00 debited from A/c XX1234 on 15-12-26 to VPA truffles@okaxis (UPI Ref No 123456789012)."),
    { amount: 450, merchant: "Truffles", paymentMethod: "UPI", date: "2026-12-15" },
  );
  assert.deepEqual(parseSharedPayment("You've paid ₹1,250 to Swiggy using UPI"), { amount: 1250, merchant: "Swiggy", paymentMethod: "UPI" });
  assert.deepEqual(
    parseSharedPayment("INR 2,499.00 spent on HDFC Bank Card XX5678 at AMAZON on 2026-12-14. Avl bal INR 10,000"),
    { amount: 2499, merchant: "AMAZON", paymentMethod: "Card", date: "2026-12-14" },
  );
  assert.deepEqual(
    parseSharedPayment("Sent Rs.300.00 From HDFC Bank A/C x1234 To RAJESH KUMAR On 14/12/26 Ref 123456"),
    { amount: 300, merchant: "RAJESH KUMAR", date: "2026-12-14" },
  );
  assert.deepEqual(parseSharedPayment("Paid ₹80 to Chai Point"), { amount: 80, merchant: "Chai Point" });
  const vpaOnly = parseSharedPayment("₹120 sent to rahul.k-22@ybl");
  assert.equal(vpaOnly.merchant, "Rahul K 22", "a VPA keeps only its name part");
  assert.ok(!JSON.stringify(vpaOnly).includes("@"), "never returns the VPA itself");
  assert.deepEqual(parseSharedPayment("hello"), {});
});

test("UPI helpers: validate VPAs, mask them for display, build an encoded upi://pay link", async () => {
  const { isValidVpa, maskVpa, upiPayUrl } = await import("../src/lib.ts");
  assert.ok(isValidVpa("ankit.k@okhdfc"));
  assert.ok(isValidVpa(" 9876543210@ybl "));
  for (const bad of ["ankit", "@okhdfc", "a@1bank", "ankit@ok hdfc", "javascript:alert(1)@x", "a@b"]) assert.ok(!isValidVpa(bad), bad);
  assert.equal(maskVpa("ankit.k@okhdfc"), "an•••@okhdfc");
  const url = upiPayUrl({ vpa: "ankit.k@okhdfc", name: "Ankit & Co", amount: 840.5, note: "Goa 2027" });
  assert.ok(url.startsWith("upi://pay?"));
  const params = new URLSearchParams(url.slice("upi://pay?".length));
  assert.equal(params.get("pa"), "ankit.k@okhdfc");
  assert.equal(params.get("pn"), "Ankit & Co");
  assert.equal(params.get("am"), "840.50");
  assert.equal(params.get("cu"), "INR");
  assert.equal(params.get("tn"), "Goa 2027");
});
