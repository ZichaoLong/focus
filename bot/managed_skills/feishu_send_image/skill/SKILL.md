---
name: feishu-send-image
description: Send a specific local image to the Feishu chats attached to the current Codex thread when the user requests delivery. Requires Focus with Feishu enabled and CODEX_THREAD_ID.
---

# Feishu Send Image

1. Confirm the requested image exists as a local file and `CODEX_THREAD_ID` is set.
   Stop if either is missing. Never scan for files or guess a thread.
2. Check `focusctl thread bindings --thread-id "$CODEX_THREAD_ID"`.
   With multiple instances, use `focusctl thread status --thread-id "$CODEX_THREAD_ID"`
   to identify the live runtime owner. Pass the same explicit `--instance <name>`
   after `focusctl` when checking bindings and sending. Stop if the instance is unclear.
   Sending reaches **all** currently `[attached]` bindings. Stop if none are attached.
   If the user has not authorized the whole audience, clarify before sending.
3. Focus handles completed `imageGeneration` items at the end of the turn.
   Avoid sending the same image manually unless the user specifically requests it.
   For an authorized local image, use its absolute path and current thread context.

   ```bash
   focusctl image send --path "<absolute-image-path>"
   ```

4. Report the file, delivery status and any failed bindings. Never automatically
   retry partial or uncertain delivery. A repeat can duplicate a successful send.
