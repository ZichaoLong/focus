# Focus Web Browser Update Contract

Document role: synchronized English peer. Canonical Chinese: `docs/contracts/focus-web-update.zh-CN.md`.

This contract defines the source, preflight, confirmation, and restart boundary for
updating the Focus installation from the browser. It is not in-process hot replacement
and it does not update the Codex app-server or CLI.

## 1. Source and input

- The update source is machine-level durable configuration. The default is
  `https://github.com/ZichaoLong/focus.git` on the fixed `main` branch.
- Browser input cannot contain a workspace path, shell command, or local file path.
  Git credentials come from the host's credential helper, deploy key, or SSH agent,
  not from the URL.
- Changing the source requires explicit confirmation. Each check accepts a newly entered
  commit; an empty value resolves remote `refs/heads/main` once and then pins the build
  to the complete 40-character SHA.
- The only targets are `main` and `stable`. `main` uses the machine-level Git source and
  builds the selected source; `stable` downloads the latest formal Focus GitHub Release
  bundle, ignores the custom Git source, and does not rebuild Web assets. Stable does not
  accept a commit input.

## 2. Check and preflight

`POST /api/update/check` accepts `{target,commit,force,previous_operation_id}`. The browser sends the observed operation ID or an empty string when there is none. Legacy `{target,commit}` requests run normal checks. Only the separately confirmed **Force preparation** action sends boolean `force=true` for repair or same-version reinstallation. It bypasses installed and prepared matches. Concurrency checks, preflight and apply confirmation still hold.

Single-instance and batch checks share discovery. An empty main commit queries the branch with `git ls-remote`. Stable verifies only release metadata. Remote queries run outside the lock. Admission rechecks the installation identity, source and observed operation under the lock. A lookup failure or changed observation preserves the previous preparation. An explicit full commit is compared directly. Git resolves a 7 to 39 character prefix in a new checkout to avoid assuming a unique match.

1. A matching installed channel and full revision (also version and build ID for stable) reports an up-to-date or already installed target. The last operation is preserved, including a preparation for another target.
2. Otherwise a matching `ready` target, source, commit and stable artifact digest require dedicated Python preflight evidence, an independent interpreter and valid offline files. Read-only checks cover the bundle digest, wheel manifest, wheel contents and offline requirements. New preparations also check trial environment file paths, modes, sizes and change times. A match reuses the same ID.
3. A missing installed identity without a reusable preparation, changed target, invalid preparation or forced check starts one background preparation. Main pins the selected commit and stable pins the artifact SHA-256 from the release manifest. The running installation stays unchanged until apply.

A fresh repository fetches the full pinned SHA at depth one with all blobs needed for checkout. For a short SHA or a source refusing direct object requests, fetch main history and verify that the original commit is unique and belongs to main. Fail if that commit cannot be verified, even if the branch has advanced. Verify the SHA before and after checkout and in the built bundle.

The `main` path builds Web production assets and a local bundle. The `stable` path downloads and validates the published Release bundle. Both finish the following checks before shutdown.

- Git, Node/npm, Python, package-index, proxy, and certificate requests;
- pip installation and `pip check` in a staging managed environment;
- a complete wheelhouse download so the later install can run with `--no-index`
  and cannot unexpectedly start a second network request;
- free bytes, inodes, temporary-directory, and bundle-staging checks; and
- Focus wheel, dependency-lock, and source-revision consistency checks.

Python preflight reads the target wheel's complete-runtime policy. Missing runtimes are downloaded into this operation's
staging tree, verified for interpreter and standard-library ownership, then atomically published into the shared `.python`
cache. Interrupted downloads remain operation-owned; they must not overwrite, delete or repair an existing shared runtime
in place. Dependency downloads, offline trial
installation, `pip check`, core-module imports, and CLI startup checks all use the
target Python. Its base interpreter and standard library must belong to Focus;
compatibility with the old environment is not sufficient evidence. Only then is
the operation `ready`, with `python_runtime` in the existing `preflight` object.
Runtime-cache preparation failures do not change the old service.

For both main and stable, the target Python's pip resolves constraints, platform tags,
indexes, proxies and certificates. The updater handles only HTTP(S) wheel transfers.
Its download deadline expires after five minutes without newly received wheel bytes,
with no wall time limit while bytes arrive. Output, previously downloaded bytes and
repeated observations cannot extend the deadline. Individual requests can still fail or time out.
Each file gets up to three transfer attempts. Resuming requires an index-provided SHA-256.
On a new check pip still selects the candidate. Validate the range of a `206` response,
restart on a full `200` and discard invalid ranges or mismatched content. Rehash complete
files before reuse and retain all offline sealing, verification and trial installation steps.
When changing the dedicated Python version, exercise both individual and batched downloads
with separate metadata using its bundled pip.

When building main, the updater resolves one Node/npm toolchain and reuses
that validated pair for every Web command in the check. Resolution prefers an
explicit stable toolchain path (`FOCUS_NODE_BIN`/`FOCUS_NPM_BIN`) and the updater
PATH, then stable fnm/nvm default aliases; it never reads or executes shell startup
files or blindly chooses the highest installed version. The selected paths, versions,
and source are recorded in the preflight journal. Apply uses the already prepared
offline bundle and does not resolve Node/npm again.

