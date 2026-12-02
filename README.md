# Meeting Hub

Hold project meetings in Meeting Hub or upload a recording, then open the automatically saved,
dated decision PDF. Review decisions and action items across meetings and track project progress.
Audio is temporary processing input. By default, only PDFs and extracted structured content remain.

**Status: Phases 8.5/8.6 product flow, building on Phases 1?10. Deployment remains on hold.**
See [ADR 0011](docs/adr/0011-pdf-and-flow.md) for the authoritative storage and retention rules.

## Prerequisites

- **Node.js 24 LTS** (see `.nvmrc`; `nvm use`)
- **pnpm 12** — `npm install -g pnpm@12`
- **Docker** with Compose v2 (Docker Desktop, OrbStack, or Docker Engine)
- **ffmpeg** (with ffprobe) on `PATH` for the worker. Any recent release (6+) works.
  - **Windows:** `winget install --id Gyan.FFmpeg -e`, then open a new terminal. If winget can't download it,
    get `ffmpeg-release-essentials.zip` from <https://www.gyan.dev/ffmpeg/builds/>, check it against the published
    `.sha256`, unzip it (e.g. to `%LOCALAPPDATA%Programsfmpeg`) and add its `bin` folder to your user `Path`
    (or set `FFMPEG_PATH`/`FFPROBE_PATH` in `.env` to the two `.exe` files).
  - **macOS:** `brew install ffmpeg` · **Debian/Ubuntu:** `sudo apt-get install ffmpeg`
  - Check: `ffmpeg -version && ffprobe -version`

## Run everything locally

1. Install the prerequisites above, start Docker, then run:

   ```bash
   pnpm install
   pnpm dev:full --fake
   ```

   The launcher creates `.env.local` from [`.env.local.example`](.env.local.example) if needed.
   It starts Postgres, Redis, Garage, Mailpit, LiveKit and Egress, applies migrations, seeds a demo
   project, and starts web/API/worker. All product flags are enabled without manual flag editing.
   Local fake AI needs no keys and makes no external AI requests. LiveKit runs real browser rooms.
   For real AI, configure the keys in `.env.local` and use `pnpm dev:full` without `--fake`.
   `.env.local` takes precedence over the launcher's Mailpit port defaults. Mailpit is selected
   only when `SMTP_HOST` is unset or `EMAIL_TRANSPORT=mailpit`; set Gmail's SMTP host, port,
   secure mode, user, app password and sender in `.env.local` for external delivery.
   Allow about a minute for the initial container health checks.

2. Open <http://localhost:3000/sign-in>. Demo accounts are `owner@meeting-hub.local`,
   `alex@meeting-hub.local` and `sam@meeting-hub.local`, all with local-only password
   `meeting-hub-demo-2026`. The seed is idempotent and refuses production execution. Open the demo
   project: its participant picker already has three members. Use separate browser profiles or
   an incognito window for the second participant.

3. Open **Settings ? System readiness** as owner/admin. It explains disabled flags, missing keys,
   external-AI consent, LiveKit and SMTP problems without showing secrets. Readiness links directly
   to settings for UI-fixable problems. Environment changes require a server restart.

4. In **Meetings ? New meeting**, choose **Start a meeting now** or **Schedule a meeting**. Select
   members and optionally enter invitation emails. Acknowledge the recording/AI notice. Start now
   opens the room immediately; scheduling keeps a dated meeting with a later Start action.
   The secondary **Upload a recording** path accepts existing audio/video as temporary input.

