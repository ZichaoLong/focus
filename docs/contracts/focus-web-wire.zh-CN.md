# Focus Web wire 合同

文档角色：中文规范源。英文同步副本：`docs/contracts/focus-web-wire.md`。

本文定义 Focus Python 服务与仓库内浏览器前端之间的自有 wire 边界。它回答 endpoint、projection event 与
DTO vocabulary 由谁持有，以及异常输入何时可以进入 browser state；它不重新定义 Web writer、thread
lifecycle、pending request 或 attachment 的业务语义。

## 1. 场景与边界

浏览器不直接消费 Codex app-server DTO。Python owner 先把上游结果投影成 Focus-owned HTTP response 或
projection event，浏览器在安装状态前对该投影做完整 runtime decode。

本合同覆盖：

- Gateway 的具名 `/api/` endpoint method、path 与 production handler；
- browser projection event type 及其是否 thread-scoped；
- Focus-owned DTO 的顶层 required field 与封闭 string enum；
- Python producer、生成的 TypeScript vocabulary、HTTP/event decoder 之间的一致性。

本合同不覆盖 Codex app-server schema。上游 method/DTO 漂移继续由
[`codex-app-server-schema-drift.zh-CN.md`](./codex-app-server-schema-drift.zh-CN.md) 管理。工具卡、turn block 等
嵌套展示内容的类型检查与跨字段 invariant 继续由 browser decoder 持有，不扩展为通用 schema runtime。

## 2. 单一事实源与 owner

| 事实 | 唯一 owner |
| --- | --- |
| wire version、endpoint、event、required field、封闭 enum | `bot/focus_web_wire_catalog.py` |
| TypeScript 只读投影 | `web/src/focus/focusWire.generated.ts`，只能由 `scripts/generate_focus_web_wire.py` 生成 |
| HTTP DTO 生产 | 对应 Gateway/application owner；通用 projection helper 在 `bot/web_runtime/projection.py` |
| 已安装 Focus bundle 身份 | `bot/installed_build_identity.py`；安装提交边界链接[安装制品交付合同](./install-artifact-delivery.zh-CN.md) |
| 当前 Codex app-server 握手身份 | `CodexRpcConnection` 的 ready-generation initialize result；adapter 只做 browser-safe 投影 |
| ordinary existing-thread prompt result receipt | `WebPromptResultRegistry`；行为链接 [Focus Web prompt mutation 恢复合同](./focus-web-prompt-mutation-recovery.zh-CN.md) |
| next-turn settings DTO 与 mutation transaction | `WebNextTurnSettingsCoordinator`，durable fact 由 `WebNextTurnSettingsStore` 持有；行为链接 [runtime settings 事实源合同](./runtime-settings-fact-sources.zh-CN.md) |
| event revision 与 fan-out | `FocusWebProjection` |
| 不可信 HTTP response admission | `web/src/focus/httpResponseDecoder.ts` |
| 不可信 event admission 与 nested decode | `web/src/focus/projectionEventDecoder.ts` |
| 完整 snapshot 的 staging 与原子安装 | `web/src/focus/focusProjectionSync.ts` |
| browser next-turn settings snapshot 安装 | `web/src/focus/client-state/web-next-turn-settings.ts` 的 `WebNextTurnSettingsOwner` |
| browser-local 近期轮次摘要窗口 preference | `web/src/focus/client-state/browser-turn-window.ts` 的 `BrowserTurnWindowOwner` |
| 实例内浏览器打开意图、关闭版本与订阅事实 | `bot/web_runtime/interest.py` 的 `WebRuntimeInterestRegistry`；document selection 仍由 `WebSelectionCoordinator` 持有 |
| browser document title presentation | `web/src/focus/documentTitle.ts` 的 `syncFocusDocumentTitle` |
| browser-local document activity favicon preference 与 presentation | `web/src/focus/documentActivityFavicon.ts` 的 `createFocusDocumentActivityFaviconPreference` 与 `syncFocusDocumentActivityFavicon` |
| app-server typed runtime notice 投影 | `bot/web_runtime/runtime_notice.py` 的 `project_runtime_notice`；有序发布由 `WebRuntimeEventCoordinator` 持有 |
| browser 当前 document 的有界 runtime notice presentation | `web/src/focus/client-state/runtime-notices.ts` 的 `RuntimeNoticeOwner` |
| browser 问答 Markdown 内容与完整性保护 | `bot/web_runtime/thread_summary_export.py` 的 `WebThreadSummaryExportService` |
| browser 当前线程数据 JSONL 内容与完整性保护 | `bot/web_runtime/thread_data_export.py` 的 `WebThreadDataExportService` |

generated 文件不是第二份事实源，禁止手改。TypeScript interface 仍描述字段类型，但 CI 必须逐 interface 证明其
required field 与 catalog 一致；decoder 必须消费 generated guard，不能再维护平行 key/enum inventory。

## 3. Version 与兼容

- 当前 wire version 是 catalog 中的整数版本。改变既有字段、enum 或 event 的含义，或做不兼容的 vocabulary
  修改时，必须显式审阅是否提升版本。
- v2 把 Web steer 改为不兼容的 strict `reserve → execute`，并新增 canonical `steer_attempt_result`；v1 不保留
  compatibility decoder或alias。
- v3 新增 thread snapshot 必填的 `active_turn_context` 及其封闭 initiator/provenance 词汇；
  不保留 v2 compatibility decoder 或 optional-field 路径。
- v4 新增 document registration 必填的 `intent_generation_floor`；不保留 v3 compatibility decoder 或
  optional-field 路径。
- v5 把 `writer_profile` 收窄为 navigation-only 的 selected thread、draft working directory 与
  `scope_generation`，删除其中四项 setting 字段、`profile_applies_to` 与 `settings_scope`。同一版本新增独立的
  `FocusNextTurnSettings` / result、meta 的 `next_turn_settings`、`GET/POST /api/settings/next-turn` 与
  `settings_changed` invalidation。v4 per-client setting 不保留 compatibility decoder、projection 或 fallback。
- v6 为既有 thread-turn page 增加封闭的 `items_view=summary|full`、稳定的 `page_cursor` 与最小
  `FocusSummaryPrompt`。同版后续增加 optional exact `turn_limit=5|10|20`；省略仍保持原有 10-turn 行为，
  因此不改变 required DTO 或封闭 response/event vocabulary。不保留由完整历史页反向推导目录、或把历史页并入
  live read model 的旧路径。
- v7 新增 paginated-only 的 terminal tool detail 与“搜索对话” endpoint、封闭的
  `thread_tool_kind=commandExecution|fileChange`、`FocusToolInspectionLocator`、
  `FocusThreadToolDetail` 与 `FocusThreadConversationSearchPage` records，并把封闭的
  `history_mode=legacy|paginated|unknown` 加入 thread summary。legacy/unknown thread 不保留完整 history
  fallback，browser 也不保留 raw upstream item 或累积式 search/detail compatibility path。
- v8 新增非 thread-scoped 的 `runtime_notice` event；其 `error` / `warning` detail 是封闭的 typed
  variant。v7 browser 不保留 compatibility decoder；服务与静态资源仍必须同版本部署。
- v9 把 existing-thread prompt 首请求改为 strict server-routed `phase=dispatch`：browser 不再发送
  `submission_intent` 或 `expected_turn_id`；只有 server 返回 `mode=reserved` 后，后续 strict `phase=execute`
  才消费 exact steer reservation。v8 request body、browser-owned route 与 active-but-ID-missing 零请求路径均不保留
  compatibility decoder 或 alias。
- v10 为 `FocusOperatorWarning` 新增必填的封闭 `attention=advisory|correctness`，使 presentation 可以把仅供
  诊断的运行时拥塞证据与需要用户关注的正确性告警分开。v9 browser 不保留 compatibility decoder；服务与静态资源
  仍必须同版本部署。
- v11 把 ordinary existing-thread prompt 改为单 POST staged transaction，并新增只读
  `GET /api/threads/{thread_id}/prompt-result/{mutation_id}`、封闭的 `FocusPromptResultReceipt` 与
  `prompt_result_status` / `prompt_result_mode`。同一 transaction 删除 v9 的 phase、reserve/execute、recovery bearer、
  steer-attempt result 与 snapshot mutation generation；v10 browser 不保留 compatibility decoder 或 alias。
- v12 把 terminal tool-detail 改为每次只读取一个上游分页 scan page，新增 opaque cursor 的 scan status/page DTO，
  删除 Focus 自有的总页数/item 扫描上限。浏览器负责 cursor 继续与取消；扫描进度和完整 `not_found` 与页面展示预算
  耗尽分离。v11 browser 不保留 compatibility decoder 或 alias。
- v13 把 terminal-tool-detail query/response 改为显式封闭的 `tool_detail_view=preview|full`。`preview` 保留有界
  semantic ToolCall；用户显式请求的 `full` 返回已验证 `commandExecution` / `fileChange` source-detail union，且不再
  应用 Focus 详情字符上限或 browser 25+25 行窗口。旧 `FocusThreadToolDetail` / `tool` scan-page vocabulary、无
  `view` query、compatibility decoder 与 alias 一律删除；服务与静态资源必须同版本部署。
- v14 为 `FocusMeta` 新增必填 `web_display_name`，使 browser 使用配置的部署显示名称维护 document title。
  v13 browser 不保留缺字段 compatibility decoder；服务与静态资源仍必须同版本部署。
- v15 新增只读 `GET /api/threads/{thread_id}/export-summary`，并使 thread action capability 中的 `export`
  表示可导出问答 Markdown。该文件只包含每轮首个 User prompt 的文本和 Assistant 最终回答；不新增 response DTO、
  完整导出模式或 v14 route alias。服务与静态资源仍必须同版本部署。
