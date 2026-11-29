'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { FormError } from '@/components/app/form-field';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiQuery } from '@/hooks/use-api-query';
import { api, problemMessage } from '@/lib/api/client';
import { authClient } from '@/lib/auth-client';

export function AcceptInvitation({ id, email }: { id: string; email: string }) {
  const router = useRouter();
  const { state } = useApiQuery(`invitation:${id}`, () =>
    api.GET('/v1/invitations/{id}', { params: { path: { id } } }),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function switchAccount() {
    await authClient.signOut();
    router.push(`/sign-in?returnTo=${encodeURIComponent(`/accept-invitation/${id}`)}`);
    router.refresh();
  }

  if (state.status === 'loading') {
    return (
      <div className="grid gap-3" aria-busy="true">
        <Skeleton className="h-5 w-3/4" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className="grid gap-4">
        <FormError
          message={
            state.httpStatus === 404
              ? `This invitation isn't available for ${email}. Sign in or create an account with the email address that received the invitation. If you're already using that address, ask the owner for the latest invitation link.`
              : problemMessage(state.error, 'Could not load the invitation.')
          }
        />
        <p className="text-sm">Signed in as {email}.</p>
        <Button variant="outline" onClick={() => void switchAccount()}>
          Sign in with a different account
        </Button>
      </div>
    );
  }

  const invitation = state.data;

  async function accept() {
    setPending(true);
    setError(null);
    const { data, error: apiError } = await api.POST('/v1/invitations/{id}/accept', {
      params: { path: { id } },
    });
    if (data) {
      router.push(`/w/${data.workspace.slug}`);
      router.refresh();
      return;
    }
    setPending(false);
    setError(problemMessage(apiError, 'Could not accept the invitation.'));
  }

  return (
    <div className="grid gap-4">
      <p className="text-sm">Signed in as {email}.</p>
      <p className="text-sm">
        <strong>{invitation.inviterEmail}</strong> invited you to join{' '}
        <strong>{invitation.workspaceName}</strong> as <strong>{invitation.role}</strong>.
      </p>
      {invitation.meetings.map((m) => (
        <article key={m.id} className="rounded border p-3">
          <strong>{m.title}</strong>
          <p>{m.dateTime}</p>
          <p>You will be added to this meeting when you accept.</p>
        </article>
      ))}
      <p>Invitation status: {invitation.status === 'rejected' ? 'declined' : invitation.status}</p>
      <Button
        variant="outline"
        disabled={pending || invitation.status !== 'pending'}
        onClick={() => {
          setPending(true);
          void api.POST('/v1/invitations/{id}/decline', { params: { path: { id } } }).then((r) => {
            if (r.response.ok) router.push('/');
            else {
              setError(problemMessage(r.error));
              setPending(false);
            }
          });
        }}
      >
        Decline invitation
      </Button>
      <FormError message={error} />
      <Button onClick={() => void accept()} disabled={pending}>
        {pending ? 'Joining…' : `Join ${invitation.workspaceName}`}
      </Button>
    </div>
  );
}
