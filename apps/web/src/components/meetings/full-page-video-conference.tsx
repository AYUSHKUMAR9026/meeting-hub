'use client';

import {
  Chat,
  RoomAudioRenderer,
  StartAudio,
  VideoTrack,
  useChat,
  useLocalParticipant,
  useParticipants,
  useTracks,
  type TrackReference,
} from '@livekit/components-react';
import { Track } from 'livekit-client';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';

type Props = { recording: boolean; onLeave: () => void };

export function FullPageVideoConference({ recording, onLeave }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const participants = useParticipants();
  const tracks = useTracks([
    { source: Track.Source.Camera, withPlaceholder: true },
    { source: Track.Source.ScreenShare, withPlaceholder: true },
  ]);
  const { localParticipant, isCameraEnabled, isMicrophoneEnabled } = useLocalParticipant();
  const { send } = useChat();
  const [focused, setFocused] = useState<{ identity: string; source: Track.Source }>();
  const [fallbackFullscreen, setFallbackFullscreen] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [chatOpen, setChatOpen] = useState(false);
  const [mediaError, setMediaError] = useState('');
  const [chatError, setChatError] = useState('');
  const availableTracks = useMemo(
    () => tracks.filter((track): track is TrackReference => Boolean(track.publication?.track)),
    [tracks],
  );
  const screenTrack = availableTracks.find((track) => track.source === Track.Source.ScreenShare);

  const autoIdentity = screenTrack?.participant.identity ?? participants[0]?.identity;
  const autoSource = screenTrack?.source ?? Track.Source.Camera;
  const autoFocusKey = `${autoIdentity ?? ''}:${autoSource}`;
  const [previousAutoFocusKey, setPreviousAutoFocusKey] = useState(autoFocusKey);
  // Reset manual focus when the shared screen or leading participant changes.
  if (previousAutoFocusKey !== autoFocusKey) {
    setPreviousAutoFocusKey(autoFocusKey);
    setFocused(autoIdentity ? { identity: autoIdentity, source: autoSource } : undefined);
  }

  const currentTrack =
    availableTracks.find(
      (track) =>
        track.participant.identity === focused?.identity && track.source === focused.source,
    ) ??
    screenTrack ??
    availableTracks[0];

  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setControlsVisible(false), 3500);
  }, []);

  useEffect(() => {
    const container = root.current;
    hideTimer.current = setTimeout(() => setControlsVisible(false), 3500);
    const onFullscreen = () => {
      setNativeFullscreen(document.fullscreenElement === container);
      showControls();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setFallbackFullscreen(false);
        if (document.fullscreenElement === container) void document.exitFullscreen();
        showControls();
      }
    };
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('keydown', onKeyDown);
      if (hideTimer.current) clearTimeout(hideTimer.current);
      if (document.fullscreenElement === container) void document.exitFullscreen();
    };
  }, [fallbackFullscreen, showControls]);

  const enterFullscreen = async () => {
    showControls();
    if (root.current?.requestFullscreen) {
      try {
        await root.current.requestFullscreen();
        return;
      } catch {
        // iOS Safari and embedded browsers may reject Fullscreen API requests.
      }
    }
    setFallbackFullscreen(true);
  };

  const exitFullscreen = async () => {
    showControls();
    setFallbackFullscreen(false);
    if (document.fullscreenElement === root.current)
      await document.exitFullscreen().catch(() => {});
  };

  const runMediaAction = async (action: () => Promise<unknown>) => {
    setMediaError('');
    try {
      await action();
    } catch (error) {
      setMediaError(mediaErrorMessage(error));
    }
  };

  function submitChat(event: FormEvent<HTMLDivElement>) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.classList.contains('lk-chat-form')) return;
    event.preventDefault();
    event.stopPropagation();
    const input = form.querySelector<HTMLInputElement>('input');
    if (!input?.value.trim()) return;
    const message = input.value;
    void send(message)
      .then(() => {
        if (input.value === message) input.value = '';
      })
      .catch(() =>
        setChatError('Chat delivery was interrupted. Check saved chat before retrying.'),
      );
  }

  const expanded = fallbackFullscreen || nativeFullscreen;
  return (
    <div
      ref={root}
      data-testid="room-fullscreen-container"
      data-fullscreen={expanded ? 'true' : 'false'}
      onMouseMove={showControls}
      onTouchStart={showControls}
      onPointerDown={showControls}
      className={`relative flex min-h-[28rem] flex-col overflow-hidden bg-slate-950 text-white ${
        fallbackFullscreen ? 'fixed inset-0 z-[100] h-[100dvh] w-screen' : 'h-full w-full'
      }`}
      style={nativeFullscreen ? { width: '100vw', height: '100dvh' } : undefined}
    >
      <RoomAudioRenderer />
      <StartAudio label="Enable room audio" />
      <div
        className="absolute left-3 top-3 z-20 rounded-full bg-black/70 px-3 py-1 text-sm"
        role="status"
      >
        {recording ? 'Recording consent active' : 'Recording is off'}
      </div>
      {(fallbackFullscreen || nativeFullscreen) && (
        <Button className="absolute right-3 top-3 z-30" onClick={() => void exitFullscreen()}>
          Exit full screen
        </Button>
      )}

      <div className="absolute inset-0 flex min-h-0 items-center justify-center">
        {currentTrack ? (
          <div
            className="relative flex h-full min-h-0 w-full items-center justify-center overflow-hidden bg-black"
            onDoubleClick={() => void (expanded ? exitFullscreen() : enterFullscreen())}
          >
            <VideoTrack
              trackRef={currentTrack}
              className="h-full max-h-full w-full object-contain"
              data-testid="focused-room-video"
            />
            <span className="absolute bottom-3 left-3 rounded bg-black/60 px-2 py-1 text-sm">
              {currentTrack.participant.name || currentTrack.participant.identity}
              {currentTrack.source === Track.Source.ScreenShare ? ' · shared screen' : ''}
            </span>
          </div>
        ) : (
          <div className="flex h-full w-full items-center justify-center rounded-xl bg-slate-900">
            <p>Waiting for a camera or shared screen…</p>
          </div>
        )}
      </div>

      <div className="absolute bottom-20 left-0 right-0 z-10 flex h-24 gap-2 overflow-x-auto px-3">
        {participants.map((participant) => {
          const camera = availableTracks.find(
            (track) =>
              track.participant.identity === participant.identity &&
              track.source === Track.Source.Camera,
          );
          const screen = availableTracks.find(
            (track) =>
              track.participant.identity === participant.identity &&
              track.source === Track.Source.ScreenShare,
          );
          const selected = focused?.identity === participant.identity;
          return (
            <div
              key={participant.identity}
              data-testid="participant-tile"
              className="group relative h-20 w-32 shrink-0"
            >
              <button
                type="button"
                aria-label={`Focus ${participant.name || participant.identity}`}
                aria-pressed={selected}
                onClick={() =>
                  setFocused({
                    identity: participant.identity,
                    source: screen ? Track.Source.ScreenShare : Track.Source.Camera,
                  })
                }
                onDoubleClick={() => void (expanded ? exitFullscreen() : enterFullscreen())}
                className={`relative h-full w-full overflow-hidden rounded border-2 bg-slate-900 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-white ${selected ? 'border-white' : 'border-slate-600'}`}
              >
                {camera ? (
                  <VideoTrack trackRef={camera} className="h-full w-full object-cover" />
                ) : (
                  <span className="flex h-full flex-col items-center justify-center gap-1">
                    <span className="grid size-9 place-items-center rounded-full bg-slate-700 text-lg font-semibold">
                      {(participant.name || participant.identity).charAt(0).toUpperCase()}
                    </span>
                    <span className="max-w-full truncate px-1">
                      {participant.name || participant.identity}
                    </span>
                  </span>
                )}
                {screen && (
                  <span className="absolute right-1 top-1 rounded bg-black/70 px-1 text-xs">
                    Screen
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-label={`Expand ${participant.name || participant.identity} to full screen`}
                onClick={() => {
                  setFocused({
                    identity: participant.identity,
                    source: screen ? Track.Source.ScreenShare : Track.Source.Camera,
                  });
                  void enterFullscreen();
                }}
                className="absolute bottom-1 right-1 rounded bg-black/80 px-2 py-1 text-xs opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
              >
                Expand ↗
              </button>
            </div>
          );
        })}
      </div>

      {mediaError && (
        <div
          role="alert"
          className="absolute bottom-16 left-3 z-30 flex items-center gap-2 rounded bg-black/90 p-2 text-sm"
        >
          {mediaError}
          <Button
            onClick={() => void runMediaAction(() => localParticipant.setCameraEnabled(true))}
          >
            Retry camera
          </Button>
        </div>
      )}
      {chatError && (
        <p role="status" className="absolute bottom-16 left-3 z-30 rounded bg-black/90 p-2 text-sm">
          {chatError}
        </p>
      )}

      <div
        className={`absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full bg-slate-900/90 p-2 shadow-lg transition-opacity ${controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        aria-label="Room controls"
      >
        <Button
          aria-label={isMicrophoneEnabled ? 'Turn microphone off' : 'Turn microphone on'}
          onClick={() =>
            void runMediaAction(() => localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled))
          }
        >
          {isMicrophoneEnabled ? 'Microphone on' : 'Microphone off'}
        </Button>
        <Button
          aria-label={isCameraEnabled ? 'Turn camera off' : 'Turn camera on'}
          onClick={() =>
            void runMediaAction(() => localParticipant.setCameraEnabled(!isCameraEnabled))
          }
        >
          {isCameraEnabled ? 'Camera on' : 'Camera off'}
        </Button>
        <Button
          aria-label="Share screen"
          onClick={() =>
            void runMediaAction(() =>
              localParticipant.setScreenShareEnabled(!localParticipant.isScreenShareEnabled),
            )
          }
        >
          {localParticipant.isScreenShareEnabled ? 'Stop sharing' : 'Share screen'}
        </Button>
        <Button
          aria-label={chatOpen ? 'Close chat' : 'Open chat'}
          aria-pressed={chatOpen}
          onClick={() => setChatOpen((open) => !open)}
        >
          Chat
        </Button>
        <Button variant="destructive" onClick={onLeave}>
          Leave
        </Button>
      </div>

      {chatOpen && (
        <aside
          className="absolute bottom-20 right-0 top-0 z-20 w-full max-w-sm border-l bg-background p-3 text-foreground shadow-xl"
          aria-label="Room chat"
        >
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">Chat</h2>
            <Button aria-label="Close chat" onClick={() => setChatOpen(false)}>
              Close
            </Button>
          </div>
          <div className="h-[calc(100%-3rem)]" onSubmitCapture={submitChat}>
            <Chat />
          </div>
        </aside>
      )}
    </div>
  );
}

function mediaErrorMessage(error: unknown) {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError')
    return 'Camera or microphone access is blocked. Allow access for this site in your browser settings, then retry.';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError')
    return 'No camera or microphone was found. Connect a device and retry.';
  if (name === 'NotReadableError' || name === 'TrackStartError')
    return 'The camera or microphone is in use by another app. Close that app and retry.';
  return 'Media access failed. Check browser permissions and device settings, then retry.';
}
