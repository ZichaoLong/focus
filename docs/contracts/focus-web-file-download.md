# Focus Web single-file downloads and previews

Document role: synchronized English peer. Canonical Chinese: `docs/contracts/focus-web-file-download.zh-CN.md`.

## Access and file contents

Authenticated Focus Web sessions may download regular files readable by the Focus service account.
This uses the instance's fully trusted collaborator model, without workspace allowlists, per-file
approval, or user ACLs. The working directory only resolves relative paths. Symlinks may resolve
outside it; directories, devices and pipes are not downloadable. There is no directory tree, editing,
or archive creation. File previews read the same file endpoint only after an explicit browser action.

- `GET /api/files/info?path=...&cwd=...` checks the path, regular-file type and readability, returning
  exact `FocusFileInfo={path,name,size}`: resolved absolute server path, filename and nonnegative byte
  count. It checks metadata/open permission without reading the content. Relative paths require an
  absolute cwd; `~` expands against the service account.
- `GET /api/files/download?path=...&filename=...` accepts an absolute path; optional filename only
  suggests the client save name. The page reads through its instance session cookie, without writer authority or a URL token. Both endpoints use existing Host,
  session and trusted-proxy audience admission, do not renew the session, and do not call app-server
  or RuntimeLoop.
- Queries reject unknown/duplicate fields, empty paths and NUL. Missing, unreadable, nonregular or
  unresolvable files fail explicitly. Error responses have no attachment header.
- File transfers use `application/octet-stream`, `Content-Disposition: attachment` and
  `Cache-Control: no-store`. Existing aiohttp FileResponse provides bounded transfer and HTTP Range
  behavior; sibling `.gz/.br` static-asset substitution is disabled. Neither server nor page buffers
  the whole file during downloads, and no runtime dependency is added. Previews buffer bounded content
  in the browser as specified below.
- Downloads read the current file, not a historical copy from when the reply was generated. Files
  may change between inspection and download, so downloads recheck availability. Concurrent in-place
  writes have no snapshot guarantee, and Range does not guarantee resumption across file versions.

## Links and saving

`Markdown.vue` delegates local links to the Focus file download dialog. External URLs and links
inside Mermaid SVGs retain their semantics. Explicit Markdown links work during streaming; automatic
plain-text path detection still waits for stable output. Local URIs, percent escapes, absolute and
relative paths and common line references are converted to file paths; line numbers are not part of
the filename. Relative paths use the conversation cwd captured at click time. Network waits and
later conversation changes cannot redirect the download.
Local image references also become explicit file download links, without fetching or embedding the
image. Consumers without a file-action callback keep their existing unavailable notice.

Opening a file link loads its metadata. The dialog shows the server path, size, editable save name and normalized filename. Supported files have a separate Preview action.

- Save As invokes the system destination picker in the confirmation gesture. Only after a destination is accepted does the page fetch content from the current instance at the resolved absolute path. Cancelling the picker, a missing picker or a denied call starts no content request. Unavailable direct saving has an explicit explanation. Ordinary file links never hand off to browser download management.
- Once a destination is selected, Hide, backdrop, close, Escape and mobile Back dismiss the form. A form opened over a preview returns to the same contents and scroll position. Opening other files, switching conversations in the same document or switching browser tabs keeps the transfer alive. Completion dismisses only its originating form.
- A compact File saves control opens a list of files and bytes written. An unencoded response with a trustworthy length also provides a total and percentage. The metadata size belongs to inspection time. End of stream shows Finishing save. Successful destination close or native commit reports completion.
- Each transfer has its own Cancel save action. Cancellation and failures attempt to discard staged writes. The picker may already have created an empty file, and a failed final copy can leave partial contents. A failed entry remains available for dismissal or retry. Retrying selects a destination again and reads the current file from the start.
- Desktop writes can run concurrently to distinct destinations. The page compares actual file handles to exclude concurrent writes to the same file. On mobile, ordinary files, Markdown/JSONL exports and server PDFs share a single native destination. A conflicting request names the file already saving. Other previews remain available.
- Deferrable automatic document reloads wait for selection and all writes to settle. A manual refresh, tab closure or renderer reclamation interrupts the task. File contents, paths, handles and tasks do not persist across documents. Save names use portable characters and a UTF-8 byte budget while preserving the extension.

