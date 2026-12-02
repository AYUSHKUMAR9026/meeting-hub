# ADR 0013: Project dashboard, categories and evidence-backed item attribution

Status: Accepted

The workspace root is the project dashboard. `/w/:slug/progress` redirects there and the
Progress navigation entry is removed. This supersedes ADR 0010's UI/aggregation flag gate:
the progress APIs, snapshot worker and dashboard remain available with `progress.enabled=false`.
Phase 11 remains on hold. ADR 0012 remains reserved for deployment.

The dashboard uses one repeatable-read transaction with eleven bounded read queries, a local
five-second statement timeout, tenant joins and current-document/deletion filters matching
the trackers. Lists return twenty items, member groups at most one thousand and daily ranges
at most 366 dates. Truncation is explicit. Workspace IANA time zones and Monday-start weeks
govern dates; SQL uses calendar dates rather than elapsed 24-hour arithmetic.

KPIs show current open/overdue/completion rate and current-week completed actions. Their
comparison uses the same weekday last week; state comparisons require an exact observation
seven calendar days ago, otherwise they are unavailable. Completion rate excludes rejected
items. Status is Behind at 30% overdue/open, At risk at 10% or a fall in completed actions
versus the same elapsed portion of last week, otherwise On track. The UI exposes this rule.

The default chart period is today and the preceding six workspace dates. Category and member
completions count current done items with a recorded, non-backfilled completion event in that
period. Reopened items do not count as currently completed. Creation uses the first item
event or document creation time for legacy items. Historical overdue counts are observed
snapshots; absent observations remain null. Weekly bars sum creation/completion and use the
last available overdue observation. Do not manufacture legacy completion dates or sample data.
Sparklines use recorded observations; each chart and sparkline has a printable data table.

Migration 0016 adds `stated_by text[]` and nullable `category text` to both item tables,
`workspace_categories`, and `weekly_summaries`. Speakers are derived deterministically from
cited segment identities in segment order, deduplicated by display name. Prefer directory
people, then attendance-linked users, then known speaker display names. Anonymous diarization
labels are never treated as names. Owners remain independent. The extraction publication
transaction snapshots attribution before PDF rendering and transcript deletion. Manual item
creation and evidence edits use the same evidence rule. Existing items retain empty snapshots.
Item updates already trigger the durable PDF regeneration flow, including attribution changes.
PDFs, meeting pages, trackers and document exports use `Name, Name: paraphrased title` without
quotation marks. Renaming a speaker later does not rewrite an existing creation snapshot.

Prompt version `meeting-document/2` requests one category from the workspace vocabulary.
Server normalization resolves aliases and names to stable keys; unknown values use `other`.
Six initial categories are seeded for existing and future workspaces. Owners/admins can
create (up to twelve), rename, recolor and delete categories. Deletion moves assignments to
Other transactionally; Other cannot be removed. Contributors edit item categories under the
existing meeting ownership rules. Category read uses workspace.read; mutations use
workspace.update and appear in the authorization matrix.

The weekly card covers the previous Monday–Sunday for completion and explicitly labels
overdue/open/due-soon as current. It uses computed stats and at most forty item titles with
statuses, never transcripts, meeting summaries, descriptions or evidence text. The cache key
includes workspace/week, an SHA-256 inputs hash, model and summary prompt version. A workspace
advisory lock serializes refresh; automatic reads coalesce changes for five seconds and polling
refreshes pending results. Manual refresh is limited to three requests per minute. No separate
queue or content-bearing outbox payload is introduced. Cache rows store model, hash and time.

AI output must contain three to five bullets and use named numeric fact tokens whose values
match the computed facts. Additional numeric literals or number words invalidate the response.
The tokens are rendered as readable facts only after validation. Disabled external AI, quota
exhaustion, malformed output and provider failure use a computed three-bullet template.
AI text is labelled AI-generated; templates are labelled separately. Summary text and input
content are never logged. All reads and refreshes use the existing authorization matrix and
private/no-store responses.

The reported original Progress failure was not reproducible in the available local server
log or current service/schema checks. No root cause is asserted without a failing request.
The legacy API is covered by regression integration tests, including disabled-flag behavior.