- v16 新增只读 `GET /api/threads/{thread_id}/export-data`，以 JSONL 导出 app-server 为当前 paginated thread
  保存并通过 `thread/items/list` 返回的 item。它不改变既有 `export` capability 的问答 Markdown 含义，不新增
  v15 route alias；服务与静态资源仍必须同版本部署。
- v17 为 `FocusMeta` 新增必填 `runtime_identity`，包含当前 Focus package version、可选的已验证安装 bundle
  身份，以及可选的当前 ready-generation app-server `userAgent`。v16 browser 不保留缺字段 compatibility decoder；
  服务与静态资源仍必须同版本部署。
- v18 新增 machine-level 浏览器更新的 `GET /api/update`、source/check/apply endpoint 与封闭的
  `update_state`；更新动作不授予 thread 或 writer authority。
- v19 为更新状态增加本次 operation 固定的 `operation_source` 与 `installation_started`，使来源漂移和停服后
  的失败/未知结果可以被浏览器如实展示。v18 browser 不保留兼容 decoder；服务与静态资源仍必须同版本部署。
- v20 为更新状态增加持久化 `phase`、阶段开始/最近进展时间与受限的字节 `progress`，使长时间检查可以显示
  当前阶段和实际下载进度；不透传 Git/npm/pip 原始输出。v19 browser 不保留兼容 decoder；服务与静态资源仍必须
  同版本部署。
- v21 为 prompt result receipt 增加必填的 `observed_thread_status`、`diagnostic_stage` 与 `recorded_at`，
  用于失败诊断与复制；诊断不授予当前状态或重发 authority。v20 browser 不保留兼容 decoder，服务与静态资源
  仍必须同版本部署。
- v22 为工具 transcript 增加 `outputDeferred=true`，表示可按 exact locator 读取的已完成工具输出
  尚未随对话加载；这与裁剪或空输出不同，详情响应不允许使用此 shape。
- Focus 服务与其静态浏览器资源按同一仓库版本部署。内部兼容 shim、第二套旧 decoder 或 legacy alias 不是默认目标；
  改合同时同步更新 producer、catalog、generated projection、decoder、测试与本文。
- 如果未来允许前后端独立部署或滚动版本共存，必须先建立新的 negotiation/deployment 合同；当前 version 字段本身
  不构成版本协商协议。

- v23 新增有界正文 `/transcript` endpoint、`FocusTranscriptPage` 与逐条目 `item_turns` / `item_order`；paginated thread 的打开 snapshot 改为控制状态与 Prompt 摘要。具体预算、定位、缓冲、复制和虚拟渲染遵循[有界正文窗口合同](./focus-web-transcript-window.zh-CN.md)。v22 浏览器不保留兼容路径，服务与静态资源必须同版本部署。

- v24 为 `/transcript` 增加按需 Prompt 目录、exact item 定位的字符串 cursor 回退和来源页 locator；响应增加 `view`、`target_pending`，snapshot Prompt 使用 item identity。服务与浏览器资源仍须同版本部署。
- v25 将正文 exact item 定位后的分页扩展到全线程，并让浏览器按需缓存相邻页、双向自动加载。定位响应的 `turn_id` 回显目标身份，后续正文 cursor 不携轮次筛选；服务与浏览器资源须同版本部署。
- v26 为 assistant 文本条目与 text block 增加 `reply` 元数据，承载逐条源时间与生成状态；长回复使用既有 exact full read 自动连续展示。服务与浏览器资源须同版本部署。

- v27 将 paginated 正文改为完整条目分页：正文不裁剪，所有工具默认仅摘要，点击直接读取全文；页字节目标通过减小 limit 管理。移除独立回复全文缓存，工具输出不再默认流向浏览器。服务与浏览器资源须同版本部署。

- v28 新增已认证的单文件信息与下载 endpoint 和 `FocusFileInfo`。不启用目录树；浏览器按需预览复用此接口，不增加 wire 版本，详见[单文件下载合同](focus-web-file-download.zh-CN.md)。服务与浏览器资源须同版本部署。

- v29 新增持久分支 `POST /api/threads/{thread_id}/fork` 与 `FocusForkResult`，启用持久线程 fork 能力；
  浏览器过滤并拒绝打开 ephemeral 线程。服务与静态资源必须同版本部署。

