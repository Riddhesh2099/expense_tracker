import { type CSSProperties, FormEvent, lazy, type ReactNode, Suspense, useEffect, useMemo, useState } from "react";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from "./store";
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  signInAnonymously,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  type User,
} from "firebase/auth";
import {
  ArrowDownAZ,
  BarChart3,
  Calendar,
  Check,
  CircleDollarSign,
  Download,
  Eye,
  Filter,
  KeyRound,
  LogOut,
  Luggage,
  Plane,
  Wallet,
  Moon,
  Pencil,
  Plus,
  Search,
  Sun,
  Target,
  Trash2,
  X,
} from "lucide-react";
import { auth, db, hasFirebaseConfig, missingFirebaseConfig, signOutAndWipeDevice } from "./firebase";
import {
  budgetStatus,
  cliLoginLookup,
  dayLabel,
  expensesToCsv,
  formatInputDate,
  formatMoney,
  groupByDay,
  isSameMonth,
  monthlyTotals,
  parseSharedPayment,
  type SharedPayment,
} from "./lib";
import { enterGuestPreview, exitGuestPreview, isGuest } from "./store";
import { normalizeCode, pendingTripCode, setPendingTripCode } from "./tripCrypto";
import { confirmDialog, promptDialog } from "./dialogs";
import type { Category, DateRange, Expense, SortKey } from "./types";

const defaultCategories = [
  ["Food", "#ef4444"],
  ["Groceries", "#22c55e"],
  ["Travel", "#3b82f6"],
  ["Bills", "#f59e0b"],
  ["Shopping", "#a855f7"],
  ["Health", "#14b8a6"],
  ["Entertainment", "#ec4899"],
  ["Other", "#64748b"],
] as const;

const UNCATEGORIZED_COLOR = "#94a3b8";

// Code-split (Modern Web Guidance: performance): sign-in and the hub don't download the charts, Split or Trips.
const ExpenseCharts = lazy(() => import("./ExpenseCharts"));
const SplitApp = lazy(() => import("./SplitPage").then((m) => ({ default: m.SplitApp })));
const TripsApp = lazy(() => import("./TripPage").then((m) => ({ default: m.TripsApp })));
const KitApp = lazy(() => import("./KitPage").then((m) => ({ default: m.KitApp })));

function PageLoading() {
  return (
    <div className="centered" role="status">
      Loading…
    </div>
  );
}

function toDate(value: unknown) {
  if (value instanceof Timestamp) return value.toDate();
  if (value instanceof Date) return value;
  return new Date();
}

