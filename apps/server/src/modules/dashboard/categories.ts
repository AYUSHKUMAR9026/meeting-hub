import { defaultCategories, normalizeCategory } from '@meeting-hub/contracts';
import {
  and,
  eq,
  workspaceCategories,
  workspaceSettings,
  actionItems,
  decisions,
} from '@meeting-hub/db';
import type { Database } from '../../lib/db';
import { BadRequestError, ConflictError, NotFoundError } from '../../lib/errors';
import { authorize, type WorkspaceActor } from '../auth';

export class CategoryService {
  constructor(private readonly db: Database) {}
  async list(actor: WorkspaceActor) {
    authorize(actor, 'workspace.read');
    const categories = await this.db
      .select({
        key: workspaceCategories.key,
        name: workspaceCategories.name,
        color: workspaceCategories.color,
      })
      .from(workspaceCategories)
      .where(eq(workspaceCategories.workspaceId, actor.workspaceId));
    return { categories: categories.length ? categories : [...defaultCategories] };
  }
  async save(actor: WorkspaceActor, input: { name: string; color: string }, key?: string) {
    authorize(actor, 'workspace.update');
    return this.db.transaction(async (tx) => {
      // Lock the settings row so concurrent creation cannot exceed the vocabulary bound.
      await tx
        .select()
        .from(workspaceSettings)
        .where(eq(workspaceSettings.workspaceId, actor.workspaceId))
        .for('update');
      const existing = await tx
        .select()
        .from(workspaceCategories)
        .where(eq(workspaceCategories.workspaceId, actor.workspaceId));
      if (!key && existing.length >= 12)
        throw new BadRequestError('Use at most twelve categories.');
      const normalized = normalizeCategory(input.name, existing);
      if (key && normalized !== 'other' && normalized !== key)
        throw new ConflictError('CATEGORY_EXISTS', 'Use the existing matching category.');
      const newKey =
        key ??
        (normalized !== 'other' || input.name.trim().toLowerCase() === 'other'
          ? normalized
          : input.name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-|-$/g, ''));
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(newKey))
        throw new BadRequestError('Use a short category name beginning with a letter.');
      if (key && !existing.some((c) => c.key === key))
        throw new NotFoundError('Category not found');
      if (
        existing.some((c) => c.name.toLowerCase() === input.name.toLowerCase() && c.key !== key) ||
        (!key && existing.some((c) => c.key === newKey))
      )
        throw new ConflictError('CATEGORY_EXISTS', 'A matching category already exists.');
      await tx
        .insert(workspaceCategories)
        .values({ ...input, key: newKey, workspaceId: actor.workspaceId })
        .onConflictDoUpdate({
          target: [workspaceCategories.workspaceId, workspaceCategories.key],
          set: input,
        });
      return { ...input, key: newKey };
    });
  }
  async remove(actor: WorkspaceActor, key: string) {
    authorize(actor, 'workspace.update');
    if (key === 'other') throw new BadRequestError('The Other fallback category is required.');
    await this.db.transaction(async (tx) => {
      const scope = and(
        eq(workspaceCategories.workspaceId, actor.workspaceId),
        eq(workspaceCategories.key, key),
      );
      const rows = await tx
        .delete(workspaceCategories)
        .where(scope)
        .returning({ key: workspaceCategories.key });
      if (!rows.length) throw new NotFoundError('Category not found');
      for (const table of [actionItems, decisions])
        await tx
          .update(table)
          .set({ category: 'other' })
          .where(and(eq(table.workspaceId, actor.workspaceId), eq(table.category, key)));
    });
  }
}
