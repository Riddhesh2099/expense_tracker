// Firestore security-rules tests. Runs against the emulator (no deps):
//   npx firebase emulators:exec --only firestore --project demo-ridv "node --test tests/rules.emulator.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";

const PROJECT = "demo-ridv";
const HOST = process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080";
const DOCS = `http://${HOST}/v1/projects/${PROJECT}/databases/(default)/documents`;

// The emulator accepts unsigned ID tokens.
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const tokenFor = (uid) => {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: "none", typ: "JWT" })}.${b64({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, user_id: uid, iat: now, exp: now + 3600, auth_time: now,
  })}.`;
};

async function call(method, path, { uid, fields } = {}) {
  const res = await fetch(`${DOCS}/${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(uid && { Authorization: `Bearer ${tokenFor(uid)}` }) },
    body: fields ? JSON.stringify({ fields }) : undefined,
  });
  return res.status;
}

// Codes are 48 lowercase hex chars; derive a distinct one per test case.
const code = (seed) => Buffer.from(seed).toString("hex").padEnd(48, "0").slice(0, 48);
const minutes = (m) => ({ timestampValue: new Date(Date.now() + m * 60_000).toISOString() });
const slot = (uid, extra = {}) => ({
  uid: { stringValue: uid },
  email: { stringValue: `${uid}@example.com` },
  refreshToken: { stringValue: "rt" },
  expireAt: minutes(10),
  ...extra,
});
// POST to the collection with ?documentId= is a pure create (fails if it exists).
const create = (c, uid, fields) => call("POST", `cliLogins?documentId=${c}`, { uid, fields });

test("cliLogins: signed-in user can create a slot for themselves only", async () => {
  assert.equal(await create(code("ok"), "alice", slot("alice")), 200);
  assert.equal(await create(code("other-uid"), "alice", slot("bob")), 403);
  assert.equal(await create(code("anon"), undefined, slot("alice")), 403);
});

test("cliLogins: rejects bad codes, extra/missing/mistyped fields, huge tokens and far-future expiry", async () => {
  assert.equal(await create("short", "alice", slot("alice")), 403);
  assert.equal(await create("Z".repeat(48), "alice", slot("alice")), 403, "non-hex code");
  assert.equal(await create(code("extra"), "alice", slot("alice", { admin: { booleanValue: true } })), 403);
  const { expireAt: _omit, ...noExpiry } = slot("alice");
  assert.equal(await create(code("no-expiry"), "alice", noExpiry), 403);
  assert.equal(await create(code("typed"), "alice", slot("alice", { refreshToken: { integerValue: "1" } })), 403);
  assert.equal(await create(code("huge"), "alice", slot("alice", { refreshToken: { stringValue: "x".repeat(4096) } })), 403);
  assert.equal(await create(code("long-expiry"), "alice", slot("alice", { expireAt: minutes(60) })), 403);
});

test("cliLogins: readable by code until expiry, never listable or updatable, deletable", async () => {
  assert.equal(await call("GET", `cliLogins/${code("not-yet")}`), 404, "CLI polls a missing slot and must see 404");
  assert.equal(await create(code("read"), "alice", slot("alice")), 200);
  assert.equal(await call("GET", `cliLogins/${code("read")}`), 200);
  assert.equal(await call("GET", "cliLogins"), 403, "listing must be denied");
  assert.equal(await call("PATCH", `cliLogins/${code("read")}`, { uid: "alice", fields: slot("alice") }), 403);
  assert.equal(await create(code("read"), "alice", slot("alice")), 409, "re-create of an existing slot fails");

  assert.equal(await create(code("expired"), "alice", slot("alice", { expireAt: minutes(-1) })), 200);
  assert.equal(await call("GET", `cliLogins/${code("expired")}`), 403, "expired slot is unreadable");

  assert.equal(await call("DELETE", `cliLogins/${code("read")}`), 200);
  assert.equal(await call("GET", `cliLogins/${code("read")}`), 404);
});

