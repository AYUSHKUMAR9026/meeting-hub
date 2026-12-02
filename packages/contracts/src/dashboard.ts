import { z } from 'zod';
export const categoryInputSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export const categorySchema = categoryInputSchema.extend({ key: z.string() });
export const categoriesSchema = z
  .object({ categories: z.array(categorySchema).max(12) })
  .meta({ id: 'WorkspaceCategories' });
export const categoryParamsSchema = z.object({
  wid: z.uuid(),
  key: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
});
export const dashboardItemSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  statedBy: z.array(z.string()),
  category: z.string().nullable(),
  meetingId: z.uuid(),
  status: z.string(),
  dueDate: z.string().nullable(),
  ownerName: z.string().nullable(),
});
export const weeklySummarySchema = z.object({
  week: z.iso.date(),
  bullets: z.array(z.string()).min(3).max(5),
  model: z.string(),
  aiGenerated: z.boolean(),
  pending: z.boolean(),
});
const metric = z.object({
  value: z.number(),
  change: z.number().nullable(),
  trend: z.array(z.object({ date: z.string(), value: z.number() })),
});
export const dashboardSchema = z
  .object({
    timezone: z.string(),
    today: z.iso.date(),
    from: z.iso.date(),
    to: z.iso.date(),
    status: z.enum(['On track', 'At risk', 'Behind']),
    statusRule: z.string(),
    kpis: z.object({ open: metric, completed: metric, overdue: metric, completionRate: metric }),
    categories: z.array(categorySchema.extend({ completed: z.number() })),
    activity: z.array(
      z.object({
        date: z.string(),
        created: z.number(),
        completed: z.number(),
        overdue: z.number().nullable(),
      }),
    ),
    members: z.array(
      z.object({ key: z.string(), name: z.string(), completed: z.number(), open: z.number() }),
    ),
    completed: z.array(dashboardItemSchema),
    overdue: z.array(dashboardItemSchema),
    dueSoon: z.array(dashboardItemSchema),
    decisions: z.array(dashboardItemSchema),
    meetings: z.array(
      z.object({ id: z.uuid(), title: z.string(), occurredAt: z.string(), live: z.boolean() }),
    ),
    pdfs: z.array(
      z.object({ id: z.uuid(), meetingId: z.uuid(), title: z.string(), createdAt: z.string() }),
    ),
    summary: weeklySummarySchema,
    truncated: z.boolean(),
  })
  .meta({ id: 'ProjectDashboard' });
export type ProjectDashboard = z.infer<typeof dashboardSchema>;
