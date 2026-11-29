'use client';
import { useChat, useParticipants, useConnectionState } from '@livekit/components-react';
import { ConnectionState } from 'livekit-client';
import { useEffect, useRef, useState } from 'react';
import { useCurrentUser } from '@/components/app/workspace-context';
import { api } from '@/lib/api/client';

/** Persist only messages sent by this authenticated browser; never trust a claimed remote sender. */
export function RoomExtras({ meetingId }: { meetingId: string }) {
  const user = useCurrentUser();
  const participants = useParticipants();
  const { chatMessages } = useChat();
  // LiveKit's setupChat uses reliable delivery (streams plus reliable legacy packets).
  // The database is the durable history; keep pending local saves through reconnects.
  const connection = useConnectionState();
  const pending = useRef(new Map<string, string>());
  const saving = useRef(false);
  const saved = useRef(new Set<string>());
  const [error, setError] = useState('');
  useEffect(() => {
    for (const message of chatMessages) {
      if (message.from?.identity === user.id) {
        const clientId = String(message.id ?? message.timestamp);
        if (!saved.current.has(clientId)) pending.current.set(clientId, message.message);
      }
    }
    const persist = async () => {
      if (saving.current || connection !== ConnectionState.Connected) return;
      saving.current = true;
      try {
        for (const [clientId, text] of pending.current) {
          const r = await api.POST('/v1/meetings/{id}/room/chat', {
            params: { path: { id: meetingId } },
            body: { clientId, text },
          });
          if (r.response.ok) {
            saved.current.add(clientId);
            pending.current.delete(clientId);
            setError('');
          } else
            setError('Chat is delivered live, but saving it failed. Keep this tab open to retry.');
        }
      } catch {
        setError('Saving chat was interrupted. Retrying when connected.');
      } finally {
        saving.current = false;
      }
    };
    void persist();
    const timer = setInterval(() => void persist(), 3000);
    return () => clearInterval(timer);
  }, [chatMessages, meetingId, user.id, connection]);
  return (
    <aside aria-label="Participants" className="max-h-28 overflow-auto rounded border p-3">
      <h2 className="font-semibold">Participants ({participants.length})</h2>
      {connection === ConnectionState.Reconnecting && (
        <p role="status">Reconnecting. Pending chat saves will retry when connected.</p>
      )}
      <ul>
        {participants.map((p) => (
          <li key={p.identity}>
            {p.name || p.identity}
            {p.isLocal ? ' (you)' : ''}
          </li>
        ))}
      </ul>
      {error && <p role="status">{error}</p>}
    </aside>
  );
}
