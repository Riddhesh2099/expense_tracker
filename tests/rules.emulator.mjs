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

// Slot ids are SHA-256 lookups: 64 lowercase hex chars; derive a distinct one per test case.
const code = (seed) => Buffer.from(seed).toString("hex").padEnd(64, "0").slice(0, 64);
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

// Realistic documents (the rules check keys, types and sizes).
const now = () => ({ timestampValue: new Date().toISOString() });
const personalExpense = (extra = {}) => ({
  title: { stringValue: "Lunch" }, merchant: { stringValue: "" }, amount: { integerValue: "100" }, currency: { stringValue: "INR" },
  categoryId: { stringValue: "c1" }, paymentMethod: { stringValue: "UPI" }, notes: { stringValue: "" }, expenseDate: now(), createdAt: now(),
  ...extra,
});
const groupExpense = (uid, extra = {}) => ({
  title: { stringValue: "Dinner" }, amount: { integerValue: "300" }, paidBy: { stringValue: "m1" }, splitMode: { stringValue: "equal" },
  shares: { mapValue: { fields: { m1: { integerValue: "300" } } } }, date: now(), createdBy: { stringValue: uid }, createdAt: now(),
  ...extra,
});
const settlement = (uid) => ({ from: { stringValue: "m1" }, to: { stringValue: "m2" }, amount: { integerValue: "50" }, date: now(), createdBy: { stringValue: uid } });

test("cliLogins: signed-in user can create a slot for themselves only", async () => {
  assert.equal(await create(code("ok"), "alice", slot("alice")), 200);
  assert.equal(await create(code("other-uid"), "alice", slot("bob")), 403);
  assert.equal(await create(code("anon"), undefined, slot("alice")), 403);
});

