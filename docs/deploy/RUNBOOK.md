# Meeting Hub: zero-cost operator runbook

Status: implementation under validation. Do not treat an untested command or
uncollected capacity result as production approval. No cloud account or server was
accessed by the coding agent. All cloud, DNS, SMTP and GitHub secret setup below
is performed by you. Read [ADR 0012](../adr/0012-free-production-deployment.md).

## 1. Create the free VM and measure before admitting users

In Oracle Console select your **home region**, an Always Free-only tenancy,
Ubuntu 24.04 ARM64 and **VM.Standard.A1.Flex: 2 OCPU, 12 GB RAM**. Choose a 50 GB
boot volume initially, keeping all boot/block volumes combined below 200 GB.
Use an SSH public key; keep the private key on your computer. Do not upgrade to a
paid tenancy, select a paid shape, or rely on trial credits. Capacity shortages
may require waiting; a paid fallback is outside this plan. See the dated Oracle
limits in the ADR. Keep the instance console connection available for recovery.

First work on the real VM is installing the tools required to measure, then
running the synthetic spike. From your computer:

```sh
ssh -i ~/.ssh/meeting-hub ubuntu@VM_PUBLIC_IP
```

On the VM install Docker using the official Ubuntu repository instructions
([Docker Ubuntu installation](https://docs.docker.com/engine/install/ubuntu/)),
including `docker-ce`, `docker-ce-cli`, `containerd.io`, `docker-buildx-plugin`
and `docker-compose-plugin`. Verify `docker version` and `docker compose version`.
Install Git/Python and clone the reviewed repository:

```sh
sudo apt-get update
sudo apt-get install -y git python3 ca-certificates curl iptables-persistent
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo docker version
sudo docker compose version
sudo git clone YOUR_REPOSITORY_URL /opt/meeting-hub
cd /opt/meeting-hub
sudo python3 deploy/spikes/run.py
```

The spike is native ARM64, not QEMU. On two cores its synthetic publishers share
CPU with services; `environment.json` records that confounding factor. Stop real
services before running it: it uses local service ports. See
[spike instructions and omissions](../../deploy/spikes/README.md). It records
core infrastructure and audio/video transport, not the production web/API/worker.
After the first deployment collect those three services' idle stats and repeat a
60-minute synthetic four-person soak, including PDF finalization and an encrypted
backup after the room closes. Keep heavy jobs serial; never benchmark real users.

Fill this table with observations, not estimates. Save numeric artifacts outside
Git, then commit only aggregate numbers and hardware details to ADR 0012.

| Measurement                                             | Result | CPU model / date / notes |
| ------------------------------------------------------- | ------ | ------------------------ |
| Idle CPU/RAM: web / API / worker                        |        |                          |
| Idle CPU/RAM: PG / Redis / Garage / Caddy               |        |                          |
| Idle CPU/RAM: LiveKit / Egress                          |        |                          |
| Egress incremental CPU/RAM per track at 1 / 2 / 4 / 6   |        |                          |
| LiveKit CPU at N audio+360p15 video participants        |        |                          |
| 10-minute normalize / trim, median and worst of three   |        |                          |
| 60-minute normalize / trim, median and worst of three   |        |                          |
| Four-person 60-minute soak: peak RAM, p95 CPU, restarts |        |                          |
| Proposed/accepted rooms / participants / heavy jobs     |        |                          |

Change `MAX_CONCURRENT_ROOMS`, `MAX_PARTICIPANTS_PER_ROOM`,
`HEAVY_JOB_CONCURRENCY` and the `*_MEMORY` values in the root-only env file after
reviewing measurements. Defaults remain **provisional until measured on this VM**.
Keep at least 2 GiB for OS/Docker and additional transient headroom. Do not raise
limits just because idle memory is low. Stop and investigate after three focused
attempts on any one failure; preserve only sanitized metrics.

## 2. Security lists and host firewall

Create a public subnet, internet gateway and default internet route. Oracle
security lists/NSGs and the host firewall both apply. Use stateful ingress:

| Protocol / destination port | Source              | Purpose                                 |
| --------------------------- | ------------------- | --------------------------------------- |
| TCP 22                      | your admin IPv4 /32 | SSH; never open globally                |
| TCP 80, 443                 | 0.0.0.0/0           | Caddy HTTP challenge/redirect and HTTPS |
| TCP 5349                    | 0.0.0.0/0           | Caddy terminates TURN TLS               |
| TCP 7881                    | 0.0.0.0/0           | LiveKit encrypted ICE/TCP               |
| UDP 50000–50100             | 0.0.0.0/0           | bounded LiveKit WebRTC media            |

Retain Oracle's necessary ICMP/PMTU rules and stateful outbound connectivity for
DNS, NTP, HTTPS, SMTP 587 and media. Do not expose PG 5432, Redis 6379, Garage
3900–3903, API 4000, web 3000, LiveKit signaling 7880 or plaintext TURN 5349 on
the LiveKit container. TURN's public TLS port belongs to Caddy; its internal
5349 connection is plaintext on the Docker network. The raw ICE media ports are
the intentional exception to “Caddy is the only public entry”: Caddy is the only
public HTTP/TLS termination point, while WebRTC requires direct media ports.

Oracle Ubuntu images can ship iptables rules with an early terminal `REJECT`;
appending an `ACCEPT` after it will not work. Do not assume upstream Ubuntu's UFW
defaults apply, do not flush Oracle's `InstanceServices` rules, and do not enable
UFW over Docker rules without review.
[Oracle's Ubuntu firewall explanation](https://blogs.oracle.com/developers/enabling-network-traffic-to-ubuntu-images-in-oracle-cloud-infrastructure).

Inspect before changing, keep the current SSH session open, then insert reviewed
allows **before** the reject. Replace interface and admin CIDR first:

```sh
sudo iptables -S INPUT
sudo iptables -S FORWARD
sudo iptables -S DOCKER-USER
sudo iptables -I INPUT 1 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
sudo iptables -I INPUT 2 -i lo -j ACCEPT
sudo iptables -I INPUT 3 -s YOUR_ADMIN_IP/32 -p tcp --dport 22 -j ACCEPT
sudo iptables -I INPUT 4 -p tcp -m multiport --dports 80,443,5349,7881 -j ACCEPT
sudo iptables -I INPUT 5 -p udp --dport 50000:50100 -j ACCEPT
```

Docker-published bridge ports traverse FORWARD rather than INPUT. After Docker
creates DOCKER-USER, add an interface-specific policy (use your real public-facing
interface, e.g. `ens3`). Match original destination ports before DNAT:

```sh
sudo iptables -I DOCKER-USER 1 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
sudo iptables -I DOCKER-USER 2 -i ens3 -p tcp -m conntrack --ctorigdstport 80 -j RETURN
sudo iptables -I DOCKER-USER 3 -i ens3 -p tcp -m conntrack --ctorigdstport 443 -j RETURN
sudo iptables -I DOCKER-USER 4 -i ens3 -p tcp -m conntrack --ctorigdstport 5349 -j RETURN
sudo iptables -I DOCKER-USER 5 -i ens3 -p tcp -m conntrack --ctorigdstport 7881 -j RETURN
sudo iptables -I DOCKER-USER 6 -i ens3 -p udp --dport 50000:50100 -j RETURN
sudo iptables -I DOCKER-USER 7 -i ens3 -j DROP
sudo netfilter-persistent save
```

Use matching IPv6 rules or leave IPv6 ingress closed and publish no AAAA records.
Test a second SSH connection before tightening any existing broad SSH rule. Do
not remove Oracle storage/metadata routes. Add explicit Docker-bridge forwarding
allows before an existing FORWARD reject if packet counters show it blocking
approved traffic; never replace the entire FORWARD policy with ACCEPT.

## 3. Free DNS and SMTP

[dynv6](https://dynv6.com/) provides free hostnames; its
[official API](https://dynv6.github.io/api-spec/) supports A, CNAME and TXT records
(checked 2026-12-03). Reserve a zone such as `YOUR_ZONE.dynv6.net`; create A records
for the zone, `rooms`, `storage` and `turn` pointing to the VM public IPv4. DNS must
remain unproxied for media/TURN. Publish AAAA only after IPv6 is fully configured.
Verify with `dig +short HOST A`. A free DNS service is revocable; keep a recovery
plan for changing hostnames. No paid domain is required by the application.

Use Brevo's Free plan, not a trial: currently
[300 sends/day](https://help.brevo.com/hc/en-us/articles/208580669-FAQs-What-are-the-limits-of-the-Free-plan).
The app default is 250/day, leaving room for operational alerts. Confirm sender
approval and SMTP availability in your account before first deploy. Use the
SMTP host/login/key shown by Brevo, usually `smtp-relay.brevo.com:587` with STARTTLS.
Gmail app passwords are testing-only and are rejected in production.

Authenticate the domain/subdomain you control using the exact account-provided
Brevo verification and DKIM TXT/CNAME records plus one `_dmarc` TXT record. Do not
copy another account's DKIM key. Start DMARC with `v=DMARC1; p=none`, then tighten
after delivery checks. Brevo's current shared-IP instructions explicitly say SPF
and MX are not required for authentication; SPF is handled on its envelope sender
domain. If a provider supplies SPF for your configuration, merge its include into
your existing **single** `v=spf1 ... ~all` TXT record; do not invent an include or
create duplicate SPF records.
[Brevo DNS instructions](https://help.brevo.com/hc/en-us/articles/12163873383186-Authenticate-your-domain-with-Brevo-Brevo-code-DKIM-DMARC).
If Brevo refuses the free subdomain, stop and resolve sender approval; buying a
domain or upgrading email is not an authorized fallback.

## 4. Host hardening and secrets

As Ubuntu operator, install the reviewed hardening script (it is never executed
by the coding agent). It disables password/root SSH, enables fail2ban and security
updates, and intentionally leaves firewall changes to step 2:

```sh
cd /opt/meeting-hub
sudo sh deploy/harden-host.sh
sudo adduser --disabled-password --gecos '' deploy
sudo install -d -m 0700 -o deploy -g deploy /home/deploy/.ssh
```

Put only your deployment public key in `deploy`'s authorized_keys, owned by deploy,
mode 0600; disable forwarding/PTY with `restrict` on that key. Do not add deploy to
the Docker group (it grants root-equivalent access). Keep the repository and env
root-owned. Install the narrow tag-only root wrapper:

```sh
sudo install -o root -g root -m 0755 deploy/meeting-hub-deploy.sh /usr/local/sbin/meeting-hub-deploy
sudo visudo -f /etc/sudoers.d/meeting-hub-deploy
```

Add `deploy ALL=(root) NOPASSWD: /usr/local/sbin/meeting-hub-deploy *` and validate
with `sudo visudo -c`. The root-owned wrapper accepts exactly one version tag,
never shell code. This key is still production-sensitive: rotate it if exposed.

```sh
sudo python3 deploy/ops.py generate --domain YOUR_ZONE.dynv6.net
sudoedit deploy/.env.production
```

Never `cat`, echo, upload, commit or paste the env file. It must remain root-owned
0600; generated per-service configuration is 0640. Fill `IMAGE_PREFIX` with the
lowercase GHCR repository prefix, `PUBLIC_IP`, SMTP settings, `EMAIL_FROM`, Groq
and Gemini keys, and your verified Gemini RPM/RPD/TPM from AI Studio. Internal
service URLs are prefilled. API startup refuses dev/weak keys, fake providers,
insecure public URLs, log/Mailpit email, Gmail SMTP and disabled rate limiting.
The API may boot with real provider selection while workspace external AI remains
off; no provider request is sent until you explicitly enable it per workspace.

## 5. First deployment and first owner

Publish reviewed multi-architecture images via the version workflow, and make GHCR
packages public so VM pulls need no registry credential. For private packages use
a root-only read-only registry login separately; do not store tokens in the repo.
The workflow supports public repositories only to prevent accidental paid minutes.

```sh
sudo python3 deploy/ops.py configure
sudo python3 deploy/ops.py init-volumes
sudo python3 deploy/ops.py bootstrap
sudo python3 deploy/ops.py deploy --tag v0.1.0
curl --fail --silent https://YOUR_ZONE.dynv6.net/health
```

`bootstrap` creates the Garage layout/bucket/key, browser CORS restricted to the
public origin, and the temp-prefix lifecycle backstop. Confirm migration success
before admitting users. Do not use `docker compose config` without `--quiet`:
interpolation prints secrets. Most containers run non-root; PostgreSQL's official
entrypoint initially owns its volume then drops privileges. Volume ownership is
a separate one-time root operation. No Chrome capabilities are granted to Egress.

Default signup is `invite_only`. To create the first owner, temporarily restrict
HTTPS ingress to your IP in the Oracle security list, set `SIGNUP_MODE=open` with
`sudoedit`, and rerun deploy for the same tag. Register your account, verify the
email, sign in and create the first workspace. Immediately restore `invite_only`,
redeploy and restore public HTTPS ingress. Never leave bootstrap signup open.
Add your user UUID (from the signed-in `/v1/me` response) to `OPS_ADMIN_USER_IDS`;
restart the API. `/operations` is restricted to those IDs, independent of workspace
roles. Set `SIGNUP_MODE=closed` to disallow all new accounts, including invitations.

In workspace Settings review Groq/Gemini disclosures and turn on external AI only
after verifying quotas. Groq speech is limited by aggregate participant-track
seconds, not room elapsed minutes. The UI shows provider waits. Workspace minute
admission reserves the maximum possible room/upload duration until processing is
complete; unused reservations are not currently refunded automatically. Set
`WORKSPACE_MONTHLY_MINUTES` and max media duration appropriately for this conservative
budget. Upload size, participants and global room limits are enforced server-side.
Heavy jobs wait while calls are live; new room admission waits for a heavy job to
finish. The waiting list is an opt-in, 30-minute availability watch with polling,
not a guaranteed FIFO reservation or email notification.

## 6. Backups, retention and restore drill

Use a separate Oracle Object Storage bucket in the same Always Free home region,
not the VM disk. Free-only tenancies have 20 GB combined object storage and 50,000
API requests/month (see ADR). Set a conservative 15 GB backup budget, seven retained
snapshots, and ensure other account object usage fits the remaining allowance.
Create least-privilege object credentials manually. Configure root-only rclone
remotes in `/root/.config/rclone/rclone.conf` (`sudo rclone config`):

- `garage`: S3 Other, public storage endpoint, region garage, path style, app bucket credentials.
- `offsite`: Oracle S3-compatible endpoint and credentials, backup bucket only.

Leave backup-bucket versioning disabled: timestamped snapshot objects already
provide versions, and hidden historical object versions would evade the script's
current-object storage budget. Do not enable paid replication or upgrade the account.

Generate the age identity on a separate recovery computer, not the server:

```sh
mkdir -p "$HOME/.config/meeting-hub"
age-keygen -o "$HOME/.config/meeting-hub/recovery.agekey"
age-keygen -y "$HOME/.config/meeting-hub/recovery.agekey"
```

Store the private identity offline in two safe places. Put only the public
recipient in `BACKUP_RECIPIENT`. Set `BACKUP_REMOTE`, `BACKUP_MAX_BYTES` and
`BACKUP_RETAIN` in the root env. Test encrypted snapshots and their restoration:

```sh
sudo python3 deploy/ops.py backup
python3 deploy/restore-smoke.py
sudo rclone copyto offsite:meeting-hub-backups/CHOSEN_TIMESTAMP.tar.age /root/recovery.tar.age
sudo python3 deploy/ops.py restore --archive /root/recovery.tar.age --identity /secure/offline-identity.agekey
```

Restore always uses a **fresh isolated container**; it never overwrites production.
It verifies encrypted archive contents against SHA-256 manifests, restores pg_dump
and runs schema smoke queries. `restore-smoke.py` creates only synthetic fixtures.
Repeat a real backup restore drill monthly. Record timestamp, successful data/PDF
verification, duration and operator. Do not put PDFs, dumps, identities or user
content in GitHub artifacts. Successful upload verification downloads ciphertext
and compares hashes. A free-budget overflow fails closed. Old snapshots rotate
only after the new upload verifies. Audio is excluded from PDF synchronization.

Nightly backup takes the same capacity lock as room admission, pauses API/worker
writes for a consistent DB/PDF snapshot, then resumes them. A live call defers the
backup; the monitor alerts if the latest successful backup grows older than 30h.
Keep snapshot jobs outside normal meeting hours. Snapshot deletion retention can
leave deleted content in encrypted backups for seven snapshots; before reopening
a restored installation, reapply deletion requests since that snapshot. Keep a
separate minimal deletion ledger (IDs/times only) under operator control.

## 7. Monitoring and routine maintenance

Configure `ALERT_TO`, `ALERT_FROM` and SMTP. Review email volume so operations alerts
fit the sender's free daily allowance. Install cron and log rotation:

```sh
sudo install -m 0644 deploy/meeting-hub.cron /etc/cron.d/meeting-hub
sudo install -m 0644 deploy/meeting-hub.logrotate /etc/logrotate.d/meeting-hub
sudo python3 deploy/ops.py monitor
```

The monitor checks free disk, available memory, container restarts, backup age and
media queue depth; it writes a local status JSON and sends content-free alerts.
Docker logs rotate at 10 MB × three files/container. Do not log request bodies,
provider responses, credentials, share tokens or meeting content. `/health` is
public; `/ready` requires a signed-in account. `/operations` displays content-free
queue depths, disk free bytes, active room count, last backup and configured AI
budgets. Budget configuration is not a live provider-account balance.

Create a free [UptimeRobot](https://uptimerobot.com/pricing/) HTTPS monitor for
`https://YOUR_ZONE.dynv6.net/health`, use the free interval offered, add email
alerts and trigger a test alert. Confirm current free-plan eligibility in the UI;
do not enable paid monitor types. This detects outages, not meeting/audio quality.

## 8. CI, releases, rollback and local rehearsal

Before publishing a version, require every PR check to pass and merge through the
PR. Protect main; no direct push/force push. CI runs unit/integration checks,
production-mode local HTTPS signup/signin/meeting smoke, encrypted restore smoke,
dependency audit and a redacted secret scan. The release workflow builds/pushes
amd64+arm64 web/server/Caddy images and scans them with free Trivy before SSH.
Set GitHub environment `production` secrets: `DEPLOY_HOST`, `DEPLOY_SSH_KEY`, and
`DEPLOY_KNOWN_HOSTS` (verify the host fingerprint out of band; never trust an
unverified ssh-keyscan result). No secret is supplied in a workflow file.

```sh
git tag v0.1.0
git push origin v0.1.0
# Or use Actions > Version release > Run workflow with an existing version tag.
python3 deploy/rehearse.py
```

Rehearsal builds local images, uses `.test` domains mapped by curl, Caddy's local
CA and a TLS SMTP fixture. It creates synthetic account/workspace/meeting data,
never calls AI, and tears down its own project volumes. It binds published ports
to loopback on alternate ports 18080/18443/15349; it does not publish ICE media ports. Never run the
rehearsal against a production env file. The live capacity spike is a separate test.

On deploy, pull images, run migrations, start services and wait for health; failure
restores the previous image tag. **Database migrations are not reversed**. Every
migration must remain compatible with the previous release for one version: only
add nullable/defaulted fields/tables, retain old columns/API semantics, backfill
separately, remove no schema until at least the next release. Migration 0019 adds
only a reservation table. Test rollback to the prior image before publishing a
schema-affecting release. A broken migration needs operator repair; repeatedly
restarting it is not a recovery strategy.

## 9. Rebuild after VM reclamation

Oracle can reclaim an idle VM; off-site backups and the repository are the recovery
source. Expected operator time is **60–120 minutes plus any Oracle capacity wait**,
an estimate rather than a measured RTO. Provision a new free ARM VM, repeat network,
Docker and hardening, clone the approved tag, generate new runtime secrets and
configure SMTP/AI. Keep external ingress closed. Download and verify the latest
backup and perform the fresh-container restore drill. Promote the restored database
and PDF files only after validation (copy into a newly initialized app DB with
`pg_restore --no-owner --exit-on-error`, and use `rclone copy` for the verified PDF
tree). Preserve original IDs and storage paths. Do not restore Redis: new workers
repair durable queues from PostgreSQL. Apply the deletion ledger, update DNS,
restart, sign in and perform the checklist below before reopening ingress. Update
the GH deploy host-key secret and rotate credentials lost with the old VM.

## 10. Failure guide and post-deployment checklist

| Symptom                | Checks / action                                                                                                                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LiveKit cannot connect | DNS A records, WSS certificate, published public IP, OCI and INPUT/FORWARD counters for UDP range/7881; test TURN TLS 5349 on a second network. Never expose signaling 7880 directly.                            |
| No audio recorded      | Consent acknowledged, microphone track published, signed webhook reaches internal API, per-track flag enabled, Egress health and S3 credentials/bucket; inspect content-free diagnostics. No composite fallback. |
| Quota exhausted        | Configured budgets vs provider limits, aggregate track-hours, Retry-After; let jobs wait, lower usage, never upgrade billing automatically. Inputs still expire after 48h.                                       |
| Queue stuck            | Worker heartbeat/restarts, Redis noeviction/disk, current room count and capacity gate, processing repair sweep. Never delete queued jobs or database run state blindly.                                         |
| Disk full              | Stop new admission, inspect volume sizes, expire failed scratch files and old logs, verify backup before any cleanup; do not delete Docker volumes as a shortcut.                                                |
| Email not delivered    | Brevo sender approval, SMTP TLS/login, verified DNS/DKIM/DMARC, daily app/provider cap, spam folder; no switch to log transport in production.                                                                   |
| Backup old             | Live calls may defer it; schedule a quiet window, verify off-site free budget, recipient and rclone credentials, rerun once.                                                                                     |

Before inviting real users, record pass/fail for each:

- Real two-device call across two networks; four-person test and TURN fallback.
- Invitation delivered to another address, verification/signin and invite-only refusal without an invitation.
- PDF produced with participant speaker names; temporary audio removed and retention setting respected.
- Share link opens, expires/revokes correctly, no private metadata leaks.
- Workspace export JSON and authenticated PDF links work; workspace deletion purges PDFs.
- Account deletion works after transferring/deleting owned workspaces.
- Busy message, waiting-list watch, and “Waiting for the server to finish a live call” state.
- Fresh-container restore of a real encrypted backup passes and PDF manifests verify.
- Confirm no temporary audio objects remain after settled meetings and hard TTL.
  For a numeric-only check, use `sudo rclone size garage:meeting-hub-prod/temp --json`;
  do not list object names or download audio for diagnostics.
- `/health`, authenticated `/ready`, restricted `/operations`, uptime email alert,
  cron, log rotation, security updates, SSH-key-only access and external port scan.
- Finish operator/contact/effective-date/legal review of privacy and terms templates.
