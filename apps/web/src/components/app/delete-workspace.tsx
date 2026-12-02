'use client';

import { type FormEvent, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useWorkspace } from './workspace-context';
import { FormError, FormField } from './form-field';
import { Button } from '@/components/ui/button';
import { api, problemMessage } from '@/lib/api/client';

export function DeleteWorkspace() {
  const workspace = useWorkspace();
  const router = useRouter();
  const submitting = useRef(false);
  const [confirmation, setConfirmation] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (workspace.role !== 'owner') return null;
  async function remove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || confirmation !== workspace.name) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      const { error: apiError } = await api.DELETE('/v1/workspaces/{wid}', {
        params: { path: { wid: workspace.id } },
        body: { confirmation },
      });
      if (apiError) {
        setError(problemMessage(apiError, 'Could not delete workspace.'));
        return;
      }
      router.replace('/');
      router.refresh();
    } catch {
      setError('Could not delete workspace. Please retry.');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  return (
    <section className="mt-8 grid max-w-lg gap-3 border-t pt-6">
      <h2 className="font-semibold">Delete workspace</h2>
      <p>
        This permanently deletes all meetings, recordings, PDFs, invitations, share links and
        snapshots. Type <strong>{workspace.name}</strong> to confirm.
      </p>
      <form onSubmit={(event) => void remove(event)} className="grid gap-3">
        <FormField
          id="delete-confirmation"
          label="Workspace name to confirm deletion"
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          disabled={pending}
        />
        <FormError message={error} />
        <Button
          type="submit"
          variant="destructive"
          disabled={pending || confirmation !== workspace.name}
        >
          {pending ? 'Deleting?' : 'Delete workspace'}
        </Button>
      </form>
    </section>
  );
}
