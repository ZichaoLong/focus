# Focus Web composer

Document role: synchronized English peer. Canonical Chinese: `docs/contracts/focus-web-composer.zh-CN.md`.

## Presentation state and ownership

`ConversationPane.vue` uses `useComposerLayout` for both new and existing conversations.
`setComposerSurfaceMode` switches between compact and expanded input. `Composer.vue` requests changes
through events and `ChatDock.vue` forwards state and actions. `useComposerDraft` keeps the same mounted
textarea and scoped draft. Presentation changes preserve shortcuts, submission and receipt handling.

The narrow compact input remains approximately four lines with internal overflow and explicit expansion. Wide expansion
keeps the existing approximately 70vh editor. Expansion lasts for the current editing session. Changing conversation or crossing the narrow/wide
layout boundary returns to compact, and unsent text follows its confirmed target. Browser thread text uses the client and thread across selection generations. A negotiated mobile host stores text by instance and thread or workspace. Attachments, queued operations and submission authority keep their server-issued writer and generation scopes.

## Desktop split view

Existing conversations start with the editor at the bottom. When the conversation has at least 920px after
allowing for the sidebar and details, the upper right of the input offers “Move editor to the right”.
The editor starts at 420px. Dragging the divider keeps at least 560px for the transcript and 360px for the editor.
The two scroll independently. Prompt history, latest messages and reply outlines stay on the transcript side.
Reading mode releases the editor space. “Move editor to the bottom” restores the compact bottom layout.

Site storage keeps the position and requested width under `focus-web.composer-position` and
`focus-web.composer-width`. When space shrinks, the editor narrows first, then temporarily moves to the bottom.
Restoring space or leaving reading mode reapplies the preference. New conversations, narrow layouts and local
read-only first screens use a single column.

## Keyboard editing and page boundaries

ArrowUp, ArrowDown, PgUp and PgDn retain native caret movement and text scrolling in both compact and expanded inputs. They must not scroll
the application frame horizontally, move the thread sidebar outside the viewport or change the draft text. The fixed
application frame only clips overflow; each inner panel owns its own scrolling range.
The composer does not store or recall sent input, including when the caret reaches the start of the text.
ArrowUp/ArrowDown still select items while a slash or file suggestion menu is open. Use the existing Prompt history button to find and copy prior prompts.

Normal mode shows one Prompt history button at every viewport width. Reading mode uses its toolbar button.
Scrolling, resizing and wide tables keep the button visible. The button stays in place and is disabled while
a conversation is loading or none is selected. It opens a dialog for prompt selection and search, with an empty state for an empty directory.

## Narrow expanded editing

At 640px or less, “Read replies” on the compact input and “Return to reading” at the lower left of the
full-page editor open [reading mode](./focus-web-reading-mode.md) directly. The lower-left edit button there
opens and focuses the full-page input. The system controls keyboard availability. Round trips preserve the
thread's draft, attachments, selection, editor scroll and transcript position. Exit in the reading toolbar and
Collapse in the editor header both return to compact input. New conversations without content still support expansion.

Expansion uses the visible page. It temporarily hides thread navigation, submission history and the transcript, retaining
Prompt history, a short conversation title ("New conversation" for a draft), a Collapse button and the original input toolbar.
The hidden transcript stays mounted and inert with its loaded history and reading anchor. Selecting a historical prompt
collapses the editor and reveals the target. The new-conversation welcome area and workspace picker stay hidden while expanded.

When available, `/compact` sits between the title and Collapse during full-page editing to leave room for
reading, attachment, model and send controls at the bottom. The editor fills remaining height independently of text length, without the 280px or 34dvh cap. Reuse the visible height and
top offset owned by `createFocusViewport` in `focusViewport.ts`: keyboard and browser-chrome changes resize the editor while
keeping its toolbar visible. Long text scrolls inside the textarea; attachments have bounded overflow and slash/file menus
open inside the editing area. Browser chrome and the system keyboard remain browser-managed.

Expansion/collapse retains the same textarea, draft, selection and IME state. Collapsing does not force a dismissed keyboard
back open. The existing transcript scroll owner preserves reading position; new user intent such as sending may follow the
tail under existing rules. Late layout callbacks cannot restore another thread's old anchor after navigation.

`FocusApp.vue` consumes only the pane-derived presentation state to hide navigation. Error, connection and access notices
remain visible. Pending questions and approvals take visual priority and temporarily release the expanded layout while
retaining the composer owner and draft; expanded editing may resume after the interaction. Confirmed non-submission
(`known_no_effect`) retains text and expansion. Collapse only when the current draft's receipt permits clearing. Unknown
outcomes retain the identity, receipt and recovery boundaries in [Prompt mutation recovery](./focus-web-prompt-mutation-recovery.md);
layout changes must not reauthorize sending the same content.

## Verification

Browser regressions cover narrow available space, visual viewport height/offset changes, selection, IME submission guards,
textarea identity, draft, attachments, transcript position, reading round trips, host Back, failed/successful submission, new conversations and narrow/wide transitions.
Desktop regressions cover native PgUp/PgDn in compact/expanded inputs, sidebar position, navigation hiding/recovery, divider dragging, available width thresholds and preference restoration.
Desktop narrow viewports and simulated keyboard sizing do not replace real HarmonyOS or other device IME, keyboard animation
and browser-paint verification.
