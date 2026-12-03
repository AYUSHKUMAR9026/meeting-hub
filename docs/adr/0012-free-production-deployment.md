# ADR 0012: Free production deployment prerequisite review

Status: Accepted — configurable provisional defaults approved; runtime validation in progress

Date checked: 2026-12-03

ADR 0013 explicitly reserved 0012 for deployment. This fills that reservation.
Production code is implemented. No real cloud resources, real secrets or server
deployment have been created.

## Decision gate

The owner subsequently approved the provisional limits as configurable defaults
and authorized the rest of Phase 11. The original Step 0 gate below is historical;
it no longer blocks implementation. Production capacity remains provisional until
measured on the real Oracle ARM VM. See the implementation decisions at the end.

ARM64 image availability passes. Capacity is **not verified** for the requested
single Always Free VM. Stop before Phase 11 steps 1–8, as requested. The Egress
CPU recommendation exceeds the entire documented free VM allowance. This is a
sizing blocker, not proof that a small audio-only workload cannot run.

Gemini's exact project quotas also require an owner check: public documentation
does not publish numeric RPM/TPM/RPD for our selected model. Do not invent limits
or use paid-tier batch limits as free interactive limits.

## Image evidence

Read upstream documentation and queried Docker Hub registry indexes directly with
`docker buildx imagetools inspect IMAGE --raw`. This needs no Docker daemon and
does not pull or run images. Every following tag contains both linux/amd64 and
linux/arm64 manifests; unknown/unknown attestation entries were excluded.
These are architecture candidates, not security-scanned production approvals.
Caddy is a pinned candidate; the other tags match `infra/docker-compose.yml`.

| Image                               | linux/arm64 child manifest SHA-256                                 |
| ----------------------------------- | ------------------------------------------------------------------ |
| pgvector/pgvector:0.8.7-pg18-trixie | `74688072cb3566bff8c052b382af31f397de6ae8547cfca754becab91db3c907` |
| redis:8.8.3-alpine                  | `99636c85a4604b35c490ce2940f9ba10d569b617bafffa18e43852015bb92332` |
| dxflrs/garage:v2.4.1                | `2749e37137dae41459f49955e8082951f4a1ebea4e25d153182039f20a4b5974` |
| livekit/livekit-server:v1.9.11      | `1fe7f9e6a2093b8b390ccf1d887b7b5a07b8a658984004809e0b202edca63aac` |
| livekit/egress:v1.15.0              | `4cb248a5d95c52f2f2fd57c632164b5b84dfa9638f7a7ddf5384b642ae37846f` |
| caddy:2.10.2                        | `8dbca3525dd8dce671e495665a0eb297a83ec87ee30f373947d0ea93115949db` |

Official upstream documentation (checked on the date above):

