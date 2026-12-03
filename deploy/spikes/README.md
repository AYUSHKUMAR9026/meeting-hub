# Audio Track Egress capacity spike

Status: harness prepared; **no ARM64 measurements collected**. This is not the
production stack. Do not run alongside real services: it occupies local ports
5432, 6379, 3900–3901, 7880–7882, 7979 and 8080. Only synthetic media is used.

## Run

On a disposable native Linux ARM64 host with Docker Compose, systemd, Python 3,
sudo, four or more CPUs and enough RAM for load generation outside the service
budget, from the repository root:

```sh
python3 deploy/spikes/run.py
```

Alternatively push this branch and manually run **Synthetic ARM64 capacity spike**
in Actions. The workflow uses `ubuntu-24.04-arm`, not QEMU. It runs only for public
repositories because private runners can incur charges. No workflow was dispatched
here: GitHub CLI has no authenticated session. Do not enable billing to run this.
[GitHub runner specifications and free public usage](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).

The harness checks native host/daemon architecture. Services share CPUs 0–1 and
a systemd cgroup slice with aggregate 200% CPU, 10 GiB memory and no swap. The
generator uses CPUs 2–3 outside that slice, preventing load generation from consuming
the target VM's budget. This models a two-core service budget; it is not an actual
Oracle A1 processor, network or storage benchmark. Do not compare ARM processors
as if their per-core speed were identical. Systemd runtime slice properties are
left until reboot; remove with `sudo systemctl revert mh-capacity.slice` if needed.

Images use the ADR pins. The synthetic tool image pins direct Python dependencies;
transitive dependencies and distro packages are not locked. Record image IDs,
runner CPU model, FFmpeg version and package versions when publishing measured
results; this harness is a starting point, not a reproducibility guarantee.

## Workload and artifacts

- Warm up services, collect 60 seconds idle, then 1, 2, 4 and 6 participants for
  120 steady seconds each. Every participant publishes audio and changing
  640×360 video at 15 fps and subscribes to other participants. The pseudorandom
  video is a synthetic stress input, not representative camera footage.
- Start **one audio Track Egress per participant**. No composite, browser or
  Chrome recording API is called. Require ACTIVE before sampling, COMPLETE after
  stopping and a nonempty OGG per track. A failure aborts the run; no automatic
  repeated attempts. Generator exceptions and container logs are suppressed.
- Record CPU mean/p95 and Docker memory working set maximum per service and phase.
  CPU 100% means one core; 200% saturates the service CPU budget. Memory is Docker
  stats usage (cache-adjusted on Linux), not process RSS or a hard-limit estimate.
- FFmpeg runs serially after all rooms are gone, with one codec/filter thread,
  on the service slice. Generate synthetic 10- and 60-minute Opus tracks outside
  timings, with 75% audible/25% silent intervals. Three repetitions measure AAC
  mono 16 kHz/40 kbps normalization and subsequent silence removal separately.
  These are format-aligned microbenchmarks; silence removal uses `silenceremove`,
  whereas the app uses energy analysis, range extraction and waveform output.
  Thus timings do **not** measure the complete application processing pipeline.
- `summary.json`, `samples.json`, `ffmpeg.json`, `state.json` contain metrics only.
  Fail on missing samples, OOM, restart or incomplete recording. Temporary keys,
  config and audio are deleted with the isolated temporary directory; containers
  and anonymous volumes are removed in `finally`. An abrupt VM termination requires
  manual cleanup on this disposable host. Never upload the temporary directory.

For Egress incremental CPU/track compute
`(mean CPU at N tracks - idle mean CPU) / N`; for incremental memory use
`(max memory at N - idle max memory) / N`, explicitly an upper-bound proxy rather
than an allocation measurement. Compare all N values for nonlinearity; do not
extrapolate six tracks from one. Report LiveKit numbers directly by N. FFmpeg
timings should include median and worst of three, never predicted durations.

## What this does not verify

Postgres, Redis, Garage and Caddy are minimal idle processes. Garage has no bucket
layout and Egress writes local files, so S3 upload/storage overhead is excluded.
Caddy has no TLS workload. Web, API and worker are **not started** because the
production stack is deferred: their idle and loaded metrics remain unmeasured.
There are no real AI calls, TURN clients, packet loss, PDF renders or backup jobs.
The synthetic audio is not speech and does not establish transcription accuracy.
No end-to-end acceptance claim should be made from this harness alone.

Before approving production capacity, run the actual app services and configured
Garage with synthetic data on ARM64, measure idle and loaded memory, include
simultaneous S3 writes, PDF finalization and deferred backup processing, and test
network degradation/TURN. A two-minute stage is insufficient for a 60-minute call
soak or detecting slow memory growth. Require a 60-minute soak at the proposed cap,
no OOM/restarts, playable expected-duration tracks, at least 25% CPU headroom and
the ADR memory reserve. A failure means reduce the proposal and rerun at most
three focused attempts; report rather than silently tuning admission estimates.
