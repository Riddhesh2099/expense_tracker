// Expenses page charts. Lazy-loaded from App.tsx so the ~110 KB (gzip) chart library is only fetched when this view
// renders, not on sign-in, the hub, Split or Trips (Modern Web Guidance: performance, code-splitting).
import type { ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatCompactMoney, formatMoney } from "./lib";

// SVG attributes can't read CSS variables, so charts use mid-tones that read on both themes.
const CHART_ACCENT = "#3b82f6";
const CHART_MUTED = "#94a3b8";
const CHART_TICK = { fill: CHART_MUTED, fontSize: 12 };
const TOOLTIP_STYLE = {
  background: "var(--surface)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  color: "var(--text)",
  fontSize: 13,
};

type Props = {
  monthly: { month: string; amount: number }[];
  currentMonthLabel: string;
  byCategory: { name: string; value: number; color: string }[];
  total: number;
  shownLabel: string;
};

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

export default function ExpenseCharts({ monthly, currentMonthLabel, byCategory, total, shownLabel }: Props) {
  return (
    <section className="charts">
      <ChartPanel title="Monthly spend" note="All categories">
        {monthly.length ? (
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={monthly} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke={CHART_MUTED} strokeOpacity={0.2} />
              <XAxis dataKey="month" tick={CHART_TICK} tickLine={false} axisLine={false} interval="preserveStartEnd" />
              <YAxis tickFormatter={formatCompactMoney} tick={CHART_TICK} tickLine={false} axisLine={false} width={52} />
              <Tooltip
                cursor={{ fill: CHART_MUTED, fillOpacity: 0.12 }}
                contentStyle={TOOLTIP_STYLE}
                formatter={(value) => [formatMoney(Number(value)), "Spent"]}
              />
              <Bar dataKey="amount" radius={[6, 6, 0, 0]} maxBarSize={36}>
                {monthly.map((entry) => (
                  <Cell key={entry.month} fill={CHART_ACCENT} fillOpacity={entry.month === currentMonthLabel ? 1 : 0.6} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <p className="empty">Add an expense to see your monthly spend.</p>
        )}
      </ChartPanel>

      <ChartPanel title="Where it went" note={shownLabel}>
        {byCategory.length ? (
          <div className="donut-layout">
            <div className="donut">
              <ResponsiveContainer width="100%" height={180}>
                <PieChart>
                  <Pie
                    data={byCategory}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={58}
                    outerRadius={84}
                    paddingAngle={byCategory.length > 1 ? 2 : 0}
                    stroke="none"
                  >
                    {byCategory.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(value) => formatMoney(Number(value))} />
                </PieChart>
              </ResponsiveContainer>
              <div className="donut-center">
                <span>Total</span>
                <strong>{formatCompactMoney(total)}</strong>
              </div>
            </div>
            <ul className="legend-list">
              {byCategory.map((entry) => (
                <li key={entry.name}>
                  <span className="dot" style={{ backgroundColor: entry.color }} />
                  <span className="legend-name">{entry.name}</span>
                  <span className="legend-pct">{Math.round((entry.value / total) * 100)}%</span>
                  <strong>{formatMoney(entry.value)}</strong>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="empty">No spend in this view yet.</p>
        )}
      </ChartPanel>
    </section>
  );
}
