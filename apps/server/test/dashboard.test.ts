import { describe, expect, it } from 'vitest';
import { deriveStatedBy, normalizeCategory, speakerTitle } from '@meeting-hub/contracts';
import {
  projectStatus,
  weekRange,
  validSummary,
  templateSummary,
} from '../src/modules/dashboard/metrics';

describe('project dashboard rules', () => {
  it('uses overdue thresholds and a comparable completion trend', () => {
    expect(projectStatus(0, 0, 0, 0)).toBe('On track');
    expect(projectStatus(10, 1, 5, 5)).toBe('At risk');
    expect(projectStatus(10, 3, 5, 1)).toBe('Behind');
    expect(projectStatus(10, 0, 2, 3)).toBe('At risk');
  });
  it('uses workspace Monday boundaries across DST and UTC midnight', () => {
    expect(weekRange(new Date('2026-03-09T00:30:00Z'), 'America/New_York').start).toBe(
      '2026-03-02',
    );
    expect(weekRange(new Date('2026-03-09T00:30:00Z'), 'Asia/Kolkata').start).toBe('2026-03-09');
    expect(weekRange(new Date('2026-11-02T04:30:00Z'), 'America/New_York').previousEnd).toBe(
      '2026-10-25',
    );
  });
  it('merges near duplicate categories and unknown values fall back to Other', () => {
    expect(normalizeCategory(' UX ')).toBe('design');
    expect(normalizeCategory('Development')).toBe('engineering');
    expect(normalizeCategory('unknown')).toBe('other');
    expect(
      normalizeCategory('Interface', [
        { key: 'design', name: 'Interface' },
        { key: 'other', name: 'Other' },
      ]),
    ).toBe('design');
  });
  it('derives speakers in evidence order, deduplicates, and leaves unknown speakers empty', () => {
    const segments = [
      { idx: 2, speakerId: 'b' },
      { idx: 0, speakerId: 'a' },
      { idx: 1, speakerId: 'a' },
    ];
    const speakers = [
      { id: 'a', displayName: 'Ayush' },
      { id: 'b', displayName: 'Priya' },
    ];
    expect(deriveStatedBy([2, 1, 0, 999], segments, speakers)).toEqual(['Ayush', 'Priya']);
    expect(deriveStatedBy([0], segments, [{ id: 'a', displayName: null }])).toEqual([]);
    expect(deriveStatedBy([], segments, speakers)).toEqual([]);
  });
  it('validates numbers against the named fact and rejects extra numeric claims', () => {
    const stats = { completed: 3, overdue: 2, open: 5, dueSoon: 1 };
    const bullets = [
      'completed=3 last week.',
      'overdue=2 need attention.',
      'open=5 remain; dueSoon=1 next.',
    ];
    expect(validSummary(bullets, stats)).toBe(true);
    expect(
      validSummary(
        bullets.map((b) => b.replace('completed=3', 'completed=2')),
        stats,
      ),
    ).toBe(false);
    expect(validSummary([...bullets, 'Another 9 items.'], stats)).toBe(false);
    expect(
      validSummary(
        bullets.map((b) => b + ' two blockers.'),
        stats,
      ),
    ).toBe(false);
    expect(templateSummary(stats).length === 3).toBe(true);
  });
  it('formats PDF paraphrases with and without speaker prefixes, separately from ownership', () => {
    expect(speakerTitle({ title: 'Fix the header', statedBy: ['Ayush', 'Priya'] })).toBe(
      'Ayush, Priya: Fix the header',
    );
    expect(speakerTitle({ title: 'Fix the header' })).toBe('Fix the header');
  });
});
