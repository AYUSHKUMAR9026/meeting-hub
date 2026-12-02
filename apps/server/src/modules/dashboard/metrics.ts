import { bucketDate, localDate, shiftDate } from '../progress';

export const statusRule =
  'Behind: at least 30% of open work is overdue. At risk: at least 10% is overdue, or this week completed less than the previous week. Otherwise on track.';
export function projectStatus(
  open: number,
  overdue: number,
  completed: number,
  previous: number,
): 'On track' | 'At risk' | 'Behind' {
  const share = open ? overdue / open : 0;
  return share >= 0.3 ? 'Behind' : share >= 0.1 || completed < previous ? 'At risk' : 'On track';
}
export function weekRange(now: Date, timezone: string) {
  const today = localDate(now, timezone);
  const start = bucketDate(today, 'week');
  return {
    today,
    start,
    previousStart: shiftDate(start, -7),
    previousEnd: shiftDate(start, -1),
    end: shiftDate(start, 6),
  };
}
export interface SummaryStats {
  completed: number;
  overdue: number;
  open: number;
  dueSoon: number;
}
export function templateSummary(stats: SummaryStats) {
  return [
    `${stats.completed} action items were completed last week.`,
    `${stats.overdue} action items are overdue and need attention.`,
    `${stats.open} action items remain open; ${stats.dueSoon} are due in the next seven days.`,
  ];
}
/** Numeric facts have to match their named metric, rather than just any allowed number. */
export function validSummary(bullets: string[], stats: SummaryStats): boolean {
  if (bullets.length < 3 || bullets.length > 5) return false;
  const expected = new Map([
    ['completed', stats.completed],
    ['overdue', stats.overdue],
    ['open', stats.open],
    ['dueSoon', stats.dueSoon],
  ]);
  const seen = new Set<string>();
  return (
    bullets.every((bullet) => {
      // AI can paraphrase the fixed fact clauses; item titles are kept outside numeric clauses.
      const facts = [...bullet.matchAll(/\b(completed|overdue|open|dueSoon)=(\d+)\b/g)];
      let rest = bullet;
      for (const fact of facts) {
        if (expected.get(fact[1]!) !== Number(fact[2])) return false;
        seen.add(fact[1]!);
        rest = rest.replace(fact[0], '');
      }
      return (
        facts.length > 0 &&
        !/\p{N}|\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion|percent|half|quarter|dozen|twice|double|triple)\b/iu.test(
          rest,
        )
      );
    }) && seen.size === expected.size
  );
}
export function displaySummary(bullets: string[]) {
  return bullets.map((b) =>
    b.replace(
      /\b(completed|overdue|open|dueSoon)=(\d+)\b/g,
      (_, key: string, value: string) => `${value} ${key === 'dueSoon' ? 'due soon' : key}`,
    ),
  );
}