- v30 为 `FocusForkResult` 新增必填字符串 `name_warning`：自动命名确认成功为空，否则为可展示的命名提示；
  `accepted=true` 与新 thread id 仍表示分支已创建，提示不授予重试 fork 的依据。浏览器在打开分支后显示提示。
  自动命名规则见[持久分支创建](thread-create-local-commit.zh-CN.md#持久分支创建)。服务与静态资源必须同版本部署。

- v31 为问答导出新增全部／最后一轮／勾选轮次，`export-summary` 改用只读 POST 承载选择，
  并新增分页 `export-turns` 与 `FocusExportTurn` / `FocusExportTurnPage`。旧 GET 不保留 alias；
  详见[问答导出范围](focus-web-summary-export.zh-CN.md)。服务与静态资源必须同版本部署。

- v32 为问答导出增加必填 `content=qa|final_answers|prompts`，独立于三种轮次范围。仅 Prompt 允许未完成轮次；
  仅最终回复不包含提问标题。详见[导出范围与内容](focus-web-summary-export.zh-CN.md)。服务与静态资源必须同版本部署。

- v33 新增 `POST /api/threads/{thread_id}/open` 与 `/close`，`thread_read` GET 只恢复已打开线程；
  current 目录改为实例共享的已打开集合，action capabilities 增加必填 `close`。移除浏览器本地隐藏；服务与静态资源必须同版本部署。

- v34 扩展 fork 成功 DTO，必填一次列表观察及诊断、可空原 prompt handoff；fork body 可携 exact turn/item ID。
  服务和静态资源必须同版本部署，见[历史 prompt 编辑](history-prompt-edit.zh-CN.md)。

- v35 新增已认证的 `GET /api/files/html-preview` 固定隔离引导文档；不携文件路径、内容或 query。
  浏览器经私有消息通道交付已读取的 HTML。服务与静态资源必须同版本部署，见[文件预览](focus-web-file-download.zh-CN.md#html-交互预览)。

- v36 将 Web 历史编辑改为原生 revert：新增只读 `history-prompt` GET 及 `revert` POST，先保留原文再修改同一线程。
  完整 fork 只接受空 body，返回移除 `edit_prompt`；原文 DTO 必填 `thread_id`。服务与静态资源必须同版本部署。

- v37 增加浏览器原提交时间、逐用户条目 Codex 时间、被动诊断同步/读取与 `prompt_timing_changed`。
  不再以整轮开始时间显示 user 行；服务与静态资源须同版本部署，见[提交时间合同](focus-web-prompt-timing.zh-CN.md)。

- v38 为提交诊断增加必填 `first_output` 观察状态及首次输出证据；详情按事件时间展示，耗时保留在复制诊断中。
  服务与静态资源须同版本部署，具体状态与关联规则见[提交时间合同](focus-web-prompt-timing.zh-CN.md)。

- v39 新增实例记录/附件保留期读写和立即清理接口，详见[数据清理合同](./data-retention.zh-CN.md)。
- v40 新增 exact operation 的 `POST /api/update/cancel`，扩展更新状态与阶段的封闭词汇
  `cancelling`、`cancelled`；行为见[浏览器更新合同](./focus-web-update.zh-CN.md)。

- v41 增加按需检查 Android 渠道的 POST 和按内容摘要下载 APK 的 GET。Android 宿主与当前页面协商更新能力，已有业务请求沿用原合同。[移动容器合同](./focus-mobile.zh-CN.md#实例抽屉和-android-分发)
- v42 增加按安装读取更新身份和按指定渠道准备最新构建的入口。[更新合同](./focus-web-update.zh-CN.md#多安装批量更新)
- v43 增加按已选线程读取紧凑离线文字页的 GET、按需返回的注册范围响应头，以及显式撤销会话时的 `session_revoked` 原因。读取和查找沿用现有 document 屏障。[移动端记录合同](./focus-mobile.zh-CN.md#本机离线记录)
- v44 增加清理页的只读 `POST /api/mobile/record-status`，核对当前 document 与离线副本的授权范围，按本机线程 ID 批量返回元数据状态。该请求不续期会话。
- v45 增加会话内打印快照、限时 PDF 任务与文件下载，正文由原有导出接口授权。
- v46 增加已归档线程的批量准备和逐项执行接口。服务与浏览器资源须同版本部署。
- v47 增加消息定位、附近 Prompt 和按类型与时间搜索。服务与浏览器资源须同版本部署。
- v48 新增实例打开列表的保留设置与线程快照布尔字段 `resume_required`。服务与浏览器资源须同版本部署。
- v49 允许归档删除计划只包含一条线程。设置中的永久删除统一按所选数量确认。服务与浏览器资源须同版本部署。
- v50 新增本地源码检出阶段 `source_checkout`，批量管理的操作摘要增加 `last_progress_at`。服务与浏览器资源须同版本部署。

## 4. Endpoint 与 event admission

诊断的两个 GET 与 metadata-only POST 不读取 app-server、不建立 result/retry authority，具体字段、限制与
非续期规则见[提交时间合同](focus-web-prompt-timing.zh-CN.md#wire按需读取与开销)。

- 每个具名 API endpoint 必须在 catalog 中有唯一 name、method、path 与 handler。Gateway 注册与浏览器 request
  builder 都从该记录读取；不得在两端再抄一份 route 清单。
- `thread_prompt` 是 ordinary existing-thread prompt 的唯一 effect-bearing Web request。body 必须恰好携
  `{text, attachment_ids, mutation_id, source_scope_generation, source_attachment_scope,
  source_composer_scope_id}`；client/document 来自 authenticated request，server 派生
  `client_user_message_id=focus-web:<mutation_id>`。请求不得携 phase、browser-owned route/turn、runtime/backend
  generation、recovery bearer 或 continuation。admitted terminal outcome 以 HTTP 200 返回 exact
  `FocusPromptResultReceipt`；validation/admission failure 仍是 effect-free HTTP error。HTTP 5xx、transport loss、
  non-JSON 或 malformed success response 对 browser 都是 possibly-sent，不能自动 replay。
- `thread_prompt_result` 是纯查询
  `GET /api/threads/{thread_id}/prompt-result/{mutation_id}`。它无 body/bearer，只在 current authenticated document
  已 materialize exact thread 时读取 process-local receipt；F5/polling 不得借它 dispatch、reserve、execute、resolve、
  restore attachment 或取得任何 effect authority。receipt 留存期内，同 mutation id 的 duplicate POST 不能取得第二个
  effect slot；terminal eviction、confirmed backend retirement 或 service restart 后，server 已没有 seen-identity
  evidence，expired id 不是永久 idempotency key。官方 browser 在这些边界只 GET 或为新 gesture 生成新 id。
  miss/eviction/retirement/restart 不是 known-no-effect evidence。
- `thread_start` 只有在收到 exact HTTP 503 `turn_submission_unknown`，且 error details 恰好是
  `{thread_id, operation}`、其中 `thread_id` 为 non-empty、无首尾空白的 string 且 `operation="prompt"` 时，才可让
  browser 为已知 created thread 建立 first-prompt text recovery record。其他 status、缺失/额外字段、非 string、空白包裹值或
  其他 operation 都不得驱动持久 text recovery state 或导航，仍走普通失败/possibly-sent 展示且绝不自动 replay。
- instance-wide Web next-turn settings 使用同一路径的两条独立 catalog 记录：
  `GET /api/settings/next-turn` 读取完整 snapshot，`POST` 只提交要修改的 setting 字段并返回 owner commit 后的完整
  snapshot。请求不携 expected generation，也不经过 writer-profile/navigation mutation。
- backend reset 为同一路径使用两条 catalog 记录：current-document
  `GET /api/backend-reset` 返回不预留 authority 的 impact snapshot；same-origin/CSRF 的同 path `POST` 只接受
  exact `{force, expected_connection_generation}`。body 不能选择 instance，也不能携 backend 地址或 token。
  Web reset preview 的 status 是封闭的 `available / force-only / unavailable`；只有前两者携 positive safe
  generation，`unavailable` 必须携 generation `0` 且不授予 execute authority。
- `GET /api/threads/{thread_id}` 与 `GET /api/threads/{thread_id}/turns` 的可选 `turn_limit` 只接受 exact
  `5 / 10 / 20`；缺失时为 `10`，空值、重复参数、带空白或其他整数一律 fail closed。后者承载 summary outline 与兼容 full
  detail；paginated 正文改用 `/transcript`；`full` 请求必须携非空 opaque `cursor`，只有 `summary` 可以省略 cursor。对于旧的 turn-page 路径，一个 browser
  preference generation 内 recent、summary 与 full 必须使用同一个 page width，保证 summary locator 可直接复用于
  同页 full 请求，而不建立 range/offset 语义。width 改变会废弃旧 locator/detail intent，并以新 width 重建。
- thread directory、thread snapshot 与 history page 的大型 JSON success response 在序列化后达到 16 KiB 时，按请求的
  `Accept-Encoding` 协商 `gzip`/`deflate`，并发送 `Vary: Accept-Encoding`；不支持压缩的 client 继续收到完全相同的
  identity JSON。压缩只改变 HTTP representation，不改变 DTO、revision、cursor 或 stale-read 语义；小 JSON、错误响应与
  attachment download 不走这条压缩路径。
- `POST /api/threads/{thread_id}/export-summary` 为当前已认证文档导出所选范围的完整 UTF-8 Markdown
  attachment。`GET /api/threads/{thread_id}/export-turns` 提供独立的有界轮次选择目录。
  exact body、目录 DTO、三种范围语义、同轮补充、legacy 兼容及扫描／输出边界由
  [问答导出范围合同](focus-web-summary-export.zh-CN.md)拥有。只有完整结果才返回 attachment，失败不发送 partial 文件。
  每个有可导出内容的轮次使用编号二级标题，提问摘录最多 80 字符；完整问答使用 User／Assistant 三级标题。
  同一份选定 Markdown 供[打印页](focus-web-summary-print.zh-CN.md)使用；完整工具记录仍由 fcodex `/export` 持有。
- `GET /api/threads/{thread_id}/export-data` 只为 current authenticated document 导出一个完整 UTF-8 JSONL
  attachment。owner 先验证 exact direct、non-ephemeral、`history_mode=paginated` thread，再按
  `sortDirection=asc`、每页 100 items 遍历 `thread/items/list`。每行是 exact
  `{"threadId": string, "turnId": string, "item": object}`；`item` 在 adapter 验证必需的 `id/type` 后保留
  app-server response 的全部 JSON 字段，包括已保存的 command、file-change、MCP 等工具调用与结果以及未知 future
  字段，不进入 browser history projection，也不做 Focus 脱敏、摘要或字段裁剪。该文件是 app-server DTO 的
  JSON 重编码，不是磁盘 rollout JSONL 的逐字节副本；Focus 不能恢复 app-server 在持久化或返回前已经截断、预览化
  或省略的内容。导出只扫描目标 thread id，不读取或递归拼接 subagent thread。扫描期间上游仍可追加 item，接口不
  建立 app-server snapshot/写锁；完整性以本次有序分页实际返回的数据为边界，而非并发写入下的原子时点。
  扫描总 deadline 为 120 秒，最多 1,000 页，最终 UTF-8 JSONL 最多 256 MiB，并拒绝重复或不前进的 cursor；
  任一边界触发时返回显式 HTTP error，不能发送 `Content-Disposition`、partial `.jsonl` 或静默截断。
- document-bound thread directory/open/history/tool-detail/conversation-search 请求必须使用 staged request boundary。
  Gateway 在 per-client lifecycle lock 内核验 exact request token，并经 service-ingress receipt 让 RuntimeLoop
  prepare 不可变 document/target、backend generation、read observation 与 projection coordinates；随后释放该 lock。
  app-server/store read 与 detached DTO projection 在 RuntimeLoop 外执行，只有 exact claim/settlement 与最终 O(1)
  recheck 回到 loop。无 document 的 directory read 也必须由同一 service-ingress barrier 覆盖。较新 document、
  notification、runtime revision/epoch 或 backend generation 使旧 response 以
  `stale_document_read / stale_thread_read / stale_thread_list` 拒绝，不能安装旧 DTO 或覆盖新 cache。
  summary 与 thread-data export 同样跨越 document lock 与 service-ingress barrier，但它们是 detached download：
  prepare 只冻结已认证 request target 与 backend connection generation，settlement 不读取 selection、projection
  revision 或 thread observation。其他 thread event、用户切换或同 document 的新读取不得使已完成文件失效；backend
  generation replacement 仍必须拒绝结果。
- 上述 cold open 可以在 staged read 中执行已准入的 `thread/resume`。known resume 必须先结算并提交 runtime interest，
  后续 stale read/DTO 409 只表示 response 不可安装，不是 resume known-no-effect 证据。权威 direct-target read 对
  `ThreadSpawn` child 的拒绝也只可在 exact-current document/backend settlement 清理当前 selection；迟到拒绝不能
  清理 replacement target。
- app-server 在 cold resume success response 后 replay 的 `thread/tokenUsage/updated`，可能先于 Focus 的
  RuntimeLoop settlement 被处理。只有为 exact Web cold-resume attempt、thread 与 connection generation 预先建立的
  进程内槽可以暂存这段窗口内的合法 replay；每个 thread 只有一个有界槽，同一 attempt 只保留 latest snapshot，
  replacement attempt 原子替换 predecessor，旧 receipt 不能 promote 或清理 successor。暂存本身不确认 runtime
  interest，也不接纳其他 notification。known resume 必须先通过 `PendingThreadResume` 提交 runtime interest，随后才可
  best-effort promote 该 replay 到 `WebThreadReadModel`。slot begin/stage/promote/discard 任一步失败都只让 context usage
  暂时 unavailable；它不得等待 replay、发额外 RPC、延迟或拒绝 resume、触发 compensation，或把已经 ACK 的 resume
  重分类。known failure、outcome unknown、attempt replacement、connection replacement/disconnect 与 backend reset
  都丢弃相应临时槽；该槽不持久化、不自动 retry，也不取得 subscription、lifecycle 或 replay authority。
- 成功打开并提交新的 selection 后，旧线程移除 browser desire 所产生的 cleanup candidates 必须交给
  runtime lifecycle owner。清理仍需当前 backend generation 与非 active 状态证据，并保留实例打开意图、其他 document、
  surface subscriber 与 pending interaction 的保护；取消订阅不等于立即从 backend 内存卸载。
- prepared service-ingress receipt 从 RuntimeLoop prepare 跨越 document-lock release、external worker 与最终 settlement
  保持 shutdown barrier。handler cancellation、executor admission failure 或其它 handoff failure 只可 abandon 尚未
  claim 的 exact receipt；claim 后的 transaction 必须自行 settle，且 shutdown 等待其退出。abandon/settle 只结算
  request lifecycle，不能证明 upstream effect outcome 或授权自动 replay。
- 需要 turn/task 或附件物化的 app-server live notification 先在 RuntimeLoop 内应用 cache mutation，并冻结 exact
  read observation/runtime epoch receipt；`project_turns`、图片 hash/copy、附件 URL/JSON 物化在 service-ingress
  background worker 执行。每个 thread 至多一笔在途 projection 和一个 latest-wins successor；settlement 只发布仍
  匹配原 observation/epoch 的结果，旧结果直接丢弃。worker 调度失败或没有 successor 可收敛的投影失败只发布轻量
  `thread_invalidated`，不能阻塞 notification。权威 `thread/deleted` 或 known Web delete success 的 attachment-scope 物理清理使用同一 shutdown
  barrier。上述 flight 不持久化、不自动 replay，也不取得 lifecycle authority。
- `item/.../delta` 等增量通知已经只发布 compact stream detail；它们不会为了 Prompt-result 观察而复制完整 turns
  window。Prompt-result reconciliation 只在 `turn/started`、`turn/completed`，或携 `type=userMessage` item 的
  `item/started`、`item/completed` 上进行，并且仅当该 thread 存在 pending/outcome-unknown Focus prompt receipt；
  unknown-mutation 与 Prompt-result reconciliation 若在同一 notification 触发，共用一次 turns read。该优化不改变
  receipt 状态、transcript evidence 规则或 notification 顺序。
- `GET /api/threads/{thread_id}/turns/{turn_id}/tool-items/{item_id}` 是 paginated thread 的只读 terminal
  tool-detail endpoint。query 必须恰好携一项 `view=preview|full`，可选零项或一项 canonical ASCII unsigned 32-bit
  `change_index`，以及可选的一项 exact opaque `cursor`；空值、重复项、前导零、符号、空白、未知 key 或超界值一律以
  `invalid_tool_detail_query` fail closed。请求必须通过当前
  registered Web document barrier，并
  point-prove 当前选中的 exact direct thread 与 current-generation existing connection；该只读请求本身不
  start/resume runtime。legacy/unknown history mode 明确 unavailable，且不得 fallback 到完整
  `thread/read` 或 rollout replay。
- `GET /api/threads/{thread_id}/conversation-search` 是同一 paginated/direct-target 边界内的只读“搜索对话”
  endpoint。保留仅 `query`（1..256 Unicode 字符）与可选 `cursor` 的基础查询。浏览器指定
  `scope=all|prompts|replies|final` 时可附 `after_ms`（含）、`before_ms`（不含）、
  `include_unknown=true` 和仅适用于 all/replies 的 `include_process=true`。时间为非负整数毫秒。
  只在有时间条件时允许空 query。禁止重复或额外字段，cursor 最多 4096 字符且不得有首尾空白。
  普通关键词调用上游搜索并逐条核验 userMessage / agentMessage 及时间。过程回复为 commentary，
  默认排除。纯时间或含过程的查询分页读取条目。仅最终回复还须核实 completed 和最后一条显式
  final_answer，空正文不回退。时间优先使用可靠关联的提交时间，其次为原生条目记录时间。
  回复用完成时间，缺失时用开始时间。无时间的消息在有时间条件时须显式选择才纳入。
  搜索与详情不授予写权限。无效查询返回 `invalid_conversation_search_query`。
- Python 只能发布 catalog 内的 event type。未知 type 必须在 revision 增加和 fan-out 之前被拒绝。
- `settings_changed` 只表示 durable settings 可能已更新，且不是 thread-scoped。事件不得携带 settings 副本、generation
  或 mutation settlement；browser 只能据此重新读取 authoritative settings endpoint。durable commit 后 event 发布失败
  不能把已完成的设置修改反转成 HTTP failure。
- `runtime_notice` 是非 thread-scoped event，因为上游 `warning.threadId` 可缺失；只有 absent/null warning target
  可以投影为 global，出现但为空的上游 target 必须拒绝；`FocusWebProjection` 按既有 envelope 合同把该 global scope
  编码为 `thread_id=""`。`error` 必须携 non-empty thread/turn target，envelope 也携该 non-empty `thread_id`。detail
  只允许两种 exact shape：
  `error={method,message,additional_details,will_retry,turn_id}` 或
  `warning={method,message}`。每个 string 在 producer 与 browser decoder 两侧都不得超过 16 KiB UTF-8；畸形、
  不可编码或超限字段使整条 notice fail closed，不能截断或改写文本。Focus 只读取 typed discriminator 与字段，
  不从 `Reconnecting` 等英文内容推断 retry、严重性或 lifecycle。
- `runtime_notice` 只进入当前 browser document 的有界 presentation owner，并由统一“运行详情”读取：
  `will_retry=true` 的 retry 与普通 warning 不进入主聊天流；non-retry error 继续在主聊天流显著显示，同时也保留在
  详情中。retry 后观察到同轮后续进展时保留一条已恢复诊断，仅放在详情中。connection/disconnected 是独立事实，只在 presentation join 时与 notice 同屏，不由 notice owner 持有。
  notice 不持久化，不取得 turn completion、writer、recovery 或 projection-reload authority；合法 notice 自身不得触发
  snapshot reload。既有 `error` notification 的 authoritative thread invalidation 仍先发生，再按同一有序 event stream
  发布 notice。
- 浏览器只接收 generated event vocabulary。未知或 malformed event 在 transport decode 边界 fail closed：不解释
  payload、不推进已安装 revision，并触发现有 authoritative projection reload 路径。
- thread-scoped event 必须携带有效 `thread_id`；event-specific detail 仍由具名 decoder 校验。
- generic lifecycle/control `mutation_reconciled` 必须携带 exact `mutation_id`、operation 与封闭的
  `effect_observed / user_discard / retry_opened` disposition；对应 control HTTP settlement 使用同一词汇。
  ordinary prompt 改用独立 result-receipt status，browser recovery 绝不从 lifecycle `already_reconciled` 推断是否恢复草稿。
- `prompt_result_receipt` 统一承载 single-POST prompt 与 GET-only result query。它必须包含 exact
  thread/mutation/server-derived client-message coordinates，以及封闭的 status/mode、`turn_id`、`reason_code` 和
  `observed_thread_status`、`diagnostic_stage`、`recorded_at` 三项诊断字段；
  empty optional coordinate 仍以 required empty string 表示，不能通过缺字段制造另一种 shape。

打印预览可在已授权的导出请求中传 `X-Focus-Print-Preview: 1`，响应的 `X-Focus-Pdf-Preview` 标识不可变 Markdown 快照。独立预览在原会话内向 `/api/pdf-previews/{preview_id}/jobs/{job_id}` POST 标题和语言，GET 读取状态，GET 同路径下的 `/file` 获取完成文件。创建校验 Origin 与 CSRF。PDF 请求不续期。[问答打印合同](focus-web-summary-print.zh-CN.md)

### 已归档线程批量操作

设置中的全选只覆盖当前列表里可操作的线程。刷新不会自动勾选新出现的线程。行内永久删除与勾选一条或多条
后的永久删除使用同一份删除计划和确认弹窗。弹窗默认聚焦取消按钮，逐项展示标题、工作目录和完整 ID，
并提示操作无法撤销，Codex 可能一并删除所选根线程的
[`ThreadSpawn` 子树](https://github.com/openai/codex/blob/2c3aa99b28a441c46d5ccff3deb0e794d7cef93b/codex-rs/app-server/src/request_processors/thread_delete.rs#L69-L118)。
确认前若目标消失、失去删除权限或标题、工作目录发生变化，浏览器关闭弹窗，用户须重新核对。
独立的 `DELETE /api/threads/{thread_id}` 仍要求完整 ID，归档面板不调用该接口。
普通分支和附属线程须单独勾选。批量操作逐项生效，停止或关闭面板会等待在途项结束，不发下一项，也不会撤销已完成的操作。

- 两个 POST 都要求有效会话、CSRF 和当前已连接的浏览器文档，响应均禁止缓存。
  `/api/archived-batch` 仅准备，不续期会话。请求恰含 `{operation, thread_ids}`，ID 唯一且总数不超过列表上限。
  `unarchive` 和 `delete` 均至少一项。响应为 `{operation, thread_ids, token}`。
  删除多项时以最多 5 秒的预算通过 `thread/read` 读取摘要，按所选集合内的 `forkedFromId` 提示尽量先处理分支。
  提示缺失或形成环时仍保留全部勾选项。浏览器核对集合完全一致后才能继续。
- `/api/archived-batch/step` 按普通写操作续期会话，恰收 `{operation, thread_id, token, confirmation}`。
  删除首项的确认短语为 `删除 N 项` 或 `Delete N threads`（英文单数为 `Delete 1 thread`），
  N 为计划中冻结的目标数量，其余请求传空串。
  每个文档只保留一个计划。48 位十六进制令牌限当前文档、导航意图、后端连接代次与指定的下一项，
  空闲 300 秒失效，执行前即消耗。新计划、断线或文档替换使旧令牌失效。浏览器不持久化或重放令牌。
- 每步复用单条操作的直接目标、写权限、跨实例和结果核实机制。在调用公开的 `thread/delete` 或
  `thread/unarchive` 前再次核实 ID、非临时、静止状态和上游路径的直接父目录 `archived_sessions`。
  Focus 不读取本地历史文件或数据库来推断依赖。响应恰含
  `{operation, thread_id, status, result, message, next_token, next_thread_id}`。有后续项时两个 next 字段同时给出，
  结束时均为空串。`result` 为原生命周期结果，执行前拒绝或跳过时为 `null` 并由 `message` 说明。
- `success` 计为成功，本地清理不完整另行警告。`failed` 和 `skipped` 不自动重试。
  仅在 `thread/delete` 返回 `-32600` 且消息精确匹配上游的
  [附属线程](https://github.com/openai/codex/blob/2c3aa99b28a441c46d5ccff3deb0e794d7cef93b/codex-rs/thread-store/src/local/delete_thread.rs#L90-L101)
  或[历史引用](https://github.com/openai/codex/blob/2c3aa99b28a441c46d5ccff3deb0e794d7cef93b/codex-rs/thread-store/src/local/delete_thread.rs#L308-L355)
  拒绝时标记 `blocked`。仅当该次拒绝后有其他勾选项删除成功，才在下一轮重试。没有进展即结束，
  最多执行 N(N+1)/2 步。上游改动错误格式会使该项成为普通失败。`unknown`、响应丢失或协议不一致立即停止，
  结果不明时需先核实。浏览器保留仍在列表中的失败、受阻和未执行项的勾选。

## 5. DTO admission 与能力值

- catalog required field 表示字段必须实际存在；`null` 是否允许、标量类型、nested shape 与跨字段关系由对应 decoder
  继续校验。
- `FocusMeta.web_display_name` 必须是 non-empty、无首尾空白的 string，并精确投影已准入的实例配置值。browser
  document title 以该部署名称开头；materialized active thread 存在时，后接 ` · ` 与
  `FocusThreadSummary.title`。该 thread title 已按 authoritative name、首条 prompt preview、无标题 fallback 的顺序
  解析。没有 active thread 时只显示部署名称。thread switch、rename 与 meta 安装会同步更新 title；Focus 不按字符数
  裁剪会话侧字符串，标签页可见宽度由 browser chrome 自然截断。换行和连续空白只在 document-title presentation
  中折叠为单个空格，不修改持久化 thread name 或 preview。
- `FocusMeta.runtime_identity` 必须恰好包含 `focus_version`、`installed_build` 与 `codex_app_server`。
  `installed_build` 为 `null`，或为闭合的 `{version,channel,build_id,source_revision}`；其中 channel 只能是
  `stable / local`，且 version 必须等于 `focus_version`。记录缺失、损坏或与当前 package version
  不匹配时必须投影 `null`，不得猜测来源。`codex_app_server` 为 `null`，或只含当前 ready connection 的 initialize
  response 中 non-empty、无首尾空白的原始 `userAgent`；读取不得启动或重连 backend，也不得用磁盘上的
  `codex --version`、wrapper argv、`codexHome` 或旧 connection generation 补值。`backend_disconnected` 会立即清除
  browser 已安装的 app-server 身份，后续权威 meta 才能安装新握手值。
- browser document favicon 只消费当前选中 thread 的既有 `running` presentation、browser connection 状态及同一 module
  持有的 browser-local 展示偏好，不创建新的 runtime fact 或 wire vocabulary。偏好默认开启；同源 `localStorage` 中只有
  `focus-web.activity-favicon-enabled` 的精确值 `0` 表示关闭，关闭时只写入该值，重新开启时删除该 key。当前 document
  立即响应设置；其他已打开 document 不做 `storage` event 同步，刷新后再读取共享值。关闭时必须清理 timer 并恢复普通
  Focus favicon，不再显示 working 或 disconnected presentation。开启后，连接正常且当前 thread 正在工作时使用预生成帧
  低频旋转；无当前 thread 或工作结束时恢复初始 Focus favicon；连接未建立或断开时，灰色静态图标覆盖可能过期的
  working presentation。hidden document 降低帧率；状态切换或 owner teardown 必须清理 timer 并恢复确定的静态图标。
  该 effect 不发起网络请求，也不得驱动 Vue view rerender、thread lifecycle 或 admission 决策。
- backend-reset preview 与 result 是 exact 顶层 record：缺字段或多字段都不能通过 browser admission。result 只含
  `force` 与五项 count/warning 字段，不含 backend URL 或 identifier list；其中 `force` 必须与 request 一致。
  任意 5xx、transport loss、non-JSON response 或 malformed 2xx result 在当前 browser document 内都是 outcome
  unknown，不能授权自动 retry。
- catalog enum 是封闭词汇；TypeScript 类型与 runtime decoder 都必须消费 generated vocabulary。业务分支可以按某个
  已通过 admission 的值分流，但不得另建平行 enum set。
- 当前上下文 meter 只消费已准入 `FocusTokenUsage.last.totalTokens` 与
  `modelContextWindow`。`total.totalTokens` 是 thread 生命周期累计值，既不是当前 context，也不能冒充 billing；
  compact 后 `last` 下降时 meter 必须随之回落。remaining percent 使用 Codex `/status` 相同的 12,000-token
  baseline、clamp 与整数舍入；`last`、window 或 availability 缺失时显示 unavailable，不得 fallback 到 `total`。
  上游语义固定在[token usage 更新](https://github.com/openai/codex/blob/be6e8eac029b183056b7e4402879f15d2c85f61b/codex-rs/protocol/src/protocol.rs#L2087-L2125)与
  [`/status` baseline](https://github.com/openai/codex/blob/be6e8eac029b183056b7e4402879f15d2c85f61b/codex-rs/protocol/src/protocol.rs#L2226-L2271)。
- `FocusOperatorWarning` 的 `severity=warning|error` 与 `attention=advisory|correctness` 是两个独立的封闭维度。
  registry 新 family 默认 `attention=correctness`；同 family coalesce 时两个维度都只能升级，已有 `error` 不得被
  `warning` 降级，已有 `correctness` 不得被 `advisory` 降级。`runtime_queue_delay` 与 `runtime_task_slow` 明确是
  `attention=advisory`：它们证明观察到延迟，不证明 turn、writer、mutation 或外部 effect 已出现正确性故障，也不取得
  lifecycle authority。内部 operator 告警只在运行详情展示，不因技术告警推断某次用户操作失败。
- RuntimeLoop 在任务入队时只捕获诊断 snapshot，不改变 FIFO、threshold、timeout、call/cancel 或 stop 语义。
  `queue_depth_at_enqueue` 是新任务入队前已经等待的任务数；`active_task_at_enqueue` 与
  `active_task_age_seconds_at_enqueue` 描述当时正在运行的任务及其已运行时长。queue-delay detail 使用
  `waiting_task`、上述三项 enqueue context、`queue_age_seconds` 与 `threshold_seconds`；slow-task detail 使用
  `running_task`、同一 enqueue context、`queue_age_seconds`、`task_duration_seconds` 与 `threshold_seconds`。
- `FocusToolInspectionLocator` 是 exact
  `{turn_id, item_id, kind, change_index}` record；`kind` 只能是
  `commandExecution / fileChange`。terminal command 必须携 `change_index=null`，FileChange 必须携合法的
  non-negative change index。卡片 synthetic id 不是 source identity，不得用它反推多 change item 的 locator。
- `FocusThreadToolDetailScanPage` 必须恰好携
  `{runtime_epoch, revision, thread_id, turn_id, item_id, kind, change_index, status, cursor, next_cursor,
  scanned_items, view, detail}`。`view` 只能是 `preview / full` 并回显本次请求；`status` 只能是
  `scanning / found / not_found`；`cursor` 回显本次请求 cursor。`scanning` 必须携前进的 `next_cursor` 且
  `detail=null`，`found` 与 `not_found` 的 `next_cursor` 必须为 `null`，后者 `detail=null`。`scanned_items` 是
  本页上游 item 数，不是展示字符预算。
  - `found + preview` 的 `detail` 必须是 `FocusThreadToolDetailPreview={view, tool}`；其中 `view="preview"`，
    `tool` 是 exact locator 的 semantic ToolCall，顶层 locator 与 nested inspection locator 必须一致。
  - `found + full` 的 `detail` 必须是 `FocusThreadToolDetailFull={view, source}`；其中 `view="full"`，`source` 是
    exact terminal item 的封闭 typed union。`FocusCommandExecutionSourceDetail` 必须恰好携
    `{type,id,pluginId,scriptPath,command,cwd,processId,source,status,commandActions,aggregatedOutput,exitCode,durationMs}`。
    `FocusCommandExecutionSourceAction` 是 tagged union：`read` 携 `{type,command,name,path}`，`listFiles` 携
    `{type,command,path}`，`search` 携 `{type,command,query,path}`，`unknown` 只携 `{type,command}`。
    `FocusFileChangeSourceDetail` 必须恰好携 `{type,id,changes,status}`，且每个 `FocusFileChangeSourceChange` 必须恰好携 `{path,kind,diff}`。
    这些是固定 upstream published variants 的语义投影；browser decoder 继续验证 scalar/nullability、PatchChangeKind
    / CommandAction nested shape、terminal status 和顶层 exact locator，而不是接受任意 raw item 或未知 future variant。
- 每个 `FocusThreadSummary` 必须携封闭的 `history_mode=legacy|paginated|unknown`。`legacy` 与
  `paginated` 原样披露 upstream persisted fact；只有没有 upstream Thread DTO 证据的 Focus provisional/
  temporary summary 可投影 `unknown`。`history_search` 与 `tool_detail` capability 只说明当前 Web build
  是否向浏览器启用相应产品 surface，不证明某个 thread 可检查；per-thread admission 必须仍以 exact
  `history_mode` 为准。
- thread action capability 的 `export` 仍只表示问答 Markdown 可用。当前线程数据入口只出现在 active-thread
  chrome（宽屏 ChatHeader 或窄屏 top bar 的线程动作菜单），且 browser 必须同时看到 `export=true` 与
  `history_mode=paginated`；legacy/unknown thread 不展示该入口，endpoint
  仍独立重验 direct、non-ephemeral 与 paginated history，不能把 presentation 条件当 authority。
- 带 scope 时 `FocusFilteredPage` 增加本批 `scanned`，`FocusFilteredOccurrence` 增加 `kind`
  和可空的 `time_ms`，仅按条目定位时 turn_cursor 可为 null。无关键词时匹配范围为 {0,0}。
  有 next_cursor 的空页不代表搜索结束。继续读取须沿用原条件、线程和观察版本。
- `FocusConversationSearchMatchRange` 是 exact `{start, end}`；两者必须是 snippet 内非空、递增的 UTF-16
  character boundaries。`FocusConversationSearchOccurrence` 必须恰好携
  `{turn_id, item_id, snippet, snippet_match_range, turn_cursor}`；
  `FocusThreadConversationSearchPage` 必须恰好携
  `{runtime_epoch, revision, thread_id, query, cursor, occurrences, next_cursor}`。`cursor` / `next_cursor` 只允许
  `null` 或 exact opaque string；页 response 必须回显规范化 query 与本次 request cursor，不能返回搜索全文或
  raw upstream occurrence。
- `summary` turn page 只投影每个 raw turn 的首个 user message，shape 必须精确为
  `{id, role, no, text, title_truncated}`。它不携 assistant/final-agent 正文、thinking、tool、attachment 或其他完整
  turn 内容。`text` 是展示就绪的有界标题：空白规范化后最多 160 个字符；只有确实省略了非空白内容时
  `title_truncated=true`，此时末字符为 `…`。attachments-only 或空可见文本的 user message 仍保留 locator，使用空
  `text` 与 `title_truncated=false`。
- 每个 summary/full turn page 的 `page_cursor` 原样投影上游该页的 `backwardsCursor`；没有上游 anchor 时使用空字符串。
  非空 `page_cursor` 是该页首 turn 的 inclusive opaque anchor，可作为后续 full 请求的 cursor；`older_turn_cursor` 则只
  定位下一页更旧 turns。Focus 不解析、合成、持久化或修复任一 cursor。浏览器从 head lazy 扫描 summary 时，只保留
  Prompt locator 与该页 `page_cursor`，不能把无 cursor 的 head 请求直接重放为 full，因为两次请求之间可能新增 turn。
- legacy rollout 的每次 `thread/turns/list` 仍可能在上游重放完整 rollout；这是当前上游成本边界，不通过 Focus durable
  history index/cache 或 cursor 状态机掩盖。上游拒绝失效 anchor 时，Focus 向浏览器报告失败，由用户显式刷新。
- tool-detail response 只允许 terminal `commandExecution` 或 `fileChange` 的 Focus typed detail，不能把 raw
  upstream item 透传到浏览器。首次 full 请求优先使用 item anchor 读取前驱与目标（各 1 项）；
  明确不支持对象 cursor 的旧服务及显式 cursor 请求，每次按 page width 100 读取，通过 opaque
  cursor 继续请求；`scanning` 表示仍有下一页，`next_cursor=null` 时才表示完整扫描后的 `not_found`。Focus 不对
  总页数或总 item 数设置另一层硬上限。浏览器首次等待响应时只显示正在加载工具详情；收到有效的 `scanning`
  continuation 后才显示正在查找及累计检查 item 数，两阶段均可取消，失败后可重新读取。exact turn/item 不存在、item status
  不属于 `completed / failed / declined`、类型或 `change_index` 不匹配、cursor 异常、未知 variant、known source
  field malformed 与超时都只让当前请求失败。HTTP cancel 只停止浏览器当前等待和后续请求，不承诺已经进入
  `to_thread` 的服务端同步 RPC 立即终止。
  `preview` 是 existing bounded semantic projection，继续应用单项 tool-output presentation boundary 与 1 MiB
  serialized-response ceiling。官方浏览器首次点击直接发送 `full`，失败可显式重新读取；
  endpoint 不保留 preview-history，独立准入每个 `view=full` exact-item read。full fresh re-read exact item，绝不从 preview/cache 重建，且不应用
  `ToolOutputPresentationBudget`、Focus detail response character ceiling 或 browser line crop。command full 原样投影
  app-server 已持久化的 `aggregatedOutput`，不能恢复其约 1 MiB head/tail persistence boundary 已丢失的中段；FileChange
  full 原样投影 whole `changes[]`，`change_index` 只用于 initial focus。上游单个 FileChange item 在到达 Focus 前的
  传输体积、以及用户显式请求的 full source browser residency，都不在有界 preview 保证内。
- conversation-search 每页最多 20 个提问、追加提问或回复命中，每条片段最多 1024 个 Unicode 字符。
  工具、diff、推理、计划、MCP 和子任务详情不参与。序列化上限 64 KiB，不保留全文索引。
- 正文补读协商后可返回可选的 `tool_pages`，顺序接在普通 `turns` 之后。
  每页含 `turn_id`、真实请求 `cursor` 和按源顺序排列的 `items`。工具成员携 ID 与状态。
  协商 `X-Focus-Folded-Tools: 2` 时，`[itemId, null]` 表示已核实的空推理，原位置保留用于重读。
  展开时使用相同 cursor 经所选线程的普通正文接口重读。
- paginated 正文的所有工具均遵循[有界正文窗口合同](./focus-web-transcript-window.zh-CN.md)：仅加载一行调用摘要，
  无默认 output/diff/媒体正文。`contentDeferred=true` 只用于工具，不用于 Prompt、回复或可见推理。
  运行中日志不进入普通正文 stream；点击时读取记录，已打开的运行中通用详情在完成时刷新。
  首次点击专用详情直接使用 `full`，不存在 preview 再 full 的二次点击要求。
- 既有兼容 full-turn projection 仍可为有 exact locator 的 terminal command/file 生成 `outputDeferred=true`；
  以下工具输出展示预算只约束旧式投影及显式 API `preview`，不约束 paginated 正文或 `full` 详情。
  未知/legacy 线程的有界行内展示不纳入本次性能治理。详情关闭/替换继续取消请求并释放唯一详情槽。
- tool-output 字符预算与省略计数统一使用 JSON 解码后字符串的 Unicode code point，不使用 UTF-16 code unit 或编码
  字节数；line array 相邻元素之间概念上的 LF 计一个 code point。
- full snapshot/page 中每个 tool-card output 先应用单项展示边界：最多保留 65,536 个原始 code point，其中 head 16,384、
  tail 49,152；发生中段省略时，`outputTruncated=true`、`outputOmittedChars` 是精确原始省略字符数，
  `outputHeadLineCount` 是 Focus 自有 marker 在 `output` 中的可信 index。decoder 必须成组校验三字段和该 index 上的
  exact marker，不能搜索 marker-like 文本猜边界。structured diff 使用同一事实，并把可信 index 投影为
  `diff.omissionLineIndex`。
- 单项边界之外，一次 full snapshot/page 的全部 tool-card output 共享 262,144 个展示字符和 16 个非空 output 的
  request-local aggregate budget；进程内 live read cache 则对每个 raw turn 应用同一 aggregate budget。预算不足时保留
  tool/card/status，但使用唯一的全省略 shape：`output=[]`、`outputTruncated=true`、精确
  `outputOmittedChars`、`outputHeadLineCount=0`；structured diff 对应为 `lines=[]`、相同 `omittedChars` 与
  `omissionLineIndex=0`。zero index 只允许与空 output/lines 成对出现。该 presentation budget 不创建 durable owner，
  也不声称限制 user/assistant 正文、tool metadata、媒体字节、thread 数或整个进程内存。
- browser presentation 只消费已准入的 omission 坐标，不改变或重新发现 marker 协议。非空的单项裁剪 shape
  把 exact trusted marker 行本地化为中段省略提示，并如实说明仍保留有界 head/tail；empty/zero-index aggregate
  shape 使用简短的“输出未随对话加载”与精确省略字符数提示，不声称显示 head/tail。没有 matching
  admitted 坐标的 marker-like 工具正文仍只是普通 output，不能成为 omission authority。
- live tool-output delta 的 `delta` 是原始字符串 chunk；browser 必须按收到顺序直接拼接，不能自行插入换行或按 chunk
  猜 line boundary，并对结果继续应用同一单项和当前 page aggregate budget。已进入全省略 shape 的 output 继续保持为空，
  只按后续 raw chunk 长度推进精确 omission count。
- `thread_delta.turns` 中同一 raw turn 的 segments 是 producer 当前规范的因果顺序。browser 可按稳定 segment/item ID
  合并更早到达的 live assistant blocks，但必须安装该 raw turn 的 incoming segment 顺序，不能让旧 browser 插入位置
  把早期 stream 创建的 assistant segment 留在随后到达的 user prompt 前面。尚无 matching incoming ID 的同 raw-turn
  live segment 只可作为有界 trailing presentation 保留；其他 raw turns 及后到达 event 的全局顺序不变。
- Python producer 必须输出 catalog 所需字段。代表性 producer fixture 必须直接用 catalog 检查 required field 与
  enum value，不能在测试里再抄预期清单。
- document registration 的 `intent_generation_floor` 是非负安全整数。Gateway 必须在 exact-client lifecycle lock 内、
  完成可能的 document reissue 后，从 RuntimeLoop 的 `WebDocumentRegistry` 读取其保留的
  `latest_intent_generation`；缺失 document record 时返回 `0`。同一 incarnation 在 registration response 丢失后重试，
  必须得到同一保留 floor。browser 必须在任何初始恢复或导航 intent 前以 `max(local, floor)` 重基线其
  document-global intent clock；该字段不授予 writer authority，也不成为持久化事实。
- `FocusNextTurnSettings` 是完整 snapshot，必须携 positive `generation` 与 model、reasoning effort、approval policy、
  permissions profile 四字段。meta、settings GET 与 settings POST result 都安装同一 shape；POST 的 partial request 不是
  snapshot。`generation` 只在同一 `runtime_epoch` 内可比较：同 epoch 时较小 generation 忽略，较大 generation 安装，
  equal generation 只有完整内容一致时才保持 unchanged；same-generation/different-content 必须 fail closed 并触发
  authoritative refresh。runtime epoch 变化时必须丢弃旧 settings generation baseline，并以 authoritative composite reload 的完整
  snapshot 无条件替换，不能用旧 epoch 的较大 generation 拒绝新 epoch 的 startup seed。这里不建立
  expected-generation CAS、冲突 UI、历史或回滚。来自不同 epoch 的 direct settings GET/POST result 只能使当前
  composite projection 失效并请求 reload；只有 authoritative meta/composite 安装可以切换 settings epoch。
- `writer_profile` 只包含 `selected_thread_id`、`working_dir` 与 `scope_generation`。navigation intent generation、
  `scope_generation`、thread selection、F5/document incarnation 与 projection revision 都不能排序或结算
  `next_turn_settings`；反方向的 settings generation 也不能授权 navigation、attachment 或 writer effect。
- thread snapshot 的 upstream effective-settings/active-turn disclosure 若存在，仍是独立只读事实。它不覆盖
  `next_turn_settings`，而 Web next-turn snapshot、request/ACK 或 `settings_changed` 也不能回填当前 thread/turn 的
  unknown 字段。
- 一次性 response capability（例如 pending request 的 `connection_generation` 与 `response_capability`）必须保留
  签发 owner 给出的原值。projection 不得猜测、重建或签发替代 capability。
- ordinary existing-thread prompt 的 `FocusPromptResultReceipt` 必须恰好携
  `{thread_id, mutation_id, client_user_message_id, status, mode, turn_id, reason_code,
  observed_thread_status, diagnostic_stage, recorded_at}`。
  `client_user_message_id` 必须是 server-derived `focus-web:<mutation_id>`；`status` 只允许
  `pending / succeeded / known_no_effect / outcome_unknown`，`mode` 只允许 `start / steer`。
  steer 的 `turn_id` 始终是 prepare 时冻结的 exact expected turn；validated `mode=start + status=succeeded` 必须保留
  upstream `turn/start` response 的 authoritative `turn.id`。`pending`、pre-effect 或 unknown 没有该证据时必须是
  空字符串；request/submission tracking id 不得伪装成 actual turn identity。`reason_code` 没有附加分类时同样是
  空字符串。`attachment_rollback_failed` 只表示 text effect 已 known-no-effect、但旧 attachment chips 不能安全
  复用；browser 必须保留 text-only 或以更保守的 UI settlement 移除旧 chips，并明确要求重新添加附件。其他 code
  只解释 exact request。`observed_thread_status` 是最多 128 个 Unicode 字符的已观察状态，未观察为 `null`；
  `diagnostic_stage` 是非空、无首尾空白且最多 64 字符的诊断阶段；`recorded_at` 是大于 0 且不超过
  `8.64e12` 的有限 Unix 秒时间戳，可由浏览器 Date 表示。字段必须存在，诊断语义由
  [prompt mutation 恢复合同](./focus-web-prompt-mutation-recovery.zh-CN.md)拥有，不参与发送准入。
  matching transcript client id 可把 unknown 正面对账为 succeeded；缺少 matching id 不能推断 known-no-effect。
- prompt backend connection generation 是 server-private staged-effect pin，绝不进入 receipt、snapshot 或 event；它也
  不同于 pending server request 投影中的 `connection_generation`，后者属于该 request 的 one-shot response authority。
- thread snapshot 的 `active_turn_context` 是只读 disclosure：没有 active turn 时为 `null`；否则必须携 exact
  `turn_id`、由 matching exact lease 证明的 initiator kind/Feishu binding、当前 attached Feishu audience，以及
  每个 active-setting 字段自己的 provenance。`turn/started` 冻结当时的 connection-local thread base；具体值与
  known-null 输出 `inherited`，缺失证据输出空 value + `unknown`，后续 response/settings event 不回填 active
  snapshot。`active_reroute` 只接受 matching turn 的上游 model reroute fact。该 DTO 不授予 writer、steer、
  interrupt、approval 或 FIFO authority。
- canonical Feishu subscriber 集合只有在真实增删时才发布 exact-thread `thread_invalidated`，
  reason 为 `feishu_audience_changed`；duplicate subscribe 与 no-op unsubscribe 不发布。browser 随后重读快照。
- browser 为每个 thread 维护一条 process-local active-turn-disclosure revision floor。任何
  `owner_changed` 或 `thread_invalidated` 都推进对应 thread floor；turn start/completion、active turn id
  变化、`model/rerouted`、`thread/settings/updated`、archived/closed/deleted lifecycle，以及
  `thread/status/changed` 变为 non-active 的 thread delta 也同样推进。旧 context 立即隐藏，直到同一
  runtime epoch 的 response 覆盖该 thread floor。`backend_disconnected` 与 `projection_invalidated`
  则推进 process-local global disclosure floor，并跨 thread 隐藏当前 context。
- 若 snapshot response 仅因较新的同 thread event 而不能整体安装，只有它同时覆盖适用的 thread/global
  disclosure floor，且 response thread id、response active turn id、context turn id 与 browser 当前
  exact thread/turn 全部一致时，才可局部安装其非空 `active_turn_context`。该 exact-context merge
  可以替换旧 context，不只用于填充 `null`；不得安装或回滚 coordinates、turns、status、profile、
  mutation state 或任何其他 response 字段。上述 floor 与 event-triggered 有界 refresh 不建立 polling/
  retry loop，也不授予 writer、owner、lifecycle、settings、approval、FIFO 或 mutation authority。

### 浏览器目录排序

`createFocusClientView` 从当前目录投影展示顺序：工作区按完整路径字符串升序，使用与 locale 无关的
比较；组内线程按 `updated_at` 降序，同一更新时间按 thread id 字符串升序。选择线程、刷新 snapshot、
切换目录范围或刷新页面不改变仍存在工作区之间的相对顺序；新增工作区插入其路径对应的位置。
排序不修改上游目录数据，不新增持久排序记录，也不改变打开集合、订阅或加载状态。

### 浏览器线程打开与关闭

“已打开”（`scope=current`）只列出本 Focus 实例的 browser-open 集合。它与后端 loaded 状态独立；
全局列表和搜索仍按上游目录与跨实例 loaded 证据展示历史。只有用户明确选中线程发送
`POST /api/threads/{thread_id}/open` 才能新增打开意图；浏览器创建与 fork 的 known-success
本地提交也加入此集合。普通 `GET /api/threads/{thread_id}`、F5、旧 URL、重连与恢复 selection
只能读取已打开线程，已关闭时返回 `thread_not_open` 并清除不可恢复的旧 selection。
搜索、历史读取、导出和其他入口创建的线程不会自行加入集合。

每个实例由 `WebRuntimeInterestRegistry` 管理打开集合、进程内关闭版本与订阅证据。
`WebOpenThreadsStore` 在实例数据目录的 `web_open_threads.json` 仅保存格式版本 `version=1`、
开关 `enabled` 和去重的打开线程 ID 数组 `threads`。成员变更时原子替换文件。没有按数量或时间的淘汰。
同实例的 Web 和 Mobile 客户端共享列表，各自的选择、阅读位置、模式和草稿沿用原有作用域与清理策略。
普通停服、升级、系统重启和后端断连都保留列表。用户明确发起后端重置且确认旧后端已停止时，
清空本实例的打开集合和匹配的选择。旧版本首次升级没有列表可迁移，不从旧 profile 或 URL 猜测成员。

设置 → 运行时的“重启后保留已打开的线程”默认开启。当前 document 使用
`GET /api/settings/open-threads` 读取，使用 `POST /api/settings/open-threads` 提交唯一布尔字段
`enabled`。仅 POST 计入会话活动。两者返回 `{enabled, warning}`，不缓存。关闭时保存关闭偏好与空数组，
当前列表和订阅保持原状。再次开启会立即保存当前集合。更新失败返回错误并允许重读。
`warning` 为 `none`、`recovered`（损坏文件已另存）、`unavailable`（不可读或未知版本，保留原文件）
或 `unsaved`（成员变更写入失败）。保存失败会记录日志并在后续变更或停服时重试，不回滚已确认的上游操作。

启动仅读取本地集合，不创建 runtime interest、租约或 writer，不批量调用 `thread/resume`。
目录用 `include_turns=false` 补齐超出最近列表的行。单纯缺页、读取超时、跨实例占用及无法验证时保留成员。
仅针对确切线程的归档、删除或不存在证据清除对应记录。冷目录的清理须通过原 document、连接代际及目录版本复核。
旧链接和恢复 GET 遇到关闭、已归档、已删除或暂时不可用时分别提供重新打开、查看归档、说明或只读重试。

客户端实际读取已打开线程时复用当前订阅，缺少订阅时按既有准入按需恢复。同线程并发恢复只准入一次，
竞争者仅对明确的 `runtime_resume_in_progress` 有限等待后重读，切换目标即停止。切换、关闭网页、退出 App
或完成一轮对话都保留已建立的订阅。后端断连只使订阅证据失效。GET 遇到可能续跑或状态无法确认的目标且
缺少当前订阅时只读取有界历史，`thread_snapshot.resume_required=true`，禁止直接发送和中断。
用户确认恢复实时连接后才发显式 open，仍需通过既有 writer 准入。恢复流程不重放 prompt、审批或其他任务。

`POST /api/threads/{thread_id}/close` 要求 live document、权威 inactive 状态，且没有待处理交互、
未确认 runtime/control effect 或未结算 prompt receipt。关闭撤销实例浏览器意图，并清除所有
匹配的持久 selection 与 materialization（含离线 document），保留 working directory 和 thread
草稿/附件 scope；不迁移这些内容到其他线程。随后发布 `thread_invalidated`，reason 为
`web_thread_closed`，使其他浏览器退出该线程并刷新目录。未知或工作中状态拒绝关闭，不排队延迟关闭。

关闭只提交本地意图；已有 lifecycle owner 按 generation、pending interaction、canonical 飞书
subscriber 和 runtime-holder 证据安全清理。它不 stop、archive、delete、detach 飞书或断开 fcodex；
后台仍 loaded 不使行重新进入已打开列表。没有其他 canonical 需求时取消订阅，实际卸载由上游管理。
保留订阅不是 main-turn writer，也不建立新的 browser holder 类型，不改变已有归档准入。

打开事务冻结关闭版本；关闭后版本保留到进程结束，不随 subscription cleanup 丢失。旧请求不得
重新建立打开意图或 selection。已经发送的 known resume 仍先结算订阅事实，再安全清理；不能把
迟到结果当成无 effect，或用旧请求重开。只有新的显式选择允许重开。打开事件使用
`thread_invalidated / web_thread_opened` 同步列表。浏览器丢失 close response 时刷新权威状态，不盲目重发。
旧 localStorage 隐藏标记不再读取，也不迁移为服务端关闭操作。

## 6. 安装与失败语义

浏览器更新 endpoint、machine-level source、预检、独立 updater、service restart 与
失败/unknown 处理遵循[Focus Web 浏览器更新合同](./focus-web-update.zh-CN.md)；本文件只约束
其 wire admission 与 browser decode。

- HTTP response 只有完整 decode 成功后才可交给 view/projection owner；失败结果不得通过 TypeScript cast 安装。
- paginated 正文窗口、`item_turns`、item-cache 和传输缓冲遵循[有界正文窗口合同](./focus-web-transcript-window.zh-CN.md)；以下 full-turn page 规则只约束仍使用该路径的兼容读取。
- 历史 summary/full page 是 request-local 的有界展示数据，不得 merge 到 process-local live thread read model。浏览器
  只保留 live recent window、一个有界 Prompt outline 与至多一个 full-detail page；替换历史页不能让服务端 live cache
  或浏览器 full-turn DOM 单调累积。process-local live cache 的硬上限为 20 个 raw turns；它不按 browser document
  复制 cache，也不因多个 page width 或历史读取而累积。
- tool detail 与 conversation-search page 同样是 request-local、browser-ephemeral presentation。浏览器同时
  只保留一个 tool detail 与一页最多 20 条的搜索结果；另一 detail、新查询或翻页替换当前内容而不是追加。
  查看搜索命中时保留搜索状态，显式退出、切换会话或访问身份失效时清空。前后翻页只保留一页结果和
  至多 200 个回退游标。每次至多自动跳过 8 批空结果，可以暂停并从已确认的游标继续。
  main timeline 和 `preview` 的 tool output/diff 继续只挂载 25 行 head + 25 行 tail。显式 `full` source 默认用一个
  scrollable、selectable 的完整 source-text view 呈现；仅 FileChange 可由用户切换为基于同一已准入
  `changes[].kind` 与 `changes[].diff` 的完整 diff presentation。该切换不发起新请求、不另存一份 source/cache，且两种
  presentation 都不得套用该行窗口或字符裁剪；同一时刻只挂载一种，切回 source text 必须卸载完整 diff DOM。新的
  full target 默认回到
  source text。关闭、active thread 或 runtime epoch 改变、document replacement 与 client dispose 必须清理相应
  request intent、presentation mode 和内容；这清除浏览器引用，不承诺物理 GC 时刻。paginated 搜索结果的 exact item 定位替换唯一正文窗口，不得创建第二份 turns cache；旧的 turn cursor 路径仍只替换上述 full-detail window。
- browser inspection owner 为 detail/search 各自公开一个封闭的 browser-local unavailable reason。按优先级，它从
  当前 document access、selected/snapshot identity、build capability 与已准入 `history_mode` 推导
  `document_unavailable`、`no_active_thread`、`thread_not_materialized`、exact `legacy_history`、
  `build_unsupported` 或 `unknown_history`。已分类的 request-local upstream method-not-found 增加
  `runtime_unsupported`；已分类的 selection/history 丢失分别映射回 `thread_not_materialized` / `unknown_history`。
  identity、capability、access 或 runtime epoch 改变时清除 request-local reason。只有 exact
  `history_mode=legacy` 才能使用 legacy/迁移说明；不猜版本、不探测轮询、不 start/resume、不 fallback transcript，
  也不新增 durable state。当前 document 可用且已选择 thread 时，搜索入口保持可见，以便展示该 reason。带 exact
  locator 的 terminal command/FileChange omission card 同样保留详情入口；只有 reason 为空时才发 RPC，否则在既有
  有界内容旁展示具体原因。
- 完整 reload 先 staging meta、thread list 与 active snapshot，再统一安装。任一部分失败时保留 fail-closed 状态并走
  现有 retry/error 路径，不安装半份新 projection。
- staged read 的 typed stale response 不安装任何 response DTO。若该 read 内部已经完成 known
  `thread/resume` local commit，browser 只重新读取新权威 snapshot，不能恢复旧 selection、自动 replay resume 或
  把 stale response 改写成 effect-free failure。
- malformed HTTP response 对用户表现为该请求失败或当前 projection 继续失效；malformed/unknown event 对用户表现为
  projection reload。两者都不得修改业务 authority，也不得创建另一套 recovery state machine。
- catalog 只约束 wire admission。Web writer、main-turn owner、request lifecycle 与 mutation unknown 的事实仍归各自
  正式合同和 domain owner。

### 静态资源交付

Web production build 为至少 1 KiB 且压缩后更小的 JS、CSS、HTML 和 WebAssembly 构建输出生成确定性的
`.gz` 同名副本；原文件及其内容哈希 URL 保留，压缩副本随既有 wheel／安装包交付。
构建使用 Node 内置 gzip，不增加浏览器或 Python 运行依赖，也不在请求到达时压缩。

`WebGateway._handle_static` 通过 `StaticAssetResponse` 交给 aiohttp 原有文件发送路径。
接受 gzip 的请求使用对应副本，显式 `gzip;q=0`、更优先的 identity 或缺少副本时发送原文件。
Content-Type 始终属于原资源；ETag、HEAD 和 Range 使用实际选择的 representation。
gzip、identity 与 304 响应均携 `Vary: Accept-Encoding`。入口 HTML 及既有 notices 继续
`no-store`，内容哈希资源继续长期 immutable 缓存。该路径不改变 API JSON 压缩或用户文件下载。

带构建哈希的客户端 PDF worker 脚本使用独立的 CSP，可以编译同源的 WebAssembly 排版资源。该策略仅用于实际存在的 worker JavaScript 文件。

## 7. 变更与验证纪律

修改本边界时按一个方向执行：

1. 修改 Python catalog 与真实 producer；
2. 重新生成 TypeScript projection，不手改 generated 文件；
3. 更新 decoder 中的类型、nested invariant 或 canonicalization；
4. 删除被替代的 route/event/key/enum 清单；
5. 更新双语合同与 representative producer/decoder regression。

普通 CI 至少必须证明 generated freshness、Gateway handler 可定位、browser API/event inventory 无平行副本、catalog
required field 与 TypeScript interface 一致、每个 record/enum 被 production decoder 消费，以及代表性 Python DTO
满足 catalog。存在 Node 工具链时还必须运行 frontend test、typecheck、style、provenance、notices 与 build；缺少工具链
只能记为环境未验证，不能记为通过。

## 浏览器连接恢复

`focusTransportSession.ts` 是 WebSocket、重连退避、握手/访问检查期限和页面恢复监听的唯一 owner。
回到可见前台、网络恢复或从 BFCache 恢复时，合并 200ms 内的信号；已完成 `hello` 的连接先发既有
文本 `ping`，5 秒内收到同一 socket 的 `pong` 则保留连接，否则关闭旧连接并重连。未连接时立即恢复
连接；正在握手时保留其既有期限。后台页面不主动发送唤醒检查，普通前台阅读也不持续发送客户端心跳。
浏览器的 online 信号只触发检查，不是连接、认证或 writer authority 的证明。

每次连接必须在 15 秒内完成 `hello`；打开 socket 本身不算成功。握手超时或未完成握手即关闭时，使用
同一 document 的 GET metadata 检查访问权限；该检查 5 秒超时且可取消，即使底层 fetch 未响应取消也
必须继续现有的 1/2/4/8/10 秒重连退避。同步建连失败也进入退避。新连接、suspend 和 dispose 取消旧
检查与期限；旧 generation 的迟到 response/event 不得改变新连接或认证状态。dispose 移除恢复监听。

协商了移动实例切换的页面在切走时暂停 socket、唤醒重试和状态轮询；回到该页时重连，在服务端 `hello` 后重读有界状态。暂存页面不取得新的 writer 权限，也不重发结果未知的操作。

连接恢复沿用同一 document 并重读有界状态。原生壳协商的前台信号也进入同一唤醒检查。
丢失注册的 document 返回 `document_unregistered`，同一 session 内已被替换的 capability 返回
`document_replaced`。两者及 Focus 的 `401 unauthorized` 都停止旧连接。在曾成功取得 meta 的
可见页面，注册丢失或 Focus session 失效可触发一次整页重建。重建预算跨刷新保存，60 秒内最多一次；
正在提交、审批锁定、需人工核验的内存操作、更新或重置等不安全状态保留显式恢复入口。
被替换的页面需要用户显式刷新。首次注册被拒绝时显示现有授权指引；外层 HTTP 挑战交给浏览器或壳。
本机及 SSH 的一次性链接和[协作者链接](../decisions/focus-web-external-access.zh-CN.md#41-协作者登录链接)
共用 `POST /api/auth/bootstrap`。打开 `#token=` 链接若只改变当前页面的 fragment，也会整页重建并清除 fragment。
首次载入的临时网络错误与 5xx 在可见时退避重试。恢复只进行身份注册、原目标读入与证据核验，
不会重发 prompt、回答、审批、中断或其他业务变更。阅读现场见[移动容器合同](./focus-mobile.zh-CN.md)。
