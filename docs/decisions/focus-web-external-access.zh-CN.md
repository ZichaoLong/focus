# Focus Web 自部署外部访问

文档角色：中文规范源。英文同步副本：`docs/decisions/focus-web-external-access.md`。

> 状态：已采纳。Focus Web 默认仍只提供 loopback local mode；只有完整、显式的
> trusted-proxy 配置才启用本文定义的 external audience。Gateway 在两种模式下都不监听
> non-loopback address。

## 1. 要解决的问题

部署者需要从手机或其他机器访问仍只监听固定 loopback port 的 Focus Gateway。HTTPS proxy
可以与 Focus 同机，也可以在 B 机器终止 HTTPS，再通过受保护的持久 SSH tunnel 连接 A
机器的 loopback Gateway。这个需求不能通过暴露 Codex app-server、放开 Gateway listener，
或盲信浏览器 header 完成。

## 2. 部署与 authority

- `web_host` 始终是 loopback；trusted-proxy mode 要求显式固定的非零 `web_port`。
- 每个实例只接受一个使用 non-loopback host 的 canonical HTTPS external origin，不接受
  `localhost` / `.localhost`、loopback IP、wildcard、path-based instance routing 或多条候选
  authority。host 可以是 canonical DNS、IPv4 或 compressed IPv6 literal。Focus session cookie
  按 instance name 命名，但 external authority 仍按 external host
  而不是 port 划分；需要同时访问多个实例时必须使用不同 DNS name 或 IP literal，不能只给同一
  host 配不同 port。
- Proxy 到 Gateway 的 hop 必须是同机 loopback，或是两端都只暴露 loopback 的加密 SSH
  tunnel。Gateway 不根据 source IP 或网卡位置猜测 proxy。
- 代理产品、外部网络和用户认证方式由部署者选择；TLS/certificate 以及 Basic Auth、OIDC、mTLS
  或私网 ACL 等认证边界都由 proxy/network 拥有。Focus 不假设任何特定产品。
- app-server 继续是 Focus-owned loopback/capability-token 后端；浏览器只连接 Gateway。

External authority 只来自已校验的 canonical config、exact `Host` / HTTPS `Origin` 和
Focus-specific proxy proof。`request.remote`、source=localhost、`Forwarded`、全部
`X-Forwarded-*` 以及 proxy 产品专属 header 一律不参与准入或 cookie 决策。

## 3. Proxy proof、label 与信任域

部署者为每个 Focus instance 生成独立的 32-byte random URL-safe proof。原始 proof 只由
proxy 的 secret manager 保存；Focus 配置只保存其 64 位小写 SHA-256 verifier。原始值不得
进入 runtime discovery、URL、cookie、HTTP/WebSocket response、event、日志或 durable
runtime store。

Proxy 只有在完成自己的认证/ACL 后才可注入准入 header。它必须先删除客户端传入的同名
proof 与 label header，再为每个 HTTP request 和 WebSocket upgrade 注入 exact proof 与
一个非空、长度受限的 opaque proxy label。浏览器不能自报 label。

该窄 wire 只有两个 header：`X-Focus-Trusted-Proxy-Proof` 必须是 32-byte random proof 的
43 位 URL-safe no-padding 编码；`X-Focus-Trusted-Proxy-Identity` 只是上述 opaque label，必须匹配
`[A-Za-z0-9][A-Za-z0-9._:@/+~-]{0,127}`。历史命名中的 `Identity` 不把 label 提升为 Focus
身份事实。

Focus 只证明“配置的 proxy 对该 opaque label 作出了声明”。Label 不是 Focus 验证的真实
姓名、email、device identity、administrator role、per-user ACL 或完整审计事实。同一 proxy
信任域的已准入主体都是本 Focus instance 的完全信任协作者；若需要用户间隔离，应使用独立
instance、OS account 或 container，而不是在 label 上补一层虚假 ACL。

## 4. Session audience 与浏览器准入

Local bootstrap 保持 local-only。External 首次认证复用现有
`POST /api/client/register`：只有 exact external `Host`、exact HTTPS `Origin`、
constant-time proof 校验与 bounded label 同时成立时，request admission 才为该 request
临时签发 external session。Handler 成功后才设置
`Secure; HttpOnly; SameSite=Strict; Path=/` cookie；handler 失败立即 revoke，不留下可用
session。

Session audience 只保存 local/external 边界、exact external origin 和 opaque proxy label。
后续 external HTTP request 与 WebSocket upgrade 必须重新通过 proof 与 label 校验，并与
session audience 精确一致。Local/external、不同 origin 或不同 label 的 session 都不能
互用。Proof 本身不是 writer、interaction-response、backend 或 control-plane credential；
已注册 Web document 仍遵守现有 RuntimeLoop、document 与 root-operation 准入。