function downloadCsv(expenses: Expense[], categories: Map<string, Category>) {
  const csv = expensesToCsv(expenses, (id) => categories.get(id)?.name ?? "Uncategorized");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `expenses-${formatInputDate(new Date())}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0); // revoking synchronously is flaky in Safari
}

// Guest preview: no Firebase account at all; data lives in this browser via src/localStore.ts.
const GUEST_USER = { uid: "guest", email: null, displayName: "Guest", isAnonymous: true, refreshToken: "" } as unknown as User;

/** navigator.onLine, kept current. */
function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

export function App() {
  const [user, setUser] = useState<User | null>(isGuest ? GUEST_USER : null);
  const [authReady, setAuthReady] = useState(isGuest);
  const [categories, setCategories] = useState<Category[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [search, setSearch] = useState("");
  const [dateRange, setDateRange] = useState<DateRange>("month");
  const [pickedCategoryFilter, setCategoryFilter] = useState("all");
  const [sortKey, setSortKey] = useState<SortKey>("date-desc");
  const [editing, setEditing] = useState<Expense | null>(null);
  const [shared, setShared] = useState<SharedPayment | null>(null);
  const online = useOnline();

  // A payment shared into the app (installed PWA share target): the service worker parked the text in a one-shot
  // cache entry. Read it, delete it at once, and keep only the parsed fields (never the raw SMS).
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("shared") !== "1") return;
    window.history.replaceState(null, "", "/expenses");
    caches
      .open("ridv-share")
      .then(async (cache) => {
        const response = await cache.match("/__shared");
        await cache.delete("/__shared");
        if (response) setShared(parseSharedPayment(await response.text()));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!auth || isGuest) return;
    return onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
  }, []);

  // Trip-code guests (anonymous sign-in) only use trips: don't seed personal categories for them.
  const tripOnly = Boolean(user?.isAnonymous) && !isGuest;

  useEffect(() => {
    if (!db || !user || tripOnly) return;
    const firestore = db;

    const categoryQuery = query(collection(firestore, "users", user.uid, "categories"), orderBy("name"));
    const expenseQuery = query(collection(firestore, "users", user.uid, "expenses"), orderBy("expenseDate", "desc"));

    let seededDefaults = false;

    const unsubscribeCategories = onSnapshot(categoryQuery, async (snapshot) => {
      if (snapshot.empty) {
        if (seededDefaults) return;
        seededDefaults = true;
        const batch = writeBatch(firestore);
        defaultCategories.forEach(([name, color]) => {
          batch.set(doc(collection(firestore, "users", user.uid, "categories")), {
            name,
            color,
            createdAt: serverTimestamp(),
          });
        });
        await batch.commit();
        return;
      }

      setCategories(
        snapshot.docs.map((categoryDoc) => ({
          id: categoryDoc.id,
          name: categoryDoc.data().name,
          color: categoryDoc.data().color,
          budget: Number(categoryDoc.data().budget ?? 0),
          createdAt: toDate(categoryDoc.data().createdAt),
        })),
      );
    });

    const unsubscribeExpenses = onSnapshot(expenseQuery, (snapshot) => {
      setExpenses(
        snapshot.docs.map((expenseDoc) => {
          const data = expenseDoc.data();
          return {
            id: expenseDoc.id,
            title: data.title,
            merchant: data.merchant ?? "",
            amount: Number(data.amount ?? 0),
            currency: data.currency ?? "INR",
            categoryId: data.categoryId,
            paymentMethod: data.paymentMethod ?? "",
            notes: data.notes ?? "",
            expenseDate: toDate(data.expenseDate),
            createdAt: toDate(data.createdAt),
          };
        }),
      );
    });

    return () => {
      unsubscribeCategories();
      unsubscribeExpenses();
    };
  }, [user, tripOnly]);

  const categoryById = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories],
  );

  // A filter on a since-deleted category silently hides everything; treat it as "all".
  const categoryFilter = categoryById.has(pickedCategoryFilter) ? pickedCategoryFilter : "all";

  const filteredExpenses = useMemo(() => {
    const now = new Date();
    const lowerSearch = search.trim().toLowerCase();

    return expenses
      .filter((expense) => {
        if (categoryFilter !== "all" && expense.categoryId !== categoryFilter) return false;
        if (dateRange === "month") return isSameMonth(expense.expenseDate, now);
        if (dateRange === "year") {
          return expense.expenseDate.getFullYear() === now.getFullYear();
        }
        return true;
      })
      .filter((expense) => {
        if (!lowerSearch) return true;
        const category = categoryById.get(expense.categoryId)?.name ?? "";
        return [expense.title, expense.merchant, expense.notes, category]
          .join(" ")
          .toLowerCase()
          .includes(lowerSearch);
      })
      .sort((a, b) => {
        if (sortKey === "date-asc") return a.expenseDate.getTime() - b.expenseDate.getTime();
        if (sortKey === "amount-desc") return b.amount - a.amount;
        if (sortKey === "amount-asc") return a.amount - b.amount;
        if (sortKey === "title") return a.title.localeCompare(b.title);
        return b.expenseDate.getTime() - a.expenseDate.getTime();
      });
  }, [categoryById, categoryFilter, dateRange, expenses, search, sortKey]);

  const total = filteredExpenses.reduce((sum, expense) => sum + expense.amount, 0);
  const now = new Date();
  const sumIn = (month: Date) =>
    expenses.filter((expense) => isSameMonth(expense.expenseDate, month)).reduce((sum, expense) => sum + expense.amount, 0);
  const monthTotal = sumIn(now);
  const lastMonthTotal = sumIn(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  const budgets = budgetStatus(categories, expenses);
  const rangeLabel = { month: "This month", year: "This year", all: "All time" }[dateRange];
  const shownLabel = categoryFilter === "all" ? rangeLabel : `${rangeLabel} · ${categoryById.get(categoryFilter)?.name}`;

  const categoryChart = categories
    .map((category) => ({
      name: category.name,
      value: filteredExpenses
        .filter((expense) => expense.categoryId === category.id)
        .reduce((sum, expense) => sum + expense.amount, 0),
      color: category.color,
    }))
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value);

  const monthlyChart = useMemo(() => monthlyTotals(expenses), [expenses]);
  const currentMonthLabel = now.toLocaleDateString("en-IN", { month: "short", year: "2-digit" });

  if (!hasFirebaseConfig) {
    return <ConfigMissing missing={missingFirebaseConfig} />;
  }

  if (!authReady) {
    return <div className="centered">Loading...</div>;
  }

  if (!user) {
    return <AuthScreen />;
  }

  // ponytail: pathname switch + plain links (full reload); a router earns its place once sections share state.
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/cli-login") {
    return <CliLogin user={user} />;
  }
  // A trip-code guest has no personal space; everything else leads back to their trips.
  if (tripOnly || path === "/trip" || path === "/trips" || path === "/join" || (path === "/" && pendingTripCode())) {
    return (
      <Suspense fallback={<PageLoading />}>
        <TripsApp user={user} />
      </Suspense>
    );
  }
  if (path === "/kit") {
    return (
      <Suspense fallback={<PageLoading />}>
        <KitApp user={user} />
      </Suspense>
    );
  }
  if (path === "/split") {
    return (
      <Suspense fallback={<PageLoading />}>
        <SplitApp user={user} categories={categories} />
      </Suspense>
    );
  }
  if (path !== "/expenses") {
    return <Hub user={user} monthTotal={monthTotal} />;
  }

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <a className="eyebrow" href="/">
            ← Ridventure
          </a>
          <h1>Expenses</h1>
        </div>
        <TopbarActions />
      </header>
      {!online && (
        <p className="offline-banner" role="status">
          You're offline. Expenses you add are saved on this device and sync when you're back online.
        </p>
      )}

      <section className="summary-grid">
        <Metric
          label="This month"
          value={formatMoney(monthTotal)}
          hint={lastMonthTotal ? `${formatMoney(lastMonthTotal)} last month` : "Nothing last month"}
          icon={<Calendar size={18} />}
        />
        <Metric label="Total shown" value={formatMoney(total)} hint={shownLabel} icon={<Filter size={18} />} />
        <Metric
          label="Entries"
          value={String(filteredExpenses.length)}
          hint={filteredExpenses.length ? `avg ${formatMoney(Math.round(total / filteredExpenses.length))}` : shownLabel}
          icon={<CircleDollarSign size={18} />}
        />
      </section>

      <section className="workspace">
        <ExpenseForm
          key={editing?.id ?? (shared ? "shared" : "new")}
          userId={user.uid}
          categories={categories}
          editing={editing}
          prefill={editing ? null : shared}
          onDone={() => {
            setEditing(null);
            setShared(null);
          }}
        />
        <div className="side-stack">
          <section className="panel budget-panel">
            <div className="panel-title">
              <Target size={18} />
              <h2>Budgets this month</h2>
            </div>
            {budgets.length ? (
              budgets.map(({ category, spent, budget, ratio }) => (
                <div className="budget-row" key={category.id}>
                  <span className="budget-name">
                    <span className="dot" style={{ backgroundColor: category.color }} />
                    {category.name}
                  </span>
                  <span className="budget-figures">
                    {formatMoney(spent)} <span>of {formatMoney(budget)}</span>
                  </span>
                  <div
                    className="budget-bar"
                    role="progressbar"
                    aria-label={`${category.name} budget used`}
                    aria-valuenow={Math.round(ratio * 100)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <span
                      style={{ width: `${Math.min(ratio, 1) * 100}%`, backgroundColor: ratio > 1 ? "var(--danger)" : category.color }}
                    />
                  </div>
                  <span className={`budget-left ${ratio > 1 ? "over" : ""}`}>
                    {Math.round(ratio * 100)}% ·{" "}
                    {ratio > 1 ? `${formatMoney(spent - budget)} over` : `${formatMoney(budget - spent)} left`}
                  </span>
                </div>
              ))
            ) : (
              <p className="hint">No budgets yet. Set a monthly amount per category under Categories &amp; budgets.</p>
            )}
          </section>
          <CategoryManager userId={user.uid} categories={categories} expenses={expenses} />
        </div>
      </section>

      {/* <search> landmark for the filters; labels are visually hidden to keep the bar compact, but every control has one. */}
      <search className="toolbar">
        <label className="search-field">
          <span className="visually-hidden">Search expenses</span>
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search expenses"
            autoCorrect="off"
            spellCheck={false}
          />
        </label>
        <label>
          <span className="visually-hidden">Date range</span>
          <select value={dateRange} onChange={(event) => setDateRange(event.target.value as DateRange)}>
            <option value="month">This month</option>
            <option value="year">This year</option>
            <option value="all">All time</option>
          </select>
        </label>
        <label>
          <span className="visually-hidden">Category</span>
          <select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
            <option value="all">All categories</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="visually-hidden">Sort by</span>
          <select value={sortKey} onChange={(event) => setSortKey(event.target.value as SortKey)}>
            <option value="date-desc">Newest first</option>
            <option value="date-asc">Oldest first</option>
            <option value="amount-desc">Amount high to low</option>
            <option value="amount-asc">Amount low to high</option>
            <option value="title">Title A-Z</option>
          </select>
        </label>
        <button
          className="ghost"
          onClick={() => downloadCsv(filteredExpenses, categoryById)}
          disabled={!filteredExpenses.length}
          title="Export the expenses currently shown (respects filters)"
        >
          <Download size={18} />
          CSV
        </button>
      </search>

      <Suspense
        fallback={
          // Same panels and heights as the charts, so nothing shifts when they arrive (CLS).
          <section className="charts" aria-busy="true">
            <ChartPanel title="Monthly spend" note="All categories" />
            <ChartPanel title="Where it went" note={shownLabel} />
          </section>
        }
      >
        <ExpenseCharts
          monthly={monthlyChart}
          currentMonthLabel={currentMonthLabel}
          byCategory={categoryChart}
          total={total}
          shownLabel={shownLabel}
        />
      </Suspense>

      <ExpenseList
        expenses={filteredExpenses}
        categories={categoryById}
        grouped={sortKey.startsWith("date")}
        userId={user.uid}
        onEdit={(expense) => {
          setEditing(expense);
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
      />
    </main>
  );
}

function AuthScreen() {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!auth) return;
    getRedirectResult(auth)
      .then((result) => {
        if (result?.user) setBusy(false);
      })
      .catch((caught) => {
        setBusy(false);
        setError(authErrorMessage(caught, "Google sign-in failed."));
      });
  }, []);

  useEffect(() => {
    if (!auth) return;
    return onAuthStateChanged(auth, (nextUser) => {
      if (nextUser) setBusy(false);
    });
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!auth) return;
    setBusy(true);
    setError("");
    try {
      if (mode === "signup") {
        await createUserWithEmailAndPassword(auth, email, password);
      } else {
        await signInWithEmailAndPassword(auth, email, password);
      }
    } catch (caught) {
      setError(authErrorMessage(caught, "Authentication failed."));
    } finally {
      setBusy(false);
    }
  }

  async function signInWithGoogle() {
    if (!auth) return;
    setBusy(true);
    setError("");
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      try {
        await signInWithPopup(auth, provider);
        setBusy(false);
      } catch (caught) {
        if (shouldUseRedirectFallback(caught)) {
          await signInWithRedirect(auth, provider);
          return;
        }
        setError(authErrorMessage(caught, "Google sign-in failed."));
        setBusy(false);
      }
    } catch (caught) {
      setError(authErrorMessage(caught, "Google sign-in failed."));
      setBusy(false);
    }
  }

  return (
    <main className="auth-screen">
      <form className="auth-panel" onSubmit={submit}>
        <BarChart3 size={32} />
        <h1>Ridventure</h1>
        <p>Your travel toolkit: everyday expenses, shared splits and encrypted trip spaces. Sign in from any phone or browser.</p>
        <label className="field-label">
          Email
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="username"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            required
          />
        </label>
        <label className="field-label">
          Password{mode === "signup" ? " (6+ characters)" : ""}
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            minLength={6}
            required
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="google-button" type="button" onClick={signInWithGoogle} disabled={busy}>
          <span aria-hidden="true">G</span>
          Continue with Google
        </button>
        <div className="divider">or</div>
        <button disabled={busy}>{busy ? "Working..." : mode === "login" ? "Sign in" : "Create account"}</button>
        <button className="link-button" type="button" onClick={() => setMode(mode === "login" ? "signup" : "login")}>
          {mode === "login" ? "Create a new account" : "Use an existing account"}
        </button>
        <TripCodeEntry />
      </form>
      <button
        className="icon-only ghost guest-fab"
        type="button"
        onClick={enterGuestPreview}
        aria-label="Preview without signing in"
        title="Preview without signing in (data stays in this browser)"
      >
        <Eye size={20} />
      </button>
    </main>
  );
}

/**
 * "Part of a group?" on the sign-in page. The code is kept for this tab only and the person is signed in
 * anonymously (no account), then the Trips page joins with it. If anonymous sign-in isn't enabled in Firebase,
 * they sign in normally and the same pending code joins right after.
 */
function TripCodeEntry() {
  const fromLink = window.location.pathname === "/join" ? (normalizeCode(window.location.hash) ?? "") : "";
  const [code, setCode] = useState(fromLink);
  const [message, setMessage] = useState(fromLink ? "You were invited to a trip. Join with no account, or sign in above." : "");
  const [busy, setBusy] = useState(false);

  async function join() {
    const normalized = normalizeCode(code);
    if (!normalized) return setMessage("That doesn't look like a trip code. It's 36 characters, like 0f8fad5b-d9cb-….");
    setPendingTripCode(normalized);
    if (isGuest) return window.location.assign("/trips");
    if (!auth) return;
    setBusy(true);
    try {
      await signInAnonymously(auth);
    } catch (caught) {
      setBusy(false);
      const disabled = caught instanceof Error && "code" in caught && String(caught.code).includes("operation-not-allowed");
      setMessage(
        disabled
          ? "Joining without an account isn't switched on yet. Sign in above and you'll join this trip right after."
          : authErrorMessage(caught, "Couldn't join the trip."),
      );
    }
  }

  return (
    <div className="trip-entry">
      <div className="divider">part of a group?</div>
      <div className="trip-entry-row">
        <input
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="Enter trip code"
          autoComplete="off"
          spellCheck={false}
          aria-label="Trip code"
        />
        <button type="button" className="accent-button" onClick={join} disabled={busy || !code.trim()}>
          <KeyRound size={16} />
          Join
        </button>
      </div>
      {message && <p className="hint small">{message}</p>}
    </div>
  );
}

function authErrorMessage(caught: unknown, fallback: string) {
  if (!(caught instanceof Error)) return fallback;
  const code = "code" in caught ? String(caught.code) : "";
  if (code.includes("unauthorized-domain")) {
    return "This website domain is not authorized in Firebase Authentication settings.";
  }
  if (code.includes("operation-not-allowed")) {
    return "Google sign-in is not enabled in Firebase Authentication.";
  }
  if (code.includes("popup-closed-by-user") || code.includes("cancelled-popup-request")) {
    return "The Google sign-in window was closed before finishing.";
  }
  if (code.includes("popup-blocked")) {
    return "Your browser blocked the Google sign-in window. Allow popups for this site and try again.";
  }
  return caught.message || fallback;
}

function shouldUseRedirectFallback(caught: unknown) {
  if (!(caught instanceof Error) || !("code" in caught)) return false;
  if (!String(caught.code).includes("popup-blocked")) return false;
  // signInWithRedirect only completes reliably when the app is served from the
  // Firebase authDomain; on any other origin modern browsers block the
  // third-party storage it needs and the redirect returns with no user.
  const authDomain = String(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? "");
  return authDomain !== "" && window.location.hostname === authDomain;
}

function ExpenseForm({
  userId,
  categories,
  editing,
  prefill,
  onDone,
}: {
  userId: string;
  categories: Category[];
  editing: Expense | null;
  /** Fields parsed from a payment shared into the app; the person still reviews and saves. */
  prefill?: SharedPayment | null;
  onDone: () => void;
}) {
  // Remounted via `key` when `editing`/`prefill` changes, so these initialisers always see the right values.
  const [title, setTitle] = useState(editing?.title ?? prefill?.merchant ?? "");
  const [merchant, setMerchant] = useState(editing?.merchant ?? prefill?.merchant ?? "");
  const [amount, setAmount] = useState(editing ? String(editing.amount) : prefill?.amount ? String(prefill.amount) : "");
  const [pickedCategoryId, setPickedCategoryId] = useState(editing?.categoryId ?? "");
  const [paymentMethod, setPaymentMethod] = useState(editing?.paymentMethod || prefill?.paymentMethod || "Card");
  const [expenseDate, setExpenseDate] = useState(editing ? formatInputDate(editing.expenseDate) : (prefill?.date ?? formatInputDate(new Date())));
  const [notes, setNotes] = useState(editing?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Derived, not stored: if the picked category is deleted meanwhile, fall back to what the select shows.
  const categoryId = categories.some((c) => c.id === pickedCategoryId) ? pickedCategoryId : (categories[0]?.id ?? "");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!db || !categoryId) return;
    const parsedAmount = Number(amount.trim());
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError("Enter a valid amount greater than zero, like 12.50.");
      return;
    }
    setBusy(true);
    setError("");
    const fields = {
      title,
      merchant,
      amount: parsedAmount,
      currency: "INR",
      categoryId,
      paymentMethod,
      notes,
      expenseDate: Timestamp.fromDate(new Date(`${expenseDate}T12:00:00`)),
    };
    // Firestore applies the write locally at once (and queues it while offline), but its promise only settles when
    // the server acknowledges. Don't block the form on that: report a rejection if one comes back, otherwise move on.
    const failed = (caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not save the expense.");
    if (editing) {
      updateDoc(doc(db, "users", userId, "expenses", editing.id), fields).catch(failed);
      setBusy(false);
      onDone();
      return;
    }
    addDoc(collection(db, "users", userId, "expenses"), { ...fields, createdAt: serverTimestamp() }).catch(failed);
    setTitle("");
    setMerchant("");
    setAmount("");
    setNotes("");
    setBusy(false);
    if (prefill) onDone();
  }

  return (
    <form className="panel form-panel" onSubmit={submit}>
      <div className="panel-title">
        {editing ? <Pencil size={20} /> : <Plus size={20} />}
        <h2>{editing ? "Edit expense" : "Add expense"}</h2>
      </div>
      {prefill && !editing && <p className="hint">Filled in from the payment you shared. Check it, pick a category, and save.</p>}
      {/* Visible labels above each control (placeholders alone vanish while typing). */}
      <div className="field-grid">
        <label className="field-label">
          Title
          <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Lunch" required enterKeyHint="next" />
        </label>
        <label className="field-label">
          Merchant
          <input value={merchant} onChange={(event) => setMerchant(event.target.value)} placeholder="Truffles" enterKeyHint="next" />
        </label>
        <label className="field-label">
          Amount (₹)
          <input value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="450" inputMode="decimal" required />
        </label>
        <label className="field-label">
          Date
          <input type="date" value={expenseDate} onChange={(event) => setExpenseDate(event.target.value)} required />
        </label>
        <label className="field-label">
          Category
          <select value={categoryId} onChange={(event) => setPickedCategoryId(event.target.value)} required>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field-label">
          Paid with
          <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}>
            <option>Card</option>
            <option>Cash</option>
            <option>UPI</option>
            <option>Bank transfer</option>
            <option>Other</option>
          </select>
        </label>
      </div>
      <label className="field-label">
        Notes
        <textarea value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Optional" rows={3} />
      </label>
      {error && <p className="error">{error}</p>}
      <div className="form-actions">
        <button disabled={busy || !categories.length}>
          <Check size={18} />
          {editing ? "Update expense" : "Save expense"}
        </button>
        {editing && (
          <button type="button" className="ghost" onClick={onDone}>
            <X size={18} />
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function CategoryManager({
  userId,
  categories,
  expenses,
}: {
  userId: string;
  categories: Category[];
  expenses: Expense[];
}) {
  const [name, setName] = useState("");
  const [color, setColor] = useState("#2563eb");
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!db) return;
    setError("");
    try {
      await addDoc(collection(db, "users", userId, "categories"), {
        name,
        color,
        createdAt: serverTimestamp(),
      });
      setName("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add the category.");
    }
  }

  async function update(category: Category, fields: Partial<Pick<Category, "name" | "budget">>) {
    if (!db) return;
    setError("");
    try {
      await updateDoc(doc(db, "users", userId, "categories", category.id), fields);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the category.");
    }
  }

  async function rename(category: Category) {
    const next = await promptDialog({ title: "Rename category", label: "Category name", value: category.name, confirmLabel: "Rename", maxLength: 40 });
    if (next && next !== category.name) update(category, { name: next });
  }

  function saveBudget(category: Category, raw: string) {
    const budget = raw.trim() === "" ? 0 : Number(raw);
    if (!Number.isFinite(budget) || budget < 0) {
      setError("Budget must be a positive number, or empty for no budget.");
      return;
    }
    if (budget !== (category.budget ?? 0)) update(category, { budget });
  }

  async function remove(category: Category) {
    const firestore = db;
    if (!firestore) return;
    const fallback = categories.find((c) => c.id !== category.id && c.name === "Other") ?? categories.find((c) => c.id !== category.id);
    if (!fallback) {
      setError("Keep at least one category.");
      return;
    }
    const used = expenses.filter((expense) => expense.categoryId === category.id);
    const body = used.length ? `Its ${used.length} expense(s) will move to "${fallback.name}".` : undefined;
    if (!(await confirmDialog({ title: `Delete "${category.name}"?`, body, confirmLabel: "Delete", danger: true }))) return;
    setError("");
    try {
      // ponytail: one batch caps at 500 writes; chunk it if a category ever holds more expenses than that.
      const batch = writeBatch(firestore);
      used.forEach((expense) =>
        batch.update(doc(firestore, "users", userId, "expenses", expense.id), { categoryId: fallback.id }),
      );
      batch.delete(doc(firestore, "users", userId, "categories", category.id));
      await batch.commit();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete the category.");
    }
  }

  return (
    // Collapsed by default: categories are set up once, then mostly left alone.
    <details className="panel category-panel">
      <summary className="panel-title">
        <ArrowDownAZ size={18} />
        <h2>Categories &amp; budgets</h2>
        <span className="summary-count">{categories.length}</span>
      </summary>
      <form className="category-form" onSubmit={submit}>
        <label>
          <span className="visually-hidden">New category name</span>
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="New category" required />
        </label>
        <input className="color-input" type="color" value={color} onChange={(event) => setColor(event.target.value)} aria-label="Category color" />
        <button>Add</button>
      </form>
      {error && <p className="error">{error}</p>}
      <div className="category-list">
        {categories.map((category) => (
          <div className="category-row" key={category.id}>
            <span className="dot" style={{ backgroundColor: category.color }} />
            <span className="category-name">{category.name}</span>
            <input
              key={category.budget ?? 0}
              defaultValue={category.budget || ""}
              onBlur={(event) => saveBudget(category, event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
              placeholder="Budget ₹"
              inputMode="decimal"
              aria-label={`Monthly budget for ${category.name}`}
            />
            <button className="icon-only ghost" type="button" onClick={() => rename(category)} aria-label={`Rename ${category.name}`}>
              <Pencil size={16} />
            </button>
            <button className="icon-only ghost" type="button" onClick={() => remove(category)} aria-label={`Delete ${category.name}`}>
              <Trash2 size={16} />
            </button>
          </div>
        ))}
      </div>
    </details>
  );
}

function ExpenseList({
  expenses,
  categories,
  grouped,
  userId,
  onEdit,
}: {
  expenses: Expense[];
  categories: Map<string, Category>;
  /** Day headers only make sense when the list is in date order. */
  grouped: boolean;
  userId: string;
  onEdit: (expense: Expense) => void;
}) {
  async function removeExpense(expense: Expense) {
    if (!db) return;
    if (!(await confirmDialog({ title: `Delete "${expense.title}"?`, body: "This cannot be undone.", confirmLabel: "Delete", danger: true }))) return;
    await deleteDoc(doc(db, "users", userId, "expenses", expense.id));
  }

  const groups = grouped
    ? groupByDay(expenses)
    : [{ key: "all", date: null, total: 0, items: expenses }];

  function row(expense: Expense) {
    const category = categories.get(expense.categoryId);
    const meta = [category?.name ?? "Uncategorized", expense.merchant, expense.paymentMethod];
    if (!grouped) meta.push(dayLabel(expense.expenseDate));
    return (
      <li className="txn-row" key={expense.id}>
        <span className="cat-badge" style={{ "--cat": category?.color ?? UNCATEGORIZED_COLOR } as CSSProperties} aria-hidden="true">
          {(category?.name ?? "?").charAt(0)}
        </span>
        <div className="expense-main">
          <strong>{expense.title}</strong>
          <span>{meta.filter(Boolean).join(" · ")}</span>
          {expense.notes && <span className="expense-notes">{expense.notes}</span>}
        </div>
        <strong className="expense-amount">{formatMoney(expense.amount)}</strong>
        <div className="row-actions">
          <button className="icon-only ghost" onClick={() => onEdit(expense)} aria-label={`Edit ${expense.title}`}>
            <Pencil size={16} />
          </button>
          <button className="icon-only ghost danger" onClick={() => removeExpense(expense)} aria-label={`Delete ${expense.title}`}>
            <Trash2 size={16} />
          </button>
        </div>
      </li>
    );
  }

  return (
    <section className="panel table-panel">
      <div className="panel-title">
        <CircleDollarSign size={18} />
        <h2>Expenses</h2>
      </div>
      {expenses.length ? (
        groups.map((group) => (
          <section className="day-group" key={group.key}>
            {group.date && (
              <h3 className="day-header">
                <span>{dayLabel(group.date)}</span>
                <span>{formatMoney(group.total)}</span>
              </h3>
            )}
            <ul className="txn-list">{group.items.map(row)}</ul>
          </section>
        ))
      ) : (
        <EmptyState text="No expenses match these filters." />
      )}
    </section>
  );
}

function Metric({ label, value, hint, icon }: { label: string; value: string; hint: string; icon: ReactNode }) {
  return (
    <section className="metric">
      <span className="metric-label">
        {icon}
        {label}
      </span>
      <strong>{value}</strong>
      <span className="metric-hint">{hint}</span>
    </section>
  );
}

function ChartPanel({ title, note, children }: { title: string; note: string; children?: ReactNode }) {
  return (
    <section className="panel chart-panel">
      <div className="chart-head">
        <h2>{title}</h2>
        <span>{note}</span>
      </div>
      {children}
    </section>
  );
}

function EmptyState({ text }: { text: string }) {
  return <p className="empty">{text}</p>;
}

function TopbarActions() {
  // index.html applies a saved choice before first paint; with none saved, the OS preference decides.
  const [dark, setDark] = useState(() =>
    document.documentElement.dataset.theme
      ? document.documentElement.dataset.theme === "dark"
      : window.matchMedia("(prefers-color-scheme: dark)").matches,
  );

  function toggleTheme() {
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("theme", next);
    } catch {
      // private mode / blocked storage: the toggle still works for this visit
    }
    setDark(!dark);
  }

  return (
    <div className="topbar-actions">
      <button className="icon-only ghost" onClick={toggleTheme} aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}>
        {dark ? <Sun size={18} /> : <Moon size={18} />}
      </button>
      {isGuest ? (
        <button
          className="icon-text ghost"
          onClick={async () => {
            const leave = await confirmDialog({
              title: "Leave the preview?",
              body: "This deletes the preview data from this browser.",
              confirmLabel: "Leave and delete",
              danger: true,
            });
            if (leave) exitGuestPreview(true);
          }}
        >
          <LogOut size={18} />
          Exit preview
        </button>
      ) : (
        <button className="icon-text ghost" onClick={() => void signOutAndWipeDevice()}>
          <LogOut size={18} />
          Sign out
        </button>
      )}
    </div>
  );
}

/** Decorative travel scene behind the hub: sun, three mountain ranges, a dashed flight path. Colors are theme vars. */
function HubScene() {
  return (
    <svg className="hub-scene" viewBox="0 0 1440 420" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      <defs>
        <linearGradient id="hub-sun" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#fb923c" />
          <stop offset="100%" stopColor="#ec4899" />
        </linearGradient>
      </defs>
      <circle className="scene-sun" cx="1120" cy="200" r="78" fill="url(#hub-sun)" />
      <path className="scene-flight" d="M140 190 Q 640 20 1270 120" />
      <path className="scene-plane" d="M1270 120 l-22 -4 l6 6 l-10 10 l6 2 l12 -8 l8 6 z" />
      <path
        className="scene-far"
        d="M0 300 L120 228 L240 282 L380 186 L520 268 L660 206 L800 280 L960 196 L1100 268 L1240 216 L1440 282 V420 H0 Z"
      />
      <path
        className="scene-mid"
        d="M0 336 L160 262 L300 322 L460 250 L620 332 L780 270 L940 340 L1100 280 L1260 332 L1440 290 V420 H0 Z"
      />
      <path className="scene-near" d="M0 372 C 240 326, 480 400, 720 356 S 1200 334, 1440 376 V420 H0 Z" />
    </svg>
  );
}

function Hub({ user, monthTotal }: { user: User; monthTotal: number }) {
  return (
    <main className="shell hub-shell">
      <HubScene />
      <header className="topbar">
        <div>
          <p className="eyebrow">Ridventure</p>
          <h1 className="brand-title">Travel</h1>
        </div>
        <TopbarActions />
      </header>
      <p className="hub-intro">
        {isGuest ? (
          <>Preview mode: no account, nothing leaves this browser. Sign in to save your data and use <code>ridv</code>.</>
        ) : (
          <>
            Signed in as {user.email}. Everything here also works from the terminal or an AI agent via <code>ridv</code>.
          </>
        )}
      </p>
      <section className="hub-tiles">
        <div className="hub-tile general">
          <div className="hub-tile-head">
            <span className="hub-tile-icon">
              <Wallet size={22} />
            </span>
            <div>
              <h2>General</h2>
              <p>Everyday spending and shared costs.</p>
            </div>
          </div>
          <a className="hub-link" href="/expenses">
            <strong>Expenses</strong>
            <span>{formatMoney(monthTotal)} this month · budgets, charts, CSV</span>
          </a>
          <a className="hub-link" href="/split">
            <strong>Split</strong>
            <span>Splitwise-style groups and settle-ups</span>
          </a>
        </div>
        <a className="hub-tile trip" href="/trips">
          <div className="hub-tile-head">
            <span className="hub-tile-icon">
              <Plane size={22} />
            </span>
            <div>
              <h2>Trips</h2>
              <p>One shared space per trip, opened with a code.</p>
            </div>
          </div>
          <ul className="hub-features">
            <li>Split costs in any currency, settle in yours</li>
            <li>Live currency converter</li>
            <li>Photo albums and links in one place</li>
            <li>End-to-end encrypted</li>
          </ul>
          <span className="hub-cta">Open trips →</span>
        </a>
        <a className="hub-tile kit" href="/kit">
          <div className="hub-tile-head">
            <span className="hub-tile-icon">
              <Luggage size={22} />
            </span>
            <div>
              <h2>Travel kit</h2>
              <p>Flight tracker and your packing templates.</p>
            </div>
          </div>
          <span className="hub-cta">Open kit →</span>
        </a>
      </section>
    </main>
  );
}

/**
 * `ridv login` handoff, reversed so a link can't be phished: this signed-in page generates a one-time code, stores
 * this browser's Firebase refresh token at cliLogins/{SHA-256(code)} for 10 minutes, and shows the code. You paste
 * it into the terminal; the CLI reads the slot once and deletes it. The code never appears in a URL.
 */
function CliLogin({ user }: { user: User }) {
  if (isGuest) {
    return (
      <main className="auth-screen">
        <section className="auth-panel">
          <h1>Connect ridv</h1>
          <p>You're in preview mode, which has no account. Exit the preview and sign in to use ridv.</p>
          <button onClick={() => exitGuestPreview(false)}>Exit preview</button>
        </section>
      </main>
    );
  }
  return <CliLoginPanel user={user} />;
}

function CliLoginPanel({ user }: { user: User }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  async function create() {
    if (!db) return;
    setBusy(true);
    setError("");
    try {
      const next = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
      await setDoc(doc(db, "cliLogins", await cliLoginLookup(next)), {
        uid: user.uid,
        email: user.email ?? "",
        refreshToken: user.refreshToken,
        expireAt: Timestamp.fromMillis(Date.now() + 10 * 60_000),
      });
      setCode(next);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create a login code.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    await navigator.clipboard.writeText(code);
    setCopied(true);
  }

  return (
    <main className="auth-screen">
      <section className="auth-panel">
        <h1>Connect ridv</h1>
        <p>
          Let the <strong>ridv</strong> command-line tool on <strong>your own computer</strong> add and read expenses as{" "}
          <strong>{user.email}</strong>.
        </p>
        <p className="error">
          Anyone with this code can use your account for as long as they stay signed in. Never send it to anyone, and
          never paste it anywhere except a terminal where you ran <code>ridv login</code> yourself.
        </p>
        {code ? (
          <>
            <p>Paste this into your terminal within 10 minutes. It works once.</p>
            <code className="trip-code">{code.match(/.{1,8}/g)?.join(" ")}</code>
            <button onClick={copy}>
              <Check size={18} />
              {copied ? "Copied" : "Copy code"}
            </button>
          </>
        ) : (
          <button onClick={create} disabled={busy}>
            <Check size={18} />
            {busy ? "Creating…" : "Create a login code"}
          </button>
        )}
        {error && <p className="error">{error}</p>}
        <a className="link-button" href="/">
          {code ? "Done" : "Cancel"}
        </a>
      </section>
    </main>
  );
}

function ConfigMissing({ missing }: { missing: string[] }) {
  return (
    <main className="auth-screen">
      <section className="auth-panel">
        <h1>Firebase config needed</h1>
        <p>Add these values to a local .env file from your Firebase web app settings.</p>
        <pre>{missing.join("\n")}</pre>
      </section>
    </main>
  );
}
