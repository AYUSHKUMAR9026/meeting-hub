'use client';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';

type Capacity = {
  live: boolean;
  busy: boolean;
  waiting: boolean;
  maxRooms: number;
  maxParticipants: number;
  monthlyMinutes: number;
  maxUploadBytes: number;
};
export function ServerCapacity({ id, processing = false }: { id: string; processing?: boolean }) {
  const [state, setState] = useState<Capacity>();
  const [error, setError] = useState('');
  useEffect(() => {
    const refresh = async () => {
      const response = await fetch(`/v1/meetings/${id}/capacity`);
      if (response.ok) setState((await response.json()) as Capacity);
    };
    void refresh().catch(() => {});
    const timer = setInterval(() => {
      void refresh().catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [id]);
  if (!state) return null;
  return (
    <section className="grid gap-2 rounded border p-3" aria-live="polite">
      <p className="text-sm text-muted-foreground">
        Server limits: {state.maxRooms} room(s), {state.maxParticipants} participants per room.
        Workspace allowance: {state.monthlyMinutes} minutes/month. Upload limit:{' '}
        {Math.floor(state.maxUploadBytes / 1048576)} MiB.
      </p>
      {state.live && processing && (
        <p role="status">Waiting for the server to finish a live call</p>
      )}
      {state.busy && !processing && (
        <>
          <p>The server is busy with another meeting. Try again in a few minutes</p>
          {state.waiting ? (
            <p>You are on the waiting list. Keep this page open for availability.</p>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                void fetch(`/v1/meetings/${id}/room/wait`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: '{}',
                })
                  .then((r) => {
                    if (!r.ok) throw new Error();
                    setState({ ...state, waiting: true });
                  })
                  .catch(() => setError('Could not join the waiting list. Try again.'));
              }}
            >
              Join waiting list
            </Button>
          )}
        </>
      )}
      {!state.busy && state.waiting && (
        <p role="status">A meeting slot may now be available. You can try starting your meeting.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
