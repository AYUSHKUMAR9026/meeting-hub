/** A paraphrase label, never quotation marks or inferred ownership. */
export function speakerTitle(item: { title: string; statedBy?: readonly string[] }): string {
  const names = [...new Set((item.statedBy ?? []).map((n) => n.trim()).filter(Boolean))];
  return (names.length ? names.join(', ') + ': ' : '') + item.title;
}

export const defaultCategories = [
  { key: 'design', name: 'Design', color: '#7c3aed' },
  { key: 'engineering', name: 'Engineering', color: '#2563eb' },
  { key: 'product', name: 'Product', color: '#0891b2' },
  { key: 'marketing', name: 'Marketing', color: '#be185d' },
  { key: 'operations', name: 'Operations', color: '#a16207' },
  { key: 'other', name: 'Other', color: '#64748b' },
] as const;
export type CategoryVocabulary = readonly { key: string; name: string }[];
const clean = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const aliases: Record<string, string> = {
  ux: 'design',
  ui: 'design',
  userexperience: 'design',
  development: 'engineering',
  software: 'engineering',
  tech: 'engineering',
  technical: 'engineering',
  productmanagement: 'product',
  growth: 'marketing',
  ops: 'operations',
  operational: 'operations',
};
export function normalizeCategory(
  value: unknown,
  vocabulary: CategoryVocabulary = defaultCategories,
): string {
  const input = typeof value === 'string' ? clean(value) : '';
  const key = aliases[input] ?? input;
  return vocabulary.find((c) => clean(c.key) === key || clean(c.name) === input)?.key ?? 'other';
}

/** Evidence order determines name order; anonymous diarization labels are not display names. */
export function deriveStatedBy(
  citedIndexes: readonly number[],
  segments: readonly { idx: number; speakerId: string }[],
  speakers: readonly { id: string; displayName: string | null }[],
): string[] {
  const cited = new Set(citedIndexes);
  const names = new Map(speakers.map((s) => [s.id, s.displayName?.trim()]));
  return [
    ...new Set(
      [...segments]
        .sort((a, b) => a.idx - b.idx)
        .filter((s) => cited.has(s.idx))
        .map((s) => names.get(s.speakerId))
        .filter((n): n is string => !!n),
    ),
  ];
}
