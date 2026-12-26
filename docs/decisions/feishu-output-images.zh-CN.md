# 飞书出站图片结果边界

文档角色：中文规范源。英文同步副本：`docs/decisions/feishu-output-images.md`。

## 1. 投递方式

| 场景 | 操作 | 接收范围 |
| --- | --- | --- |
| 用户指定一张本地图片 | `focusctl image send --path <绝对路径>` | 目标线程上当前所有 `attached` 飞书会话 |
| Codex 在当前轮生成图片 | Focus 在终态快照中处理 `imageGeneration` | 本次终态处理对应的飞书会话 |
| 工作区出现其他图片，或回复只有图片路径 | 无自动投递 | 无 |

飞书需已启用。`final_reply_text` 仍是[终态文本](feishu-card-text-projection.zh-CN.md)和下游机器人读取的依据。
图片作为独立的飞书消息发送。执行卡可以显示生成进度。图片不参与卡片更新，不改变执行锚点。
[入站附件](feishu-attachment-ingress.zh-CN.md)另有约束。

## 2. 显式发送本地图片

在 Codex 轮次内先用 `focusctl thread bindings --thread-id "$CODEX_THREAD_ID"` 核实接收范围。
`focusctl image send` 默认使用 `CODEX_THREAD_ID`，管理员也可指定 `--thread-id` 或 `--thread-name`。
没有可用线程、文件或已附着会话时拒绝发送。Focus [上传一次](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/image/create)，
再用同一个 `image_key` 逐个[发送](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create)。
部分成功时 CLI 列出已成功和失败的绑定，返回非零退出码。用户可手工重发，重复调用可能重复投递。

可选技能 `feishu-send-image` 从 `bot/managed_skills/` 随包提供。在目标目录运行
`focusctl skill install feishu-send-image`，只在用户授权向全部接收者发图时使用。
[技能管理](../contracts/focusctl-command-matrix.zh-CN.md)与自动投递彼此独立。

## 3. 生成图片的终态投递

遵循[飞书线程生命周期](../contracts/feishu-thread-lifecycle.zh-CN.md)。若该轮有终态文本，先确认文本送达。
没有文本时可以单独[回复图片](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/reply)。
单条生成完成通知不触发提前发送。

1. 只检查目标轮次。指定的轮次不存在时跳过。要求轮次和图片项都有 ID，跳过状态明确为未完成或失败的项。
2. 优先使用仍存在的 `savedPath` 文件。缺少文件时尝试 `result`，接受严格 Base64 或 Base64 数据 URL。
   解码结果上限为 10 MiB，字节签名须为 PNG、JPEG、GIF 或 WebP，声明的媒体类型须匹配。
   图片只在私有临时目录中落盘，发送结束即清理，账本不记临时路径和内联内容。
3. 内容无效、超限或只有 `fileId` 时跳过。无内容时不猜测本地路径，也不外发引用或下载链接。

## 4. 去重与恢复

实例内 `generated_image_deliveries.json` 按发送者、聊天、线程、轮次、图片项 ID 记录成功的消息 ID。
同一进程内先占用该项，失败则释放。重复终态处理和重启后恢复会跳过账本中已有的记录。

当显式发送先成功，且绑定上有明确的运行中轮次时，实例在内存中保留最近 512 条回执。
对不超过 10 MiB 的文件，终态处理按绑定、线程、轮次和内容摘要匹配回执。命中时把已有消息 ID 写入账本，
只向缺少成功回执的会话补发。不同轮次可以再次发送相同内容。
并发发送、回执淘汰、记账前进程退出及手工重试仍可能重复。不要对部分成功或结果未知的发送自动重试。

## 5. Codex 协议复核

Codex 0.180.0 的[图片项](https://github.com/openai/codex/blob/cc8ab2ea5654c15673ca3095fee461c88429a0c3/codex-rs/ext/items/src/image_generation.rs#L44-L96)
可携带内联结果或文件 ID。实验性[延迟读取](https://github.com/openai/codex/blob/cc8ab2ea5654c15673ca3095fee461c88429a0c3/codex-rs/app-server/README.md#L257-L289)
仅在指定选项后替换内联数据。`thread/images/read` 对生成图片[只返回内联结果](https://github.com/openai/codex/blob/cc8ab2ea5654c15673ca3095fee461c88429a0c3/codex-rs/app-server/src/thread_image_references.rs#L259-L291)，不能据此解析 `fileId`。

本次沿用已审阅的 0.164.0 [协议基线](../contracts/codex-app-server-schema-baseline.json)中的 `savedPath` 和 `result`。
0.179.0 与 0.180.0 的实验性 schema 均未通过[升级检查](../contracts/codex-app-server-schema-drift.zh-CN.md)。
`currentTime/read` 已移除，含 `thread/images/read` 在内的七个线程方法尚未分类。此次没有接入新 RPC 或更新基线。