5. Open the Mailpit address printed by the launcher (usually <http://localhost:8025>). If another
   project owns its ports, the launcher chooses free ports and saves them in ignored `.env.local`.
   Invitees sign up/sign in, verify their email, then accept the project invitation. Acceptance adds
   them to the linked meetings. Members can also be invited from **Settings ? Members**, with an
   optional selection of scheduled/live meetings. Pending, accepted and declined states are shown.

6. Join from two browsers, acknowledge the notice, check devices in pre-join, and join the room.
   Mute, camera, screen share, chat, participants and leave controls are available. The host chooses
   **End for everyone**. The worker transcribes and analyzes, deletes temporary audio, then saves
   and verifies a PDF. The first PDF is finalized directly after analysis; maintenance repairs interrupted finalization.
   The dated meeting card becomes Ready and offers **View PDF**. The Document tab has the embedded
   PDF, download, print and prior versions; the Summary tab retains editable items.

7. Edit/confirm/reject an item. After a five-second quiet period, the maintenance worker stores a
   new PDF version. Previous versions remain available. PDF failures show Retry PDF and preserve
   structured content and transcript input until PDF storage succeeds.

Audio is deleted after successful transcription or permanent failure. Retry/quota waits keep input
for at most `RECORDING_TEMP_TTL_HOURS` (default/max 48). A sweep repairs missed purges and S3 has a
`temp/` lifecycle safety net. New meetings never expose an audio player, waveform, original download
or media URL. Re-transcription requires another upload. Workspace `contentRetention` defaults to
`pdf_only`: after verified PDF storage, transcript rows/text/checkpoints are deleted while structured
summary, decisions/actions and speaker/timestamp citations remain. `keep_transcript` also retains
transcript text, includes its PDF appendix and supports analysis-only regeneration without audio.

Existing meetings are preserved. Owners can use **Settings ? Purge stored recordings/transcripts**,
review counts and bytes, and type the requested confirmation. These actions and retention changes
are audited without content. Changing settings does not recover deleted content. See the
[privacy notice template](docs/privacy-template.md) before publishing an installation.

### Real-key mode (free quotas only)

Copy/edit ignored `.env.local`: select `TRANSCRIPTION_PROVIDER=groq`, `LLM_PROVIDER=gemini`, and set
`GROQ_API_KEY` and `GEMINI_API_KEY` for free-tier accounts with billing disabled. Restart
`pnpm dev:full`; as owner/admin review the named-provider disclosure and enable **Allow external AI
processing** in Settings. Never place keys in browser environment variables. Quota exhaustion defers
processing; it does not buy capacity or silently switch to a paid adapter. Provider-side retention
is outside Meeting Hub's control. Fake-provider checks do not establish real-model accuracy.

For the original minimal development setup, use `.env.example`, `pnpm infra:up`, `pnpm db:migrate`
and `pnpm dev`. It preserves safe default-off product flags. `.env.local`, when present, takes
precedence over `.env` for server/database commands. <http://localhost:3000/status> shows base
infrastructure health.

## Commands

| Command                                         | What it does                                                         |
| ----------------------------------------------- | -------------------------------------------------------------------- |
| `pnpm dev:full`                                 | Full enabled stack, migrations and demo seed                         |
| `pnpm workspaces:duplicates`                    | Read-only duplicate workspace report                                 |
| `pnpm db:seed`                                  | Idempotent local demo seed                                           |
| `pnpm dev`                                      | Web, API and worker with hot reload                                  |
| `pnpm build`                                    | Production builds (server bundle, Next.js standalone)                |
| `pnpm lint`                                     | ESLint (incl. module-boundary rules)                                 |
| `pnpm typecheck`                                | `tsc --noEmit` everywhere                                            |
| `pnpm test`                                     | Unit tests (Vitest)                                                  |
| `pnpm test:integration`                         | Integration tests with Testcontainers (needs Docker)                 |
| `pnpm test:e2e`                                 | Playwright smoke test (needs `infra:up` + `db:migrate`)              |
| `pnpm format`                                   | Prettier from any package; generated files are always skipped        |
| `pnpm infra:up` / `:down`                       | Start / stop local infrastructure (`infra:reset` also wipes volumes) |
| `pnpm db:generate`                              | Generate a SQL migration from the Drizzle schema                     |
| `pnpm db:migrate`                               | Apply migrations                                                     |
| `pnpm db:studio`                                | Drizzle Studio                                                       |
| `pnpm openapi:export`                           | Export OpenAPI → `packages/contracts` and regenerate the web client  |
| `pnpm --filter @meeting-hub/server auth:schema` | Better Auth CLI's view of its schema, for review                     |

For the Playwright smoke test, stop `pnpm dev` first. Playwright starts its own API and worker with
transcription enabled and the fake provider selected.

## Layout

```
apps/web/              Next.js App Router + Tailwind + shadcn/ui
apps/server/           Fastify API (src/api.ts) + BullMQ worker (src/worker.ts)
packages/db/           Drizzle schema + SQL migrations
packages/contracts/    Shared Zod schemas + exported openapi.json
packages/config/       Shared tsconfig, ESLint, Prettier
infra/                 docker-compose (local infra) and Dockerfiles
docs/adr/              Architecture decision records
```

## Local endpoints

| URL                                   | Notes                                        |
| ------------------------------------- | -------------------------------------------- |
| http://localhost:3000                 | The app (sign in / sign up)                  |
| http://localhost:3000/status          | Dependency status page                       |
| http://localhost:8025                 | Mailpit inbox (all outgoing email)           |
| http://localhost:4000/health          | Liveness                                     |
| http://localhost:4000/ready           | Readiness (Postgres, Redis, S3); 503 if down |
| http://localhost:4000/v1/system/flags | Evaluated feature flags (non-production)     |
| http://localhost:4000/openapi.json    | OpenAPI 3.1 document (non-production)        |
| localhost:5432 / 6379 / 3900 / 1025   | Postgres / Redis / Garage S3 API / SMTP      |

The browser only talks to `:3000`: Next.js proxies `/api/auth/*` (Better Auth) and `/v1/*` to the API, so
session cookies are first-party. See [ADR 0002](docs/adr/0002-auth-and-workspaces.md).

## Document review and sharing

Enable `exports.enabled=true,sharing.enabled=true,review.enabled=true` alongside the
transcription and analysis flags. In a meeting, download the current document as Markdown,
Word, or PDF, optionally with the cited transcript revision. TXT and SRT exports use the current
transcript. The Summary tab supports bulk decision review, clipboard copying, printing, and
read-only earlier versions. Workspace navigation opens the Decisions and Action items trackers.

Each public link has an expiration and a document or transcript scope. Copy the full URL
when creating a link. Revoke it in the meeting, or pause all sharing in workspace settings.
Set `PUBLIC_WEB_URL` to the public web origin when it differs from `WEB_ORIGIN`.
`EXPORT_MAX_BYTES` defaults to 8 MiB and `SHARE_MAX_DAYS` defaults to 90.
[ADR 0007](docs/adr/0007-document-review-export-and-sharing.md)

## Feature flags

| Flag                     | Default (dev / other) | What it gates                                                                  |
| ------------------------ | --------------------- | ------------------------------------------------------------------------------ |
| `workspaces.invitations` | on / off              | Inviting people and accepting invitations                                      |
| `people.directory`       | on / off              | People directory API and settings page                                         |
| `meetings.upload`        | on / off              | Recording upload endpoints and uploader UI                                     |
| `exports.enabled`        | off / off             | Markdown, Word, PDF, TXT, and SRT downloads                                    |
| `sharing.enabled`        | off / off             | Manage and open public meeting links                                           |
| `review.enabled`         | off / off             | Workspace trackers, bulk review, copy and print                                |
| `analysis.enabled`       | off / off             | Cited meeting summaries, decisions, and action items                           |
| `transcription.enabled`  | off / off             | Speaker-labelled transcripts, waveform UI, and transcription-only reprocessing |
| `pipeline.media`         | on / off              | Processing runs on upload (backlog kept while off) and reprocess               |
| `auth.google_signin`     | off / off             | "Continue with Google" (also needs `GOOGLE_CLIENT_*`)                          |

Turn one on with `FEATURE_FLAGS_OVERRIDE=flag.key=true` in `.env`, or a `feature_flags` row (global or per workspace).

## Recording uploads and object storage

Recordings go from the browser directly to S3-compatible storage with presigned multipart URLs (16 MiB parts,
URLs valid 15 minutes, up to 2 GiB; see the `UPLOAD_*` variables in `.env.example`). Any S3-compatible bucket works,
but it needs two settings that `infra/garage/init.sh` applies locally:

1. **CORS** allowing the web origin to `PUT`, `GET` and `HEAD`, and **exposing the `ETag` header**. Without the exposed
   ETag the browser can’t complete multipart uploads. For example (AWS CLI):

   ```json
   {
     "CORSRules": [
       {
         "AllowedOrigins": ["https://app.example.com"],
         "AllowedMethods": ["PUT", "GET", "HEAD"],
         "AllowedHeaders": ["*"],
         "ExposeHeaders": ["ETag"],
         "MaxAgeSeconds": 3600
       }
     ]
   }
   ```

   `aws s3api put-bucket-cors --bucket <bucket> --cors-configuration file://cors.json`

2. A **lifecycle rule** that aborts incomplete multipart uploads after 1 day (a backstop; the worker's hourly
   `media.abort-stale-uploads` job is the guarantee).

`S3_PUBLIC_ENDPOINT` is the endpoint baked into presigned URLs; set it when browsers reach storage at a different
address than the API does. Locally both are `http://localhost:3900`; `CORS_ALLOWED_ORIGINS` (comma-separated) changes
the origins `garage-init` allows.

## Processing pipeline

Completed uploads write a `recording.uploaded` event to the `domain_events` outbox. The worker's dispatcher turns it into
a **processing run** (Postgres holds all run and step state; BullMQ only delivers `{ runId, step }` jobs). Pipeline
version 1 has one step, `prepare_media`: download and hash the original, `ffprobe` it, decode it once into normalized
audio (AAC in M4A, mono, 16 kHz, 40 kbit/s) plus waveform peaks, upload both, and commit everything in one transaction.
Invalid files fail with a clear reason (`UNREADABLE_MEDIA`, `NO_AUDIO_STREAM`, `MEDIA_TOO_SHORT`, `MEDIA_TOO_LONG`).
A sweeper repairs anything lost between Postgres and Redis every minute, so killing the worker mid-run is safe: restart it
and the run completes. ffmpeg only ever reads local temp files, with protocol and container whitelists. See
[ADR 0004](docs/adr/0004-processing-pipeline.md).

Live progress is a Server-Sent Events stream (`GET /v1/meetings/{id}/events`) through the same-origin proxy; it streams
unbuffered in both `next dev` and a production build. If a proxy in front of the web app buffers responses, make it
pass `text/event-stream` through unbuffered (`X-Accel-Buffering: no` is set for nginx); the page falls back to
polling every 5 s either way.

## Transcription

Add `transcription.enabled=true` to the comma-separated `FEATURE_FLAGS_OVERRIDE` in the root
`.env` and restart the API and worker. Keep the `pipeline.media` flag enabled for automatic processing.

- Use `TRANSCRIPTION_PROVIDER=fake` for predictable fixture text without an API key.
- To transcribe a real recording, set `TRANSCRIPTION_PROVIDER=assemblyai` and `ASSEMBLYAI_API_KEY`.
  This sends normalized audio and glossary terms to AssemblyAI. Use audio you have permission to share.
- `TRANSCRIPTION_MAX_DURATION_SECONDS` defaults to 10,800. Set a workspace transcription language
  under **Settings → General**, or leave it blank for automatic detection.

Upload a recording, wait for **Ready**, and open the meeting's **Transcript** panel. Select a segment
to seek the audio. Owners and admins can use **Manage speakers** to rename a label or link a directory
entry, and **Retry transcription** to rerun the step using the existing normalized audio. The previous
transcript stays available until the new one is ready.

## Meeting analysis

Enable `analysis.enabled=true` alongside `transcription.enabled=true` in `FEATURE_FLAGS_OVERRIDE`.
The worker generates a summary, decisions and action items with transcript citations. The Summary
view includes version history, retained edits, and citation links that seek the meeting audio.
When provider names are unset, keys select Groq transcription and Gemini analysis (Groq analysis
is used if only a Groq key exists). Missing keys never select fake implicitly outside tests.
Explicitly set `LLM_PROVIDER=fake` for local fixtures. Set `LLM_PROVIDER=anthropic` and
`ANTHROPIC_API_KEY` for real analysis. `LLM_MODEL` selects the model, and `ANALYSIS_MAX_INPUT_TOKENS`
limits the aggregate input budget, including retry and reduction requests. [ADR 0006](docs/adr/0006-cited-meeting-documents.md)

## Docker images

```bash
docker build -f infra/docker/server.Dockerfile -t meeting-hub-server .
docker build -f infra/docker/web.Dockerfile --build-arg API_INTERNAL_URL=http://api:4000 -t meeting-hub-web .

docker run meeting-hub-server migrate   # apply migrations
docker run meeting-hub-server api       # default
docker run meeting-hub-server worker
```

Both images run as the non-root `node` user. The server image includes Alpine's `ffmpeg` package for the worker. `API_INTERNAL_URL` (where the web server proxies `/api/auth/*` and
`/v1/*`) is baked into the web build because Next.js resolves rewrites at build time.

