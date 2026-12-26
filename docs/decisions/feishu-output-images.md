# Feishu Outbound Image Delivery Boundary

Document role: synchronized English peer. Canonical Chinese: `docs/decisions/feishu-output-images.zh-CN.md`.

## 1. Delivery paths

| Scenario | Action | Recipients |
| --- | --- | --- |
| The user selects a local image | `focusctl image send --path <absolute-path>` | All currently `attached` Feishu bindings on the target thread |
| Codex generates an image in a turn | Focus processes `imageGeneration` in the terminal snapshot | The binding being reconciled |
| Another image appears in the workspace or a reply mentions its path | No automatic delivery | None |

Feishu must be enabled. `final_reply_text` remains authoritative for [terminal text](feishu-card-text-projection.md)
and downstream bots. Images travel in separate Feishu messages. The execution card may show generation
progress. Images leave card updates and execution anchors unchanged. [Inbound attachments](feishu-attachment-ingress.md)
have separate rules.

## 2. Sending a local image explicitly

During a Codex turn, check the recipients with `focusctl thread bindings --thread-id "$CODEX_THREAD_ID"`.
`focusctl image send` defaults to `CODEX_THREAD_ID`. Administrators may pass `--thread-id` or `--thread-name`.
Sending requires a thread, a local file and at least one attached binding. Focus
[uploads once](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/image/create)
and [sends](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create)
the same `image_key` to each binding. On partial delivery the CLI lists successful and failed bindings
and exits nonzero. A manual retry can duplicate earlier deliveries.

The optional `feishu-send-image` skill ships from `bot/managed_skills/`. Run
`focusctl skill install feishu-send-image` in the target directory and use it only when the user has
authorized all recipients. [Skill management](../contracts/focusctl-command-matrix.md) is independent of automatic delivery.

## 3. Delivering generated images at the end of a turn

Follow the [Feishu thread lifecycle](../contracts/feishu-thread-lifecycle.md). If there is terminal text,
confirm its delivery first. A turn without text may send an
[image reply](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/reply)
on its own. An item completion notice alone never triggers an early send.

1. Inspect only the target turn. Skip a missing requested turn. Require both turn and item IDs and
   skip items with an explicit incomplete or failed status.
2. Prefer an existing `savedPath` file. If unavailable, try `result` as strict Base64 or a Base64 data URL.
   Decoded images are limited to 10 MiB. The signature must identify PNG, JPEG, GIF or WebP
   and match any declared media type. Stage bytes in a private temporary directory and clean it up
   after sending. Keep temporary paths and inline data out of the ledger.
3. Skip invalid or oversized data and items with only a `fileId`. Never guess a local path, forward
   an opaque reference or fetch a remote link.

## 4. Deduplication and recovery

Per instance, `generated_image_deliveries.json` records successful message IDs by sender, chat,
thread, turn and item ID. The process claims each item before delivery and releases it on failure.
Repeated terminal processing and restart recovery skip records already in the ledger.

If explicit delivery succeeds first and the binding has a known running turn, the instance retains up
to 512 recent receipts in memory. For files up to 10 MiB, terminal processing matches the binding,
thread, turn and content digest. On a match, it records the existing message ID. Only bindings without
a matching receipt need a send. A later turn can send the same image again.
Concurrent sends, receipt eviction, exit before recording and manual retries may still cause duplicates.
Avoid automatic retries after partial or uncertain delivery.

## 5. Codex protocol review

The Codex 0.180.0 [image item](https://github.com/openai/codex/blob/cc8ab2ea5654c15673ca3095fee461c88429a0c3/codex-rs/ext/items/src/image_generation.rs#L44-L96)
carries an inline result or a file ID. Experimental [deferred reads](https://github.com/openai/codex/blob/cc8ab2ea5654c15673ca3095fee461c88429a0c3/codex-rs/app-server/README.md#L257-L289)
replace inline content only on request. For generated images, `thread/images/read`
[only returns inline results](https://github.com/openai/codex/blob/cc8ab2ea5654c15673ca3095fee461c88429a0c3/codex-rs/app-server/src/thread_image_references.rs#L259-L291).
It cannot resolve a `fileId`.

Focus uses `savedPath` and `result` from the reviewed 0.164.0 [protocol baseline](../contracts/codex-app-server-schema-baseline.json).
The 0.179.0 and 0.180.0 experimental schemas both fail the [upgrade check](../contracts/codex-app-server-schema-drift.md).
`currentTime/read` was removed and seven thread methods including `thread/images/read` await classification.
This change adopts no new RPCs and keeps the existing baseline.
