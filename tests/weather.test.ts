import { test } from "node:test";
import assert from "node:assert/strict";
import { describeWeather, localTime, phaseOf, placeLabel } from "../src/weather.ts";

test("WMO codes map to a sky", () => {
  assert.deepEqual(describeWeather(0), { sky: "clear", label: "Clear" });
  assert.equal(describeWeather(2).sky, "cloudy");
  assert.equal(describeWeather(48).sky, "fog");
  assert.equal(describeWeather(53).label, "Drizzle");
  assert.equal(describeWeather(63).label, "Rain");
  assert.equal(describeWeather(81).label, "Showers");
  assert.equal(describeWeather(75).sky, "snow");
  assert.equal(describeWeather(96).sky, "storm");
});

test("phase follows the destination's day/night and hour", () => {
  assert.equal(phaseOf(13, true), "day");
  assert.equal(phaseOf(6, true), "dawn");
  assert.equal(phaseOf(18, true), "dusk");
  assert.equal(phaseOf(13, false), "night");
});

test("local time is computed in the destination's time zone", () => {
  const at = new Date("2026-12-15T06:30:00Z");
  assert.deepEqual(localTime("Asia/Kolkata", at), { hour: 12, text: "12:00" });
  assert.deepEqual(localTime("Europe/London", at), { hour: 6, text: "06:30" });
  assert.equal(localTime("America/New_York", new Date("2026-12-15T04:05:00Z")).text, "23:05");
});

test("place labels skip a region that repeats the name", () => {
  assert.equal(placeLabel({ name: "Goa", admin1: "Goa", country: "India" }), "Goa, India");
  assert.equal(placeLabel({ name: "Paris", admin1: "Texas", country: "United States" }), "Paris, Texas, United States");
  assert.equal(placeLabel({ name: "Singapore", country: "Singapore" }), "Singapore, Singapore");
});
