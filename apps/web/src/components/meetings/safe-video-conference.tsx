'use client';
import { useChat, useConnectionState, VideoConference } from '@livekit/components-react';
import { ConnectionState } from 'livekit-client';
import { useState, type FormEvent } from 'react';

/** Catch chat send rejections before they become an unhandled SDK promise. */
export function SafeVideoConference() {
  const { send } = useChat();
  const connection = useConnectionState();
  const [status, setStatus] = useState('');
  const submit = (event: FormEvent<HTMLDivElement>) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.classList.contains('lk-chat-form')) return;
    event.preventDefault();
    event.stopPropagation();
    const input = form.querySelector<HTMLInputElement>('input');
    if (!input?.value.trim()) return;
    if (connection !== ConnectionState.Connected) {
      setStatus('Reconnecting. Your message remains in the input; send when connected.');
      return;
    }
    const message = input.value;
    // setupChat uses reliable streams/packets. Never resend an ambiguous delivery
    // automatically; local persistence independently retries with the same client ID.
    void send(message)
      .then(() => {
        if (input.value === message) input.value = '';
        setStatus('');
      })
      .catch(() => setStatus('Chat delivery was interrupted. Check saved chat before retrying.'));
  };
  return (
    <div className="grid min-h-0" onSubmitCapture={submit}>
      {status && <p role="status">{status}</p>}
      <VideoConference />
    </div>
  );
}
