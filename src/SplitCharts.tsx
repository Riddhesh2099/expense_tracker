// Split group usage charts (lazy-loaded: recharts only downloads when a group page opens).
// Colors are the validated categorical palette (light + dark steps as --series-N CSS variables, see styles.css);
// each member keeps one color in group order, and past 8 members the rest fold into "Others".
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { BarChart3, CalendarDays } from "lucide-react";
import { formatCompactMoney } from "./lib";
import { formatCurrency, type Member } from "./split";

type Expense = { amount: number; paidBy: string; shares: Record<string, number>; date: Date };
type Props = { members: Member[]; expenses: Expense[]; currency: string; meId?: string };

const SLOTS = 8;
const series = (i: number) => `var(--series-${i + 1})`;
const TICK = { fill: "var(--muted)", fontSize: 12 };
// Legend text wears the text color; the swatch carries identity (never color-only, never colored text).
const legendText = (value: string) => <span style={{ color: "var(--text)" }}>{value}</span>;
const round2 = (n: number) => Math.round(n * 100) / 100;

export default function SplitCharts({ members, expenses, currency, meId }: Props) {
  const money = (n: number) => formatCurrency(n, currency);
  const label = (m: Member) => (m.id === meId ? `${m.name} (you)` : m.name);

  // Per member: what they paid out vs what their share was. Net = paid − share (+ owed, − owes; before settlements).
  const rows = members.map((m) => {
    let paid = 0;
    let share = 0;
    for (const e of expenses) {
      if (e.paidBy === m.id) paid += e.amount;
      share += e.shares[m.id] ?? 0;
    }
    return { id: m.id, name: label(m), paid: round2(paid), share: round2(share), net: round2(paid - share) };
  });

  // Over time, stacked by who paid. Day buckets for short groups, months once it spans more than ~6 weeks.
  const times = expenses.map((e) => e.date.getTime());
  const span = times.length ? Math.max(...times) - Math.min(...times) : 0;
  const monthly = span > 45 * 86_400_000;
  const bucketOf = (d: Date) =>
    monthly ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` : d.toLocaleDateString("en-CA");
  const bucketLabel = (key: string) =>
    monthly
      ? new Date(`${key}-01T12:00:00`).toLocaleDateString("en-IN", { month: "short", year: "2-digit" })
      : new Date(`${key}T12:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  // Stack keys: the first 7 members by group order, everyone else as "Others" (slot 8) when there are more than 8.
  const fold = members.length > SLOTS;
  const keyOf = (id: string) => {
    const i = members.findIndex((m) => m.id === id);
    return fold && i >= SLOTS - 1 ? "others" : id;
  };
  const stackKeys = fold ? [...members.slice(0, SLOTS - 1).map((m) => m.id), "others"] : members.map((m) => m.id);
  const nameOfKey = (key: string) => (key === "others" ? "Others" : label(members.find((m) => m.id === key)!));
  const buckets = new Map<string, Record<string, number>>();
  for (const e of expenses) {
    const b = buckets.get(bucketOf(e.date)) ?? {};
    const k = keyOf(e.paidBy);
    b[k] = round2((b[k] ?? 0) + e.amount);
    buckets.set(bucketOf(e.date), b);
  }
  const timeline = [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => ({ when: bucketLabel(key), ...v }));
  const payers = stackKeys.filter((k) => timeline.some((t) => (t as Record<string, unknown>)[k]));

  if (!expenses.length) return null;
  return (
    <section className="panel split-charts">
      <div className="panel-title">
        <BarChart3 size={20} />
        <h2>Who spent what</h2>
      </div>

      <h3 className="chart-heading">Paid vs share</h3>
      <div className="chart-box" style={{ height: Math.max(160, rows.length * 56 + 60) }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 8 }} barGap={2} barCategoryGap="28%">
            <CartesianGrid horizontal={false} stroke="var(--line)" />
            <XAxis type="number" tick={TICK} tickFormatter={(v: number) => formatCompactMoney(v)} axisLine={false} tickLine={false} />
            <YAxis type="category" dataKey="name" tick={TICK} width={96} axisLine={false} tickLine={false} />
            <Tooltip formatter={(v) => money(Number(v))} cursor={{ fill: "var(--row)" }} contentStyle={{ background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 10 }} />
            <Legend formatter={legendText} wrapperStyle={{ fontSize: 13 }} />
            {/* Not member colors: those mean "who" in the chart below. Paid = accent, share = neutral baseline. */}
            <Bar dataKey="paid" name="Paid" fill="var(--accent)" radius={[0, 4, 4, 0]} maxBarSize={14} />
            <Bar dataKey="share" name="Share" fill="var(--border-strong)" radius={[0, 4, 4, 0]} maxBarSize={14} />
          </BarChart>
        </ResponsiveContainer>
      </div>

      <h3 className="chart-heading">
        <CalendarDays size={16} aria-hidden="true" /> Spending {monthly ? "by month" : "by day"}, by who paid
      </h3>
      <div className="chart-box" style={{ height: 240 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={timeline} margin={{ top: 4, right: 8, bottom: 4, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--line)" />
            <XAxis dataKey="when" tick={TICK} axisLine={false} tickLine={false} />
            <YAxis tick={TICK} tickFormatter={(v: number) => formatCompactMoney(v)} axisLine={false} tickLine={false} width={56} />
            <Tooltip formatter={(v) => money(Number(v))} cursor={{ fill: "var(--row)" }} contentStyle={{ background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 10 }} />
            {payers.length > 1 && (
              <Legend
                formatter={legendText}
                wrapperStyle={{ fontSize: 13 }}
                itemSorter={null} // keep group order (the default sorts alphabetically)
              />
            )}
            {payers.map((key, i) => (
              <Bar
                key={key}
                dataKey={key}
                name={nameOfKey(key)}
                stackId="paid"
                fill={series(stackKeys.indexOf(key))}
                stroke="var(--surface)"
                strokeWidth={1}
                maxBarSize={28}
                radius={i === payers.length - 1 ? [4, 4, 0, 0] : 0}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>

      {/* The table view: exact numbers, and identity without relying on color. */}
      <table className="split-table">
        <caption className="visually-hidden">Paid, share and net per member</caption>
        <thead>
          <tr>
            <th scope="col">Member</th>
            <th scope="col">Paid</th>
            <th scope="col">Share</th>
            <th scope="col">Net</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <th scope="row">{r.name}</th>
              <td>{money(r.paid)}</td>
              <td>{money(r.share)}</td>
              <td className={r.net < 0 ? "neg" : r.net > 0 ? "pos" : undefined}>
                {r.net > 0 ? "+" : ""}
                {money(r.net)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Net is before recorded settlements; the balances above include them.</p>
    </section>
  );
}
