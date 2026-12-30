# Focus Web Wire Contract

Document role: synchronized English peer. Canonical Chinese: `docs/contracts/focus-web-wire.zh-CN.md`.

This document defines the Focus-owned wire boundary between the Python service and
the in-repository browser frontend. It identifies the owners of endpoints,
projection events, and DTO vocabulary, and defines when untrusted input may enter
browser state. It does not redefine the product semantics of the Web writer, thread
lifecycle, pending requests, or attachments.

## 1. Scenario and Boundary

The browser does not consume Codex app-server DTOs directly. A Python owner first
projects an upstream result into a Focus-owned HTTP response or projection event.
The browser performs a complete runtime decode before installing that projection.

This contract covers:

- the method, path, and production handler of each named Gateway `/api/` endpoint;
- browser projection event types and whether each event is thread-scoped;
- top-level required fields and closed string enums of Focus-owned DTOs;
- consistency among Python producers, generated TypeScript vocabulary, and HTTP/event
  decoders.

This contract does not cover the Codex app-server schema. Upstream method and DTO
drift remains governed by
[`codex-app-server-schema-drift.md`](./codex-app-server-schema-drift.md). Nested
presentation content such as tool cards and turn blocks, plus cross-field invariants,
remain owned by browser decoders rather than a general-purpose schema runtime.

## 2. Single Sources and Owners

| Fact | Sole owner |
| --- | --- |
| Wire version, endpoints, events, required fields, and closed enums | `bot/focus_web_wire_catalog.py` |
| Read-only TypeScript projection | `web/src/focus/focusWire.generated.ts`, generated only by `scripts/generate_focus_web_wire.py` |
| HTTP DTO production | The relevant Gateway/application owner; shared projection helpers live in `bot/web_runtime/projection.py` |
| Installed Focus bundle identity | `bot/installed_build_identity.py`; the install commit boundary links to the [install-artifact delivery contract](./install-artifact-delivery.md) |
| Current Codex app-server handshake identity | The ready-generation initialize result in `CodexRpcConnection`; the adapter only creates the browser-safe projection |
| Ordinary existing-thread prompt result receipt | `WebPromptResultRegistry`; behavior links to the [Focus Web prompt mutation recovery contract](./focus-web-prompt-mutation-recovery.md) |
| Next-turn-settings DTO and mutation transaction | `WebNextTurnSettingsCoordinator`, backed by the durable fact in `WebNextTurnSettingsStore`; behavior links to the [runtime-settings fact-source contract](./runtime-settings-fact-sources.md) |
| Event revision and fan-out | `FocusWebProjection` |
| Untrusted HTTP response admission | `web/src/focus/httpResponseDecoder.ts` |
| Untrusted event admission and nested decoding | `web/src/focus/projectionEventDecoder.ts` |
| Complete-snapshot staging and atomic installation | `web/src/focus/focusProjectionSync.ts` |
| Browser next-turn-settings snapshot installation | `WebNextTurnSettingsOwner` in `web/src/focus/client-state/web-next-turn-settings.ts` |
| Browser-local recent-turn summary window preference | `BrowserTurnWindowOwner` in `web/src/focus/client-state/browser-turn-window.ts` |
| Browser document-title presentation | `syncFocusDocumentTitle` in `web/src/focus/documentTitle.ts` |
| Instance browser-open intent, close versions, and subscription facts | `WebRuntimeInterestRegistry` in `bot/web_runtime/interest.py`; document selection remains with `WebSelectionCoordinator` |
| Browser-local document-activity favicon preference and presentation | `createFocusDocumentActivityFaviconPreference` and `syncFocusDocumentActivityFavicon` in `web/src/focus/documentActivityFavicon.ts` |
| Typed app-server runtime-notice projection | `project_runtime_notice` in `bot/web_runtime/runtime_notice.py`; ordered publication remains with `WebRuntimeEventCoordinator` |
| Bounded runtime-notice presentation for the current browser document | `RuntimeNoticeOwner` in `web/src/focus/client-state/runtime-notices.ts` |
| Browser Q&A-Markdown content and completeness guards | `WebThreadSummaryExportService` in `bot/web_runtime/thread_summary_export.py` |
| Browser current-thread-data JSONL content and completeness guards | `WebThreadDataExportService` in `bot/web_runtime/thread_data_export.py` |

The generated file is not a second source of truth and must not be edited manually.
TypeScript interfaces still describe field types, but CI must prove their required
fields against the catalog interface by interface. Decoders must consume generated
guards and may not retain parallel key or enum inventories.

## 3. Version and Compatibility

- The current wire version is the integer in the catalog. A change to the meaning of
  an existing field, enum, or event, or any incompatible vocabulary change, requires
  an explicit version-bump review.
- Version 2 makes Web steer an incompatible strict `reserve → execute` flow and adds
  the canonical `steer_attempt_result`. No v1 compatibility decoder or alias remains.
- Version 3 adds the required `active_turn_context` thread-snapshot field and its
  closed initiator/provenance vocabulary. No v2 compatibility decoder or optional
  field path remains.
- Version 4 adds the required document-registration `intent_generation_floor`. No
  v3 compatibility decoder or optional-field path remains.
- Version 5 narrows `writer_profile` to navigation-only selected thread, draft
  working directory, and `scope_generation`, removing its four setting fields,
  `profile_applies_to`, and `settings_scope`. The same version adds independent
  `FocusNextTurnSettings` and result records, meta `next_turn_settings`,
  `GET/POST /api/settings/next-turn`, and the `settings_changed` invalidation.
  No compatibility decoder, projection, or fallback preserves v4 per-client
  settings.
- Version 6 adds the closed `items_view=summary|full`, a stable `page_cursor`,
  and the minimal `FocusSummaryPrompt` to the existing thread-turn page. A later
  same-version addition accepts optional exact `turn_limit=5|10|20`; omission
  preserves the former 10-turn behavior, so required DTO and closed
  response/event vocabularies do not change. Version 6 removes the old paths
  that derived an outline from full history or merged history pages into the
  live read model.
- Version 7 adds the paginated-only terminal-tool-detail and “conversation
  search” endpoints, the closed
  `thread_tool_kind=commandExecution|fileChange`, and the
  `FocusToolInspectionLocator`, `FocusThreadToolDetail`, and
  `FocusThreadConversationSearchPage` records. It also adds the closed
  `history_mode=legacy|paginated|unknown` to thread summaries. Legacy/unknown
  threads retain no full-history fallback, and the browser retains no raw
  upstream item or accumulating search/detail compatibility path.
- Version 8 adds the non-thread-scoped `runtime_notice` event with closed typed
  `error` / `warning` detail variants. A v7 browser has no compatibility
  decoder; the service and its static assets must still be deployed at the
  same version.
- Version 9 changes the first existing-thread prompt request to strict,
  server-routed `phase=dispatch`. The browser no longer sends
  `submission_intent` or `expected_turn_id`; only a server
  `mode=reserved` response lets the later strict `phase=execute` consume an
  exact steer reservation. Version 8 request bodies, browser-owned routing,
  and the active-but-id-missing zero-request path retain no compatibility
  decoder or alias.
- Version 10 adds the required closed `attention=advisory|correctness` field to
  `FocusOperatorWarning`, allowing presentation to separate diagnostic runtime
  congestion evidence from correctness warnings that require user attention. A
  version 9 browser retains no compatibility decoder; service and static assets
  still deploy at the same version.
- Version 11 changes an ordinary existing-thread prompt into one staged POST and
  adds read-only `GET /api/threads/{thread_id}/prompt-result/{mutation_id}`, the
  closed `FocusPromptResultReceipt`, and `prompt_result_status` /
  `prompt_result_mode`. The same transaction removes the version 9 phases,
  reserve/execute, recovery bearer, steer-attempt result, and snapshot mutation
  generation. A version 10 browser retains no compatibility decoder or alias.
- Version 12 changes terminal-tool-detail reads into one upstream paginated scan
  page per request, adds the opaque-cursor scan status/page DTO, and removes the
  Focus-owned total page/item scan ceiling. The browser owns cursor continuation
  and cancellation; scan progress and complete `not_found` are distinct from
  presentation-budget exhaustion. A version 11 browser retains no compatibility
  decoder or alias.
- Version 13 changes terminal-tool-detail query/response to the explicit closed
  `tool_detail_view=preview|full`. `preview` retains a bounded semantic ToolCall;
  an explicitly user-requested `full` returns a validated commandExecution /
  fileChange source-detail union and no longer applies the Focus detail character
  ceiling or browser 25+25-line window. The old `FocusThreadToolDetail` / scan-page
  `tool` vocabulary, no-`view` query, compatibility decoder, and aliases are
  removed; service and static assets deploy at the same version.
- Version 14 adds required `web_display_name` to `FocusMeta`, allowing the
  browser to maintain its document title from the configured deployment display
  name. A version 13 browser retains no missing-field compatibility decoder;
  service and static assets still deploy at the same version.