test("groups: creator-only in v1; others can't read, join, or touch expenses/settlements", async () => {
  const uids = (...ids) => ({ arrayValue: { values: ids.map((stringValue) => ({ stringValue })) } });
  const group = (createdBy, memberUids) => ({
    name: { stringValue: "Goa" }, currency: { stringValue: "INR" }, createdBy: { stringValue: createdBy }, memberUids,
  });
  assert.equal(await call("POST", "groups?documentId=g1", { uid: "alice", fields: group("alice", uids("alice")) }), 200);
  assert.equal(await call("POST", "groups?documentId=g2", { uid: "alice", fields: group("alice", uids("alice", "bob")) }), 403, "can't add accounts yet");
  assert.equal(await call("POST", "groups?documentId=g3", { uid: "alice", fields: group("bob", uids("bob")) }), 403, "createdBy must be you");
  assert.equal(await call("GET", "groups/g1", { uid: "alice" }), 200);
  assert.equal(await call("GET", "groups/g1", { uid: "bob" }), 403);
  assert.equal(await call("GET", "groups/g1"), 403);
  assert.equal(await call("PATCH", "groups/g1", { uid: "alice", fields: group("alice", uids("alice", "bob")) }), 403, "memberUids frozen");
  assert.equal(await call("PATCH", "groups/g1", { uid: "bob", fields: group("bob", uids("bob")) }), 403);

  const e = { amount: { integerValue: "300" }, paidBy: { stringValue: "m1" } };
  assert.equal(await call("POST", "groups/g1/expenses?documentId=x1", { uid: "alice", fields: e }), 200);
  assert.equal(await call("GET", "groups/g1/expenses/x1", { uid: "bob" }), 403);
  assert.equal(await call("POST", "groups/g1/expenses?documentId=x2", { uid: "bob", fields: e }), 403);
  assert.equal(await call("POST", "groups/g1/settlements?documentId=s1", { uid: "alice", fields: e }), 200);
  assert.equal(await call("POST", "groups/g1/settlements?documentId=s2", { uid: "bob", fields: e }), 403);

  // The app lists "my groups" with array-contains; that query must be allowed for members.
  const res = await fetch(`${DOCS}:runQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("alice")}` },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "groups" }],
        where: { fieldFilter: { field: { fieldPath: "memberUids" }, op: "ARRAY_CONTAINS", value: { stringValue: "alice" } } },
      },
    }),
  });
  assert.equal(res.status, 200);
  assert.ok((await res.json()).some((r) => r.document?.name.endsWith("/groups/g1")));
  assert.equal(await call("DELETE", "groups/g1", { uid: "bob" }), 403);
  assert.equal(await call("DELETE", "groups/g1", { uid: "alice" }), 200);
});

test("atomic commit (ridv split add): group expense + personal share land together, or neither does", async () => {
  const uids = { arrayValue: { values: [{ stringValue: "alice" }] } };
  const group = { name: { stringValue: "Trip" }, createdBy: { stringValue: "alice" }, memberUids: uids };
  assert.equal(await call("POST", "groups?documentId=t1", { uid: "alice", fields: group }), 200);
  const db = `projects/${PROJECT}/databases/(default)/documents`;
  const commit = (uid, writes) =>
    fetch(`${DOCS}:commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor(uid)}` },
      body: JSON.stringify({
        writes: writes.map(([path, title]) => ({
          update: { name: `${db}/${path}`, fields: { title: { stringValue: title } } },
          currentDocument: { exists: false },
        })),
      }),
    }).then((r) => r.status);

  assert.equal(await commit("alice", [["users/alice/expenses/p1", "share"], ["groups/t1/expenses/g1", "dinner"]]), 200);
  assert.equal(await call("GET", "users/alice/expenses/p1", { uid: "alice" }), 200);
  assert.equal(await call("GET", "groups/t1/expenses/g1", { uid: "alice" }), 200);

  // Second write is forbidden (bob's data) -> the whole commit fails and the first write is NOT applied.
  assert.equal(await commit("alice", [["groups/t1/expenses/g2", "x"], ["users/bob/expenses/p2", "x"]]), 403);
  assert.equal(await call("GET", "groups/t1/expenses/g2", { uid: "alice" }), 404, "nothing partial");
});

