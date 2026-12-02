# CLAUDE.md — conventions for working in this repo

Meeting Hub is a modular monolith: **web** (Next.js), **api** (Fastify) and **worker** (BullMQ) in one
pnpm + Turborepo workspace. Read `docs/adr/0001-modular-monolith-and-stack.md` before changing architecture (and ADR 0002 for auth,
ADR 0003 for meetings and uploads, ADR 0004 for the processing pipeline).
Ask before changing anything recorded in an ADR; record new architectural decisions as a new ADR.

## Commands

```bash
pnpm infra:up && pnpm db:migrate && pnpm dev   # full local stack
pnpm lint && pnpm typecheck && pnpm test       # must pass before every commit
pnpm format                                    # Prettier (any package); the pre-commit hook formats staged files
pnpm test:integration                          # Testcontainers; needs Docker
pnpm test:e2e                                  # Playwright smoke test; needs infra + migrated DB
pnpm db:generate                               # after editing packages/db/src/schema
pnpm openapi:export                            # after changing any API route or contract
pnpm --filter @meeting-hub/server <script>     # run a script in one package
```

## Layout

```
apps/server/src/
  api.ts, worker.ts, migrate.ts   entry points (composition only)
  worker-runtime.ts               the worker composed (maintenance, step workers, outbox, sweeper); tests use it too
  app.ts, deps.ts                 Fastify app factory and dependency wiring
  http/                           routes, error handler, request IDs, readiness
  jobs/                           queues, default job options, processors, BullMQ step queue
  modules/processing/             step registry, pipeline driver, sweeper, run service, progress (ADR 0004)
  modules/<name>/                 domain modules; public API is index.ts
  lib/                            config, logger, errors, db, redis, s3 (no domain logic)
packages/db/                      Drizzle schema (src/schema) + SQL migrations (migrations/)
packages/contracts/               Zod request/response schemas + exported openapi.json
packages/config/                  tsconfig bases, ESLint flat config, Prettier
apps/web/src/lib/api/             openapi-fetch client; schema.d.ts is GENERATED
apps/web/src/proxy.ts             optimistic auth redirect (Next.js Proxy); real checks are server-side
apps/web/e2e/                     Playwright smoke test (Mailpit for email)
```

## Module boundary rules (enforced by `eslint-plugin-boundaries`)

- `lib/` imports only `lib/`.
- `modules/<x>` imports `lib/` and **other modules only via `modules/<y>/index.ts`** — never internals.
- `http/` and `jobs/` import `lib/` and modules' `index.ts`.
- Entry points / `app.ts` / `deps.ts` wire everything and may import anything.
- Don't silence `boundaries/dependencies`; if a rule blocks you, the design needs discussing.
- New domain module = new folder in `src/modules/` with an `index.ts` exporting its public API.

## Feature flags

User-facing features under development get a feature flag. Foundational CRUD that other features depend on
(e.g. meetings) does not. To gate a feature:

1. Add the key to `apps/server/src/modules/platform/flags/definitions.ts` with a safe default (usually `false`).
2. Check `flags.isEnabled('<key>', { workspaceId })` at the feature's entry point (route, job, UI-facing API).
3. Turn it on via a `feature_flags` row (global: `workspace_id IS NULL`) or `FEATURE_FLAGS_OVERRIDE` locally.
4. Remove the flag and dead branch once the feature is fully rolled out.

## Auth, workspaces and authorization (ADR 0002)

- Better Auth is mounted on the API at `/api/auth/*` (allowlist in `http/routes/auth.ts`); the web app proxies
  `/api/auth/*` and `/v1/*` so the browser is same-origin. A Better Auth "organization" **is** a workspace:
  say "workspace" in code, API and UI; Better Auth's tables keep their names.
- **Every `/v1` route declares `config.access`**: `{ kind: 'public' }`, `{ kind: 'authenticated' }` or
  `{ kind: 'workspace', action, flag?, workspaceFrom?, unlessSelf? }`. `http/access.ts` enforces it in one
  `onRequest` hook (requireSession → requireWorkspace → flag → `authorize`). A `/v1` route without it fails at startup.