## Troubleshooting

- **Port already in use** — something else is on 5432/6379/3900/3000/4000. Stop it or change the port
  mapping in `infra/docker-compose.yml` and the matching URL in `.env`.
- **Config error on start** — the process prints every invalid/missing variable; compare with `.env.example`.
- **Mailpit ports taken** (another project's Mailpit on 1025/8025) — start with
  `MAILPIT_SMTP_PORT=1026 MAILPIT_UI_PORT=8026 pnpm infra:up`, set `SMTP_PORT=1026` in `.env`, and run E2E with
  `MAILPIT_URL=http://localhost:8026`.
- **No verification email** — check Mailpit; the API logs `email send failed` if SMTP is unreachable.
- **Signed in but bounced to sign-in** — the session cookie is first-party to `:3000`; always use the web origin,
  never the API port, in the browser.
- **S3 down on `/status`** — run `pnpm infra:up` again; it waits for the `garage-init` job that creates the bucket.
- **Upload stuck at 0 % / “CORS” errors in the browser console** — the bucket has no CORS for your web origin. Run
  `pnpm infra:up` again (garage-init re-applies CORS); for another origin set `CORS_ALLOWED_ORIGINS` first.
- **“Storage did not expose the ETag header”** — the bucket CORS lacks `ExposeHeaders: ETag`.
- **Deleted meeting’s files still in storage** — purges run in the worker; make sure it is running (`pnpm dev` starts it).
- **Meeting stuck on “Uploaded”** — the worker isn't running, or `pipeline.media` is off for the workspace (uploads
  wait and are processed once it is turned on).