Existing Markdown/JSONL exports share only the picker selection policy, retaining complete Blob,
naming, independent document title, cancellation and fallback behavior under the
[export filename contract](focus-web-export-filenames.md). PDF printing is unchanged.

## On-demand previews

The download dialog offers a separate Preview action. Opening a link reads metadata only; loading a
conversation, scrolling past links or opening file information does not prefetch content. Previews
reuse the session-authenticated file transfer; the HTML sandbox bootstrap is described below.
Only one preview is retained, with no persisted content or object URLs, new server runtime dependencies or separate service.

- `filePreview.ts` owns preview requests, cancellation, complete contents and object URL lifetime.
  Closing, replacing or refreshing cancels previous requests and releases their contents. Refresh is
  explicit and reads the current file, without historical snapshots or automatic tracking.
- Text/code/log/JSON and similar files retain complete selectable, copyable read-only source with a
  line-wrap toggle. Strict UTF-8 and BOM-marked UTF-16 are supported. Unknown formats, binary data and
  unsupported encodings offer download, never silently replacing invalid characters. Text is limited
  to 1 MiB, checked at metadata, Content-Length and actual stream bytes so file growth cannot bypass
  the limit. Oversized files show an explicit notice rather than truncated text presented as complete.
  Conversation transcript pagination and presentation are unchanged.
- Markdown up to 128 KiB defaults to rendering with a source toggle; larger documents within the text
  limit show complete source with an explanation. Line references default to the corresponding source
  line, clamped to the last line. Relative links use the resolved file's directory, independent of
  later conversation changes. Math, tables, code and Mermaid share existing Markdown facilities with
  an isolated parser configuration: images (including reference images) become explicit links and raw
  HTML remains literal text, without attachment requests. Chat and print rendering stay unchanged.
- Local links preserve section fragments: `#2-heading` is not line 2. Rendered Markdown locates a
  heading ID or conventional lowercase hyphenated slug and scrolls to it. A missing heading produces
  an explicit notice; source views retain the requested section in file information.
- Image support covers PNG/JPEG/WebP/GIF/BMP/ICO/still AVIF original files, without thumbnails or transcoding.
  Transfers are limited to 16 MiB. Before creating a Blob URL or letting the browser decode pixels,
  `filePreviewImage.ts` inspects headers, limiting images to 24 million pixels and 32768 pixels per
  dimension. Invalid/unsupported images fail explicitly and remain downloadable.
- GIF retains animation, bounded to 1000 frames and 96 million logical-canvas pixels multiplied by
  frame count. AVIF sequences are unsupported. ICO checks directory and payload dimensions; AVIF
  checks primary-item associations and image properties rather than trusting small outer declarations.
- SVG uses the text byte limit, validates its XML root and dimensions, and rejects custom entities.
  It is displayed only as a Blob image with a source toggle, never inserted into the parent DOM;
  scripts and external resources are inactive. Image dimension limits apply. Missing dimensions use
  the viewBox/aspect ratio, or 300×150 when neither exists. Invalid SVG retains its complete source.
- CSV/TSV defaults to a table with 50 rows per page. Quoting, escaped quotes, multiline cells, empty
  values and ragged rows are preserved. The first row is data; headers, numbers and dates are not
  inferred and formulas are never executed. Limits are 200 columns and 100,000 cells; malformed
  quoting or excessive structure falls back explicitly to complete source.
- JSON/JSONL/NDJSON/ipynb defaults to a collapsible tree preserving key order, duplicate keys and
  numeric spelling without large-integer rounding. JSONL validates each record separately and keeps
  line labels. Limits are 10,000 nodes and depth 64, with 100 children per node page. Invalid or
  excessive structures retain complete source. Empty JSONL may display an empty collection.
- Common code/configuration filenames select languages for lazy Shiki highlighting with its JavaScript
  regex engine below 30,000 characters; larger files retain complete source. Tokens render as text,
  never as HTML or Markdown. Standalone `.mmd/.mermaid` up to 32 KiB uses the existing strict Mermaid
  renderer/viewer; its synthetic fences must exceed every backtick run in source to prevent escape
  into other Markdown. Both offer source toggles. Highlighting load failure explicitly retains the
  complete code; Mermaid runtime/syntax failure retains the shared renderer's readable source fallback.