- **Permissions are data**: `modules/auth/authorization/permissions.ts` (role × action). `authorize(actor, action,
resource)` and Better Auth's access-control roles are both derived from it. Add an action there, never an
  ad-hoc role check. Relationship rules (no granting above your role, admins can't touch owners, last owner)
  live in `role-rules.ts`.
- **404, not 403, across tenants**: not a member / wrong workspace / unknown id → 404 (`requireWorkspace`).
  403 only for members whose role lacks the action.
- **Workspace-scoped repositories**: every method on a tenant-owned table takes `workspaceId` (or resolves it through
  the caller's membership). No unscoped "find by id" for tenant data.
- Workspace mutations go through our services, which call Better Auth server-side (`auth.api.*` via `callAuth`) after
  our checks, then write side effects (settings, people, audit). Don't expose Better Auth's `/organization/*` endpoints.
- **Audit**: record security-relevant actions with `AuditService.record` (actions listed in `modules/audit`).
  `audit_logs` is append-only (DB trigger). Never put passwords, tokens or meeting content in `metadata`.
- **Authorization matrix test** (`apps/server/test/authorization-matrix.int.test.ts`) runs every `/v1` route × owner/
  admin/member/viewer/non-member/signed-out plus cross-workspace 404s. **A new route needs an entry in its `ROUTES`
  table** (access + how to build a valid request), or the test fails.
- Better Auth schema: `pnpm --filter @meeting-hub/server auth:schema` regenerates the CLI's view; reconcile with
  `packages/db/src/schema/auth.ts`, then `pnpm db:generate`.

## Code conventions

- TypeScript strict; no `any` without a comment explaining why. Validate all external input with Zod.
- Web: Next.js 16 has breaking changes from older versions (APIs, conventions, file layout). Read the matching guide
  in `apps/web/node_modules/next/dist/docs/` before writing web code, and heed deprecation notices.
  `agentRules: false` in `next.config.ts` stops `next dev` from writing its own `apps/web/AGENTS.md`/`CLAUDE.md`.
- Config: add new env vars to `lib/config.ts` **and** `.env.example` (with a comment). Never read `process.env` elsewhere.
- Errors: throw `AppError` subclasses with a stable `UPPER_SNAKE` `code`; never rename an existing code.
  API errors are `application/problem+json`. In jobs, throw `PermanentError` for non-retryable failures
  and `RetryableError` (or any error) for transient ones.
- Logging: use the injected pino logger (`req.log` in routes); no `console`. Never log meeting content —
  fields named `transcript`, `text`, `content` are redacted, so keep those names for such data.
- DB: schema changes only via `pnpm db:generate` → review the SQL → commit migration + snapshot.
  UUIDv7 primary keys (`DEFAULT uuidv7()`). Timestamps are `timestamptz`.
  Hand-written SQL (extensions, data fixes) goes into the generated migration file or `drizzle-kit generate --custom`.
- Cross-module side effects: write a `domain_events` row in the same transaction (outbox).
- API contracts: define schemas in `packages/contracts` with `.meta({ id })`, use them in routes,
  then `pnpm openapi:export` and commit `openapi.json` + `schema.d.ts` (CI fails on drift).
- Jobs: add queue names to `jobs/queues.ts`; rely on `defaultJobOptions`; make processors idempotent.
- Pin exact dependency versions; check the latest stable version before adding one.

## Meetings, uploads and storage (ADR 0003)

- **Bytes never pass through the API.** Browsers upload recordings straight to S3 with presigned multipart URLs;
  the API only creates, signs, completes and aborts uploads (`modules/media`) and keeps Postgres in step
  (`modules/meetings`). Never add a route that accepts file bodies.
- **Storage keys** come only from `modules/media/storage-keys.ts`: `ws/{workspaceId}/meetings/{meetingId}/<kind>/{uuid}`.
  Never put file names or other user input in a key; the original name lives in `recordings.original_filename`.
  Everything a meeting owns sits under its `ws/{wid}/meetings/{mid}/` prefix — deletion sweeps that prefix.
- Presign with `deps.s3Signer` (`S3_PUBLIC_ENDPOINT`), call storage with `deps.s3`. The S3 client computes
  checksums only `WHEN_REQUIRED`; don't change that or presigned part URLs break in browsers.
- **Upload rules** (type allowlist, default size limit) live in `@meeting-hub/contracts/upload-rules` (no Zod) and are
  shared by API and web; the API's `MAX_UPLOAD_BYTES` is what's enforced.
- Bucket **CORS must allow the web origin and expose `ETag`** (set by `infra/garage/init.sh` locally; see README for
  production). Without it browser uploads can't complete — and only browsers notice.
- **Outbox:** state changes other modules/phases react to write a `domain_events` row in the **same transaction**
  (e.g. `recording.uploaded` in `UploadTx.markUploaded`). Payload: ids and storage keys, never meeting content.
  Event types are stable strings; consumers must be idempotent.
- **Idempotency:** retried client operations take an `Idempotency-Key` (unique per workspace); completion locks the
  recording row (`withLockedUpload`) so repeats return the same result without side effects.
- Deleting tenant data with storage behind it = soft delete (`deleted_at`, filtered everywhere) + a maintenance job
  that removes objects, then rows, then audits; an hourly sweep re-enqueues anything left behind.
- Members may edit/upload only meetings they created (`authorization/meeting-rules.ts`) → 403, not 404.
- Integration tests use a real Garage container (`test/support/garage.ts`) — don't stub S3 on upload paths.

## Processing pipeline (ADR 0004)

- **Postgres is the truth, BullMQ delivers.** Run and step state lives in `processing_runs` / `processing_steps`; a job is
  `{ runId, step }` with id `{runId}.{step}` (BullMQ rejects a bare `:`). Never put state only in Redis: the sweeper
  must be able to rebuild queued work from the database.
- **New step = registry entry** in `modules/processing` (`StepDefinition`: name, queue, runStatus, maxAttempts, backoff,
  timeout, weight, `isAlreadyDone`, `execute`). Append it to a **new** `PIPELINES` version; never edit an existing
  version. Add its queue to `jobs/queues.ts` and the name to `STEP_NAMES` in `@meeting-hub/contracts`.
- **`isAlreadyDone(run)` is check-before-do**: true when this run's output for the step already exists. `execute` returns
  `commit(tx)` (rows written in the transaction that marks the step succeeded) and `discard()` (removes what it wrote).
  Outputs use keys derived from the run id, so a retry overwrites instead of duplicating.
- **Typed errors**: `PermanentError` (stable `UPPER_SNAKE` code, user-safe message, internal reason in
  `details.internal`) fails the step and run at once; `RetryableError` or anything else is retried with jittered backoff.
  User-safe messages never mention tools, paths or storage; `error_detail` is owner/admin only. Never put media content
  or signed URLs in errors, logs or step metadata.
- **ffmpeg rules**: build every command line in `modules/media/ffmpeg/args.ts`: local temp files as `file:<path>`, never a URL;
  always `-protocol_whitelist file,pipe`, `-format_whitelist`, `-nostdin`, a thread limit and `-t`. Run through
  `runProcess` (no shell, timeout + AbortSignal → SIGKILL) inside `withJobDir` (always removed). Unit tests assert the
  flags; don't bypass them.
- **Cancellation**: steps call `ctx.checkpoint()` between sub-phases and pass `ctx.signal` to every I/O call. Deleting,
  purging or abandoning a meeting cancels its run via the injected `RunCanceller`.
- **Outbox handlers** (`OutboxHandler`): idempotent, effect written in the dispatcher's transaction (it marks the event
  processed in the same one); enqueue or publish in the returned after-commit callback. A handler behind a `flag` leaves
  events unprocessed while it's off. Payloads hold ids and keys only.
- Integration tests run the real worker runtime and real ffmpeg (`test/processing.int.test.ts`); use a unique queue
  prefix per test file and `pipeline.media` flag rows per workspace so files don't process each other's events.

## Testing expectations

- Unit tests (`*.test.ts`) for any logic: pure functions, services with injected fakes, error mapping.
- Integration tests (`*.int.test.ts`) with Testcontainers for anything touching Postgres/Redis
  (migrations, repositories, routes end-to-end, job processing). Use `pgvector/pgvector:0.8.7-pg18-trixie`.
- New routes: at least one `app.inject` test for the happy path and one for the problem+json error path.
- New flags: test both on and off paths.
- Server integration tests share one Postgres/Redis/Garage per run (`test/support/global-setup.ts`); build the app with
  `createTestApp()` from `test/support/harness.ts` and isolate with unique emails (`uniqueEmail`).
- New `/v1` routes: add them to the authorization matrix test's `ROUTES` table.
- E2E (`apps/web/e2e`, Playwright) covers the main browser flow only; keep it to smoke tests.

## Git

- Create a feature branch before committing; merge it into `main` after required checks pass.
- Conventional commits (`feat(scope):`, `fix:`, `chore:`, `test:`, `docs:`, `build:`), small and logical.
- Never commit `.env` or real secrets. Local dev credentials live only in `.env.example` / `docker-compose.yml`.
- Never run Prettier on generated files (`openapi.json`, `schema.d.ts`, migration snapshots). Every `format` script
  passes the root `.prettierignore` and `.gitignore` explicitly, and the pre-commit hook (simple-git-hooks + lint-staged)
  formats only staged files with the same ignore files. Don't run bare `prettier .` inside a package.

## Transcription (ADR 0005)

- Preserve pipeline v1 for workspaces with `transcription.enabled` off. Pipeline v2 adds
  `transcribe`. Its delayed BullMQ polls reuse the provider job receipt in Postgres.
- Keep provider response bodies and transcript text out of logs, errors, job payloads, audit
  metadata and request URLs. Send search terms in the JSON body of the transcript search route.
- Publish the new current transcript, segments and speakers in the same transaction as step
  completion. Keep previous revisions until meeting purge. All transcript access is workspace-scoped.
- The fake provider consumes S3 audio but returns fixture text. CI and local smoke tests use it.

## Analysis (ADR 0006)

- Keep pipeline v1 and v2 unchanged. Version 3 adds the analysis worker and produces cited documents.
- Treat transcript text, names and glossary terms as untrusted prompt data. Keep prompts and extracted text out of logs and queue payloads.
- Store validated checkpoints and usage in Postgres. Publish decisions, action items and evidence with the current pointer in one transaction.
- Preserve earlier document revisions and their human edits. Fake providers are used by CI.

## Document review, exports and sharing (ADR 0007)

- Never log exported content, tracker search terms, raw share tokens, or URLs containing them.
  Public views are read-only projections with no-store and no-index headers and uniform missing-link errors.
- Share links cascade with meeting purge. Workspace sharing settings are checked at creation and public access.
- Exports of a document and transcript use the transcript revision cited by that document.
- Track current documents only. Reuse the meeting role rules and content-free audit for review edits.
  Keep all Phase 7 flags disabled by default.

## Out of scope until their phase

Embeddings, semantic search, Q&A, Google Meet integration, 2FA/SSO, Postgres RLS (hardening),
production email provider, and deployment. Do not create `packages/ai` or `evals/` until those phases start.

## Workspace progress (ADR 0010)

- The project dashboard and progress APIs/snapshots always render (ADR 0013 supersedes the
  `progress.enabled` UI/job gate). `/w/:slug/progress` redirects to the workspace root. Current totals share the
  tracker's current-document and nondeleted-meeting scope. Rejected items never enter completion.
- Migration 0009 owns progress (0008 already belongs to Phase 9). Item triggers write status events
  and content-free outbox notifications transactionally. Document edits set the local actor ID.
- Only upsert today's workspace-calendar snapshot; never reconstruct past counts from current
  documents. Preserve backfill markers and report unavailable baselines as null.
- Reuse the maintenance queue and durable refresh markers. Keep queries scoped, indexed, bounded
  and time-limited. Historical workspace snapshots cannot be filtered by current owner/meeting.
- Meeting purge cascades item events; anonymous historical workspace aggregates survive. Workspace
  purge cascades all progress tables. CSV export audits contain no chart data or meeting content.
- Recharts is MIT; maintain a table fallback, print output, patterns and tracker links for charts.

## Dashboard and item attribution (ADR 0013)

- Migration 0016 adds speaker snapshots, categories and weekly summary caches. Attribute only
  from cited evidence and known display names; anonymous speaker labels do not become names.
  Snapshot in the publication transaction before pdf_only deletion. Owners stay separate.
- Use `speakerTitle` for PDFs, meeting pages, trackers and exports. Do not turn paraphrases into quotes.
- Category keys are stable across renames; normalize against the workspace vocabulary and fall
  back to Other. Owners/admins manage the vocabulary; meeting edit rules govern item categories.
- Dashboard stats use tracker scope and workspace calendar dates. Exclude unknown legacy
  completion times; missing snapshots and comparison baselines remain unavailable.
- Weekly AI inputs contain computed stats and bounded item titles only. Validate all numbers,
  cache by workspace/week/hash/model, debounce automatic refresh and use templates on failure.
  Never log prompts, transcript or summary content. Extend the authorization matrix for new routes.

## Live meeting rooms (ADR 0008)

The rooms module owns room/session state and provider adapters. Keep join tokens and webhook bodies out of logs.
Only consented identities may publish to a recorded session. Egress objects stay beneath the meeting prefix.
Mixed audio emits recording.uploaded through the transactional outbox. For new meetings, participant tracks are temporary processing input (ADR 0011).
Gate room entry points with rooms.enabled. Keep synthetic room recordings confined to the fake provider.

## Free AI and track speakers (ADR 0009)

- Real external transcription/analysis requires workspace `external_ai_enabled`; check again before every external request, including fallback and resumed chunks. Local fake fixtures send no external data. Never automatically enable workspace consent.
- Groq/Gemini are the hosted free path; AssemblyAI/Anthropic remain explicit opt-ins. Never automatically fall back to a paid adapter. Verify model availability and account quotas before changing defaults; Gemini's public docs do not guarantee a universal free quota.
- Gate attendance-based speakers with `transcription.per_track_speakers` (default off). Restore silence-trim and chunk timestamps before adding track offsets. Do not infer identities from diarization. Mixed fallback and uploads have generic speaker labels.
- Persist successful chunk content/async receipts and source plans in scoped transcription checkpoints. Keep content out of step metadata, queues, error details and audit. Shared Redis quota reservations apply across workers and `check:live`; Redis failure must defer work.
- Save quota retry times in Postgres and release the worker. Quota waits do not exhaust normal attempts, and recovered jobs must honor the saved retry time. Drop uncited items; repaired extraction must remain visibly low confidence.
- Preserve migration 0007's selective attendance SET NULL and migration 0008's selective speaker/action identity SET NULL clauses when regenerating migrations. Null only optional identity columns, never tenant/revision columns.
- `pnpm check:live <file> [--show]` is a manual, real-key check outside the database, never a CI job. Do not claim real-provider quality or real-microphone verification from mocked HTTP or fake-device browser tests.

## Saved decision PDFs and temporary input (ADR 0011, Phases 8.5/8.6)

- Phase 11 remains on hold. `pnpm dev:full` owns local full enablement and the demo seed.
- The 8.6 amendment wins over older recording/playback rules. New audio/peaks use `temp/` storage
  keys. Purge immediately after committed transcription or permanent failure; quota/transient waits
  retain input until the hard TTL. Keep purged provenance rows with no usable object keys. Sweep
  retention independently of LiveKit reachability. Delete both temp and permanent prefixes on purge.
- The results module owns immutable `document_files` and retention. Item/publication triggers mark a
  durable dirty timestamp; render after a quiet period. Verify stored PDF bytes with GET/hash before
  deleting transcript text. Regenerate PDFs from structured data after edits and retain prior files.
- `pdf_only` is the workspace default. Preserve speaker/time citation snapshots and owner identities,
  then delete transcript/segment/speaker/checkpoint rows after verified PDF storage. Document source
  transcript UUIDs remain provenance without requiring retained text. Never purge legacy meetings
  automatically. Owner bulk purge requires a matching count/size preview and typed confirmation.
- All saved file routes are workspace-authorized; never expose temporary media URLs/downloads.
  PDF-only transcript/search/export/share/re-analysis return stable RFC 7807 errors. A retained
  transcript supports analysis-only regeneration without audio. Item editing/review always works.
- Reuse Phase 7's renderer, Phase 8's LiveKit controls and data channel, and the existing outbox.
  Persist chat only as the authenticated sender, idempotently; keep chat/document/transcript text
  out of logs, errors, audits and queue payloads. Retention audits report counts/reasons only.
- New public APIs require contracts, regenerated OpenAPI/types and authorization matrix entries.
  Local fake-provider tests do not establish real provider or microphone quality.