Local 与 external session 使用同一寿命合同。`web_session_ttl_seconds` 是滑动空闲窗口：
只有通过 session、audience、Origin 与 CSRF 准入，并由 route catalog 明确列为用户操作的
mutation 才续期。包括 prompt/新建线程、设置或 workspace 变更、附件上传、审批/结构化问题
响应、interrupt、用户发起的 unknown-mutation discard/retry，以及
rename/compact/review/goal/archive/unarchive/delete 与 backend reset。
普通 GET、导出下载、WebSocket ping/pong 或服务端 event、document register/reconnect、后台
projection 读取以及 unknown-mutation 自动核验都不续期。一个浏览器的标签页共享同一 session；
任一标签页的合格操作都会续期该 session。

续期保持原 session token、CSRF 与 audience，不轮换 capability；新空闲截止时间为
`min(当前时间 + web_session_ttl_seconds, absolute deadline)`。Absolute deadline 在签发时
按 `web_session_max_lifetime_seconds` 固定，默认 7 天，即使持续操作也不能越过。续期与到期
撤销在同一 session state lock 上线性化；旧 deadline 唤醒的到期任务必须重新读取权威 deadline，
不能撤销已经续期的 session。合格 mutation 在 handler 前完成续期，因此 application-level
成功或错误 response 都刷新 cookie 的 `Max-Age`；未通过 Origin/CSRF 的请求不续期。若 response
写回前已经发生并发 logout/revoke，则该 response 清除 cookie，不能把已撤销 token 重新写回。
若 response 丢失，服务端可能已续期而浏览器仍按旧 cookie 到期，结果只会是较早重新认证，
不会获得额外 authority，也不会自动重放 effect。