- `ImageViewport.vue` shares fit, 100%, zoom, drag and pinch interactions between images and Mermaid.
  Photos use browser-decoded EXIF-oriented dimensions. The viewer never changes server files.
- Desktop previews default to at most 1120px wide, with height following the visible page and outer
  margins. Every file type shares Maximize preview / Restore preview size. Maximizing fills the
  available page, retaining browser chrome without calling the browser fullscreen API. Narrow screens
  still fill the page automatically and omit the redundant control. Markdown prose keeps a readable
  line width; standalone tables, code and images use the available width. HTML retains its separate
  browser fullscreen action.
- `FocusFileDownloadDialog.vue` owns the current preview's maximized choice. Following file links,
  cancelling and going back retain it; ending the trail or opening a new conversation file resets it.
  Information and download forms keep their normal size and close/cancel behavior. Resizing neither
  refetches files nor recreates renderers, retaining PDF page, manual zoom, table page, expanded nodes
  and HTML internal state; fit-to-image/page modes adapt to the new size. Scroll and source selection
  are retained, with scroll positions near the end subject to the new bounds. Returning to another
  file still refetches it under Back within file previews.
- Closing restores conversation focus and scroll position. Download and refresh remain available;
  filename editing and native Save As keep their behavior. Closing a nested Mermaid viewer does not
  also close the file preview.
- One toolbar contains close, a shrinkable filename, download, the Markdown/HTML source/render toggle,
  content copy and refresh. SVG, structured data, code and Mermaid share the source/render toggle.
  Icon actions have text labels and 44px touch targets. Long names use middle
  ellipsis, retaining both ends. Tapping the name opens an independently scrollable overlay with the
  complete filename and server path, each separately copyable; desktop hover also reveals the full name.
  Tapping the name again, tapping outside or pressing Escape dismisses the overlay without resizing or
  scrolling the content; Escape closes only the current layer. Explanations such as no automatic refresh,
  source line wrapping and image gesture help live in this overlay; image zoom controls remain directly
  available. Large Markdown shown as source retains a compact source indicator with the reason in the
  overlay. Line location and copy results use temporary notices.

Office and audio/video have no embedded preview yet. Existing PDF export printing is unaffected.

## Back within file previews

`filePreviewNavigation.ts` owns the transient trail and coordinates the existing download and preview
owners, without duplicating file contents or request state. Following a local file link from Markdown
or HTML records the previous resolved absolute path, line/section target and lightweight reading state.
Only the latest 20 steps are retained; nothing is persisted or written to browser history or the URL.

- With a previous entry, the preview toolbar offers Back to previous file. Information forms always
  offer Cancel: it closes the form when opened from the conversation, or abandons the current action
  and returns directly to the previous preview when opened from a preview link, without another
  Preview click. Cancellation remains available while loading, on failure, for unsupported types or
  for oversized files.
- Back fetches fresh metadata and current contents, applying the same size and format checks; it is
  not a historical content snapshot. Markdown/source views attempt to restore scroll position, source
  mode and wrapping. Restoration briefly follows asynchronous layout changes and yields when the
  reader scrolls, touches or uses the keyboard. Changed contents or viewport dimensions may shift it.
- Returning to HTML recreates the sandbox and executes the source, without restoring internal forms,
  script state or iframe scroll position. Departing documents, Blob URLs, iframes and PDF workers are
  released through their existing lifetimes rather than accumulating background previews.
- Close preview and the information form's close button end the entire trail; opening another file
  from the conversation starts a new trail. A download form over the active preview adds no step, and
  dismissal or completion returns to that preview. Toolbar information popovers and Mermaid
  viewers remain independently dismissible layers rather than file-navigation entries.
- Repeated Back, opening a new file or closing cancels superseded metadata or preview reads; late metadata or contents
  cannot reopen stale targets. With the negotiated mobile `navigation` feature, system Back dismisses
  the top popover, diagram or download form, then reuses previous-file navigation. The first file closes
  to the conversation. Browser history remains untouched. Ordinary browser Back/Forward and gestures use browser defaults.

## PDF previews

PDF uses the same bounded download interface with a separate 32 MiB limit enforced at metadata,
Content-Length and actual bytes. Only explicitly opening a PDF loads the pinned `pdfjs-dist` runtime
and parses in a local worker. It does not use a browser PDF plugin, `object` or attachment-URL iframe.
One page is displayed at a time, with paging/page-number input, fit-page, zoom and selectable text.
Scans do not receive OCR. Text extraction failure or more than 10,000 text items per page leaves the
rendered page visible with an explicit notice. Canvas limits are 12 million pixels, 8192 per edge and
DPR 2; decoded page images also have a 24-million-pixel limit.