test("users/{uid}: only the owner can read and write", async () => {
  const expense = { title: { stringValue: "Lunch" }, amount: { integerValue: "100" } };
  assert.equal(await call("POST", "users/alice/expenses?documentId=e1", { uid: "alice", fields: expense }), 200);
  assert.equal(await call("GET", "users/alice/expenses/e1", { uid: "alice" }), 200);
  assert.equal(await call("GET", "users/alice/expenses/e1", { uid: "bob" }), 403);
  assert.equal(await call("GET", "users/alice/expenses/e1"), 403);
  assert.equal(await call("POST", "users/alice/expenses?documentId=e2", { uid: "bob", fields: expense }), 403);
});

// ---------- trips (end-to-end encrypted; rules gate membership) ----------

const DB = `projects/${PROJECT}/databases/(default)/documents`;
const str = (s) => ({ stringValue: s });
const env = { iv: str("aXZpdml2aXZpdml2"), c: str("Y2lwaGVydGV4dA==") }; // shape only; rules never see plaintext
const hash = (seed) => Buffer.from(seed).toString("hex").padEnd(64, "0").slice(0, 64);

// One atomic commit. Each write: [path, fields, serverTimeFields[]]. Creates only (fails if the doc exists).
const tripCommit = (uid, writes) =>
  fetch(`${DOCS}:commit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(uid && { Authorization: `Bearer ${tokenFor(uid)}` }) },
    body: JSON.stringify({
      writes: writes.map(([path, fields, stamps = []]) => ({
        update: { name: `${DB}/${path}`, fields },
        currentDocument: { exists: false },
        updateTransforms: stamps.map((fieldPath) => ({ fieldPath, setToServerValue: "REQUEST_TIME" })),
      })),
    }),
  }).then((r) => r.status);

// What the app does to create a trip: trip + owner membership + code mapping, in one batch.
const createTrip = (uid, tripId, lookup, owner = uid) =>
  tripCommit(uid, [
    [`trips/${tripId}`, { owner: str(owner), ...env }, ["createdAt"]],
    [`trips/${tripId}/members/${uid}`, { via: str("owner") }, ["joinedAt"]],
    [`tripCodes/${lookup}`, { tripId: str(tripId), iv: str("aXY="), wrapped: str("d3JhcHBlZA==") }],
  ]);
const join = (uid, tripId, via) => tripCommit(uid, [[`trips/${tripId}/members/${uid}`, { via: str(via) }, ["joinedAt"]]]);
const addItem = (uid, tripId, kind, id, extra = {}) =>
  tripCommit(uid, [[`trips/${tripId}/${kind}/${id}`, { by: str(uid), ...env, ...extra }, ["createdAt"]]]);

test("trips: owner creates trip + membership + code atomically; nobody else can read it", async () => {
  const T = "TripAAAAAAAAAAAAAAAA";
  assert.equal(await createTrip("alice", T, hash("trip-a")), 200);
  assert.equal(await call("GET", `trips/${T}`, { uid: "alice" }), 200);
  assert.equal(await call("GET", `trips/${T}`, { uid: "mallory" }), 403);
  assert.equal(await call("GET", `trips/${T}`), 403);
  assert.equal(await addItem("mallory", T, "expenses", "x1"), 403, "non-member can't write");
  assert.equal(await call("GET", `trips/${T}/expenses/x1`, { uid: "mallory" }), 403);
});

test("trips: can't create a trip for someone else, without membership, or with plaintext fields", async () => {
  assert.equal(await createTrip("alice", "TripBBBBBBBBBBBBBBBB", hash("trip-b"), "bob"), 403, "owner must be self");
  assert.equal(
    await tripCommit("alice", [[`trips/TripCCCCCCCCCCCCCCCC`, { owner: str("alice"), ...env }, ["createdAt"]]]),
    403,
    "needs owner membership in the same batch",
  );
  assert.equal(
    await tripCommit("alice", [
      [`trips/TripDDDDDDDDDDDDDDDD`, { owner: str("alice"), name: str("Goa"), ...env }, ["createdAt"]],
      [`trips/TripDDDDDDDDDDDDDDDD/members/alice`, { via: str("owner") }, ["joinedAt"]],
    ]),
    403,
    "no plaintext fields beside the ciphertext",
  );
});

test("trips: join only with a code that points at this trip; then read and write", async () => {
  const T = "TripEEEEEEEEEEEEEEEE";
  const other = "TripFFFFFFFFFFFFFFFF";
  assert.equal(await createTrip("alice", T, hash("trip-e")), 200);
  assert.equal(await createTrip("carol", other, hash("trip-f")), 200);
  assert.equal(await join("bob", T, "owner"), 403, "'owner' only works for the trip's owner");
  assert.equal(await join("bob", T, hash("nope")), 403, "unknown code");
  assert.equal(await join("bob", T, hash("trip-f")), 403, "a real code for a different trip");
  assert.equal(
    await tripCommit("bob", [[`trips/${T}/members/mallory`, { via: str(hash("trip-e")) }, ["joinedAt"]]]),
    403,
    "can't add others",
  );
  assert.equal(await join("bob", T, hash("trip-e")), 200);
  assert.equal(await call("GET", `trips/${T}`, { uid: "bob" }), 200);
  assert.equal(await addItem("bob", T, "expenses", "e1"), 200);
  assert.equal(await addItem("bob", T, "links", "l1"), 200);
  assert.equal(await addItem("bob", T, "expenses", "e2", { amount: { integerValue: "5" } }), 403, "ciphertext only");
  assert.equal(
    await tripCommit("bob", [[`trips/${T}/expenses/e3`, { by: str("alice"), ...env }, ["createdAt"]]]),
    403,
    "author must be self",
  );
});

test("tripCodes: readable by exact id (404 when missing), never listable; only the trip owner may create one", async () => {
  const T = "TripGGGGGGGGGGGGGGGG";
  assert.equal(await createTrip("alice", T, hash("trip-g")), 200);
  assert.equal(await call("GET", `tripCodes/${hash("trip-g")}`, { uid: "bob" }), 200);
  assert.equal(await call("GET", `tripCodes/${hash("missing")}`, { uid: "bob" }), 404);
  assert.equal(await call("GET", `tripCodes/${hash("trip-g")}`), 403, "signed out");
  assert.equal(await call("GET", "tripCodes", { uid: "bob" }), 403, "no listing");
  const fields = { tripId: str(T), iv: str("aXY="), wrapped: str("d3JhcHBlZA==") };
  assert.equal(await tripCommit("bob", [[`tripCodes/${hash("bob-code")}`, fields]]), 403, "not bob's trip");
  assert.equal(
    await tripCommit("alice", [[`tripCodes/${hash("alice-2")}`, { ...fields, tripId: str("../users/bob") }]]),
    403,
    "path-shaped tripId",
  );
  assert.equal(await call("GET", "trips", { uid: "alice" }), 403, "trips aren't listable either");
});

test("trips: members can't escalate (owner frozen) or touch others' membership; owner can remove", async () => {
  const T = "TripHHHHHHHHHHHHHHHH";
  assert.equal(await createTrip("alice", T, hash("trip-h")), 200);
  assert.equal(await join("bob", T, hash("trip-h")), 200);
  const patch = (uid, path, fields, mask) =>
    fetch(`${DOCS}/${path}?${mask.map((m) => `updateMask.fieldPaths=${m}`).join("&")}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor(uid)}` },
      body: JSON.stringify({ fields }),
    }).then((r) => r.status);
  assert.equal(await patch("bob", `trips/${T}`, { owner: str("bob") }, ["owner"]), 403);
  assert.equal(await patch("bob", `trips/${T}`, env, ["iv", "c"]), 200, "members may re-encrypt trip details");
  assert.equal(await call("DELETE", `trips/${T}/members/alice`, { uid: "bob" }), 403);
  assert.equal(await call("DELETE", `trips/${T}`, { uid: "bob" }), 403);
  assert.equal(await call("DELETE", `trips/${T}/members/bob`, { uid: "alice" }), 200, "owner removes bob");
  assert.equal(await call("GET", `trips/${T}`, { uid: "bob" }), 403, "removed member loses access");
});

test("trip media: only the creator sets the cover; members read it; size and slot are capped", async () => {
  const T = "TripIIIIIIIIIIIIIIII";
  assert.equal(await createTrip("alice", T, hash("trip-i")), 200);
  assert.equal(await join("bob", T, hash("trip-i")), 200);
  const photo = (uid, extra = {}) => ({ by: str(uid), ...env, ...extra });
  const setMedia = (uid, slot, fields) =>
    fetch(`${DOCS}:commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor(uid)}` },
      body: JSON.stringify({
        writes: [
          {
            update: { name: `${DB}/trips/${T}/media/${slot}`, fields },
            updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
          },
        ],
      }),
    }).then((r) => r.status);
  assert.equal(await setMedia("alice", "banner", photo("alice")), 200);
  assert.equal(await setMedia("alice", "banner", photo("alice")), 200, "creator can replace it");
  assert.equal(await setMedia("bob", "banner", photo("bob")), 403, "members can't change the cover");
  assert.equal(await setMedia("alice", "wallpaper", photo("alice")), 403, "only banner/icon slots");
  assert.equal(await setMedia("alice", "icon", photo("alice", { c: str("x".repeat(900_001)) })), 403, "size cap");
  assert.equal(await setMedia("alice", "icon", photo("alice", { name: str("plaintext") })), 403, "ciphertext only");
  assert.equal(await call("GET", `trips/${T}/media/banner`, { uid: "bob" }), 200);
  assert.equal(await call("GET", `trips/${T}/media/banner`, { uid: "mallory" }), 403);
  assert.equal(await call("DELETE", `trips/${T}/media/banner`, { uid: "bob" }), 403);
  assert.equal(await call("DELETE", `trips/${T}/media/banner`, { uid: "alice" }), 200);
});

test("trip notes: members create and edit (ciphertext only); outsiders can't read or write", async () => {
  const T = "TripJJJJJJJJJJJJJJJJ";
  assert.equal(await createTrip("alice", T, hash("trip-j")), 200);
  assert.equal(await join("bob", T, hash("trip-j")), 200);
  assert.equal(await addItem("alice", T, "notes", "n1"), 200);
  assert.equal(await addItem("bob", T, "notes", "n2", { title: str("plaintext") }), 403, "ciphertext only");
  assert.equal(await addItem("mallory", T, "notes", "n3"), 403);
  assert.equal(await call("GET", `trips/${T}/notes/n1`, { uid: "bob" }), 200);
  assert.equal(await call("GET", `trips/${T}/notes/n1`, { uid: "mallory" }), 403);
  const edit = (uid, fields, mask) =>
    fetch(`${DOCS}/trips/${T}/notes/n1?${mask.map((m) => `updateMask.fieldPaths=${m}`).join("&")}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor(uid)}` },
      body: JSON.stringify({ fields }),
    }).then((r) => r.status);
  assert.equal(await edit("bob", env, ["iv", "c"]), 200, "any member edits any note");
  assert.equal(await edit("bob", { by: str("bob") }, ["by"]), 403, "author is frozen");
  assert.equal(await call("DELETE", `trips/${T}/notes/n1`, { uid: "mallory" }), 403);
  assert.equal(await call("DELETE", `trips/${T}/notes/n1`, { uid: "bob" }), 200);
});

test("users/{uid}/trips: own list only", async () => {
  const f = { joinedAt: { timestampValue: new Date().toISOString() } };
  assert.equal(await call("POST", "users/alice/trips?documentId=t1", { uid: "alice", fields: f }), 200);
  assert.equal(await call("GET", "users/alice/trips/t1", { uid: "bob" }), 403);
});