test("cliLogins: rejects bad codes, extra/missing/mistyped fields, huge tokens and far-future expiry", async () => {
  assert.equal(await create("short", "alice", slot("alice")), 403);
  assert.equal(await create("Z".repeat(64), "alice", slot("alice")), 403, "non-hex code");
  assert.equal(await create("a".repeat(48), "alice", slot("alice")), 403, "old raw 48-hex codes are no longer slot ids");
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
    members: { arrayValue: { values: [] } }, autoAddShare: { booleanValue: false },
  });
  assert.equal(await call("POST", "groups?documentId=g1", { uid: "alice", fields: group("alice", uids("alice")) }), 200);
  assert.equal(await call("POST", "groups?documentId=g2", { uid: "alice", fields: group("alice", uids("alice", "bob")) }), 403, "can't add accounts yet");
  assert.equal(await call("POST", "groups?documentId=g3", { uid: "alice", fields: group("bob", uids("bob")) }), 403, "createdBy must be you");
  assert.equal(await call("GET", "groups/g1", { uid: "alice" }), 200);
  assert.equal(await call("GET", "groups/g1", { uid: "bob" }), 403);
  assert.equal(await call("GET", "groups/g1"), 403);
  assert.equal(await call("PATCH", "groups/g1", { uid: "alice", fields: group("alice", uids("alice", "bob")) }), 403, "memberUids frozen");
  assert.equal(await call("PATCH", "groups/g1", { uid: "bob", fields: group("bob", uids("bob")) }), 403);
  assert.equal(await call("POST", "groups?documentId=g4", { uid: "alice", fields: { ...group("alice", uids("alice")), junk: { stringValue: "x" } } }), 403, "unknown keys");
  assert.equal(await call("POST", "groups?documentId=g5", { uid: "alice", fields: { ...group("alice", uids("alice")), name: { stringValue: "x".repeat(81) } } }), 403, "name cap");

  assert.equal(await call("POST", "groups/g1/expenses?documentId=x1", { uid: "alice", fields: groupExpense("alice") }), 200);
  assert.equal(await call("GET", "groups/g1/expenses/x1", { uid: "bob" }), 403);
  assert.equal(await call("POST", "groups/g1/expenses?documentId=x2", { uid: "bob", fields: groupExpense("bob") }), 403);
  assert.equal(await call("POST", "groups/g1/expenses?documentId=x3", { uid: "alice", fields: groupExpense("alice", { title: { stringValue: "x".repeat(201) } }) }), 403, "title cap");
  assert.equal(await call("POST", "groups/g1/expenses?documentId=x4", { uid: "alice", fields: groupExpense("alice", { blob: { stringValue: "x" } }) }), 403, "unknown keys");
  assert.equal(await call("POST", "groups/g1/settlements?documentId=s1", { uid: "alice", fields: settlement("alice") }), 200);
  assert.equal(await call("POST", "groups/g1/settlements?documentId=s2", { uid: "bob", fields: settlement("bob") }), 403);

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
  const group = { name: { stringValue: "Trip" }, createdBy: { stringValue: "alice" }, memberUids: uids, members: { arrayValue: { values: [] } } };
  assert.equal(await call("POST", "groups?documentId=t1", { uid: "alice", fields: group }), 200);
  const db = `projects/${PROJECT}/databases/(default)/documents`;
  const commit = (uid, writes) =>
    fetch(`${DOCS}:commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor(uid)}` },
      body: JSON.stringify({
        writes: writes.map(([path, title]) => ({
          update: {
            name: `${db}/${path}`,
            fields: path.startsWith("users/") ? personalExpense({ title: { stringValue: title } }) : groupExpense(uid, { title: { stringValue: title } }),
          },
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
  assert.equal(await call("POST", "users/alice/expenses?documentId=e1", { uid: "alice", fields: personalExpense() }), 200);
  assert.equal(await call("GET", "users/alice/expenses/e1", { uid: "alice" }), 200);
  assert.equal(await call("GET", "users/alice/expenses/e1", { uid: "bob" }), 403);
  assert.equal(await call("GET", "users/alice/expenses/e1"), 403);
  assert.equal(await call("POST", "users/alice/expenses?documentId=e2", { uid: "bob", fields: personalExpense() }), 403);
});

test("users/{uid}: shapes and sizes are bounded (no junk filling the free tier)", async () => {
  const post = (path, fields) => call("POST", path, { uid: "carol", fields });
  // The CLI writes integerValue/doubleValue amounts and a client createdAt; both must pass.
  assert.equal(await post("users/carol/expenses?documentId=ok1", personalExpense({ amount: { doubleValue: 12.5 } })), 200);
  assert.equal(await post("users/carol/expenses?documentId=b1", personalExpense({ notes: { stringValue: "x".repeat(2001) } })), 403, "notes cap");
  assert.equal(await post("users/carol/expenses?documentId=b2", personalExpense({ title: { stringValue: "x".repeat(201) } })), 403, "title cap");
  assert.equal(await post("users/carol/expenses?documentId=b3", personalExpense({ blob: { stringValue: "x" } })), 403, "unknown keys");
  assert.equal(await post("users/carol/expenses?documentId=b4", personalExpense({ amount: { integerValue: "0" } })), 403, "amount > 0");
  assert.equal(await post("users/carol/expenses?documentId=b5", personalExpense({ amount: { stringValue: "100" } })), 403, "amount is a number");
  const category = (extra = {}) => ({ name: { stringValue: "Food" }, color: { stringValue: "#f97316" }, createdAt: now(), ...extra });
  assert.equal(await post("users/carol/categories?documentId=c1", category({ budget: { integerValue: "5000" } })), 200);
  assert.equal(await post("users/carol/categories?documentId=c2", category({ name: { stringValue: "x".repeat(41) } })), 403, "name cap");
  assert.equal(await post("users/carol/categories?documentId=c3", category({ blob: { stringValue: "x" } })), 403, "unknown keys");
  assert.equal(await post("users/carol/trips?documentId=t1", { joinedAt: now(), blob: { stringValue: "x" } }), 403, "trip list holds ids only");
  assert.equal(await call("PATCH", "users/carol", { uid: "carol", fields: { blob: { stringValue: "x" } } }), 403, "account doc is read-only");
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

test("trip money records: only the author or the trip owner can change or remove them; item sizes are capped", async () => {
  const T = "TripKKKKKKKKKKKKKKKK";
  assert.equal(await createTrip("alice", T, hash("trip-k")), 200);
  assert.equal(await join("bob", T, hash("trip-k")), 200);
  assert.equal(await join("carl", T, hash("trip-k")), 200);
  assert.equal(await addItem("bob", T, "expenses", "x1"), 200);
  assert.equal(await addItem("bob", T, "settlements", "s1"), 200);
  const edit = (uid, kind, id) =>
    fetch(`${DOCS}/trips/${T}/${kind}/${id}?updateMask.fieldPaths=iv&updateMask.fieldPaths=c`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor(uid)}` },
      body: JSON.stringify({ fields: env }),
    }).then((r) => r.status);
  assert.equal(await edit("carl", "expenses", "x1"), 403, "no rewriting someone else's expense");
  assert.equal(await edit("carl", "settlements", "s1"), 403, "no forging someone else's payment");
  assert.equal(await call("DELETE", `trips/${T}/expenses/x1`, { uid: "carl" }), 403);
  assert.equal(await edit("bob", "expenses", "x1"), 200, "author edits");
  assert.equal(await edit("alice", "settlements", "s1"), 200, "owner edits");
  assert.equal(await call("DELETE", `trips/${T}/settlements/s1`, { uid: "bob" }), 200, "author removes");
  assert.equal(await call("DELETE", `trips/${T}/expenses/x1`, { uid: "alice" }), 200, "owner removes");
  assert.equal(await addItem("bob", T, "expenses", "big", { c: str("x".repeat(16_001)) }), 403, "item cap");
  assert.equal(await addItem("bob", T, "notes", "n1", { c: str("x".repeat(60_000)) }), 200, "notes keep their larger cap");
});

test("trip access reset: owner re-keys everything in one batch, drops everyone else and the old code; old code can't rejoin", async () => {
  const T = "TripLLLLLLLLLLLLLLLL";
  const oldLookup = hash("trip-l-old");
  const newLookup = hash("trip-l-new");
  assert.equal(await createTrip("alice", T, oldLookup), 200);
  assert.equal(await join("bob", T, oldLookup), 200);
  assert.equal(await join("carl", T, oldLookup), 200);
  const items = [];
  for (let i = 0; i < 40; i++) {
    const kind = ["people", "expenses", "settlements", "links", "notes"][i % 5];
    const author = i % 2 ? "bob" : "alice";
    assert.equal(await addItem(author, T, kind, `i${i}`), 200);
    items.push(`${kind}/i${i}`);
  }
  const rekey = (path) => ({ update: { name: `${DB}/${path}`, fields: env }, updateMask: { fieldPaths: ["iv", "c"] } });
  const commit = (uid, writes) =>
    fetch(`${DOCS}:commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor(uid)}` },
      body: JSON.stringify({ writes }),
    }).then((r) => r.status);
  const writes = [
    rekey(`trips/${T}`),
    ...items.map((p) => rekey(`trips/${T}/${p}`)),
    { delete: `${DB}/trips/${T}/members/bob` },
    { delete: `${DB}/trips/${T}/members/carl` },
    { delete: `${DB}/tripCodes/${oldLookup}` },
    {
      update: { name: `${DB}/tripCodes/${newLookup}`, fields: { tripId: str(T), iv: str("aXY="), wrapped: str("d3JhcHBlZA==") } },
      currentDocument: { exists: false },
    },
  ];
  assert.equal(await commit("bob", writes), 403, "only the owner can reset access");
  assert.equal(await commit("alice", writes), 200, "one batch: 40 items + members + codes");
  assert.equal(await call("GET", `trips/${T}`, { uid: "bob" }), 403, "bob is out");
  assert.equal(await join("bob", T, oldLookup), 403, "the old code can't bring him back");
  assert.equal(await call("GET", `tripCodes/${oldLookup}`, { uid: "bob" }), 404);
  assert.equal(await join("dana", T, newLookup), 200, "the new code works");
});

test("trip people (carry UPI ids): only whoever added the person, or the owner, can change them", async () => {
  const T = "TripMMMMMMMMMMMMMMMM";
  assert.equal(await createTrip("alice", T, hash("trip-m")), 200);
  assert.equal(await join("bob", T, hash("trip-m")), 200);
  assert.equal(await join("carl", T, hash("trip-m")), 200);
  assert.equal(await addItem("bob", T, "people", "pb"), 200);
  const edit = (uid) =>
    fetch(`${DOCS}/trips/${T}/people/pb?updateMask.fieldPaths=iv&updateMask.fieldPaths=c`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor(uid)}` },
      body: JSON.stringify({ fields: env }),
    }).then((r) => r.status);
  assert.equal(await edit("carl"), 403, "no swapping someone's UPI id");
  assert.equal(await edit("bob"), 200, "the person's own record");
  assert.equal(await edit("alice"), 200, "the owner");
});

test("packing templates: two fixed slots per account, own only, bounded", async () => {
  const t = (extra = {}) => ({ name: { stringValue: "Beach" }, items: { stringValue: "Swimwear\nSunscreen" }, updatedAt: now(), ...extra });
  assert.equal(await call("POST", "users/dana/packing?documentId=slot1", { uid: "dana", fields: t() }), 200);
  assert.equal(await call("POST", "users/dana/packing?documentId=slot2", { uid: "dana", fields: t() }), 200);
  assert.equal(await call("POST", "users/dana/packing?documentId=slot3", { uid: "dana", fields: t() }), 403, "only two slots");
  assert.equal(await call("POST", "users/dana/packing?documentId=x1", { uid: "dana", fields: t() }), 403);
  assert.equal(await call("GET", "users/dana/packing/slot1", { uid: "erin" }), 403, "private to the account");
  assert.equal(await call("PATCH", "users/dana/packing/slot1", { uid: "dana", fields: t({ items: { stringValue: "x".repeat(12_001) } }) }), 403, "size cap");
  assert.equal(await call("PATCH", "users/dana/packing/slot1", { uid: "dana", fields: t({ blob: { stringValue: "x" } }) }), 403, "unknown keys");
  assert.equal(await call("PATCH", "users/dana/packing/slot1", { uid: "dana", fields: t({ name: { stringValue: "x".repeat(41) } }) }), 403, "name cap");
  assert.equal(await call("DELETE", "users/dana/packing/slot1", { uid: "dana" }), 200);
});

test("personal trip budget: on your own trip-list entry only, numeric and bounded", async () => {
  const entry = (extra = {}) => ({ joinedAt: now(), ...extra });
  assert.equal(await call("POST", "users/finn/trips?documentId=T1", { uid: "finn", fields: entry() }), 200);
  assert.equal(await call("PATCH", "users/finn/trips/T1", { uid: "finn", fields: entry({ budget: { integerValue: "25000" }, budgetCurrency: { stringValue: "INR" } }) }), 200);
  assert.equal(await call("PATCH", "users/finn/trips/T1", { uid: "finn", fields: entry({ budget: { stringValue: "lots" } }) }), 403, "a number");
  assert.equal(await call("PATCH", "users/finn/trips/T1", { uid: "finn", fields: entry({ budget: { integerValue: "-5" } }) }), 403, "not negative");
  assert.equal(await call("PATCH", "users/finn/trips/T1", { uid: "finn", fields: entry({ budgetCurrency: { stringValue: "x".repeat(9) } }) }), 403, "currency cap");
  assert.equal(await call("GET", "users/finn/trips/T1", { uid: "gail" }), 403, "nobody else sees your budget");
});