Passwords go only to the current PDF loading task and are not saved. Incorrect passwords can be
retried; closing cancels the wait. Paging/zoom cancels old rendering. Close, replacement and refresh
destroy the loading task, worker and Canvas. Download overlays retain the page and zoom. Invalid,
unsupported or failed runtime loads show an explicit error while download/close/refresh remain
available, without presenting partially rendered pages as complete. PDF JavaScript, XFA, interactive
forms, links and attachment actions are disabled; ordinary annotation appearances may be painted.

The PDF.js module and worker load on demand. CMaps, standard fonts and JavaScript JPEG 2000/JBIG2
decoders ship at versioned local paths, with their license evidence in the third-party inventory.
`useWasm:false` selects decoding/function-interpreter fallbacks, preserving the parent CSP without
`unsafe-eval` or `wasm-unsafe-eval`; Wasm ICC color management is not enabled. Deployment/installation
still needs only the existing Python package and static assets, without Node/npm, native Canvas,
system PDF tools, a CDN or new ports. Source builds need the locked npm dependency and a Node version
meeting PDF.js engines. The install bundle and first PDF-view resource download grow; parsing and
rendering consume client CPU/memory. Clients need a modern browser supported by PDF.js, with download
available when capabilities are missing; no plugin installation is required.

## Interactive HTML previews

`.html/.htm` supports self-contained reports, charts and presentations with embedded HTML, CSS,
JavaScript, SVG, images and data. Its separate 8 MiB budget applies to metadata, Content-Length and
actual bytes. Decoding retains strict UTF-8/BOM-marked UTF-16. Source and rendering share one complete
file read. Explicit refresh rereads the file; returning from source restarts the document.

`GET /api/files/html-preview` serves a fixed bootstrap without query parameters. Existing Host,
session and trusted-proxy audience admission applies. It does not renew sessions, register an active
document, call RuntimeLoop or read user files. The existing Web service and port serve it without
another process, directory mapping, content cache or token URL. Wire v35 requires synchronized assets.

Only this endpoint's successful response uses the dedicated CSP: `sandbox allow-scripts` without
`allow-same-origin`; inline scripts/styles and data/blob media only; no network resources, connect,
workers, nested frames, objects, base or form submissions. `frame-ancestors 'self'` allows Focus to
embed it. Other responses receive no exception, and the main application's CSP is unchanged.
The iframe explicitly delegates fullscreen for user actions inside the report or the Focus toolbar;
unsupported browser behavior is reported.

`FocusHtmlPreview.vue` hands the complete source and a private MessagePort to the exact iframe once.
The bootstrap validates parent and origin, retains the port in a closure, then installs the original
document. Report scripts lack same-origin access to the parent, cookies, storage or Focus APIs.
Only trusted user link clicks cross that closure's port. Ordinary `window.postMessage`, synthetic
`.click()` and unmounted documents cannot request file opens. File contents never return over this channel.

Local references use the existing file dialog and the resolved report directory, preserving line or
section references independently of subsequent conversation selection. A click reads metadata first;
preview/download remains explicit, with no prefetch. In-document fragments stay in the report.
External links produce an unsupported notice instead of sandbox popups. Blocked resources, script
errors and bootstrap failures produce visible notes while source and download remain available.

Closing, replacing, refreshing or switching to source unloads the iframe and closes its channel.
A download dialog temporarily covering the preview preserves its state; opening it from toolbar
fullscreen exits fullscreen first so the old fullscreen element cannot hide the form. Internal report state does
not survive refresh. The sandbox isolates permissions, not CPU/memory consumption. Fonts, fullscreen
and touch depend on the client browser; fixed canvases can appear small on narrow screens. CDN,
sibling resources, module imports, storage, backend APIs and project development services are outside
this single-file capability and are never silently replaced with a full website runtime.

CSP restricts subresources and connections, not all network activity or data exfiltration: browsers
still allow scripts to navigate their own iframe. Blocking every outbound request from arbitrary
hostile HTML is not guaranteed; isolation protects Focus parent-page, credential and API read access.