- Version 15 adds read-only `GET /api/threads/{thread_id}/export-summary` and
  makes the thread action capability `export` mean Q&A-Markdown export. The
  file contains only the first User prompt text and final Assistant answer from
  each turn. It adds no response DTO, full-export mode, or version 14 route
  alias; service and static assets still deploy at the same version.
- Version 16 adds read-only `GET /api/threads/{thread_id}/export-data`, which
  exports the items app-server stores for the current paginated thread and
  returns through `thread/items/list` as JSONL. It does not change the existing
  `export` capability's Q&A-Markdown meaning and adds no version-15 route alias.
  Service and static assets still deploy at the same version.
- Version 17 adds required `runtime_identity` to `FocusMeta`. It contains the
  current Focus package version, an optional validated installed-bundle identity,
  and the optional `userAgent` of the current ready-generation app-server. A
  version 16 browser retains no missing-field compatibility decoder; service and
  static assets still deploy at the same version.
- Version 18 adds the machine-level browser-update `GET /api/update` and
  source/check/apply endpoints with the closed `update_state` vocabulary; these
  actions do not grant thread or writer authority.
- Version 19 adds the pinned per-operation `operation_source` and
  `installation_started` fields so source drift and post-shutdown failure/unknown
  outcomes can be presented honestly. A version 18 browser retains no compatibility
  decoder; service and static assets still deploy at the same version.
- Version 20 adds durable update `phase`, phase-start/last-progress timestamps, and
  bounded byte `progress` so long checks can show their current stage and real download
  progress. Raw Git/npm/pip output is not projected. A version 19 browser retains no
  compatibility decoder; service and static assets still deploy at the same version.
- Version 21 adds required `observed_thread_status`, `diagnostic_stage`, and
  `recorded_at` fields to prompt result receipts for copyable failure diagnostics.
  Diagnostics grant no current-state or retry authority. A version 20 browser
  retains no compatibility decoder; service and assets still deploy together.
- Version 22 adds `outputDeferred=true` to transcript tools: saved terminal output
  is awaiting an exact-locator read. This differs from truncation or empty output;
  detail responses cannot use this shape.
- Version 23 adds bounded `/transcript` reads, `FocusTranscriptPage`, and per-item `item_turns` / `item_order`. Paginated opens return control state and Prompt summaries. Budgets, positioning, buffers, copying and virtual rendering follow the [bounded transcript contract](./focus-web-transcript-window.md). No v22 browser compatibility path remains; service and assets deploy together.
- The Focus service and its static browser assets deploy from the same repository
  version. Internal compatibility shims, a second legacy decoder, and legacy aliases
  are not default goals. A contract change updates the producer, catalog, generated
  projection, decoder, tests, and this document together.
- If independent frontend/backend deployments or rolling version coexistence are
  supported later, a separate negotiation and deployment contract must come first.
  The current version field alone is not a version-negotiation protocol.

- Version 24 adds on-demand Prompt directories, string-cursor fallback for exact item positioning, and source-page locators to `/transcript`. Responses add `view` and `target_pending`; snapshot prompts use item identities. Service and browser assets still deploy together.
- Version 25 makes exact-item body navigation continue across the thread, with bounded adjacent-page caching and automatic scrolling in both directions. Target response `turn_id` echoes locator identity; subsequent body cursors omit turn filtering. Service and browser assets deploy together.
- Version 26 adds `reply` metadata to assistant text items and text blocks for source item times and generation state. Long replies automatically use existing exact full reads for continuous display. Service and browser assets deploy together.

- Version 27 uses complete prose items and summary-only tools in paginated transcripts. Page byte targets reduce item limits instead of clipping text. Tool clicks read full details directly; the separate reply-content cache and default tool-output streaming are removed. Service and browser assets deploy together.

- v28 adds authenticated single-file metadata/download endpoints and `FocusFileInfo`, without directory browsing. On-demand browser previews reuse this transport without a wire version change; see the [single-file download contract](focus-web-file-download.md). Service and browser assets must be deployed together.

- v29 adds persistent `POST /api/threads/{thread_id}/fork` and `FocusForkResult`, enabling persistent-thread fork.
  Web filters and rejects ephemeral threads. Service and browser assets must deploy together.

