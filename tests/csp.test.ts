import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// The CSP in firebase.json allows the one inline <script> in index.html by its SHA-256 hash. Editing that script
// without updating the hash would get it blocked the moment the policy is enforced, so this test pins them together.
test("CSP script hash in firebase.json matches the inline script in index.html", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(inline.length, 1, "exactly one inline script expected (add its hash to the CSP if you add another)");
  const hash = `'sha256-${createHash("sha256").update(inline[0]).digest("base64")}'`;

  const config = JSON.parse(readFileSync(new URL("../firebase.json", import.meta.url), "utf8"));
  const csp = config.hosting.headers
    .flatMap((rule: { headers: { key: string; value: string }[] }) => rule.headers)
    .find((h: { key: string }) => h.key.startsWith("Content-Security-Policy"))?.value as string;
  assert.ok(csp, "a Content-Security-Policy header is configured");
  assert.ok(csp.includes(hash), `CSP script-src should include ${hash}`);
  for (const directive of ["object-src 'none'", "base-uri 'none'", "frame-ancestors 'self'"]) {
    assert.ok(csp.includes(directive), `CSP keeps ${directive}`);
  }
});