External 页面 URL 是可书签化的 configured origin，不含 fragment token。
`focusctl web open` 和 runtime discovery 仍只发布 loopback local endpoint，不发布 external
origin、proof 或 label。运行中 session 失效或 service 重启后，已验证页面可以按[连接恢复合同](../contracts/focus-web-wire.zh-CN.md#浏览器连接恢复)
有界重建整个 document，经可信代理重新注册。首次授权失败、并发 writer 或结果核验需要用户参与时仍提供显式刷新和打开书签。
所有恢复均保留原 mutation 的结果边界。

认证失效表面的显式恢复动作必须 reload 整个 document，不能在已完成 identity registration
的旧 document 内再次调用普通 load。该表面同时诚实说明：external 用户刷新/重开书签；
本机或 SSH 本地转发用户可以重开有效的协作者链接，或运行 `focusctl [--instance <name>] web open`
使用新的一次性链接。页面不根据 hostname 猜当前部署模式，也不把 reload 变成 effect replay。

### 4.1 协作者登录链接

部署账户通过[实例管理命令](../contracts/focusctl-command-matrix.zh-CN.md#48-web)签发独立凭据。
所有协作者都属于本实例的完全信任域，拥有相同的 Web 能力，包括[下载服务账户可读的普通文件](../contracts/focus-web-file-download.zh-CN.md)。
任何持有链接且能连接本地端口的人都能使用它。备注不验证身份。吊销只影响该凭据及其派生会话，
无法收回已下载的内容，也不影响其他登录途径，包括通过部署账户自行取得新链接的能力。

CLI 生成 32 字节随机秘密，只向已认证的服务控制通道提交 SHA-256 摘要及管理参数。
`web_tokens.json` 在实例数据目录内以私有权限原子更新，存储摘要、备注、创建时间、到期时间、
上次成功兑换时间和吊销时间。ID 取自摘要前缀，碰撞时拒绝创建，认证时恒定时间比较完整摘要。
服务重启或升级保留有效和已吊销的记录。校验或持久化失败时拒绝兑换。明文只随创建结果中的
`/#token=…` 链接显示一次，不进入运行时发现、列表、服务日志或 Cookie。

用户在本机或 SSH 本地转发上打开保存的链接。浏览器清除 fragment 并经 `POST /api/auth/bootstrap`
提交凭据。可信代理入口拒绝两种本地凭据。仅改变 fragment 打开链接时也重建页面。
同一凭据可在多台设备上重复登录，不会轮换 `web open` 的一次性凭据。同一浏览器已有该凭据的有效
会话时可复用它，不会挤掉其他标签页。浏览器只需保存现有会话 Cookie。普通退出只结束当前会话。

每个派生会话的绝对截止时间取原截止时间和凭据到期时间的较早者。有效期从签发时算起，重复使用
不延长。Gateway 将兑换及会话签发与吊销串行处理。到期或吊销时拒绝后续登录和关联会话请求，
主动断开相应 WebSocket，保留已经提交的任务。吊销成功返回前必须持久化并撤销关联会话。
发生写入异常时可能提前断开会话，需核对状态并重试吊销。

## 5. 容量、撤销与失败边界

Proxy 拥有未认证 edge 的 auth-attempt、request、connection 与 WebSocket
rate/concurrency 限制。Gateway 保留现有 request body、upload、WebSocket message 和 event
queue 硬上限，并对 proof-driven external session 与 socket 签发应用 code-defined 固定
上限与 `429`：每进程至多 128 个 external session，每 external session 至多 8 个
WebSocket，且新 external socket 只在当前 Gateway socket 总数小于 128 时才准入。Focus 不再建立
per-user token bucket、timer、可调限流 schema 或 durable counter。

Service 只在启动时捕获 trusted-proxy config snapshot。Rotate/revoke 通过替换 verifier 并
计划内重启完成；这会撤销进程内 session，并可能带来短暂不可用。Focus 不为零停机引入双
credential slot、live reload、watcher 或 recovery state。

Tunnel 或 proxy 不可用时，external 访问直接失败；Focus runtime 和 local Web 不回退到明文
网络，也不自动放开 listener。若 B 的 tunnel 错接到另一实例，该实例不同的 proof verifier
必须在任何 session 或 handler effect 前拒绝请求。

## 6. 明确非目标

- non-loopback bind 或 Focus-owned direct TLS listener
- 明文公网 HTTP 或无可验证 TLS 的 external audience
- 设备配对、静默刷新或由 Web 应用持久保存长期登录凭据
- Focus 内建密码/PIN、per-user ACL、administrator role 或用户身份审计
- source-IP trust、arbitrary forwarded-header trust 或 proxy-vendor 特例
- app-server、thread、turn、writer、approval 或 interaction authority 的新合同

## 7. 最小部署清单

1. 为该实例生成独立 proof 与 verifier。下面的跨平台 Python 命令只把原始 proof 与其
   SHA-256 打印到当前终端；把原始值写入 proxy 的 secret 管理，把 verifier 写入
   `codex.yaml`，不要把原始值写入 Focus 配置、URL 或仓库：

   ```text
   python -c "import hashlib,secrets; p=secrets.token_urlsafe(32); print('proof='+p); print('sha256='+hashlib.sha256(p.encode('ascii')).hexdigest())"
   ```

2. 在实例配置中设置 `web_enabled: true`、loopback `web_host`、固定非零 `web_port`、exact
   `web_trusted_proxy_origin`（canonical DNS、IPv4 或 compressed IPv6 HTTPS origin）与
   `web_trusted_proxy_proof_sha256: <verifier>`，然后重启该实例。
   `focusctl web open` 仍只用于 local mode，不会输出 external URL。
3. HTTPS proxy 必须先完成部署者选择的认证/ACL，再删除客户端传入的
   `X-Focus-Trusted-Proxy-Proof` 与 `X-Focus-Trusted-Proxy-Identity`，并为每个 HTTP request
   与 WebSocket upgrade 注入 secret proof 和一个固定、有界 opaque label。Proxy 保留浏览器
   的 external `Host` / `Origin`，把流量转发到该实例的 loopback port；不得用 forwarded
   header 代替这两个 Focus header。
4. Proxy 与 Focus 同机时直接连接 loopback。Proxy 位于 B、Focus 位于 A 时，先建立由服务
   管理器维持并固定 host key 的 B-loopback → SSH → A-loopback tunnel，再让 B 的 proxy
   只连接该 B-loopback 端点；两端都不得开放 Gateway port。
5. 直接书签 external HTTPS origin。长期登录、简单密码/PIN、OIDC、私网成员与用户撤销由
   proxy/私网拥有；Focus 不复制这些 device 或 ACL 事实。页面若报告 session 失效，显式刷新
   即可，不需要重新取得 Focus bootstrap token。

## 8. 部署检查与诊断

- 修改 trusted-proxy 配置或 verifier 后重启目标实例，再运行
  `focusctl --instance <name> service status`，确认 runtime 可用且 Web Gateway 正在配置的固定
  loopback port 上监听。该状态面刻意不显示 external origin、proof 或 label。
- 从外部只打开 configured HTTPS origin；不要把 `focusctl web open` 生成的 loopback bootstrap
  URL 交给 proxy，也不要期待该命令输出 external URL。
- `400 Invalid external Host header` 表示请求的 `Host` 未精确匹配已加载的 external authority；
  `403 Invalid trusted proxy proof/identity` 或 cross-origin 拒绝表示 proof、label 或浏览器
  `Origin` 未通过准入；已有页面后续收到 `401` 时，按第 4 节恢复整个 document。
- 排障时按顺序核对：proxy upstream 指向正确实例的固定 loopback port；外部 `Host` 保持 exact；
  浏览器实际发送 `Origin` 时原样转发；客户端同名 Focus header 已删除；两个 Focus header 已在
  每个 HTTP request 和 WebSocket upgrade 上重新注入；raw proof 的 SHA-256 与 Focus verifier
  一致。`Forwarded` / `X-Forwarded-*` 不能补救任一项准入失败。
- 不要启用会记录 request header、proxy secret 或完整 upstream request 的诊断日志。若必须定位
  proof 问题，只比较 verifier，并在任何疑似泄露后 rotate proof、替换 verifier，再计划内重启
  目标实例。
