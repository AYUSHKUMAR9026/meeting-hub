'use client';
import { useState } from 'react';
import { authClient } from '@/lib/auth-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
export default function AccountPage() {
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  return (
    <main className="mx-auto grid max-w-xl gap-4 p-8">
      <h1 className="text-2xl font-semibold">Delete account</h1>
      <p>
        Transfer ownership or delete your workspaces first. Your account and sessions will be
        removed. Content you contributed to other workspaces remains with those workspaces.
      </p>
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void authClient
            .deleteUser({ password, callbackURL: '/sign-in' })
            .then(({ error }) => {
              setPassword('');
              setMessage(
                error?.message ??
                  'Account deletion requested. Check your email if confirmation is required.',
              );
            })
            .catch(() => setMessage('Account deletion failed. Try signing in again.'));
        }}
      >
        <label htmlFor="delete-password">Confirm your password</label>
        <Input
          id="delete-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <Button variant="destructive" type="submit">
          Permanently delete my account
        </Button>
      </form>
      {message && <p role="status">{message}</p>}
      <a href="/privacy">Privacy policy</a>
      <a href="/terms">Terms</a>
    </main>
  );
}