The independent updater forwards the deployment user's explicit Git/SSH, HTTP(S)/SOCKS
proxy, pip/npm index, and certificate settings together with the Focus roots. It does not
forward arbitrary service or provider/API credentials into source-controlled build hooks,
so preflight uses the same package and network authorities as that user's installation.

A background preparation failure is recorded as `failed` while the old service continues running. A successful
check is `ready` for one exact target/commit and has no implicit fallback.

`checking` and `applying` are durable long-running states; they do not mean that the
updater's admission HTTP request has finished the work. The browser must keep polling
and show the current target, stage message, operation id, and latest recorded time. While
either state is active, checking another target, changing the source, and applying a
different operation are disabled. Closing Server update in Settings does not cancel the operation;
reopening it reads the same journal. Multiple browser tabs can still race, so the backend
single-flight refusal remains required. When that refusal is received, the browser reads
the current status and explains that another operation is active instead of submitting a
second check.

Preparation offers **Cancel preparation**, retaining the separate main/stable check buttons.
`POST /api/update/cancel` accepts only exact `{operation_id}` under the existing authentication, same-origin, CSRF and
document admission. Cancellation targets only that ID's check unit; it does not stop Focus services or cancel an applying
or uncertain installation. After preparation, confirming **Discard prepared update** uses the same cancellation endpoint and exact ready ID. An operation already admitted to apply rejects cancellation.

Under the same journal lock, cancellation first records `cancelling`, fencing late worker ready/failed publication and apply,
then asks systemd to stop the entire check cgroup. Check units use `KillMode=control-group` and a bounded stop timeout,
including Git/npm/pip/uv descendants that create their own sessions. The browser shows cancellation progress and keeps
polling. New checks, source changes and apply remain blocked until the unit is confirmed inactive/failed with no queued systemd job and this operation's
staging is removed. Only then does the journal become `cancelled`. Published shared Python runtimes and the installed
Focus are preserved.

Repeated cancellation of the same ID creates no second task; an old ID cannot cancel a newer check. An uncertain stop
request or unit state, or failed cleanup, leaves the operation `cancelling`, retains staging and admission blocking, and
reports an error with explicit cancellation retry. A lost HTTP response triggers journal reads, never automatic POST replay
or a new check. Closing the panel, reloading the page or restarting the service continues observing the same journal.

The updater persists a bounded fixed `phase`, phase-start time, last-real-progress time,
and optional byte progress in the journal. Stable download phases report received/total
bytes when the response supplies a size. Raw Git/npm/pip output is not projected into the
browser or a public journal, preventing credential-bearing URLs from leaking. Phase timing
is diagnostic evidence and must not be used to invent percentages for unreported build or
dependency work.
Main reports commit verification (`source_revision`), source download (`source_clone`) and local checkout (`source_checkout`) separately. Growth of the Git pack supplies bytes and recent rate with an unknown total. The download times out after 300 seconds without new bytes. Recognized DNS, connection, timeout, authentication and certificate errors use fixed descriptions.
During `dependency_download`, `message` identifies the package and the recent transfer
rate when measurable. The current file's `progress` reports received bytes and an optional
total. Batch status adds byte counts to the message. Percentages describe that file only.

If a status read temporarily fails, the browser may continue polling at a bounded cadence but must mark
the last known status stale; a network error is not evidence that the operation ended. An
`unknown` result blocks new checks and applies until an operator inspects the service and
journal on the host.

If a check is recorded as `unknown` but its check transient unit is definitively inactive
and installation never started, a new explicit check may replace that stale operation.
An `unknown` apply operation remains blocked for manual inspection and cannot be replaced
by a new check.

### Staging cleanup

Each installation keeps disposable files under `_global/web-updates/<operation_id>`. After validating the bundle, discard the checkout (including Web dependencies) and build environment. After the trial install, discard the extracted validation files. Apply uses the retained bundle, wheelhouse, manifest, offline requirements and `preflight-venv`. A failed check attempts cleanup. Replacing a ready preparation removes only the original operation's staging.

The initiating service and its replacement can wait in the background for the independent updater to exit. Service startup and subsequent checks also reclaim settled and orphaned directories. Only 32-character lowercase hexadecimal IDs under the managed root qualify. Skip symlinks, verify both check and apply units are inactive without queued jobs, then recheck the operation under lock before deletion. Protect checking, cancelling, ready, applying and unknown operations. Files left while the service is offline can be reclaimed on startup. Log failures for retry, preserving the installation result, shared Python, production environment and journal.

The worker puts pip temporary files inside the operation and disables pip caching for
the download. Leave shared caches and system temporary directories alone. After failure
keep only short-lived retry files in `_global/web-updates/retry/<sha256>.part`, capped at
128 MiB and 256 files per installation, preferring recent writes. Files without a SHA-256
or known length and files exceeding the budget can still download inside the operation.
Files expire 24 hours after their last write. Reclaim on startup, the next check or reading
failed status, without a periodic scan. Clear retry files on successful preparation or
confirmed cancellation after worker exit. Other instances must leave active and uncertain
operations alone. Staging usage includes retry files.