- **Processing fails with `MEDIA_TOOLS_UNAVAILABLE`** — the worker can't start ffmpeg: install it (see Prerequisites),
  open a new terminal so `PATH` is updated, or set `FFMPEG_PATH`/`FFPROBE_PATH`.
- **Every page is a 404 in `pnpm dev`** after running a production build (`pnpm build`, E2E in CI mode): delete
  `apps/web/.next` and start `pnpm dev` again.

See [`CLAUDE.md`](CLAUDE.md) for conventions and [`docs/adr`](docs/adr) for design decisions.

# Live meeting rooms

Start the optional room infrastructure with `docker compose -f infra/docker-compose.yml --profile rooms up -d`.
Use the LiveKit configuration in .env.example and enable `rooms.enabled=true` in FEATURE_FLAGS_OVERRIDE.
Recording and document generation also require `pipeline.media=true,transcription.enabled=true,analysis.enabled=true`.
The fake transcription and analysis providers produce development fixtures.
The fake room provider supplies synthetic recordings for API tests. Select the livekit provider to hold browser calls.
See [ADR 0008](docs/adr/0008-live-meeting-rooms.md) for consent, storage and network requirements.

Room owners and workspace admins can open **Audio diagnostics** on the meeting page for content-free capture and processing metrics. `pnpm debug:meeting <meetingId>` prints the same metadata without transcript or audio content. For local debugging only, `DEBUG_KEEP_AUDIO_MINUTES=N` retains the first N minutes of each normalized track under `MEDIA_TMP_DIR`; it defaults to `0`, expires after N minutes, and is accepted only with `NODE_ENV=development`. Keep this local flag off outside an intentional debugging session.

