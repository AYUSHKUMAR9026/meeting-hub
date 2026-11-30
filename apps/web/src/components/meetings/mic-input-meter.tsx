'use client';
import { useEffect, useState } from 'react';

/** Local-only microphone preview; only level aggregates are reported by the in-room diagnostic. */
export function MicInputMeter() {
  const [level, setLevel] = useState(0);
  const [error, setError] = useState('');
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let frame = 0;
    let lastSignal = Date.now();
    let stopped = false;
    const start = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        context = new AudioContext();
        await context.resume();
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        context.createMediaStreamSource(stream).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        const sample = () => {
          if (stopped) return;
          analyser.getFloatTimeDomainData(samples);
          const rms = Math.sqrt(
            samples.reduce((sum, value) => sum + value * value, 0) / samples.length,
          );
          setLevel(Math.min(1, rms * 8));
          if (rms >= 0.002) lastSignal = Date.now();
          setSilent(Date.now() - lastSignal >= 3000);
          frame = requestAnimationFrame(sample);
        };
        sample();
      } catch {
        setError(
          'Microphone access is unavailable. Check the selected input and browser permission.',
        );
      }
    };
    void start();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      void context?.close();
    };
  }, []);
  return (
    <section className="grid gap-1 rounded border p-3" aria-label="Microphone input check">
      <p className="text-sm font-medium">Microphone input level</p>
      <meter min={0} max={1} value={level} className="w-full" />
      {error ? (
        <p role="alert" className="text-sm">
          {error}
        </p>
      ) : silent ? (
        <p role="alert" className="text-sm">
          No microphone signal detected for 3 seconds. Check the input device and microphone mute.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">Speak to confirm the input meter moves.</p>
      )}
    </section>
  );
}