## 3. Apply, restart, and result

Settings has four top-level sections. Expand About Focus Web inside Server update to inspect the installed build and Codex app-server identity. The update section identifies the instance, target and machine-wide restart. Explicit confirmation submits the full operation ID captured when opening the dialog. Copy is optional and the ID remains selectable.

The apply transient unit runs from the `preflight-venv` containing the tested
target Focus, not the production `.venv` it will replace. Before shutdown it
revalidates the bundle digest, wheelhouse, dedicated runtime, and execution
environment. Production `.venv` is created with that same target Python; apply
does not download runtimes or resolve another interpreter. An old `ready` record
without dedicated-Python preflight evidence requires a fresh check.

The first browser update of a legacy installation still runs the old updater: it
installs the new code while preserving the original Python. New-version startup
therefore does not require migration to have finished. After reloading the page,
use **Force preparation** for the same full commit and apply it again to perform migration.
Do not add network migration to service startup, bootstrap-install, or the old
updater's stopped-service phase. After the second update, cold starts and later
updates rely on the dedicated Python rather than the original bootstrap Python.

`POST /api/update/apply` requires the ready operation id (shown separately and copyable in
the browser) and a second user confirmation.
On Linux Focus starts an independent updater in a transient systemd user unit (other
platforms fail closed before shutdown). The existing managed-install transaction
proves every instance idle, closes ingress, stops services, installs the validated bundle,
starts instances that were running, and waits for service status. The update affects every
Focus instance on the machine.

Preflight failure does not stop the service. A failure after shutdown does not automatically
roll back or retry an unknown result; the journal records `failed` or `unknown`, and a
stopped service may remain offline until an operator checks it. A successful operation is
`succeeded`; after the service returns, the browser must perform a full document reload to
consume the new static assets.

## 4. Wire and lifecycle

`GET /api/update` returns the machine-level source and operation journal, including target
and operation id. On-demand `staging_bytes` is null during active polling or when unavailable. Only a single-instance check matching an installed or prepared version returns a non-null `check_result` of `{outcome,target,revision,version}` with outcome `current` or `reused`. Neither field is persisted. Refresh status only reads local state. Source, check, cancel
and apply are authenticated same-origin, CSRF-protected user actions and renew the current
Web session. The journal does not own thread, writer, approval, or recovery authority.
Transport loss during the update is a service lifecycle effect, not proof of installation
success.

## Updates across installations

The phone uses a separate lightweight document at each authorized origin. `GET /api/update/installation` returns the random installation ID, installed build and current journal summary. The controller creates the ID under the machine journal lock in the global data directory. Removing that directory resets it. Remove `web-update-installation-id` when copying a data directory to create an independent deployment. A corrupt ID fails closed.

`POST /api/update/prepare-latest` accepts exactly `{installation_id,target,previous_operation_id,request_id}`. Targets are `installed`, `main` and `stable`. Following the installation maps local builds to main and published builds to stable. Missing identity requires an explicit channel. Main resolves the configured Git branch SHA, while stable verifies only Release, tag, manifest and artifact metadata. A matching installed channel and build returns current. Preparation pins main by full commit and stable by artifact SHA-256. An exact ready result can be reused. Remote I/O runs outside the journal lock. Admission rechecks the installation, configured source and observed operation. Active, cancelling and uncertain work is reconciled first.

The phone saves the request ID before preparation to correlate a lost reply with the journal. The updater generates the independent operation ID. Applying requires the exact ready ID selected and confirmed by the user and uses the existing machine-wide idle and shutdown transaction. Each origin enforces its own session, origin, document and mutation CSRF checks. Reconnecting or resuming only reads the journal.

Operation summaries include `last_progress_at`. To cancel a preparation the manager rereads the installation ID, operation ID and state. If they match, it submits only that operation ID to the existing cancellation endpoint. Discarding a ready build requires confirmation. An uncertain reply triggers status reads only.

On a structured `409 update_rejected` preparation response, the phone retains the reason and reads the current installation record. A matching request ID associates the operation with that request. If target discovery failed before creating an operation, the previous operation remains available and the user can retry. A lost connection or a text-only error from an older management document leaves the request ID available for reconciliation. An explicit retry reads the current operation before submitting its ID in a new preparation request.

## 5. Maintenance closure

Changes to update-source behavior, status vocabulary, preflight boundaries, or the install
transaction must update this contract, its Chinese canonical peer, the wire catalog and
generated projection, Gateway, browser decoder/UI, and focused tests together.

## Locally managed installation updates

When the launch environment sets `FOCUS_LOCAL_UPDATES_ONLY=1`, the gateway rejects browser-managed server updates. The corresponding Web build uses `VITE_FOCUS_LOCAL_DELIVERY=1` to show local installation guidance and version information.
