"""Synthetic media only. Never accept real room URLs, keys or recordings."""
import asyncio
import json
import logging
import math
import os
from pathlib import Path
import subprocess
import sys
import time

logging.disable(logging.CRITICAL)
OUT = Path('/results')


async def call(n, seconds):
    import numpy as np
    from livekit import api, rtc

    config = json.loads((OUT / 'credentials.json').read_text())
    client = api.LiveKitAPI('http://127.0.0.1:7880', config['key'], config['secret'])
    rooms, jobs, tasks = [], [], []
    room_name = f'synthetic-{n}'
    try:
        await client.room.create_room(api.CreateRoomRequest(name=room_name))
        for i in range(n):
            room = rtc.Room()
            token = (api.AccessToken(config['key'], config['secret'])
                     .with_identity(f'synthetic-{i}')
                     .with_grants(api.VideoGrants(room_join=True, room=room_name)).to_jwt())
            await room.connect('ws://127.0.0.1:7880', token,
                               options=rtc.RoomOptions(auto_subscribe=True))
            rooms.append(room)
            audio = rtc.AudioSource(48000, 1)
            track = rtc.LocalAudioTrack.create_audio_track('synthetic-audio', audio)
            pub = await room.local_participant.publish_track(track, rtc.TrackPublishOptions(
                source=rtc.TrackSource.SOURCE_MICROPHONE))
            video = rtc.VideoSource(640, 360)
            await room.local_participant.publish_track(
                rtc.LocalVideoTrack.create_video_track('synthetic-video', video),
                rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_CAMERA))

            async def audio_loop(source, freq):
                frame = rtc.AudioFrame.create(48000, 1, 960)
                tone = (np.sin(np.arange(960) * 2 * math.pi * freq / 48000) * 8000).astype(np.int16)
                dest = np.frombuffer(frame.data, dtype=np.int16)
                tick = 0
                while True:
                    # 75% speech duty cycle; capture_frame supplies audio backpressure.
                    dest[:] = tone if tick % 200 < 150 else 0
                    await source.capture_frame(frame)
                    tick += 1

            async def video_loop(source):
                rng = np.random.default_rng(42)
                while True:
                    # Changing pixels avoid unrealistic static-frame bandwidth savings.
                    pixels = rng.integers(0, 256, (360, 640, 4), dtype=np.uint8)
                    source.capture_frame(rtc.VideoFrame(640, 360, rtc.VideoBufferType.RGBA, pixels.tobytes()))
                    await asyncio.sleep(1 / 15)

            tasks.extend([asyncio.create_task(audio_loop(audio, 400 + i * 50)),
                          asyncio.create_task(video_loop(video))])
            job = await client.egress.start_track_egress(api.TrackEgressRequest(
                room_name=room_name, track_id=pub.sid,
                file=api.DirectFileOutput(filepath=f'/recordings/{n}-{i}.ogg', disable_manifest=True)))
            jobs.append(job.egress_id)
        # Require all recordings active before the steady-state measurement window.
        for _ in range(60):
            infos = await client.egress.list_egress(api.ListEgressRequest(room_name=room_name))
            if any(x.status in (api.EgressStatus.EGRESS_FAILED, api.EgressStatus.EGRESS_ABORTED)
                   for x in infos.items):
                raise RuntimeError('recording failed')
            if len(infos.items) == n and all(x.status == api.EgressStatus.EGRESS_ACTIVE for x in infos.items):
                break
            await asyncio.sleep(1)
        else:
            raise RuntimeError('recordings not active')
        (OUT / 'phase').write_text(f'tracks-{n}')
        await asyncio.sleep(seconds)
        (OUT / 'phase').write_text('drain')
        for job in jobs:
            await client.egress.stop_egress(api.StopEgressRequest(egress_id=job))
        for _ in range(60):
            infos = await client.egress.list_egress(api.ListEgressRequest(room_name=room_name))
            if len(infos.items) == n and all(x.status == api.EgressStatus.EGRESS_COMPLETE for x in infos.items):
                break
            await asyncio.sleep(1)
        else:
            raise RuntimeError('recording completion failed')
        (OUT / f'complete-{n}.json').write_text(json.dumps({'tracks': n, 'seconds': seconds}))
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for room in rooms:
            await room.disconnect()
        await client.room.delete_room(api.DeleteRoomRequest(room=room_name))
        await client.aclose()


def ffmpeg_bench():
    results = []
    def run(args):
        subprocess.run(['ffmpeg', '-hide_banner', '-nostdin', '-loglevel', 'error', *args],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for duration in (600, 3600):
        source = OUT / f'synthetic-{duration}.ogg'
        # Generation is excluded from timings. 75% audible, 25% silent.
        run(['-f', 'lavfi', '-i', 'aevalsrc=if(lt(mod(t\\,4)\\,3)\\,0.25*sin(440*2*PI*t)\\,0):s=48000',
             '-t', str(duration), '-c:a', 'libopus', '-b:a', '32k', '-y', str(source)])
        for repeat in range(3):
            normalized = OUT / 'normalized.m4a'
            start = time.monotonic()
            run(['-threads', '1', '-protocol_whitelist', 'file,pipe', '-i', str(source),
                 '-map_metadata', '-1', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'aac',
                 '-b:a', '40k', '-threads', '1', '-movflags', '+faststart', '-y', str(normalized)])
            normalize = time.monotonic() - start
            start = time.monotonic()
            run(['-threads', '1', '-i', str(normalized), '-af',
                 'silenceremove=start_periods=1:start_duration=0.1:start_threshold=-40dB:stop_periods=-1:stop_duration=0.2:stop_threshold=-40dB',
                 '-filter_threads', '1', '-ac', '1', '-ar', '16000', '-c:a', 'aac',
                 '-b:a', '40k', '-threads', '1', '-y', str(OUT / 'trimmed.m4a')])
            results.append({'duration_seconds': duration, 'repeat': repeat,
                            'normalize_seconds': normalize, 'trim_seconds': time.monotonic() - start})
        source.unlink()
    (OUT / 'ffmpeg.json').write_text(json.dumps(results, indent=2))
    for name in ('normalized.m4a', 'trimmed.m4a'):
        (OUT / name).unlink(missing_ok=True)


if __name__ == '__main__':
    try:
        if sys.argv[1] == 'call':
            asyncio.run(call(int(sys.argv[2]), int(sys.argv[3])))
        elif sys.argv[1] == 'ffmpeg':
            ffmpeg_bench()
        else:
            raise ValueError('unknown workload')
    except Exception:
        # SDK exception messages may contain tokens/URLs. Never emit them.
        print('Synthetic workload failed; no diagnostic content emitted.', file=sys.stderr)
        sys.exit(1)