- v30 adds the required string `name_warning` to `FocusForkResult`: empty when automatic naming is
  confirmed, otherwise a displayable naming notice. `accepted=true` and the new thread ID still mean
  the branch was created; the notice grants no authority to retry fork. The browser shows it after
  opening the branch. Naming rules are in [persistent fork creation](thread-create-local-commit.md#persistent-fork-creation).
  Service and browser assets must deploy together.

- v31 adds all/last/selected Q&A ranges, changes `export-summary` to a read-only POST carrying
  the selection, and adds paged `export-turns` with `FocusExportTurn` / `FocusExportTurnPage`.
  No former GET alias remains. See [Q&A export ranges](focus-web-summary-export.md).
  Service and browser assets must deploy together.

- v32 requires `content=qa|final_answers|prompts` independently of the three turn ranges. Prompts
  allow unfinished turns; final replies exclude prompt headings. See [export ranges and content](focus-web-summary-export.md).
  Service and browser assets must deploy together.

- v33 adds `POST /api/threads/{thread_id}/open` and `/close`; thread-read GET only restores open threads.
  The current directory becomes the instance-wide open set, and action capabilities require `close`.
  Browser-local hiding is removed. Service and browser assets must deploy together.

- v34 requires the one-page fork visibility observation, diagnostics and nullable original-prompt handoff,
  and accepts exact turn/item IDs in fork bodies. Service and static assets must deploy together;
  see [historical prompt editing](history-prompt-edit.md).

- v35 adds authenticated `GET /api/files/html-preview`, a fixed sandbox bootstrap without file paths,
  contents or query parameters. The browser supplies its already-read HTML over a private channel.
  Service and static assets must deploy together; see [file previews](focus-web-file-download.md#interactive-html-previews).

- v36 changes Web history editing to native revert: read-only `history-prompt` GET precedes `revert` POST on the same thread.
  Full fork accepts only an empty body and drops `edit_prompt`; original-prompt DTOs require `thread_id`.
  Service and static assets must deploy together.

- v37 adds original browser submission times, per-user-item Codex times, passive diagnostic sync/reads and
  `prompt_timing_changed`. User rows no longer display whole-turn start time. Service and assets deploy together;
  see [submission times](focus-web-prompt-timing.md).

- v38 requires `first_output` observation state/evidence in submission diagnostics. Details display event times;
  copied diagnostics retain durations. Service and assets deploy together; see [submission times](focus-web-prompt-timing.md)
  for states and association rules.

- v39 adds instance record/attachment retention settings and cleanup routes; see [data cleanup](./data-retention.md).
- v40 adds exact-operation `POST /api/update/cancel` and the closed update state/phase values `cancelling` and `cancelled`;
  behavior is defined by the [browser update contract](./focus-web-update.md).

- v41 adds Android channel checks and digest-pinned APK reads. The current document and Android host negotiate update support. [Mobile contract](./focus-mobile.md#instance-drawer-and-android-distribution)
- v42 adds per-installation update identity reads and pinned channel preparation. [Update contract](./focus-web-update.md#updates-across-installations)
- v43 adds compact mobile reading pages for the selected thread, an opt-in registration scope header, and the `session_revoked` reason on explicit revocation. [Mobile record contract](./focus-mobile.md#on-device-offline-records)
- v44 adds the read-only `POST /api/mobile/record-status` for scope-bound metadata checks of local thread ids in the cleanup view. This request does not renew the session.
- v45 adds session-bound print snapshots, expiring PDF jobs and file delivery. The existing export endpoint authorizes the source.
- v46 adds preparation and single-step execution for archived thread batches. Deploy the service and browser assets together.
- v47 adds message navigation, nearby Prompts and type/time search. Deploy the service and browser assets together.
- v48 adds instance open-list settings and the required boolean `resume_required` on thread snapshots. Deploy the service and browser assets together.
- v49 allows a single target in an archive deletion plan. Settings confirms all deletions by count. Deploy the service and browser assets together.
- v50 adds the local `source_checkout` phase and `last_progress_at` in batch operation summaries. Deploy the service and browser assets together.

## 4. Endpoint and Event Admission

The two diagnostic GETs and metadata-only POST neither query app-server nor establish result/retry authority.
Their fields, limits and non-renewing session rule follow the [submission time contract](focus-web-prompt-timing.md#wire-deferred-reads-and-overhead).

- Every named API endpoint has one catalog record containing a unique name, method,
  path, and handler. Gateway registration and browser request construction both read
  that record; neither side keeps another route catalog.
- `thread_prompt` is the only effect-bearing Web request for an ordinary
  existing-thread prompt. Its body contains exactly `{text, attachment_ids,
  mutation_id, source_scope_generation, source_attachment_scope,
  source_composer_scope_id}`. Client/document identity comes from the
  authenticated request, and the server derives
  `client_user_message_id=focus-web:<mutation_id>`. The request carries no phase,
  browser-owned route/turn, runtime/backend generation, recovery bearer, or
  continuation. An admitted terminal outcome returns the exact
  `FocusPromptResultReceipt` with HTTP 200; validation/admission failure remains
  an effect-free HTTP error. HTTP 5xx, transport loss, non-JSON, or malformed
  success is possibly-sent at the browser and cannot authorize automatic replay.
- `thread_prompt_result` is the pure query
  `GET /api/threads/{thread_id}/prompt-result/{mutation_id}`. It has no body or
  bearer and reads the process-local receipt only when the current authenticated
  document has materialized the exact thread. F5/polling cannot use it to
  dispatch, reserve, execute, resolve, restore an attachment, or acquire any
  effect authority. While a receipt is retained, a duplicate POST with the same
  mutation id cannot acquire a second effect slot. After terminal eviction,
  confirmed backend retirement, or service restart, the server has no
  seen-identity evidence and an expired id is not a permanent idempotency key.
  The official browser only GETs across these boundaries or creates a new id for
  a new gesture. A miss, eviction, retirement, or restart is not known-no-effect
  evidence.
- `thread_start` may create a first-prompt text recovery record for a known created
  thread only from an exact HTTP 503 `turn_submission_unknown` whose error
  details contain exactly `{thread_id, operation}`, where `thread_id` is a
  non-empty string with no surrounding whitespace and `operation="prompt"`.
  Another status, missing or extra field, non-string or padded value, or another
  operation cannot drive durable text recovery state or navigation; it remains an
  ordinary failed/possibly-sent presentation and is never replayed automatically.
- Instance-wide Web next-turn settings have two independent catalog records on
  one path: `GET /api/settings/next-turn` reads a complete snapshot, while
  `POST` submits only the setting fields to change and returns the complete
  post-commit owner snapshot. The request carries no expected generation and
  does not pass through writer-profile/navigation mutation.
- Backend reset uses two catalog entries for one path: current-document
  `GET /api/backend-reset` returns a non-reserving impact snapshot, while the
  same-origin/CSRF `POST` accepts exactly `{force,
  expected_connection_generation}`. The body cannot select an instance or
  carry a backend address/token. A Web reset preview has the closed
  `available / force-only / unavailable` status; only the first two carry a
  positive safe generation, while `unavailable` carries generation `0` and
  grants no execute authority.
- The optional `turn_limit` on `GET /api/threads/{thread_id}` and
  `GET /api/threads/{thread_id}/turns` accepts exactly `5 / 10 / 20`; omission
  means `10`, while empty, repeated, whitespace-padded, or other integer values
  fail closed. The latter endpoint carries summary outlines and compatible full
  turn pages; paginated message bodies use `/transcript`. `full` requires a
  non-empty opaque cursor; only `summary` may omit it. For the compatible turn-page
  path, recent, summary, and full use one page width within a browser preference generation,
  so its summary locator is reusable for that full page. A width change retires
  old locators/detail intent and rebuilds them at the new width.
- After serialization, large JSON success responses for the thread directory,
  thread snapshot, and history page (at least 16 KiB) negotiate `gzip` or
  `deflate` from the request's `Accept-Encoding` and send
  `Vary: Accept-Encoding`. A client without compression support receives the
  same identity JSON. Compression changes only the HTTP representation; it does
  not change DTOs, revisions, cursors, or stale-read semantics. Small JSON,
  error responses, and attachment downloads do not use this path.
- `POST /api/threads/{thread_id}/export-summary` returns a complete UTF-8 Markdown attachment
  for the selected range and current authenticated document. `GET /api/threads/{thread_id}/export-turns`
  provides a separate bounded turn-selection directory. Exact request bodies, directory DTOs, all three
  range semantics, follow-ups, legacy compatibility and scan/output limits belong to the
  [Q&A export range contract](focus-web-summary-export.md). Return an attachment only on complete
  success, never a partial file on failure. Each exported turn has a numbered H2 with a prompt excerpt
  bounded to 80 characters and complete User/Assistant sections under H3 headings. The same selected
  Markdown feeds the [print preview](focus-web-summary-print.md); fcodex `/export` retains full tool records.
- `GET /api/threads/{thread_id}/export-data` returns one complete UTF-8 JSONL
  attachment for the current authenticated document. The owner first verifies
  the exact direct, non-ephemeral thread with `history_mode=paginated`, then
  pages through `thread/items/list` with `sortDirection=asc` and 100 items per
  page. Each line is exactly
  `{"threadId": string, "turnId": string, "item": object}`. After the adapter
  validates required `id/type`, `item` retains every JSON field in the
  app-server response, including stored command, file-change, MCP, and other
  tool calls and results plus unknown future fields. It does not enter the
  browser history projection and Focus does not redact, summarize, or trim its
  fields. This file is a JSON re-encoding of app-server DTOs, not a byte-for-byte
  copy of rollout JSONL; Focus cannot restore content app-server already
  truncated, reduced to a preview, or omitted before persistence or response.
  The export scans only the target thread id and never reads or recursively
  joins subagent threads. Upstream may append items while a scan is running,
  and the endpoint establishes no app-server snapshot or write lock; its
  completeness boundary is the ordered data returned by that pagination, not
  one atomic instant under concurrent writes. The scan has a 120-second total
  deadline, at most 1,000 pages, a 256-MiB final UTF-8 JSONL limit, and rejects
  repeated or non-progressing cursors. Crossing any boundary returns an
  explicit HTTP error without `Content-Disposition`, a partial `.jsonl`, or
  silent truncation.
- Document-bound thread-directory, open, history, tool-detail, and
  conversation-search requests use the staged request boundary. Under the
  per-client lifecycle lock, Gateway verifies the exact request token and uses a
  service-ingress receipt to have RuntimeLoop prepare immutable
  document/target, backend-generation, read-observation, and projection
  coordinates; it then releases that lock. App-server/store reads and detached
  DTO projection run outside RuntimeLoop. Only exact claim/settlement and the
  final O(1) recheck return to the loop. A documentless directory read remains
  covered by the same service-ingress barrier. A newer document, notification,
  runtime revision/epoch, or backend generation rejects the old response as
  `stale_document_read / stale_thread_read / stale_thread_list`; it cannot
  install the old DTO or overwrite a newer cache.
  Summary and thread-data exports cross the same document-lock and
  service-ingress barrier but are detached downloads: prepare freezes only the
  authenticated request target and backend connection generation, and
  settlement does not consult selection, projection revision, or thread
  observation. Another thread event, navigation, or read in the same document
  cannot invalidate a completed file; backend generation replacement still
  rejects it.
- The staged cold open above may perform an admitted `thread/resume`. A known
  resume settles and commits runtime interest first; a later stale read/DTO 409
  means only that the response is not installable and is not evidence that the
  resume had no effect. An authoritative direct-target rejection of a
  `ThreadSpawn` child may likewise clean the current selection only under an
  exact-current document/backend settlement. A late rejection cannot clean the
  replacement target.
- An app-server `thread/tokenUsage/updated` replay sent after a successful cold
  resume response may be handled before Focus runs the corresponding RuntimeLoop
  settlement. Only a process-local slot prepared for the exact Web cold-resume
  attempt, thread, and connection generation may retain a valid replay in this
  window. There is one bounded slot per thread, one attempt retains only its
  latest snapshot, a replacement attempt atomically replaces its predecessor,
  and an old receipt can neither promote nor discard its successor. Staging does
  not confirm runtime interest or admit any other notification. A known resume
  first commits runtime interest through `PendingThreadResume` and only then
  best-effort promotes the replay into `WebThreadReadModel`. Failure of slot
  begin, staging, promotion, or discard makes context usage temporarily
  unavailable only. It never waits for a replay, sends an additional RPC,
  delays or rejects resume, triggers compensation, or reclassifies an
  acknowledged resume. Known failure, outcome unknown, attempt replacement,
  connection replacement/disconnect, and backend reset discard the applicable
  temporary slot. The slot is not persisted or automatically retried and gains
  no subscription, lifecycle, or replay authority.
- After a successful open commits a new selection, cleanup candidates produced
  by removing browser desire from previous threads must reach the runtime
  lifecycle owner. Cleanup still requires current backend-generation and
  non-active status evidence, preserving instance open intent, other documents, surface subscribers,
  and pending interactions. Unsubscribing does not immediately unload backend memory.
- The prepared service-ingress receipt remains a shutdown barrier across
  RuntimeLoop prepare, document-lock release, the external worker, and final
  settlement. Handler cancellation, executor-admission failure, or another
  handoff failure may abandon only an exact receipt that has not been claimed.
  A claimed transaction settles itself, and shutdown waits for it to exit.
  Abandon/settle closes request lifecycle only; it proves no upstream effect
  outcome and grants no automatic replay authority.
- An app-server live notification that needs turn/task or attachment
  materialization first applies its cache mutation in RuntimeLoop and freezes an
  exact read-observation/runtime-epoch receipt. A service-ingress background
  worker performs `project_turns`, image hashing/copying, and attachment URL/JSON
  materialization. Each thread has at most one projection in flight and one
  latest-wins successor. Settlement publishes only a result still matching the
  original observation/epoch and drops stale work. Worker-admission failure, or
  projection failure with no successor to converge, emits only a lightweight
  `thread_invalidated` and cannot block the notification. Physical
  attachment-scope cleanup after authoritative `thread/deleted` or a known
  successful Web delete uses the same
  shutdown barrier. These flights are not durable, are not replayed, and gain no
  lifecycle authority.
- Incremental notifications such as `item/.../delta` already publish compact
  stream details; they do not copy the complete turns window for Prompt-result
  observation. Prompt-result reconciliation runs only for `turn/started`,
  `turn/completed`, or `item/started` / `item/completed` carrying an item with
  `type=userMessage`, and only while that thread has a pending or
  outcome-unknown Focus prompt receipt. If unknown-mutation and Prompt-result
  reconciliation both run for one notification, they share one turns read.
  This optimization does not change receipt status, transcript-evidence rules,
  or notification ordering.
- `GET /api/threads/{thread_id}/turns/{turn_id}/tool-items/{item_id}` is the
  read-only terminal-tool-detail endpoint for a paginated thread. Its query
  requires exactly one `view=preview|full`, with either no or one canonical ASCII
  unsigned 32-bit `change_index` and at most one exact opaque `cursor`. Empty,
  repeated, leading-zero, signed, whitespace-padded, unknown, or out-of-range
  values fail closed as
  `invalid_tool_detail_query`. The request
  passes through the current registered Web-document barrier and point-proves
  the exact selected direct thread plus a current-generation existing
  connection; this read does not itself start or resume a runtime. Legacy or
  unknown history mode is explicitly unavailable and never falls back to full
  `thread/read` or rollout replay.
- `GET /api/threads/{thread_id}/conversation-search` is the read-only
  “conversation search” endpoint inside the same paginated/direct-target
  boundary. The basic form takes a query of 1..256 Unicode characters and an optional cursor.
  With `scope=all|prompts|replies|final`, allow optional nonnegative millisecond bounds
  `after_ms` (inclusive) and `before_ms` (exclusive), `include_unknown=true` and, for all or replies,
  `include_process=true`. Empty queries require a time bound. No duplicate or extra keys are allowed.
  Cursors have at most 4096 characters without surrounding whitespace. Ordinary keyword queries verify
  native candidates against userMessage or agentMessage records and item times. Commentary is optional
  and off by default. Time-only and process searches page through records. Final-only also requires
  a completed turn and the last explicit nonempty final_answer, with no fallback from an empty answer.
  Prompt time uses reliably linked submission then native recording time. Reply time uses completion
  then start. With a time range, unknown times require explicit inclusion. Search and detail grant no
  write authority. Invalid queries return `invalid_conversation_search_query`.
- Python may publish only catalogued event types. It rejects an unknown type before
  incrementing the revision or fanning out the event.
- `settings_changed` says only that durable settings may have changed and is not
  thread-scoped. It carries no settings copy, generation, or mutation
  settlement; the browser can only use it to re-read the authoritative settings
  endpoint. Failure to publish the event after the durable commit cannot turn
  the completed settings mutation into an HTTP failure.
- `runtime_notice` is non-thread-scoped because upstream `warning.threadId` is
  optional. Only an absent/null warning target projects as global; a present
  empty upstream target is rejected. Under the existing event-envelope
  contract, `FocusWebProjection` encodes that global scope as `thread_id=""`.
  An `error` requires concrete non-empty thread and turn targets, and its
  envelope carries that non-empty `thread_id`. Its detail has exactly one of
  two shapes:
  `error={method,message,additional_details,will_retry,turn_id}` or
  `warning={method,message}`. Each string is at most 16 KiB of valid UTF-8 at
  both producer and browser-decoder admission. A malformed, unencodable, or
  oversized field drops the whole notice; Focus neither truncates nor rewrites
  its text. Focus uses only the typed discriminator and fields and does not
  infer retry, severity, or lifecycle from English text such as `Reconnecting`.
- `runtime_notice` enters only a bounded presentation owner in the current
  browser document and is read by the unified Runtime Details presentation. A
  `will_retry=true` retry and an ordinary warning do not enter the primary
  conversation flow. A non-retry error remains prominent in the primary flow
  and is also retained in Runtime Details. Progress on the same turn retains a recovered retry diagnostic
  only in the details. Connection/disconnected state is an
  independent fact that merely joins notices in presentation and is not owned by
  the notice owner. A notice is not persisted and owns no turn-completion,
  writer, recovery, or projection-reload fact; a valid notice alone must not
  reload the snapshot. Existing authoritative thread invalidation for an
  `error` notification still happens first, followed by its notice on the same
  ordered event stream.
- The browser accepts only the generated event vocabulary. An unknown or malformed
  event fails closed at transport decode: its payload is not interpreted, the
  installed revision does not advance, and the existing authoritative projection
  reload path runs.
- A thread-scoped event carries a valid `thread_id`; named decoders continue to
  validate event-specific details.
- Generic lifecycle/control `mutation_reconciled` carries an exact `mutation_id`,
  operation, and closed `effect_observed / user_discard / retry_opened`
  disposition. Its control HTTP settlement uses the same vocabulary. An ordinary
  prompt instead uses the separate result-receipt status, and browser recovery
  never infers draft restoration from lifecycle `already_reconciled`.
- `prompt_result_receipt` is the one result for the single-POST prompt and the
  GET-only result query. It contains exact thread/mutation/server-derived
  client-message coordinates, closed status/mode, `turn_id`, `reason_code`, and the
  diagnostic fields `observed_thread_status`, `diagnostic_stage`, and `recorded_at`.
  An empty optional coordinate is still represented by a required empty string;
  omitting a field cannot create another shape.

An authorized export can request an immutable Markdown snapshot with `X-Focus-Print-Preview: 1`. The response returns `X-Focus-Pdf-Preview`. The standalone preview POSTs title and language to `/api/pdf-previews/{preview_id}/jobs/{job_id}` within the original session, GETs status, and GETs its `/file` child for the completed PDF. Creation checks Origin and CSRF. PDF requests do not renew the session. [Q&A printing contract](focus-web-summary-print.md)

### Archived Thread Batches

Select all in Settings covers only eligible threads in the displayed list. Refreshing never adds new selections.
The row action and the selection toolbar use the same deletion plan and confirmation dialog for one or more threads.
Cancel receives initial focus. The dialog lists each title, working directory and full ID and warns that deletion
is irreversible and Codex may also delete a selected root's
[`ThreadSpawn` subtree](https://github.com/openai/codex/blob/2c3aa99b28a441c46d5ccff3deb0e794d7cef93b/codex-rs/app-server/src/request_processors/thread_delete.rs#L69-L118).
If a target disappears, loses deletion eligibility or changes title or working directory before confirmation,
the browser closes the dialog and requires a new review. The separate `DELETE /api/threads/{thread_id}` endpoint
still requires the full ID. The archive panel never calls it.
Ordinary forks and attached threads require separate selection. Each step takes effect independently. Stopping or
closing the panel lets the current request finish, sends no further requests and leaves completed changes in place.

- Both POSTs require an active session, CSRF and the current connected document. Responses use `no-store`.
  `/api/archived-batch` prepares the selection without renewing the session. It takes exactly
  `{operation, thread_ids}` with unique IDs up to the list limit. Both `unarchive` and `delete` require at least
  one ID. It returns `{operation, thread_ids, token}`. For multiple deletions, summary-only `thread/read` calls have
  a five-second total budget. Selected `forkedFromId` edges suggest a children-first order. All selected IDs
  survive missing hints and cycles. The browser checks that the returned set matches exactly.
- `/api/archived-batch/step` renews the session like other writes and takes exactly
  `{operation, thread_id, token, confirmation}`. The first deletion requires `删除 N 项` or `Delete N threads`
  (singular `Delete 1 thread`) with the frozen target count. All other steps use an empty string. Each document has at most one plan.
  The 48-digit hexadecimal token binds the document, navigation intent, backend connection generation and exact
  next step. It expires after 300 idle seconds and is consumed before dispatch. A new plan, disconnect or document
  replacement invalidates the old token. The browser never persists or replays it.
- Each step uses the existing direct-target, writer, cross-instance and outcome verification rules. The last check
  before the public `thread/delete` or `thread/unarchive` RPC verifies the exact ID, a persistent inactive thread
  and `archived_sessions` as the immediate parent of the upstream path. Focus never reads local history files
  or databases to infer dependencies. The response has exactly
  `{operation, thread_id, status, result, message, next_token, next_thread_id}`. Both next fields are present
  together and both are empty strings at the end. The usual lifecycle result is `null` for pre-dispatch refusals
  or skips, with an explanation in `message`.
- `success` counts as completed even if local cleanup needs a separate warning. Neither `failed` nor `skipped`
  permits automatic retry. Only a `thread/delete` error with code `-32600` and the exact upstream
  [attached thread](https://github.com/openai/codex/blob/2c3aa99b28a441c46d5ccff3deb0e794d7cef93b/codex-rs/thread-store/src/local/delete_thread.rs#L90-L101)
  or [history reference](https://github.com/openai/codex/blob/2c3aa99b28a441c46d5ccff3deb0e794d7cef93b/codex-rs/thread-store/src/local/delete_thread.rs#L308-L355)
  refusal qualifies as `blocked`. Retry on the next pass only if another selected deletion succeeded after that
  refusal. The batch ends when a pass makes no progress and takes at most N(N+1)/2 steps. Changes to the upstream error format
  produce an ordinary failure. An `unknown` outcome, lost response or protocol mismatch stops execution immediately.
  Verify uncertain outcomes before continuing. Visible failed, blocked and pending items remain selected.

## 5. DTO Admission and Capability Values

- A catalog required field must be present. The corresponding decoder still owns
  nullability, scalar types, nested shapes, and cross-field relationships.
- `FocusMeta.web_display_name` is a nonempty string without surrounding
  whitespace and exactly projects the admitted instance configuration. The
  browser document title starts with that deployment name. When a materialized
  active thread exists, it appends ` · ` and `FocusThreadSummary.title`; that
  thread title already resolves authoritative name, first-prompt preview, and
  untitled fallback in that order. With no active thread, the title is only the
  deployment name. Thread switches, renames, and meta installation update the
  title. Focus applies no character-count truncation to the conversation side;
  browser chrome naturally clips the visible tab. Document-title presentation
  only collapses newlines and consecutive whitespace to one space and does not
  mutate the persisted thread name or preview.
- `FocusMeta.runtime_identity` contains exactly `focus_version`,
  `installed_build`, and `codex_app_server`. `installed_build` is either null or
  the closed `{version,channel,build_id,source_revision}` shape. Its channel is
  one of `stable / local`, and its version equals `focus_version`.
  A missing, damaged, or package-version-mismatched record projects as null and
  never triggers source inference. `codex_app_server` is either null or contains
  only the nonempty, non-whitespace-padded raw `userAgent` from the initialize
  response of the current ready connection. Reading it cannot start or reconnect
  the backend, and cannot substitute on-disk `codex --version`, wrapper argv,
  `codexHome`, or an older connection generation. `backend_disconnected`
  immediately clears the app-server identity installed in the browser; only a
  later authoritative meta response can install a new handshake value.
- The browser document favicon consumes only the existing `running`
  presentation for the selected thread, the browser connection state, and the
  browser-local presentation preference owned by the same module; it creates no
  runtime fact or wire vocabulary. The preference defaults to enabled. Only the
  exact value `0` under `focus-web.activity-favicon-enabled` in same-origin
  `localStorage` disables it; disabling writes only that value and enabling
  removes the key. The current document responds immediately. Other open
  documents do not synchronize through a `storage` event and read the shared
  value after refresh. While disabled, the timer is cleared and the ordinary
  Focus favicon is restored instead of either working or disconnected
  presentation. While enabled, connected, and working in the selected thread,
  precomputed frames rotate at a low cadence. With no selected thread or after
  work ends, the initial Focus favicon is restored. A static gray icon overrides
  possibly stale working presentation while the connection is not established
  or is disconnected. Hidden documents use a slower cadence; state changes and
  owner teardown clear the timer and restore a determinate static icon. This
  effect makes no network request and cannot drive Vue view rerendering, thread
  lifecycle, or admission decisions.
- Backend-reset preview and result are exact top-level records: missing or extra
  fields fail browser admission. The result contains only `force`, five
  count/warning fields, and no backend URL or identifier lists. Its `force`
  must equal the request. Any 5xx, transport loss, non-JSON response, or
  malformed 2xx result is outcome-unknown in the current browser document and
  cannot authorize an automatic retry.
- Catalog enums are closed vocabularies. TypeScript types and runtime decoders consume
  the generated vocabulary. Business code may branch on an admitted value but may not
  create another parallel enum set.
- The current-context meter consumes only admitted
  `FocusTokenUsage.last.totalTokens` and `modelContextWindow`.
  `total.totalTokens` is cumulative across the thread lifetime; it is neither
  current context nor billing and cannot be used as a fallback. The meter follows
  a compaction decrease in `last`. Remaining percent uses the same 12,000-token
  baseline, clamping, and integer rounding as Codex `/status`; a missing `last`,
  window, or availability flag renders unavailable. The pinned upstream semantics
  are the [token-usage update](https://github.com/openai/codex/blob/be6e8eac029b183056b7e4402879f15d2c85f61b/codex-rs/protocol/src/protocol.rs#L2087-L2125)
  and [`/status` baseline](https://github.com/openai/codex/blob/be6e8eac029b183056b7e4402879f15d2c85f61b/codex-rs/protocol/src/protocol.rs#L2226-L2271).
- `FocusOperatorWarning` has two independent closed dimensions:
  `severity=warning|error` and `attention=advisory|correctness`. A new registry
  family defaults to `attention=correctness`. Coalescing may only strengthen
  either dimension: an existing `error` cannot be downgraded to `warning`, and
  an existing `correctness` cannot be downgraded to `advisory`.
  `runtime_queue_delay` and `runtime_task_slow` are explicitly
  `attention=advisory`: they prove observed latency, not a correctness failure
  in a turn, writer, mutation, or external effect, and they acquire no lifecycle
  authority. Internal operator warnings appear only in Runtime Details and cannot imply that a user operation failed.
- RuntimeLoop captures only a diagnostic snapshot when a task is enqueued; this
  changes no FIFO, threshold, timeout, call/cancel, or stop semantics.
  `queue_depth_at_enqueue` is the number of tasks already waiting before the new
  task enters the queue. `active_task_at_enqueue` and
  `active_task_age_seconds_at_enqueue` identify the then-running task and its
  elapsed runtime. Queue-delay detail uses `waiting_task`, those three enqueue
  context fields, `queue_age_seconds`, and `threshold_seconds`. Slow-task detail
  uses `running_task`, the same enqueue context, `queue_age_seconds`,
  `task_duration_seconds`, and `threshold_seconds`.
- `FocusToolInspectionLocator` is the exact
  `{turn_id, item_id, kind, change_index}` record, with `kind` restricted to
  `commandExecution / fileChange`. A terminal command carries
  `change_index=null`; a FileChange carries a valid non-negative change index.
  A card's synthetic id is not source identity and cannot be used to derive a
  multi-change locator.
- `FocusThreadToolDetailScanPage` carries exactly
  `{runtime_epoch, revision, thread_id, turn_id, item_id, kind, change_index,
  status, cursor, next_cursor, scanned_items, view, detail}`. `view` is only
  `preview / full` and echoes the request; `status` is only
  `scanning / found / not_found`; `cursor` echoes the request cursor.
  `scanning` carries a progressing `next_cursor` and `detail=null`, while
  `found` and `not_found` carry `next_cursor=null`, with `not_found` also
  carrying `detail=null`. `scanned_items` is the upstream item count in this
  page and is independent of the display-character budget.
  - A `found + preview` `detail` is
    `FocusThreadToolDetailPreview={view, tool}`: `view="preview"` and `tool`
    is the exact locator's semantic ToolCall, whose nested inspection locator
    agrees with the top-level locator.
  - A `found + full` `detail` is `FocusThreadToolDetailFull={view, source}`:
    `view="full"` and `source` is the exact terminal item's closed typed union.
    `FocusCommandExecutionSourceDetail` carries exactly
    `{type,id,pluginId,scriptPath,command,cwd,processId,source,status,commandActions,aggregatedOutput,exitCode,durationMs}`.
    `FocusCommandExecutionSourceAction` is a tagged union: `read` carries
    `{type,command,name,path}`, `listFiles` carries `{type,command,path}`,
    `search` carries `{type,command,query,path}`, and `unknown` carries
    `{type,command}`. `FocusFileChangeSourceDetail` carries exactly
    `{type,id,changes,status}`, and each
    `FocusFileChangeSourceChange` carries exactly `{path,kind,diff}`. These are
    semantic projections of fixed upstream-published variants. The browser
    decoder still validates scalar/nullability, nested PatchChangeKind /
    CommandAction shape, terminal status, and the exact top-level locator rather
    than admitting arbitrary raw items or an unknown future variant.
- Every `FocusThreadSummary` carries the closed
  `history_mode=legacy|paginated|unknown`. `legacy` and `paginated` disclose the
  upstream persisted fact unchanged. Only a Focus provisional/temporary
  summary without evidence from an upstream Thread DTO may project `unknown`.
  The `history_search` and `tool_detail` capability flags say only whether the
  current Web build enables the corresponding browser product surface; they do
  not prove that one thread is inspectable. Per-thread admission still uses its
  exact `history_mode`.
- The thread action capability `export` continues to mean only that Q&A
  Markdown is available. The current-thread-data entry appears only in active-
  thread chrome (the wide ChatHeader or the narrow top bar's thread-action
  menu), and the browser must observe both `export=true` and
  `history_mode=paginated`. Legacy or unknown threads do not show that entry;
  the endpoint independently rechecks direct, non-ephemeral, paginated history,
  so the presentation condition is never authority.
- With scope, `FocusFilteredPage` adds batch `scanned` and `FocusFilteredOccurrence` adds `kind`
  and nullable `time_ms`. Item-only locators can have null turn_cursor. Time-only ranges use {0,0}.
  Empty pages with next_cursor allow continuation under the same query, thread and observation.
- `FocusConversationSearchMatchRange` is exactly `{start, end}`, with a
  non-empty increasing range on UTF-16 character boundaries inside the
  snippet. `FocusConversationSearchOccurrence` carries exactly
  `{turn_id, item_id, snippet, snippet_match_range, turn_cursor}`.
  `FocusThreadConversationSearchPage` carries exactly
  `{runtime_epoch, revision, thread_id, query, cursor, occurrences,
  next_cursor}`. `cursor` and `next_cursor` are either `null` or exact opaque
  strings. The page echoes the normalized query and request cursor and contains
  neither source text nor a raw upstream occurrence.
- A `summary` turn page projects only the first user message from each raw turn,
  with the exact shape `{id, role, no, text, title_truncated}`. It carries no
  assistant/final-agent body, thinking, tools, attachments, or other full-turn
  content. `text` is a display-ready bounded title: after whitespace normalization
  it contains at most 160 characters. `title_truncated=true` only when non-whitespace
  content was actually omitted, in which case the final character is `…`. An
  attachments-only user message or one with no visible text still retains its
  locator with empty `text` and `title_truncated=false`.
- Every summary or full turn page projects the upstream page `backwardsCursor`
  unchanged as `page_cursor`, or an empty string when upstream supplied no anchor.
  A non-empty `page_cursor` is the inclusive opaque anchor for the first turn in
  that page and may be reused as a later full-request cursor; `older_turn_cursor`
  locates only the next older page. Focus does not parse, synthesize, persist, or
  repair either cursor. During a lazy summary scan from head, the browser retains
  only Prompt locators and each page's `page_cursor`; it cannot replay the
  cursorless head request as full because a new turn may arrive between requests.
- On legacy rollouts, each upstream `thread/turns/list` may still replay the whole
  rollout. This is the current upstream cost boundary; Focus does not hide it with
  a durable history index/cache or cursor state machine. If upstream rejects a
  stale anchor, Focus reports the failure and requires an explicit user refresh.
- A tool-detail response admits only a Focus typed detail for a terminal
  `commandExecution` or `fileChange`; a raw upstream item never reaches the
  browser through this typed endpoint. Initial full reads prefer predecessor/target item anchors
  (one item each). Explicit cursor reads and old servers explicitly rejecting object cursors
  use pages of 100 with opaque continuation; `scanning` means another page
  remains, and only `next_cursor=null` yields complete `not_found`. Focus does
  not impose another total page or item ceiling. While waiting for the initial response,
  the browser shows only that tool detail is loading; a valid `scanning` continuation
  enables the lookup status and cumulative checked-item count. Both phases allow cancellation,
  and failures allow an explicit retry. A missing exact turn/item, an
  item whose status is not `completed / failed / declined`, a type or
  `change_index` mismatch, an invalid cursor, unknown variant, malformed known
  source field, or timeout fails only that request. HTTP cancellation stops the
  browser's current wait and future requests; it does not promise immediate
  termination of a synchronous service RPC already inside `to_thread`.
  `preview` is the existing bounded semantic projection, retaining its
  per-output presentation boundary and 1 MiB serialized-response ceiling.
  The official browser requests `full` on the first click and permits explicit retry.
  The endpoint retains no preview-history and independently admits every exact full read.
  A full read fresh-re-reads the item rather than
  reconstructing from preview/cache and does not apply
  `ToolOutputPresentationBudget`, a Focus detail-response character ceiling, or
  browser line crop. Command full detail projects app-server-persisted
  `aggregatedOutput` unchanged but cannot recover its roughly 1 MiB head/tail
  persistence-boundary middle; FileChange full detail projects the whole
  `changes[]`, with `change_index` used only for initial focus. One upstream
  FileChange item in transit before Focus receives it, and browser residency
  for explicitly requested full source, are outside the bounded-preview
  guarantee.
- A conversation-search page returns up to 20 prompt, steer or reply occurrences with up to 1024
  Unicode characters per excerpt. Tools, diffs, reasoning, plans, MCP and subagent detail are excluded.
  The serialized response is capped at 64 KiB. No persistent full-text index is maintained.
- Tool-output character budgets and omission counts use Unicode code points in
  decoded strings, not UTF-16 code units or encoded bytes. A conceptual LF
  between adjacent line-array entries counts as one code point.
- A negotiated transcript fill may return optional `tool_pages` after ordinary `turns`. Each verified page
  carries `turn_id`, its upstream request `cursor`, and ordered source `items`. Tool members pair their ID
  with their status. With `X-Focus-Folded-Tools: 2`, `[itemId, null]` preserves a verified empty reasoning item for replay.
  Replay that cursor through the ordinary selected-thread transcript endpoint to expand its members.
- Every tool in a paginated transcript follows the [transcript contract](./focus-web-transcript-window.md):
  one invocation-summary row, with no default output/diff/media body. `contentDeferred=true`
  applies only to tools, never Prompt, replies or visible reasoning. Running logs do not enter
  the ordinary transcript stream. Detail reads the source on click; an open generic running
  detail refreshes on completion. Specialized detail requests `full` immediately, without a
  second preview-to-full action.
- Existing compatibility full-turn projection may retain `outputDeferred=true` for terminal
  command/file items with exact locators. The following output-presentation budgets apply to
  older projection and explicit API `preview`, not paginated prose or full detail. Unknown/
  legacy inline output is outside this performance work. Close/replacement continues to
  cancel requests and release the sole detail slot.
- Each tool-card output in a full snapshot/page first receives a per-output
  presentation bound: at most 65,536 source code points remain, split into a
  16,384-character head and 49,152-character tail. On middle omission,
  `outputTruncated=true`, `outputOmittedChars` is the exact omitted source count,
  and `outputHeadLineCount` is the trusted index of the Focus-owned marker in
  `output`. A decoder validates the three fields together and the exact marker at
  that index; it never discovers the boundary by searching marker-like text. A
  structured diff carries the same fact as `diff.omissionLineIndex`.
- Beyond the per-output bound, all tool-card outputs in one full snapshot/page
  share a request-local aggregate budget of 262,144 presented characters and 16
  non-empty outputs. The process-local live read cache applies the same aggregate
  budget independently to each raw turn. When no aggregate capacity remains, the
  tool/card/status survives in the sole fully-omitted shape:
  `output=[]`, `outputTruncated=true`, exact `outputOmittedChars`, and
  `outputHeadLineCount=0`. A structured diff analogously carries `lines=[]`, the
  same `omittedChars`, and `omissionLineIndex=0`. A zero index is valid only with
  empty output/lines. This presentation budget creates no durable owner and does
  not claim to bound user/assistant text, tool metadata, media bytes, thread count,
  or total process memory.
- Browser presentation consumes the admitted omission coordinates without
  changing or rediscovering the marker protocol. A non-empty per-output shape
  localizes the exact trusted marker row as a middle-omission disclosure and
  truthfully states that a bounded head and tail remain. The empty/zero-index
  aggregate shape uses a short output-not-loaded notice with the exact omitted
  character count; it never claims that a head or tail is shown.
  Marker-like tool-authored text without matching admitted coordinates is
  ordinary output and never becomes omission authority.
- A live tool-output `delta` is a raw string chunk. The browser concatenates chunks in
  admitted order without inserting line breaks or inferring line boundaries, then
  reapplies the same per-output and current-page aggregate budgets. Once an output
  has the fully-omitted shape it remains empty and only advances its exact omission
  count by the length of later raw chunks.
- Segments for one raw turn in `thread_delta.turns` are the producer's current
  canonical causal order. The browser may merge earlier live assistant blocks by
  stable segment/item ID, but installs the incoming segment order for that raw turn;
  an assistant segment created by an early stream must not remain ahead of the later
  projected user prompt merely because of its old browser insertion position. A
  same-raw-turn live segment without a matching incoming ID may survive only as a
  bounded trailing presentation. Other raw turns and the global order of later
  events remain unchanged.
- Python producers emit all catalog-required fields. Representative producer fixtures
  check required fields and enum values directly against the catalog rather than
  copying expected lists into tests.
- A document registration's `intent_generation_floor` is a non-negative safe integer.
  Within the exact-client lifecycle lock and after any document reissue completes, the
  Gateway reads the retained `latest_intent_generation` from RuntimeLoop's
  `WebDocumentRegistry`; a missing document record yields `0`. A same-incarnation retry
  after registration-response loss receives that same retained floor. Before any
  initial restoration or navigation intent, the browser rebases its document-global
  intent clock with `max(local, floor)`. This field grants no writer authority and is
  not a durable fact.
- `FocusNextTurnSettings` is a complete snapshot with a positive `generation`
  plus model, reasoning effort, approval policy, and permissions profile. Meta,
  settings GET, and settings POST results install the same shape; a POST partial
  request is not a snapshot. `generation` is comparable only within one
  `runtime_epoch`. In the same epoch, the browser installs only a complete
  snapshot with `generation >= current`: a lower generation is ignored, a
  higher generation is installed, and an equal generation remains unchanged
  only when the complete content is identical. Same-generation/different-content
  fails closed and triggers an authoritative refresh. On a runtime-epoch
  change, it discards the old settings
  generation baseline and unconditionally replaces it with the complete
  snapshot from the authoritative composite reload. A larger old-epoch
  generation must not reject a new epoch's startup seed. There is no
  expected-generation CAS, conflict UI, history, or rollback. A direct settings
  GET/POST result from another epoch only invalidates the current composite and
  requests a reload; only authoritative meta/composite installation may switch
  the settings epoch.
- `writer_profile` contains only `selected_thread_id`, `working_dir`, and
  `scope_generation`. Navigation intent generation, `scope_generation`, thread
  selection, F5/document incarnation, and projection revision neither order nor
  settle `next_turn_settings`; settings generation in the other direction
  grants no navigation, attachment, or writer effect.
- Any upstream effective-settings or active-turn disclosure represented in a
  thread snapshot remains an independent read-only fact. It does not overwrite
  `next_turn_settings`, and a Web next-turn snapshot, request/ACK, or
  `settings_changed` event cannot backfill unknown current-thread/turn fields.
- One-shot response capabilities, including a pending request's
  `connection_generation` and `response_capability`, preserve the values issued by
  their owner. A projection must not guess, reconstruct, or issue a replacement
  capability.
- An ordinary existing-thread prompt's `FocusPromptResultReceipt` contains exactly
  `{thread_id, mutation_id, client_user_message_id, status, mode, turn_id,
  reason_code, observed_thread_status, diagnostic_stage, recorded_at}`.
  `client_user_message_id` is the server-derived
  `focus-web:<mutation_id>`. `status` admits only `pending / succeeded /
  known_no_effect / outcome_unknown`, while `mode` admits only `start / steer`.
  For steer, `turn_id` is always the exact expected turn frozen at prepare. A
  validated `mode=start + status=succeeded` preserves the authoritative `turn.id`
  from the upstream `turn/start` response. It is an empty string when `pending`,
  pre-effect, or unknown lacks that evidence; a request/submission tracking id never
  masquerades as actual turn identity. `reason_code` is likewise empty without an
  additional classification. `attachment_rollback_failed` says only that the text
  effect is known-no-effect while old attachment chips are unsafe to reuse; the
  browser retains text-only or uses a more conservative UI settlement that removes
  those chips and explicitly requests reattachment. Other codes explain only the
  exact request. `observed_thread_status` is an observed string bounded to 128 Unicode
  characters, or `null` if not observed. `diagnostic_stage` is nonempty, trimmed, and
  at most 64 characters. `recorded_at` is finite Unix seconds greater than zero and
  at most `8.64e12`, representable by browser Date. These fields are required;
  the [prompt mutation recovery contract](./focus-web-prompt-mutation-recovery.md)
  owns their diagnostic meaning, and they do not participate in send admission. A matching
  transcript client id may positively reconcile unknown to succeeded; absence of a
  match cannot imply known-no-effect.
- The prompt backend-connection generation is a server-private staged-effect pin and
  never enters a receipt, snapshot, or event. It remains distinct from the
  `connection_generation` projected for a pending server request, which belongs to
  that request's one-shot response authority.
- A thread snapshot's `active_turn_context` is read-only disclosure. It is `null`
  without an active turn; otherwise it carries the exact `turn_id`, an initiator
  kind/Feishu binding proved by a matching exact lease, the currently attached
  Feishu audience, and provenance for each active-setting field. `turn/started`
  freezes the connection-local thread base at that moment: concrete values and
  known nulls are `inherited`, missing evidence is an empty value plus `unknown`,
  and later response/settings events do not backfill the active snapshot.
  `active_reroute` accepts only an upstream model reroute for that matching turn.
  The DTO grants no writer, steer, interrupt, approval, or FIFO authority.
- An actual add or removal in the canonical Feishu subscriber set publishes an
  exact-thread `thread_invalidated` with reason `feishu_audience_changed`; duplicate
  subscribe and no-op unsubscribe do not publish. The browser then reads a fresh
  snapshot.
- The browser maintains a process-local active-turn-disclosure revision floor for
  each thread. Every `owner_changed` or `thread_invalidated` event advances that
  thread's floor. So does a thread delta for turn start/completion or a changed active
  turn id, `model/rerouted`, `thread/settings/updated`, an archived/closed/deleted
  lifecycle, or `thread/status/changed` to a non-active status. The old context is
  hidden until a response from the same runtime epoch covers that thread floor.
  `backend_disconnected` and `projection_invalidated` instead advance a process-local
  global disclosure floor and hide the current context regardless of thread.
- A snapshot response which is otherwise behind a newer same-thread event may
  partially install its non-null `active_turn_context` only if it covers both the
  applicable thread and global disclosure floors and its response thread id,
  response active turn id, context turn id, and the browser's still-current exact
  thread/turn all match. This exact-context merge may replace an older context; it is
  not restricted to filling `null`. It must not install or roll back coordinates,
  turns, status, profile, mutation state, or any other response field. These floors
  and the event-triggered bounded refresh add no polling/retry loop and grant no
  writer, owner, lifecycle, settings, approval, FIFO, or mutation authority.

### Browser Directory Order

`createFocusClientView` derives display order from the current directory: workspaces sort by full
path in ascending, locale-independent string order; threads within each workspace sort by
`updated_at` descending, with thread id ascending as the tie-breaker. Selecting a thread,
refreshing its snapshot, switching directory scope, or reloading the page preserves the relative
order of remaining workspaces. New workspaces enter at their path position. Sorting neither
mutates upstream directory data nor adds persistent ordering state, and does not change the
browser-open set, subscriptions, or runtime residency.

### Browser Thread Open and Close

“Open threads” (`scope=current`) contains only this Focus instance's browser-open set, independently
of backend residency. Global and search results retain upstream history and cross-instance loaded
evidence. Explicit selection sends `POST /api/threads/{thread_id}/open`; known-success local commits
of browser create and fork also join the set. Ordinary thread-read GET, reload, old URLs, reconnect,
and selection restoration only read already-open threads. A closed target returns `thread_not_open`
and clears unrestorable old selection. Search, history, export, and creation by other surfaces do
not add browser-open intent.

Each instance uses `WebRuntimeInterestRegistry` for membership, process-local close versions and
subscription evidence. `WebOpenThreadsStore` atomically replaces `web_open_threads.json` in the
instance data directory on membership changes. It contains only `version=1`, `enabled` and the unique
thread IDs in `threads`. Membership has no age or count limit. Web and Mobile share the instance list.
Individual selections, bookmarks, modes and drafts keep their existing scopes and retention policies.
Normal service shutdown, upgrades, machine restarts and backend disconnects preserve membership.
An explicit backend reset clears membership and matching selections after confirmed stop. The first
upgrade has no previous list to import. Old profiles and URLs cannot reconstruct that list.

Settings → Runtime → Keep open threads after restart defaults to on. The current document reads
`GET /api/settings/open-threads` and sends only the boolean `enabled` to `POST /api/settings/open-threads`.
Only POST counts as session activity. Both return uncached `{enabled, warning}`. Disabling saves an
empty array while keeping current membership and subscriptions intact. Re-enabling saves the current
set immediately. A failed preference change returns an error and allows a reread. The warning is
`none`, `recovered` for a damaged file set aside, `unavailable` for an unreadable or newer file left
untouched, or `unsaved` for a failed membership write. Failed writes are logged and retried on change
or shutdown. Acknowledged upstream effects remain committed.

Startup reads only local membership. It acquires no runtime interest, lease, writer or subscription.
Directory reads use `include_turns=false` for rows outside the recent page. Missing pages, timeouts,
another instance's residency or failed verification preserve membership. Only confirmed archive,
deletion or absence of that exact thread retires a row. A cold directory must still match its original
document, backend generation and revision. Recovery offers explicit reopen for closed threads, an
archive entry for archived threads, an explanation for missing threads and read-only retry for outages.

Clients reuse current subscriptions and acquire missing ones on demand. One resume claim per thread
admits the effect. A competing GET waits and retries only a bounded number of times on
`runtime_resume_in_progress` while the target remains current. Switching threads, leaving the page,
quitting the app and turn completion retain established subscriptions. Disconnect invalidates subscription
evidence. With no current subscription and a potentially resumable or unverified goal, GET reads only
bounded history and sets `thread_snapshot.resume_required=true`. Send and interrupt are disabled.
Confirmation issues an explicit open subject to existing writer admission. Recovery never replays prompts,
approvals or tasks.

Close requires a live document, authoritative inactive state, and no pending interaction, uncertain
runtime/control effect, or unreconciled prompt receipt. It removes instance browser intent, clears
all matching persisted selections/materializations including offline documents, and retains working
directories and thread draft/attachment scopes without moving them elsewhere. It publishes
`thread_invalidated / web_thread_closed`, making other browsers leave the thread and refresh lists.
Active or unconfirmed state rejects close; there is no delayed-close queue.

Close commits local intent only. The existing lifecycle owner safely cleans up under generation,
pending-interaction, canonical Feishu-subscriber, and runtime-holder checks. It does not stop,
archive, delete, detach Feishu, or disconnect fcodex. Remaining backend residency never re-adds a
closed row. Without another canonical need it unsubscribes; upstream manages actual unload.
Subscription retention is not a main-turn writer, adds no browser holder type, and leaves existing
archive admission intact.

Open freezes the close version, which outlives subscription cleanup until process exit. Old requests
cannot restore intent or selection after close. A sent known-success resume still settles subscription
facts before safe cleanup; late results neither prove no effect nor reopen the thread. Only fresh
explicit selection reopens it. `thread_invalidated / web_thread_opened` synchronizes additions.
A lost close response causes authoritative refresh, never blind replay. Old localStorage hiding
markers are ignored and never migrated into server close commands.

## 6. Installation and Failure Semantics

Browser update endpoints, the machine-level source, preflight, independent updater,
service restart, and failed/unknown handling follow the [Focus Web Browser Update
Contract](./focus-web-update.md); this document governs their wire admission and browser
decode only.

- An HTTP response reaches a view or projection owner only after a complete decode.
  A failed result cannot be installed through a TypeScript cast.
- Paginated body windows, item events, caches and transport buffers follow the [bounded transcript contract](./focus-web-transcript-window.md). The full-turn page rules below apply to compatibility reads still using that path.
- A historical summary or full page is request-local bounded presentation data and
  is never merged into the process-local live thread read model. The browser retains
  only its recent live window, one bounded Prompt outline, and at most one full-detail
  page; replacing a history page must not make the server live cache or browser
  full-turn DOM grow monotonically. The process-local live cache has a hard cap of
  20 raw turns; it is not duplicated per browser document and never accumulates
  history pages or separate page widths.
- Tool detail and a conversation-search page are likewise request-local,
  browser-ephemeral presentation. The browser retains at most one tool detail
  and one page of at most 20 search results. Another detail, a new query, or a
  next page replaces the current content.
  Opening a hit retains the search until explicit exit or loss of thread or access identity. Paging
  keeps one result page and up to 200 prior cursors. Read at most eight empty batches automatically.
  Readers can pause and continue from the last acknowledged cursor.
  Main-timeline and `preview` tool
  output/diff still mount only a 25-line head and 25-line tail. An explicit
  `full` source defaults to one scrollable, selectable complete source-text
  view. FileChange alone lets the user switch to a complete diff presentation
  derived from the same admitted `changes[].kind` and `changes[].diff`. That
  switch issues no new request, retains no second source/cache, and neither
  presentation may apply the line window or a character crop. Only one
  presentation is mounted at a time; switching back to source text unmounts
  the complete diff DOM, and a new
  full target defaults to source text. Close, active-thread or runtime-epoch
  change, document replacement, and client dispose clear the associated
  request intent, presentation mode, and content. This clears browser
  references, not a physical-GC time. Paginated search uses exact item positioning in the sole transcript window. A compatibility search result's turn cursor may only
  replace the sole full-detail history window; it creates no second turns cache.
- The browser inspection owner exposes one closed, browser-local unavailable
  reason for each detail/search surface. In precedence order it derives
  `document_unavailable`, `no_active_thread`, `thread_not_materialized`, exact
  `legacy_history`, `build_unsupported`, or `unknown_history` from current
  document access, selected/snapshot identity, build capability, and admitted
  `history_mode`. A classified request-local upstream method-not-found adds
  `runtime_unsupported`; classified selection/history loss maps back to
  `thread_not_materialized` / `unknown_history`. Identity, capability, access,
  or runtime-epoch change clears request-local reasons. Only exact
  `history_mode=legacy` may use the legacy/migration explanation; no version
  guess, probe, polling, start/resume, transcript fallback, or durable state is
  introduced. The search entry remains visible for a selected thread while the
  current document is usable so this reason can be presented. An omitted
  terminal command/FileChange card with an exact locator likewise keeps its
  detail entry; it dispatches the RPC only when the reason is absent and
  otherwise presents the reason beside the existing bounded content.
- A complete reload stages meta, thread lists, and the active snapshot before one
  installation. If any part fails, the projection stays fail-closed and follows the
  existing retry/error path; no partial new projection is installed.
- A typed stale response from a staged read installs no response DTO. If that
  read already completed a known `thread/resume` local commit, the browser only
  rereads a new authoritative snapshot; it cannot restore the old selection,
  replay resume automatically, or reinterpret the stale response as an
  effect-free failure.
- A malformed HTTP response appears to the user as a failed request or an invalidated
  current projection. A malformed or unknown event appears as a projection reload.
  Neither changes domain authority or creates a second recovery state machine.
- The catalog constrains wire admission only. Web writer, main-turn owner, request
  lifecycle, and mutation-unknown facts remain with their domain owners and formal
  contracts.

### Static Asset Delivery

The production Web build emits deterministic `.gz` siblings for JS, CSS, HTML and WebAssembly
outputs of at least 1 KiB when compression makes them smaller. Original files and
their content-hashed URLs remain intact; the existing wheel and install bundle
carry the siblings. Build-time compression uses Node's built-in gzip, with no new
browser or Python runtime dependency and no request-time compression.

`WebGateway._handle_static` delegates to aiohttp's existing file transfer through
`StaticAssetResponse`. Requests accepting gzip receive its sibling; explicit
`gzip;q=0`, a higher identity preference, or a missing sibling use the original.
Content-Type belongs to the original asset; ETag, HEAD, and Range describe the
selected representation. Gzip, identity, and 304 responses all carry
`Vary: Accept-Encoding`. Entry HTML and existing notices retain `no-store`, while
content-hashed assets retain long-lived immutable caching. This path does not
change API JSON compression or user-file downloads.

The content-hashed client PDF worker script has a dedicated CSP for compiling its same-origin WebAssembly typesetter. Only the actual worker JavaScript asset receives that policy.

## 7. Change and Verification Discipline

Change this boundary in one direction:

1. update the Python catalog and the real producer;
2. regenerate the TypeScript projection without editing generated output;
3. update decoder types, nested invariants, or canonicalization;
4. delete the replaced route, event, key, or enum inventory;
5. update both contract languages and representative producer/decoder regressions.

Ordinary CI must at least prove generated freshness, Gateway handler resolution, the
absence of parallel browser API/event inventories, exact required-field agreement
between catalog records and TypeScript interfaces, production decoder consumption of
every record and enum, and catalog conformance of representative Python DTOs. When a
Node toolchain exists, frontend tests, typecheck, style, provenance, notices, and build
also run. A missing toolchain is recorded as unverified by the environment, never as a
pass.

## Browser connection recovery

`focusTransportSession.ts` solely owns sockets, reconnect backoff, handshake/access-probe deadlines and browser recovery
listeners. Foreground visibility, online and BFCache restoration coalesce over 200ms. A connection with an admitted `hello`
first sends the existing text `ping`; a `pong` from that socket within five seconds preserves it, otherwise it is closed and
reconnected. A disconnected transport reconnects immediately; an ongoing handshake keeps its deadline. Hidden pages do
not start wake checks and normal foreground reading adds no periodic client heartbeat. Online is a recovery hint, not
proof of connectivity, authentication or writer authority.

Each connection must receive `hello` within 15 seconds; socket open alone is insufficient. A handshake timeout or close
before `hello` probes metadata with the same document identity. The cancellable probe has a five-second deadline and
continues the existing 1/2/4/8/10-second backoff even if fetch ignores cancellation. Synchronous socket creation failure also
retries. Replacement, suspend and dispose cancel old probes/deadlines; late responses/events from old generations cannot
change the current connection or authentication state. Dispose removes the recovery listeners.

A negotiated mobile tab switch suspends the parked socket, wake retries and status polling. Selection reconnects and rereads bounded state after server `hello`. Parking grants no new writer authority and never replays an uncertain action.

Connection recovery keeps the document and rereads bounded state. A negotiated native foreground signal uses the same
wake check. A missing registration returns `document_unregistered`. A replaced capability in the same session returns
`document_replaced`. Both and Focus `401 unauthorized` stop the old transport. A previously initialized visible page may
reload once after a lost registration or expired Focus session. A persisted allowance limits this to once per minute.
Pending submissions, locked approvals, unknown memory-only actions, updates and resets retain explicit recovery.
A replaced document requires explicit refresh. Initial registration rejection displays the existing authorization instructions.
Local and SSH one-time links and [collaborator links](../decisions/focus-web-external-access.md#41-collaborator-login-links)
share `POST /api/auth/bootstrap`. A `#token=` link that changes only the fragment also rebuilds the
document and clears the fragment.
The browser or shell handles outer HTTP challenges. Initial transient network and 5xx errors back off while visible.
Recovery registers identity, reads the target and reconciles evidence. It never resubmits business actions.
See the [mobile container contract](./focus-mobile.md) for reading continuity.
