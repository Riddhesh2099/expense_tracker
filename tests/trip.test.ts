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

test("trip key round-trips through the code; a wrong code is rejected", async () => {
  const code = newTripCode();
  const key = await newTripKey();
  const stored = await wrapTripKey(key, code);
  const opened = await unwrapTripKey(stored, code);
  const sealed = await seal(key, { name: "Goa", amount: 12.5 });
  assert.deepEqual(await open(opened, sealed), { name: "Goa", amount: 12.5 });
  await assert.rejects(unwrapTripKey(stored, newTripCode()), /doesn't open/);
});

test("ciphertext hides the content and uses a fresh IV each time", async () => {
  const key = await newTripKey();
  const a = await seal(key, { title: "Secret dinner" });
  const b = await seal(key, { title: "Secret dinner" });
  assert.notEqual(a.c, b.c);
  assert.ok(!atob(a.c).includes("Secret"));
  const tampered = { ...a, c: btoa("x" + atob(a.c).slice(1)) };
  await assert.rejects(open(key, tampered));
});

test("photo bytes round-trip and need the trip key", async () => {
  const key = await newTripKey();
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const sealed = await sealBytes(key, jpeg);
  assert.deepEqual(await openBytes(key, sealed), jpeg);
  await assert.rejects(openBytes(await newTripKey(), sealed));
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
