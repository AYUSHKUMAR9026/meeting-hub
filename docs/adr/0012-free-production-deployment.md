# ADR 0012: Free production deployment prerequisite review

Status: Proposed — blocked at Phase 11 Step 0; awaiting owner decision

Date checked: 2026-12-03

ADR 0013 explicitly reserved 0012 for deployment. This fills that reservation.
No production stack, cloud resources, secrets or deployment have been created.

## Decision gate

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
