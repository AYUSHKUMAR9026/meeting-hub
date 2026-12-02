import { describe, expect, it } from 'vitest';
import { duplicatePlan, type DuplicateRow } from '../src/modules/workspaces/duplicates';
import { normalizedWorkspaceName } from '../src/modules/workspaces/lifecycle';

const row = (id: string, extra: Partial<DuplicateRow> = {}): DuplicateRow => ({
  id,
  name: ' Project ',
  userId: 'owner',
  role: 'owner',
  createdAt: new Date(Number(id) * 1000),
  memberCount: 1,
  meetingCount: 0,
  pdfCount: 0,
  ...extra,
});
describe('workspace duplicate dry-run plan', () => {
  it('normalizes case, tabs, newlines and repeated spaces', () => {
    expect(normalizedWorkspaceName('  ABcd\t Project\n ')).toBe('abcd project');
  });
  it('keeps oldest even when it is empty; never selects meetings or other members', () => {
    const input = [row('4', { memberCount: 2 }), row('2'), row('1'), row('3', { meetingCount: 1 })];
    const plan = duplicatePlan(input)[0]!;
    expect(plan.map((r) => [r.id, r.wouldDelete])).toEqual([
      ['1', false],
      ['2', true],
      ['3', false],
      ['4', false],
    ]);
    expect(input).toHaveLength(4); // planning is read-only
  });
  it('never groups independent users or unique names together', () => {
    expect(duplicatePlan([row('1'), row('2', { userId: 'other' })])).toEqual([]);
  });
  it('uses a stable oldest rule when timestamps tie', () => {
    const sameTime = new Date(0);
    expect(
      duplicatePlan([row('2', { createdAt: sameTime }), row('1', { createdAt: sameTime })])[0]!
        .filter((r) => r.wouldDelete)
        .map((r) => r.id),
    ).toEqual(['2']);
  });
  it('uses database ordering to preserve sub-millisecond creation times', () => {
    const sameTime = new Date(0);
    const plan = duplicatePlan([
      row('1', { createdAt: sameTime, creationOrder: 2 }),
      row('2', { createdAt: sameTime, creationOrder: 1 }),
    ])[0]!;
    expect(plan.filter((r) => r.wouldDelete).map((r) => r.id)).toEqual(['1']);
  });
});