- [pgvector Docker installation](https://github.com/pgvector/pgvector#docker)
- [Redis official image](https://hub.docker.com/_/redis)
- [Garage quick start](https://garagehq.deuxfleurs.fr/documentation/quick-start/)
- [LiveKit server deployment and official image link](https://github.com/livekit/livekit#self-host)
- [LiveKit Egress deployment](https://docs.livekit.io/transport/self-hosting/egress/)
- [Caddy official image](https://hub.docker.com/_/caddy)

Registry indexes, rather than generic architecture claims in documentation, are
the evidence for these exact tags. Repeat the command for each tag above before
implementation; pin the eventual multi-platform index digest in Compose.
`docs/spikes/egress-arm.md` is unnecessary: the specified no-ARM64 condition did
not occur. Application web/API/worker multi-arch builds remain untested.

## Oracle constraints

[Oracle Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
currently specifies 1,500 A1 OCPU-hours and 9,000 GB-hours monthly, equivalent to
**2 OCPUs / 12 GB RAM** for Always Free tenancies, in the home region. Budget for
744 hours in a 31-day month: 1,488 OCPU-hours and 8,928 GB-hours. Shared boot/block
storage allowance is 200 GB, with five volume backups. Free-only Object Storage
allows 20 GB combined and 50,000 API requests/month. Capacity availability is not
guaranteed.

Oracle may reclaim idle instances after seven days when all conditions hold:
95th-percentile CPU below 20%, network below 20%, and A1 memory below 20%.
Do not manufacture load to avoid reclamation. Recovery must survive loss of the VM.

[Oracle's price list](https://www.oracle.com/cloud/price-list/) describes a larger
paid-tenancy allowance; it must not replace the free-tenancy sizing above. No
paid account upgrade is assumed or authorized.

## Capacity assessment

[LiveKit recommends at least 4 CPUs and 4 GB RAM per Egress instance](https://docs.livekit.io/transport/self-hosting/egress/).
Its documentation notes job costs differ and direct TrackEgress can avoid
transcoding. ARM64 availability does not establish audio-track capacity.

Illustrative RAM budget, **estimates, not measurements or Compose limits**:

| Service group                              | GiB reserved for planning |
| ------------------------------------------ | ------------------------: |
| OS, Docker, page cache                     |                       1.5 |
| Egress                                     |                       4.0 |
| PostgreSQL                                 |                       1.0 |
| Web, API, worker (including PDF rendering) |                       2.0 |
| Redis, Garage, LiveKit server, Caddy       |                       1.5 |
| Remaining headroom                         |                       2.0 |

RAM could fit a small deployment; CPU is the unresolved constraint. PDF rendering,
backup compression and concurrent participant recordings contend with realtime
media on only two CPUs. No defensible room/participant cap can be claimed before
an approved audio-only benchmark, including overlapping finalization and backup.
The local Docker Linux engine is unavailable, so no runtime or load test ran.

## Free AI constraints

Selected models come from `apps/server/src/lib/config.ts` and `.env.example`.
[Groq rate limits](https://console.groq.com/docs/rate-limits) show:

| Model                  | RPM |   RPD |   TPM |     TPD | Audio seconds/hour | Audio seconds/day |
| ---------------------- | --: | ----: | ----: | ------: | -----------------: | ----------------: |
| whisper-large-v3-turbo |  20 | 2,000 |     — |       — |              7,200 |            28,800 |
| whisper-large-v3       |  20 | 2,000 |     — |       — |              7,200 |            28,800 |
| openai/gpt-oss-20b     |  30 | 1,000 | 8,000 | 200,000 |                  — |                 — |

Limits are organization-wide, with possible account exceptions. Confirm the Free
Plan tab and account limits manually; no provider account was accessed. Honor
429 and Retry-After. Two audio-hours/hour and eight audio-hours/day are aggregate
track allowances: four continuously recorded participants consume four track-hours
in one meeting hour, before retries. Workspace meeting minutes alone cannot cap
provider use; track duration, tokens and request counts also need global budgets.

[Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.5-flash-lite)
lists free input/output for `gemini-3.5-flash-lite`, with free-tier content used
to improve products; paid tools/features cannot be assumed free.
[Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)
are project-wide, vary by account and model, and are not guaranteed. RPD resets at
midnight Pacific. The owner must read active RPM/TPM/RPD in AI Studio for this
model, without sending API keys or meeting content. Keep AI disabled until those
budgets are configured. No numeric free Gemini throughput is verified here.

## Owner decision required

1. Approve a narrowly scoped audio-track capacity spike for 2 OCPU / 12 GB,
   initially targeting one room, with caps determined by measurements. This is
   the preferred next investigation and does not approve a production capacity claim.
2. Approve investigation of another recording design (direct track capture or
   client recording), preserving participant identity, temporary audio and TTL.
3. Change the host constraint only after another host's free limits are verified.

Building Egress from source does not resolve CPU sizing; the ARM image already
exists. No alternative host or recording design is adopted without approval.
Exact Gemini quotas remain a manual prerequisite under every option.

## Validation and deferred work

All six registry checks succeeded for both target architectures. Documentation
only; no E2E run, cloud action, provider request or server deployment. Production
configuration, threat model, hardening, backups, CI, runbook and rehearsal remain
deferred behind Step 0. No PR merge or claim of green main CI is made.

## Approved audio-track spike (2026-12-03)

The owner approved investigating 2 OCPU / 12 GB with audio-only Track Egress per
participant. RoomComposite and headless Chrome are excluded. If a fallback mix is
required later, generate it with FFmpeg from the stored participant tracks after
the room closes, preserving start-time offsets. Do not introduce a mixed Egress.
Existing application RoomComposite fallback remains a required future change;
this spike does not change product recording behavior.

Scripts are in `deploy/spikes/`; `.github/workflows/capacity-arm.yml` provides a
manual native ARM64 runner (`ubuntu-24.04-arm`). **Neither native ARM64 nor QEMU
was run here.** Docker's Linux engine is unavailable and GitHub CLI is unauthenticated.
The workflow is restricted to public repositories to avoid private billed minutes.
It has not been dispatched. No cloud or provider account was accessed.

### Results and uncertainty

| Requested measurement                                              | Result                                                  |
| ------------------------------------------------------------------ | ------------------------------------------------------- |
| Idle CPU/memory: web, API, worker                                  | Not measured; no production stack exists                |
| Idle CPU/memory: PostgreSQL, Redis, Garage, LiveKit, Egress, Caddy | Not measured; native ARM64 harness provided             |
| Egress CPU/memory at 1, 2, 4, 6 concurrent audio tracks            | Not measured; harness measures stages and idle baseline |
| LiveKit CPU with N audio+video publishers/subscribers              | Not measured; N=1/2/4/6, synthetic 360p15 video planned |
| FFmpeg normalization and silence trimming: 10-minute track         | Not measured; three-repetition microbenchmark provided  |
| FFmpeg normalization and silence trimming: 60-minute track         | Not measured; three-repetition microbenchmark provided  |

No seconds, CPU percentages or memory observations are estimated as measurements.
Local validation only covers Python syntax, ARM preflight refusal and workflow
structure. The harness excludes S3 recording uploads and actual application
processing; consult its README before treating results as capacity evidence.

### Provisional limits for review — estimates, not enforced or validated

Start with **one global room**, **four participants per room**, one microphone
audio track per participant and 360p15 video. No concurrent screen sharing in this
initial budget. Investigate six participants as overload margin, not an approved
product limit. Actual publication count and video bitrate must be bounded server
side before enabling production rooms.

Heavy worker concurrency: **one globally**, including normalization, trimming,
mixing, PDF rendering and backup compression. While any room or recording is
active, admit no new heavy jobs. A room request must wait for an already-running
heavy job to finish before opening; merely delaying new jobs is insufficient to
prevent overlap. Redis/API lightweight work continues. Require room activity and
heavy-job admission to share a durable global lease/lock with crash recovery.
Audio waiting for processing still expires at the existing 48-hour TTL; scheduling
must not extend retention. No scheduling implementation is authorized yet.

| Container                           | Proposed memory ceiling (MiB) |
| ----------------------------------- | ----------------------------: |
| web                                 |                           256 |
| API                                 |                           512 |
| worker (one heavy job)              |                         1,536 |
| PostgreSQL                          |                         1,536 |
| Redis                               |                           256 |
| Garage                              |                           384 |
| LiveKit server                      |                           768 |
| LiveKit Egress (direct tracks only) |                         2,048 |
| Caddy                               |                           128 |
| **Container total**                 |          **7,424 (7.25 GiB)** |

Reserve **2 GiB for OS/Docker**, leaving **2.75 GiB** out of a nominal 12 GiB for
additional cache, kernel/network buffers and transient demand. Even interpreting
12 GB as decimal leaves about 1.93 GiB beyond those allocations. Check actual
MemTotal before applying limits. All ceilings are planning estimates; notably
the Egress ceiling is below the generic 4 GB recommendation and requires direct
track validation. Do not count idle usage as peak usage or assume a memory limit
reserves physical RAM. CPU remains two cores shared by all services.

These limits are a candidate experiment configuration, **not production capacity
approval**. Acceptance requires the measurements and soak described in the spike
README, then an owner decision. The rest of Phase 11 remains deferred. Exact
Gemini project quotas still require the manual check identified above.

## Phase 11 implementation decisions (2026-12-03)

The owner approved `MAX_CONCURRENT_ROOMS=1`, `MAX_PARTICIPANTS_PER_ROOM=4` and
`HEAVY_JOB_CONCURRENCY=1` as configurable defaults. The preceding deferral and
approval statements are superseded. Every memory ceiling has a Compose env setting:
`WEB_MEMORY=256m`, `API_MEMORY=512m`, `WORKER_MEMORY=1536m`,
`POSTGRES_MEMORY=1536m`, `REDIS_MEMORY=256m`, `GARAGE_MEMORY=384m`,
`LIVEKIT_MEMORY=768m`, `EGRESS_MEMORY=2048m`, `CADDY_MEMORY=128m`.
These are **provisional until measured on the real Oracle ARM VM**. Two-core
spike runs mark generator CPU contention explicitly; x86 rehearsal is not ARM
capacity evidence. No feature assumes a measured throughput figure.

Admission and heavy work share a PostgreSQL advisory lock. Room creation holds
an exclusive transaction lock; heavy jobs hold a shared session lock plus a
global numbered slot. A worker crash drops the session lock. Rendering uses the
same gate after TTL cleanup, so a live call never suspends hard expiry. Backups
take an exclusive session lock and pause application writers for DB/PDF consistency.
Connection-loss races remain a reason for conservative CPU headroom and bounded
job timeouts. A waiting-list entry is a 30-minute availability watch, not a FIFO
slot reservation; it carries only IDs, is opt-in and never auto-joins a room.

Workspace quota admission reserves the configured maximum room/upload minutes
per meeting per UTC month under a workspace lock. Failed/deleted meetings do not
refund the reservation, preventing delete/retry quota bypass. This conservative
policy may consume allowance sooner than actual meeting durations. Owners see
the configured allowance; an operator can adjust it. Provider-specific weighted
quotas and “waiting for free quota” remain independent. Uploads default to 256 MiB
in generated production configuration.

Production uses SMTP, secure cookies, a single trusted Caddy hop, exact public
origins and invite-only signup by default. New-user database hooks cover both
password and OAuth registration. Account deletion requires transferring/deleting
owned workspaces. Owner-only JSON export contains workspace records and authenticated
PDF links and is bounded by the export-size setting; larger exports need operator
handling. Dev introspection is unregistered and asserted absent at startup.

Caddy is built with commit-pinned
[rate limiting](https://github.com/mholt/caddy-ratelimit) and
[layer-4 TLS](https://github.com/mholt/caddy-l4) modules, both open source.
The layer-4 commit requires Caddy 2.11.7 and Go 1.26.9, so implementation upgrades
the initial 2.10.2 candidate to **2.11.7**, pins the Go toolchain, and uses the same
Caddy version in the spike. Registry indexes checked 2026-12-03 contain amd64 and
arm64 for both `caddy:2.11.7` and `caddy:2.11.7-builder`. ARM64 child digests are
`sha256:cc447f149425221422153c6cdf33a123b3f458839679f950298f68a690a54a5b`
and `sha256:3b407e6dffa0659c879c41185683a5010378680b912e51d509e9d1a7a9740d89`
respectively. The requirement is recorded in the
[pinned module's go.mod](https://github.com/mholt/caddy-l4/blob/43be9fd9ad2d5f617b88b37cd2d3c0b58f9e7900/go.mod).
It terminates HTTPS and TURN TLS 5349; LiveKit receives unencrypted TURN on its
internal 5349 port, as specified in the
[v1.9.11 configuration](https://github.com/livekit/livekit/blob/v1.9.11/config-sample.yaml).
ICE/TCP 7881 and UDP 50000–50100 remain direct encrypted media ports, an explicit
exception to the sole-public-entry requirement. Browser CSP permits inline
Next.js bootstrap/style code; a nonce-based stricter policy is future hardening.
Postgres performs root volume initialization then drops to its database user;
other long-running services use explicit non-root IDs. The operator-only volume
initializer is intentionally root. Optional Turnstile is not enabled.

Free supporting services checked 2026-12-03:

- [Brevo Free: 300 emails/day](https://help.brevo.com/hc/en-us/articles/208580669-FAQs-What-are-the-limits-of-the-Free-plan);
  app default 250/day leaves operational headroom. Its
  [DNS instructions](https://help.brevo.com/hc/en-us/articles/12163873383186-Authenticate-your-domain-with-Brevo-Brevo-code-DKIM-DMARC)
  require account-specific DKIM/verification and DMARC; shared-IP SPF is handled
  by Brevo, not an invented customer-domain TXT include. Sender approval for a
  free subdomain must be confirmed manually; no paid fallback is assumed.
- [dynv6 free hostnames](https://dynv6.com/) with
  [A/CNAME/TXT support](https://dynv6.github.io/api-spec/) allow separate room,
  storage and TURN hostnames plus mail authentication records without a purchase.
- Oracle Object Storage off the VM is the selected free backup target. The runbook
  uses the previously verified 20 GB/50,000-request free-only allowance and a
  conservative 15 GB backup budget; account-wide usage must also fit.
- [UptimeRobot](https://uptimerobot.com/pricing/) is an optional free HTTPS/email
  monitor; select only currently free features. No monitoring account was accessed.

Encrypted snapshots contain pg_dump, PDFs and checksums, never temporary audio.
They retain seven successful snapshots, verify uploaded ciphertext by download,
and stop on storage-budget overflow. Recovery identities remain offline. A fresh
isolated-container restore test verifies schema and PDF checksums. A restored
service must reapply deletions since the snapshot before exposing data. Suggested
rebuild RTO 60–120 minutes excludes Oracle capacity waiting and is an estimate.

### Short threat model

| Surface          | Threat / mitigation                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Share links      | Bearer-token leakage: no token/body logs, no-store/referrer policy, expiry/revocation and Caddy/API limits.                                                                     |
| Uploads          | Storage exhaustion/hostile media: bounded multipart requests and total size, workspace reservations, FFmpeg protocol/demuxer allowlists and serial heavy jobs.                  |
| Rooms            | Resource exhaustion/unconsented capture: atomic global admission, participant caps, short scoped tokens, consent and audio Track Egress only in production.                     |
| Third-party AI   | Content disclosure, quota exhaustion: workspace opt-in, provider disclosure, free-only selections, weighted quotas and immutable 48-hour audio expiry.                          |
| Webhooks         | Forgery/replay: internal URL, signature/age validation and idempotent receipts; no public webhook proxy is needed.                                                              |
| Invitations/auth | Abuse/takeover: invitation-bound account creation, verification, SMTP budgets, secure cookies, trusted origin/proxy and exact owner controls.                                   |
| Backups/host/CI  | Data loss or credential theft: encrypted off-VM snapshots, isolated restore drill, restricted deploy key/host pinning, scans, log rotation and documented reclamation recovery. |

Validation outcomes, remaining failures and remote CI status must be recorded in
the final phase report. Nothing in this ADR claims a cloud deployment or measured
Oracle capacity. No real cloud account or user content was used during development.

### Local validation and dependency hardening

The Windows Docker Desktop Linux engine was started for disposable local tests;
no existing application containers or user data were changed. The amd64 local
production-mode rehearsal reached healthy web/API/worker/PG/Redis/Garage/LiveKit/
Egress/Caddy and passed HTTPS signup, signin, workspace/meeting creation, protected
readiness and disabled dev routes. It uses a synthetic TLS SMTP fixture, Caddy's
internal CA and loopback ports 18080/18443/15349. On Windows, only certificate
revocation lookup is disabled for this private CA; certificate and hostname
validation remain enabled. Native ARM64 CI rehearsal is configured separately;
it does not substitute for the real-Oracle capacity measurement.

Egress v1.15.0 runs as its upstream `egress` account, observed UID 1001/GID 0,
not the Node app's UID 1000. Its temp volume and config permissions match that
identity. Garage's admin token is scoped under `[admin]`. Rehearsal preserves the
tools Compose profile when resolving configuration, so migrations remain present.

The encrypted fresh-container restore test passed with a synthetic dump, PDF
checksums and restored row counts. Offline operator tests cover invalid tags,
approved defaults and rollback to the last healthy release without reversing a
migration. Focused API checks cover signup modes, SMTP budgets, account deletion,
capacity reservations and authorization. Exact public development fixtures are
allowlisted for Gitleaks by value only; no file paths are excluded, and startup
validation rejects those same values.

The security audit required Next.js/eslint-config-next **16.4.1**, Zod **4.6.6**
and compatible transitive security overrides. The shadcn generator is a build/dev
dependency, not a production server dependency; its Tailwind CSS is compiled at
build time. Production audit after these changes reports **0 high, 0 critical,
17 moderate and 5 low** findings. Lower-severity findings remain review work and
are not described as a clean vulnerability scan. Minimum patched versions are
supported by [Next.js](https://github.com/advisories/GHSA-2464-fhr4-w9xw),
[Zod](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) and
[cross-spawn](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) advisories.

App images pin Node **24.21.0** and multi-arch base index
`sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1`.
Its registry index includes amd64 and arm64. Image scanning uses Trivy **0.77.0**;
secret scanning uses Gitleaks **8.30.1**, both verified stable upstream releases
with amd64/arm64 registry manifests on 2026-12-03. Release images are scanned
before the SSH deploy job. No version tag or real-server deployment was triggered
by the coding agent; publishing/deploying a release remains an operator action.

### Final CI and image hardening

CI rehearsal runs with sudo because the actual operator configuration deliberately
creates root-owned service files. Schema generation selects local Mailpit without
making an SMTP connection. Invitation delivery failures retain the invitation and
explicitly return `not_sent`; regression checks assert that persisted outcome.
The outgoing SMTP budget is shared by all mailer callers and fails closed when
Redis is unavailable.

Runtime images apply Alpine security updates and omit npm, which is unnecessary
for the compiled application. Better Auth's optional drizzle-kit and Vitest peers
are removed from its dependency graph; workspace development tools remain available
in development. This prevents promotion of CLI/test binaries into runtime images.

Caddy uses Go 1.26.11, smallstep crypto v0.92.1, and the exact upstream smallstep
certificates security commit `0626075584ac8cd560bcbe542fa46135ccc18b7e`.
The certificates override is a pinned upstream commit rather than a tagged release;
review and replace it with a released dependency when available. It removes the
legacy go-jose v3 dependency, for which the RSA JWK denial-of-service advisory
has no patched v3 release. Sources checked 2026-12-03:
[Go release notes](https://go.dev/doc/devel/release),
[go-jose advisory](https://github.com/advisories/GHSA-mgcc-cww5-fp2q),
[certificates security commit](https://github.com/smallstep/certificates/commit/0626075584ac8cd560bcbe542fa46135ccc18b7e),
[crypto v0.92.1](https://github.com/smallstep/crypto/releases/tag/v0.92.1).
