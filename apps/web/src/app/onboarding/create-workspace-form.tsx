'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useRef, useState, useSyncExternalStore } from 'react';

import { FormError, FormField } from '@/components/app/form-field';
import { Button } from '@/components/ui/button';
import { api, problemMessage } from '@/lib/api/client';
import { formValue } from '@/lib/form';

const subscribeToHydration = () => () => {};

export function CreateWorkspaceForm({ onboarding = true }: { onboarding?: boolean }) {
  const router = useRouter();
  const submitting = useRef(false);
  const idempotencyKey = useRef<string | null>(null);
  const [existingUrl, setExistingUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const hydrated = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    idempotencyKey.current ??= crypto.randomUUID();
    setPending(true);
    setError(null);
    const name = formValue(new FormData(event.currentTarget), 'name');
    try {
      const { data, error: apiError } = await api.POST('/v1/workspaces', {
        headers: { 'Idempotency-Key': idempotencyKey.current },
        body: { name, onboarding, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      });
      if (data) {
        router.push(`/w/${data.slug}`);
        router.refresh();
        return;
      }
      setError(problemMessage(apiError, 'Could not create the workspace.'));
      setExistingUrl(apiError?.workspaceUrl ?? null);
    } catch {
      setError('Could not create the workspace. Please retry.');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="grid gap-4">
      <FormField
        id="name"
        label="Workspace name"
        placeholder="Acme Inc."
        required
        maxLength={80}
        autoFocus
      />
      <FormError message={error} />
      {existingUrl && <Link href={existingUrl}>Open existing workspace</Link>}
      <Button type="submit" disabled={pending || !hydrated}>
        {pending ? 'Creating…' : 'Create workspace'}
      </Button>
    </form>
  );
}