Run the optional real-media browser test with `E2E_ROOMS=1 pnpm test:e2e e2e/rooms.spec.ts`.
The manually dispatched LiveKit room browser workflow runs it with Chromium fake devices against real LiveKit and Egress.

## Free hosted AI and named speakers (Phase 9)

Use free-tier Groq and Google AI Studio projects with billing disabled. Add server-side `GROQ_API_KEY` and `GEMINI_API_KEY` to local `.env`, select `TRANSCRIPTION_PROVIDER=groq` and `LLM_PROVIDER=gemini`, and optionally set `LLM_FALLBACK_PROVIDER=groq`. No browser environment variable contains a key. AssemblyAI and Anthropic require explicit selection; they are never automatic fallbacks. Keyless development and CI use fake providers.

As an owner/admin, open workspace **Settings**, review the provider disclosure, and enable **Allow external AI processing**. It defaults off. Audio remains temporary while processing is deferred, bounded by its 48-hour TTL. Fake local providers do not send data and are exempt from this external-processing gate.

Enable `pipeline.media=true,transcription.enabled=true,analysis.enabled=true,transcription.per_track_speakers=true` for live speaker attribution (and `rooms.enabled=true` for calls). Participant microphone tracks are transcribed independently and labelled from attendance, including display names and directory/user links. Uploaded recordings use one generic speaker label. No diarization is used. Quota pressure falls back to the mixed recording and shows a notice; exhausted free quota defers work with an estimated retry time. Repaired extraction has a low-confidence badge.

