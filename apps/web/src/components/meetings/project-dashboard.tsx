'use client';

import { speakerTitle, type ProjectDashboard } from '@meeting-hub/contracts';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useWorkspace } from '@/components/app/workspace-context';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiQuery } from '@/hooks/use-api-query';
import { api, problemMessage } from '@/lib/api/client';

function Panel({
  title,
  children,
  label = title,
}: {
  title: string;
  children: ReactNode;
  label?: string;
}) {
  return (
    <section
      aria-label={label}
      className="min-w-0 break-inside-avoid rounded-xl border bg-card p-5 shadow-sm"
    >
      <h2 className="mb-4 text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}
function DataTable({
  label,
  headings,
  rows,
}: {
  label: string;
  headings: string[];
  rows: ReactNode[][];
}) {
  const table = (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{label}</caption>
        <thead>
          <tr>
            {headings.map((h) => (
              <th key={h} scope="col" className="border-b p-2">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((v, j) => (
                <td key={j} className="border-b p-2">
                  {v ?? 'No observation'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <>
      <details className="mt-3 print:hidden">
        <summary className="cursor-pointer text-sm underline">
          View {label.toLowerCase()} data table
        </summary>
        {table}
      </details>
      <div className="hidden print:block">{table}</div>
    </>
  );
}
function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}
function ItemList({
  title,
  items,
  base,
  more,
}: {
  title: string;
  items: ProjectDashboard['completed'];
  base: string;
  more: string;
}) {
  return (
    <Panel title={title}>
      {items.length ? (
        <ul className="grid gap-3">
          {items.map((item) => (
            <li key={item.id} className="border-b pb-3 last:border-0">
              <Link
                className="font-medium underline underline-offset-4"
                href={`${base}/m/${item.meetingId}`}
              >
                {speakerTitle(item)}
              </Link>
              {item.ownerName && (
                <p className="mt-1 text-sm text-muted-foreground">
                  Owner: {item.ownerName}
                  {item.dueDate ? ` · Due ${item.dueDate}` : ''}
                </p>
              )}
              <a
                className="mt-1 inline-block text-sm underline"
                href={`/v1/meetings/${item.meetingId}/pdf`}
              >
                PDF
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>
          No items to show.{' '}
          <Link className="underline" href={`${base}/meetings/new`}>
            Hold your first meeting
          </Link>{' '}
          to capture decisions and next steps.
        </Empty>
      )}
      <Link className="mt-3 inline-block text-sm underline" href={`${base}/${more}`}>
        View tracker
      </Link>
    </Panel>
  );
}

export function ProjectDashboardView() {
  const workspace = useWorkspace();
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: workspace.settings.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const start = new Date(`${today}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 6);
  const [from, setFrom] = useState(start.toISOString().slice(0, 10));
  const [to, setTo] = useState(today);
  const [bucket, setBucket] = useState<'day' | 'week'>('day');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string>();
  const valid = !!from && !!to && from <= to && Date.parse(to) - Date.parse(from) < 366 * 86400000;
  const query = useApiQuery<ProjectDashboard>(
    JSON.stringify([workspace.id, from, to, bucket]),
    () =>
      api.GET('/v1/workspaces/{wid}/dashboard', {
        params: { path: { wid: workspace.id }, query: valid ? { from, to, bucket } : {} },
      }),
  );
  useEffect(() => {
    const timer = setInterval(query.reload, 30000);
    return () => clearInterval(timer);
  }, [query.reload]);
  const data = query.state.status === 'ok' ? query.state.data : null;
  const base = `/w/${workspace.slug}`;
  async function refreshSummary() {
    setRefreshing(true);
    setRefreshError(undefined);
    try {
      const result = await api.POST('/v1/workspaces/{wid}/dashboard/summary/refresh', {
        params: { path: { wid: workspace.id } },
      });
      if (result.error)
        setRefreshError(problemMessage(result.error, 'Could not refresh the weekly summary.'));
      else query.reload();
    } catch {
      setRefreshError('Could not refresh the weekly summary. Try again.');
    } finally {
      setRefreshing(false);
    }
  }
  return (
    <div className="grid gap-6" aria-busy={query.state.status === 'loading'}>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{workspace.name}</h1>
          {data && (
            <p className="mt-2 text-sm">
              <strong>{data.status}</strong> ·{' '}
              <span
                tabIndex={0}
                title={data.statusRule}
                aria-label={`Status rule: ${data.statusRule}`}
                className="cursor-help underline decoration-dotted"
              >
                How this is calculated
              </span>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <label className="text-sm">
            From{' '}
            <input
              aria-label="From"
              className="rounded-md border p-2"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label className="text-sm">
            To{' '}
            <input
              aria-label="To"
              className="rounded-md border p-2"
              type="date"
              value={to}
              max={today}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <label className="text-sm">
            Group by{' '}
            <select
              aria-label="Group by"
              className="rounded-md border p-2"
              value={bucket}
              onChange={(e) => setBucket(e.target.value === 'week' ? 'week' : 'day')}
            >
              <option value="day">Day</option>
              <option value="week">Week</option>
            </select>
          </label>
        </div>
      </header>
      <p className="text-xs text-muted-foreground">
        <span data-testid="my-role">{workspace.role}</span> · {workspace.settings.timezone} ·
        Default range: last 7 days. KPIs show current work and the current Monday-start week; charts
        use the selected period.
      </p>
      {!valid && <p role="alert">Choose an ordered range of at most 366 days.</p>}
      {query.state.status === 'loading' && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32 w-full" />
          ))}
        </div>
      )}
      {query.state.status === 'error' && (
        <div role="alert">
          {problemMessage(query.state.error, 'Could not load the dashboard.')}{' '}
          <Button variant="outline" onClick={query.reload}>
            Try again
          </Button>
        </div>
      )}
      {data && valid && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {(['open', 'completed', 'overdue', 'completionRate'] as const).map((key) => {
              const metric = data.kpis[key],
                label = {
                  open: 'Open',
                  completed: 'Completed this week',
                  overdue: 'Overdue',
                  completionRate: 'Completion rate',
                }[key];
              return (
                <Panel key={key} title={label} label={`${label} KPI`}>
                  <Link
                    className="text-3xl font-semibold tabular-nums"
                    href={`${base}/action-items?status=${key === 'completed' ? 'done' : 'open'}${key === 'overdue' ? '&overdue=true' : ''}`}
                  >
                    {metric.value}
                    {key === 'completionRate' ? '%' : ''}
                  </Link>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {metric.change === null
                      ? 'Previous week: no observation'
                      : `${metric.change > 0 ? '+' : ''}${metric.change}${key === 'completionRate' ? ' pp' : ''} vs previous week${key === 'completed' ? ' to this weekday' : ''}`}
                  </p>
                  {metric.trend.length > 1 ? (
                    <div className="h-10 print:hidden" aria-hidden="true">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={metric.trend}>
                          <Line
                            dataKey="value"
                            stroke="#475569"
                            strokeWidth={2}
                            dot={false}
                            isAnimationActive={false}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Trend appears as observations accumulate.
                    </p>
                  )}
                  <DataTable
                    label={`${label} trend`}
                    headings={['Date', label]}
                    rows={metric.trend.map((p) => [p.date, p.value])}
                  />
                </Panel>
              );
            })}
          </div>
          <Panel title="Last week at a glance">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Week of {data.summary.week} ·{' '}
                {data.summary.aiGenerated ? 'AI-generated' : 'Template summary'}
                {data.summary.pending ? ' · Update pending' : ''}
              </p>
              <Button
                className="print:hidden"
                variant="outline"
                disabled={refreshing}
                onClick={() => void refreshSummary()}
              >
                {refreshing ? 'Refreshing…' : 'Refresh summary'}
              </Button>
            </div>
            <ul className="list-disc space-y-2 pl-5 text-sm">
              {data.summary.bullets.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">
              Completed work is from last week. Overdue, open and next steps reflect current work.
            </p>
            {refreshError && <p role="alert">{refreshError}</p>}
          </Panel>
          <div className="grid gap-6 lg:grid-cols-2">
            <Charts data={data} />
            <ItemList
              title="Completed this week"
              items={data.completed}
              base={base}
              more="action-items?status=done"
            />
            <ItemList
              title="Overdue action items"
              items={data.overdue}
              base={base}
              more="action-items?status=open&overdue=true"
            />
            <ItemList
              title="Due soon"
              items={data.dueSoon}
              base={base}
              more={`action-items?status=open&dueFrom=${data.today}`}
            />
            <ItemList
              title="Recent decisions"
              items={data.decisions}
              base={base}
              more="decisions"
            />
            <Panel title="Upcoming and live meetings">
              {data.meetings.length ? (
                <ul className="grid gap-3">
                  {data.meetings.map((m) => (
                    <li key={m.id}>
                      <Link className="font-medium underline" href={`${base}/m/${m.id}`}>
                        {m.title}
                      </Link>
                      <p className="text-sm">
                        {m.live
                          ? 'Live now'
                          : new Date(m.occurredAt).toLocaleString(undefined, {
                              timeZone: data.timezone,
                            })}
                      </p>
                      <Link className="text-sm underline" href={`${base}/m/${m.id}/room`}>
                        Join meeting
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>
                  No upcoming meetings.{' '}
                  <Link className="underline" href={`${base}/meetings/new`}>
                    Hold your first meeting
                  </Link>
                  .
                </Empty>
              )}
            </Panel>
            <Panel title="Latest PDFs">
              {data.pdfs.length ? (
                <ul className="grid gap-3">
                  {data.pdfs.map((f) => (
                    <li key={f.id}>
                      <a
                        className="underline"
                        href={`/v1/meetings/${f.meetingId}/pdf?fileId=${f.id}`}
                      >
                        {f.title} — PDF
                      </a>
                      <p className="text-xs text-muted-foreground">
                        {new Date(f.createdAt).toLocaleString(undefined, {
                          timeZone: data.timezone,
                        })}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>Saved meeting PDFs will appear here after processing.</Empty>
              )}
            </Panel>
          </div>
          {data.truncated && (
            <p className="text-sm">
              Lists are limited to the first twenty items. Open the trackers for the full project.
            </p>
          )}
          <div className="flex flex-wrap gap-4 text-sm print:hidden">
            <a
              className="underline"
              href={`/v1/workspaces/${workspace.id}/progress/export?${new URLSearchParams({ from, to, bucket })}`}
            >
              Export snapshot history CSV
            </a>
            <Link className="underline" href={`${base}/meetings`}>
              All meetings
            </Link>
            <Link className="underline" href={`${base}/meetings/new`}>
              Hold your first meeting
            </Link>
          </div>
        </>
      )}
    </div>
  );
}

function Charts({ data }: { data: ProjectDashboard }) {
  const chart = 'h-64 w-full print:hidden';
  return (
    <>
      <Panel title="Completed work by category">
        {data.categories.some((c) => c.completed > 0) ? (
          <div className={chart} aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={data.categories.filter((c) => c.completed > 0)}
                  dataKey="completed"
                  nameKey="name"
                  innerRadius="40%"
                  outerRadius="65%"
                  label={({ name, value }) => `${name}: ${value}`}
                  isAnimationActive={false}
                >
                  {data.categories
                    .filter((c) => c.completed > 0)
                    .map((c) => (
                      <Cell key={c.key} fill={c.color} />
                    ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <Empty>No completed work in this period. Completed action items will appear here.</Empty>
        )}
        <DataTable
          label="Completed work by category"
          headings={['Category', 'Completed']}
          rows={data.categories.map((c) => [c.name, c.completed])}
        />
      </Panel>
      <Panel title="Work over time">
        <div className={chart} aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data.activity}>
              <defs>
                <pattern id="created-pattern" width="5" height="5" patternUnits="userSpaceOnUse">
                  <rect width="5" height="5" fill="#cbd5e1" />
                  <path d="M0 5L5 0" stroke="#475569" />
                </pattern>
              </defs>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="date" tick={{ fontSize: 10 }} />
              <YAxis allowDecimals={false} />
              <Tooltip />
              <Legend />
              <Bar name="Completed" dataKey="completed" fill="#334155" />
              <Bar name="Created" dataKey="created" fill="url(#created-pattern)" />
              <Bar
                name="Overdue (observed)"
                dataKey="overdue"
                fill="#fff"
                stroke="#a16207"
                strokeWidth={2}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <Empty>
          Missing overdue observations remain blank. Legacy completion dates without evidence are
          excluded.
        </Empty>
        <DataTable
          label="Work over time"
          headings={['Date', 'Completed', 'Created', 'Overdue']}
          rows={data.activity.map((p) => [p.date, p.completed, p.created, p.overdue])}
        />
      </Panel>
      <Panel title="Work by team member">
        {data.members.length ? (
          <div className={chart} aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart layout="vertical" data={data.members.slice(0, 12)} margin={{ left: 15 }}>
                <XAxis type="number" allowDecimals={false} />
                <YAxis type="category" dataKey="name" width={95} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar name="Completed in period" dataKey="completed" fill="#334155" />
                <Bar name="Open now" dataKey="open" fill="#fff" stroke="#475569" strokeWidth={2} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <Empty>No team work yet. Assign owners to action items after your first meeting.</Empty>
        )}
        {data.members.length > 12 && (
          <Empty>
            Chart shows the first twelve members; the table includes all returned members.
          </Empty>
        )}
        <DataTable
          label="Work by team member"
          headings={['Member', 'Completed in period', 'Open now']}
          rows={data.members.map((m) => [m.name, m.completed, m.open])}
        />
      </Panel>
    </>
  );
}
