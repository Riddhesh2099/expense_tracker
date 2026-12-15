// Spending summary card on the trip page; opens the full breakdown (src/TripSpending.tsx). Kept apart from that page
// so the trip view doesn't pull in the chart library (Modern Web Guidance: performance, code-splitting).
import { BarChart3 } from "lucide-react";
import { formatCurrency } from "./split";
import type { Rates } from "./currency";
import { type Person, spendingByDay, spendingByPerson, type TripExpense } from "./tripReport";

type Row<T> = T & { id: string };
type Props = {
  tripId: string;
  people: Row<Person>[];
  expenses: Row<TripExpense>[];
  currency: string;
  rates: Rates | null;
};

const dayName = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });

/** Compact card for the trip page; the whole card opens the full breakdown. */
export function SpendingCard({ tripId, people, expenses, currency, rates }: Props) {
  const { rows } = spendingByPerson(people, expenses, currency, rates);
  const days = spendingByDay(expenses, currency, rates);
  const total = days.reduce((sum, d) => sum + d.total, 0);
  const top = rows.find((r) => r.share > 0);
  const busiest = [...days].sort((a, b) => b.total - a.total)[0];
  const money = (n: number) => formatCurrency(n, currency);
  return (
    <a className="panel spending-card" href={`?t=${tripId}&view=spending`}>
      <div className="panel-title">
        <BarChart3 size={18} />
        <h2>Spending</h2>
        <span className="push-right open-arrow">Open →</span>
      </div>
      {expenses.length ? (
        <dl className="spending-facts">
          <div>
            <dt>Total</dt>
            <dd>{money(total)}</dd>
          </div>
          <div>
            <dt>Per day</dt>
            <dd>{days.length ? money(Math.round((total / days.length) * 100) / 100) : "—"}</dd>
          </div>
          {top && (
            <div>
              <dt>Biggest share</dt>
              <dd>{top.name}</dd>
            </div>
          )}
          {busiest && (
            <div>
              <dt>Busiest day</dt>
              <dd>{dayName(busiest.date)}</dd>
            </div>
          )}
        </dl>
      ) : (
        <p className="hint">Add trip expenses to see who spent what, and when.</p>
      )}
    </a>
  );
}
