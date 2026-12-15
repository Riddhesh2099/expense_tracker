// Trip spending breakdown: by person (paid vs share) and by day. /trip?t=<id>&view=spending, plus a summary card
// on the trip page that links here. All numbers come from src/tripReport.ts, the same maths as the balances.
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CalendarDays, Download, Users } from "lucide-react";
import { formatCurrency } from "./split";
import { formatCompactMoney } from "./lib";
import type { Rates } from "./currency";
import { type Person, spendingByDay, spendingByPerson, type TripExpense } from "./tripReport";

type Row<T> = T & { id: string };
type Props = {
  tripId: string;
  tripName: string;
  people: Row<Person>[];
  expenses: Row<TripExpense>[];
  currency: string;
  rates: Rates | null;
  onExport: () => void;
};

/** Headline figures without paise/cents, so they fit a phone-width metric card. */
const wholeMoney = (n: number, currency: string) =>
  new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);

const dayName = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
const TICK = { fill: "#94a3b8", fontSize: 12 };

export default function TripSpending({ tripId, tripName, people, expenses, currency, rates, onExport }: Props) {
  const { rows, unconverted } = spendingByPerson(people, expenses, currency, rates);
  const days = spendingByDay(expenses, currency, rates);
  const total = days.reduce((sum, d) => sum + d.total, 0);
  const max = Math.max(1, ...rows.flatMap((r) => [r.paid, r.share]));
  const money = (n: number) => formatCurrency(n, currency);
  const chart = days.map((d) => ({ day: dayName(d.date), total: d.total }));
  const peak = Math.max(0, ...days.map((d) => d.total));

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <a className="eyebrow" href={`?t=${tripId}`}>
            ← {tripName || "Trip"}
          </a>
          <h1>Spending</h1>
        </div>
        <button className="ghost" onClick={onExport} disabled={!expenses.length}>
          <Download size={18} />
          CSV
        </button>
      </header>

      <section className="summary-grid">
        <div className="metric">
          <span className="metric-label">Total</span>
          <strong>{wholeMoney(total, currency)}</strong>
          <span className="metric-hint">in {currency}</span>
        </div>
        <div className="metric">
          <span className="metric-label">Per day</span>
          <strong>{days.length ? wholeMoney(total / days.length, currency) : "—"}</strong>
          <span className="metric-hint">
            over {days.length} {days.length === 1 ? "day" : "days"}
          </span>
        </div>
        <div className="metric">
          <span className="metric-label">Expenses</span>
          <strong>{expenses.length}</strong>
          <span className="metric-hint">{people.length} people</span>
        </div>
      </section>
      {unconverted > 0 && (
        <p className="hint warn">
          {unconverted} expense(s) can't be converted to {currency} yet and aren't counted. Sync rates on the trip page.
        </p>
      )}

      <section className="spending-layout">
        <section className="panel">
          <div className="panel-title">
            <Users size={18} />
            <h2>By person</h2>
          </div>
          <p className="hint small">
            <span className="legend-swatch paid" /> paid &nbsp; <span className="legend-swatch share" /> their share
          </p>
          <ul className="person-bars">
            {rows.map((r) => (
              <li key={r.id}>
                <div className="person-head">
                  <span className="avatar">{r.name.charAt(0).toUpperCase()}</span>
                  <strong>{r.name}</strong>
                  <span className="person-pct">{total ? Math.round((r.share / total) * 100) : 0}% of spend</span>
                </div>
                <div className="bar-row">
                  <span className="bar paid" style={{ width: `${(r.paid / max) * 100}%` }} />
                  <span className="bar-label">{money(r.paid)} paid</span>
                </div>
                <div className="bar-row">
                  <span className="bar share" style={{ width: `${(r.share / max) * 100}%` }} />
                  <span className="bar-label">{money(r.share)} share</span>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="panel">
          <div className="panel-title">
            <CalendarDays size={18} />
            <h2>By day</h2>
          </div>
          {days.length ? (
            <>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={chart} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="#94a3b8" strokeOpacity={0.2} />
                  <XAxis dataKey="day" tick={TICK} tickLine={false} axisLine={false} interval="preserveStartEnd" />
                  <YAxis tickFormatter={formatCompactMoney} tick={TICK} tickLine={false} axisLine={false} width={52} />
                  <Tooltip
                    cursor={{ fill: "#94a3b8", fillOpacity: 0.12 }}
                    contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text)" }}
                    formatter={(value) => [money(Number(value)), "Spent"]}
                  />
                  <Bar dataKey="total" radius={[6, 6, 0, 0]} maxBarSize={40}>
                    {chart.map((d) => (
                      <Cell key={d.day} fill="#f97316" fillOpacity={d.total === peak ? 1 : 0.6} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
              <div className="day-list">
                {[...days].reverse().map((d) => (
                  <details key={d.date}>
                    <summary>
                      <span>{dayName(d.date)}</span>
                      <span className="day-count">{d.items.length} expense(s)</span>
                      <strong>{money(d.total)}</strong>
                    </summary>
                    <ul>
                      {d.items.map((e) => (
                        <li key={e.id}>
                          <span>
                            {e.title}
                            <em> · {people.find((p) => p.id === e.paidBy)?.name ?? "Someone"} paid</em>
                          </span>
                          <span>
                            {formatCurrency(e.amount, e.currency)}
                            {e.currency !== currency && <em> ≈ {money(e.converted)}</em>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                ))}
              </div>
            </>
          ) : (
            <p className="hint">No trip expenses yet.</p>
          )}
        </section>
      </section>
    </main>
  );
}