Groq's published Whisper free limits are 25 MB/upload, 20 requests/minute, 2,000/day, 7,200 audio seconds/hour and 28,800/day. Gemini quotas vary by account: set the application caps in `.env` no higher than the values in AI Studio. Current Groq Llama models are enterprise-only, so the alternative defaults to the listed free `openai/gpt-oss-20b`. See [ADR 0009](docs/adr/0009-free-ai-and-track-speakers.md) for verified sources, model limits, quota behavior and quality limitations.

With Redis and ffmpeg available, run `pnpm check:live "C:/path/to/recording.wav"` to send a real file through the configured free providers without database access. It prints duration, word/speaker/item counts, citation validity and runtime. `--show` explicitly displays transcript/document text. A single file has a generic speaker because it has no attendance provenance. The check is never run in CI; verify named speakers separately in a real opted-in two-person room. Physical microphone and model quality need real recordings, not fake-device fixtures.

# Project dashboard

Open `/w/<slug>` for project health, KPIs, weekly summaries, category/day/member charts,
completed work, overdue and due-soon actions, recent decisions, upcoming calls and saved PDFs.
The default chart range is the last seven workspace calendar dates. Weeks start Monday.
The dashboard remains available with `progress.enabled=false`; the former Progress URL redirects
here. Snapshot history and its audited CSV export remain available through the existing APIs.
Every chart has a keyboard-accessible data table and print layout. No sample data is displayed.

Run `pnpm db:migrate` for migration **0016**. Decisions and actions snapshot evidence-backed speaker
display names before transcript deletion. PDFs, meeting pages, trackers and exports use speaker
prefixes; action owners remain separate. Existing items without attribution keep their plain title.
Extraction prompt version 2 assigns normalized workspace categories. Owners/admins manage up to
twelve category names and colors in Settings; item categories are editable in meeting summaries.

The weekly card uses computed statistics and bounded item titles only. External AI requires the
workspace opt-in and available quota. Cached output is labelled AI-generated; invalid numbers,
disabled AI or provider failure use a labelled template. Manual refresh is rate-limited. Neither
transcripts nor meeting summaries are sent to this feature. Completion charts omit unknown legacy
completion dates, and missing historical snapshots remain unavailable. The status tooltip explains
the overdue-share and completion-trend rule. See [ADR 0013](docs/adr/0013-project-dashboard-and-item-attribution.md)
for definitions, bounds, caching and attribution, and [ADR 0010](docs/adr/0010-workspace-progress.md)
for snapshot retention. Phase 11 remains on hold.

LiveKit sends signed webhooks to `http://host.docker.internal:4000/v1/rooms/webhook`.
API and worker each print provider/model names once at startup. **Settings → System readiness**
shows the API selection and the worker's expiring provider heartbeat; no keys are exposed.

`ANALYSIS_MIN_WORDS` defaults to 20. Smaller transcripts produce a saved PDF explaining
“No speech detected” or “Too little speech to summarize” without calling the LLM. Empty
extractions say “No decisions or action items were identified.” Newly generated PDF footers
and the meeting page show actual providers/models, word count and detected speech duration.
Fake results carry a red **TEST DATA (fake provider)** label. Counts, successful-request
speech seconds and audio-level metadata remain in processing-step metadata after PDF-only
retention removes audio/transcript content. Older purged meetings show unavailable values;
their historical counts cannot be reconstructed. Retry PDF generation to stamp an older PDF
with the metadata still available. No transcript, summary or audio content enters these diagnostics.

Docker Desktop resolves that hostname itself; the host API listens on
`0.0.0.0:4000`. Container loopback cannot reach the host API. Redis uses `127.0.0.1`
from host processes. Accepted webhooks log only signature verification, never the body.

