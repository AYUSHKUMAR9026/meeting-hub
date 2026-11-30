'use client';
import {
  useChat,
  useParticipants,
  useConnectionState,
  useLocalParticipant,
} from '@livekit/components-react';
import { ConnectionState, Track } from 'livekit-client';
import { useEffect, useRef, useState } from 'react';
import { useCurrentUser } from '@/components/app/workspace-context';
import { api } from '@/lib/api/client';

/** Persist only messages sent by this authenticated browser; never trust a claimed remote sender. */
export function RoomExtras({
  meetingId,
  audioDeviceId,
  consentAtMs,
}: {
  meetingId: string;
  audioDeviceId?: string;
  consentAtMs: number | null;
}) {
  const user = useCurrentUser();
  const participants = useParticipants();
  const { chatMessages } = useChat();
  // LiveKit's setupChat uses reliable delivery (streams plus reliable legacy packets).
  // The database is the durable history; keep pending local saves through reconnects.
  const connection = useConnectionState();
  const { localParticipant, microphoneTrack, isMicrophoneEnabled } = useLocalParticipant();
  const pending = useRef(new Map<string, string>());
  const saving = useRef(false);
  const saved = useRef(new Set<string>());
  const micStats = useRef({
    peak: 0,
    sum: 0,
    count: 0,
    muted: 0,
    unmuted: 0,
    muteOffsets: [] as number[],
    unmuteOffsets: [] as number[],
    wasMuted: null as boolean | null,
  });
  const [error, setError] = useState('');
  useEffect(() => {
    const publication =
      microphoneTrack ?? localParticipant.getTrackPublication(Track.Source.Microphone);
    const mediaTrack = publication?.track?.mediaStreamTrack;
    if (!mediaTrack || mediaTrack.readyState !== 'live') {
      void api
        .POST('/v1/meetings/{id}/room/audio-diagnostics', {
          params: { path: { id: meetingId } },
          body: {
            micPublished: false,
            publishAfterConsentMs: null,
            consentToPublishMs: null,
            mutedEvents: 0,
            unmutedEvents: 0,
            muteEventOffsetsMs: [],
            unmuteEventOffsetsMs: [],
            peakLevel: 0,
            meanLevel: 0,
            selectedDevicePublished: null,
          },
        })
        .catch(() => {});
      return;
    }
    const audioContext = new AudioContext();
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    audioContext.createMediaStreamSource(new MediaStream([mediaTrack])).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const stats = micStats.current;
    if (stats.wasMuted === null) stats.wasMuted = publication.isMuted;
    const publishedAfterConsentMs =
      consentAtMs === null ? null : Math.max(0, Date.now() - consentAtMs);
    const expectedDevice = audioDeviceId && audioDeviceId !== 'default' ? audioDeviceId : null;
    const publishedDevice = mediaTrack.getSettings().deviceId;
    const selectedDevicePublished =
      expectedDevice && publishedDevice
        ? expectedDevice === publishedDevice
        : Boolean(publishedDevice);
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      const rms = Math.sqrt(samples.reduce((n, value) => n + value * value, 0) / samples.length);
      stats.peak = Math.max(stats.peak, rms);
      stats.sum += rms;
      stats.count++;
      const isMuted = publication.isMuted;
      if (isMuted !== stats.wasMuted) {
        const offset = consentAtMs === null ? 0 : Math.max(0, Date.now() - consentAtMs);
        if (isMuted) {
          stats.muted++;
          stats.muteOffsets.push(offset);
        } else {
          stats.unmuted++;
          stats.unmuteOffsets.push(offset);
        }
        stats.wasMuted = isMuted;
      }
    }, 100);
    const report = setInterval(() => {
      void api
        .POST('/v1/meetings/{id}/room/audio-diagnostics', {
          params: { path: { id: meetingId } },
          body: {
            micPublished: true,
            publishAfterConsentMs: publishedAfterConsentMs,
            consentToPublishMs: publishedAfterConsentMs,
            mutedEvents: stats.muted,
            unmutedEvents: stats.unmuted,
            muteEventOffsetsMs: stats.muteOffsets.slice(-200),
            unmuteEventOffsetsMs: stats.unmuteOffsets.slice(-200),
            peakLevel: stats.peak,
            meanLevel: stats.count ? stats.sum / stats.count : 0,
            selectedDevicePublished,
          },
        })
        .catch(() => {});
    }, 5000);
    return () => {
      clearInterval(timer);
      clearInterval(report);
      void audioContext.close();
    };
  }, [
    audioDeviceId,
    consentAtMs,
    isMicrophoneEnabled,
    localParticipant,
    meetingId,
    microphoneTrack,
  ]);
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
