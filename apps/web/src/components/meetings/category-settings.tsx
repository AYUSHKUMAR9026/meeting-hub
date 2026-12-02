'use client';
import { useState, type FormEvent } from 'react';
import { useCan, useWorkspace } from '@/components/app/workspace-context';
import { Button } from '@/components/ui/button';
import { useApiQuery } from '@/hooks/use-api-query';
import { api, problemMessage } from '@/lib/api/client';
import { formValue } from '@/lib/form';

export function useCategories() {
  const workspace = useWorkspace();
  return useApiQuery(`categories:${workspace.id}`, () =>
    api.GET('/v1/workspaces/{wid}/categories', { params: { path: { wid: workspace.id } } }),
  );
}
export function CategorySelect({ defaultValue }: { defaultValue?: string | null }) {
  const query = useCategories();
  if (query.state.status === 'loading')
    return (
      <>
        <input type="hidden" name="category" value={defaultValue ?? ''} />
        <p className="text-sm">Loading categories…</p>
      </>
    );
  if (query.state.status === 'error')
    return (
      <>
        <input type="hidden" name="category" value={defaultValue ?? ''} />
        <p role="alert">Could not load categories. Your existing category will be preserved.</p>
      </>
    );
  return (
    <label className="grid gap-1 text-sm">
      Category
      <select
        name="category"
        className="rounded border p-2"
        defaultValue={defaultValue ?? ''}
        aria-label="Category"
      >
        <option value="">Uncategorized</option>
        {query.state.data.categories.map((c) => (
          <option key={c.key} value={c.key}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function CategorySettings() {
  const workspace = useWorkspace(),
    can = useCan();
  const query = useApiQuery(`category-settings:${workspace.id}`, () =>
    api.GET('/v1/workspaces/{wid}/categories', { params: { path: { wid: workspace.id } } }),
  );
  const [error, setError] = useState<string>(),
    [pending, setPending] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>, key?: string) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = { name: formValue(form, 'name'), color: formValue(form, 'color') };
    setPending(true);
    setError(undefined);
    try {
      const result = key
        ? await api.PATCH('/v1/workspaces/{wid}/categories/{key}', {
            params: { path: { wid: workspace.id, key } },
            body,
          })
        : await api.POST('/v1/workspaces/{wid}/categories', {
            params: { path: { wid: workspace.id } },
            body,
          });
      if (result.error) setError(problemMessage(result.error, 'Could not save category.'));
      else query.reload();
    } catch {
      setError('Could not save category.');
    } finally {
      setPending(false);
    }
  }
  async function remove(key: string) {
    setPending(true);
    setError(undefined);
    try {
      const result = await api.DELETE('/v1/workspaces/{wid}/categories/{key}', {
        params: { path: { wid: workspace.id, key } },
      });
      if (result.error) setError(problemMessage(result.error, 'Could not delete category.'));
      else query.reload();
    } catch {
      setError('Could not delete category.');
    } finally {
      setPending(false);
    }
  }
  return (
    <section aria-label="Item categories" className="my-5 grid gap-3 rounded-lg border p-4">
      <h2 className="font-semibold">Item categories</h2>
      <p className="text-sm text-muted-foreground">
        Up to twelve shared categories. Renaming preserves item assignments. Deleting moves items to
        Other.
      </p>
      {query.state.status === 'error' && <p role="alert">Could not load categories.</p>}
      {query.state.status === 'ok' &&
        query.state.data.categories.map((c) => (
          <form
            key={`${c.key}:${c.name}:${c.color}`}
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => void save(e, c.key)}
          >
            <input
              name="name"
              aria-label={`Category name: ${c.name}`}
              defaultValue={c.name}
              required
              maxLength={40}
              disabled={!can('workspace.update') || pending}
              className="rounded border p-2"
            />
            <input
              name="color"
              type="color"
              aria-label={`Category color: ${c.name}`}
              defaultValue={c.color}
              disabled={!can('workspace.update') || pending}
            />
            {can('workspace.update') && (
              <>
                <Button disabled={pending} variant="outline" type="submit">
                  Save {c.name}
                </Button>
                {c.key !== 'other' && (
                  <Button
                    disabled={pending}
                    variant="ghost"
                    type="button"
                    onClick={() => void remove(c.key)}
                  >
                    Delete {c.name}
                  </Button>
                )}
              </>
            )}
          </form>
        ))}
      {can('workspace.update') && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => void save(e)}>
          <input
            name="name"
            aria-label="New category name"
            placeholder="New category"
            maxLength={40}
            required
            className="rounded border p-2"
          />
          <input name="color" type="color" aria-label="New category color" defaultValue="#64748b" />
          <Button disabled={pending} type="submit" variant="outline">
            Add category
          </Button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