On Docker Desktop, leave `LIVEKIT_HOST_GATEWAY` unset. A forced `extra_hosts` entry
shadows Desktop DNS and a LAN IP can become stale after a network change. After removing
an old override, run `docker compose -f infra/docker-compose.yml --profile rooms up -d
--no-deps --wait livekit-server` to recreate LiveKit. No storage volumes need resetting.

On native Linux Docker Engine, set `LIVEKIT_HOST_GATEWAY=host-gateway` in `.env.local`
for `pnpm dev:full`, or explicitly include `-f infra/docker-compose.host-gateway.yml`
after the base Compose file when starting rooms. The webhook hostname stays unchanged.

With the API running, use `pnpm check:rooms` before real AI testing. It sends an unsigned
request **from the LiveKit container** and expects the webhook signature validator to
reject it with 401. Host `/ready` and container health alone cannot detect broken callbacks.
Per-track recording starts on signed microphone `track_published` events; if these never
arrive, no Egress job, audio upload, transcription, analysis or PDF can be created.

The two-browser room smoke test uses the managed stack and a disposable database. Set
`E2E_ROOMS=1 E2E_AUDIO_FILE=<absolute-speech.wav>` and run `pnpm test:e2e e2e/rooms.spec.ts`.
Use your shell's environment-variable syntax. The managed stack uses fake AI providers and
local LiveKit. The test checks recording becomes active before ending the room and downloads
the generated PDF.

### Gmail and testing with a second person

Keep SMTP credentials only in ignored `.env.local`; never commit them. Use the Gmail
settings in `.env.local.example` with a Google app password, then run
`pnpm email:test person@example.com`. It verifies SMTP before sending and prints only a
sanitized result. The API and worker report the selected transport at startup without credentials.
Pending invitations show whether they were sent through SMTP, captured by local Mailpit (not
delivered to a real inbox), or not sent. **Resend invitation** uses the current transport and
replaces the link.
Automated tests use a memory or mocked transport and CI cannot send real SMTP email.
Production requires SMTP; `mailpit` and `log` are development only.

For a free temporary public web address, run Cloudflare's quick tunnel:
`cloudflared tunnel --url http://localhost:3000`. Set `PUBLIC_WEB_URL`, `WEB_ORIGIN`
and `BETTER_AUTH_URL` to the resulting HTTPS origin and restart `pnpm dev:full`.
The public origin is included in trusted auth origins; always open the same public
origin so host-only, SameSite=Lax cookies work. Development keeps secure cookies off;
production uses Secure cookies and HTTPS. Do not widen cookie domains or disable
SameSite. This is a temporary development test, not a deployment.
LiveKit media may also need its public URL and reachable media ports configured;
tunnelling the web app alone does not expose LiveKit media.

### Workspace names and duplicate cleanup

Workspace names are unique within each user's memberships after trimming, collapsing whitespace
and ignoring case. Creation and rename serialize their check and writes in one database transaction.
Creation accepts an `Idempotency-Key`; the browser retains one key for retries of each form view.
Onboarding returns an existing workspace. Use **Create workspace** in the switcher to create another.

`pnpm workspaces:duplicates` reports duplicate groups without changing anything. The output includes
member, meeting and PDF counts, creation times, emptiness and deletion eligibility, without identities.
`pnpm workspaces:duplicates --delete-empty` is also a dry run. Applying requires both
`--delete-empty --yes`; `--dry-run` overrides `--yes`. Cleanup rechecks eligibility under a transaction
lock, keeps the oldest workspace, and refuses any workspace with meetings or other members.
Owners may instead delete a workspace in Settings by typing its exact name. Deletion stops room
recording and processing, aborts uploads, removes storage and cascades data, retaining an audit entry.
Maintenance sweeps storage again for late writes from cancelled workers or previously issued URLs.

Browser tests run through `pnpm test:e2e [spec]`, which creates and drops a disposable PostgreSQL
database and uses an isolated queue prefix. The database role needs CREATE DATABASE permission.
Do not invoke Playwright tests directly or use `E2E_REUSE_FULL=1`. When development servers are
running, select free ports with `E2E_BASE_URL` and `E2E_API_PORT`; tests use `.next-e2e` for web output.
