# Focus Web 浏览器更新合同

文档角色：中文规范源。英文同步副本：`docs/contracts/focus-web-update.md`。

本文定义浏览器更新 Focus 安装面的来源、预检、确认和重启边界。它不把更新
实现成进程内 hot replacement，也不更新 Codex app-server/CLI。

## 1. 更新源与输入

- 更新源是 machine-level durable 配置，默认
  `https://github.com/ZichaoLong/focus.git`，分支固定为 `main`。
- 浏览器不能提交 workspace 路径、shell 命令或本地文件路径；Git URL 只接受
  HTTPS/SSH 形式，凭据由部署机器的 Git credential helper、deploy key 或 SSH
  agent 提供。
- 修改更新源必须显式确认；每次检查都重新填写 commit。commit 留空时先读取
  远程 `refs/heads/main`，随后固定为完整 40 位 SHA，构建期间不得重新解析
  `main`。
- 检查目标只有 `main` 与 `stable`：`main` 使用上述 machine-level Git 源并构建
  当前源码；`stable` 固定读取 Focus GitHub 最新正式 Release 的已发布 bundle，
  不使用自定义 Git 源，也不重新构建 Web。stable 不接受 commit 输入。

## 2. 检查与预检

`POST /api/update/check` 接受 `{target,commit,force,previous_operation_id}`。浏览器发送最近观察到的操作 ID，无记录时为空。旧请求 `{target,commit}` 等价于普通检查。只有独立确认的「强制重新准备」才发送布尔值 `force=true`，用于修复或同版本重装。它跳过已安装和已有准备的判断，仍受并发、预检和应用确认约束。

单实例和批量检查共用服务端逻辑。main 留空时仅用 `git ls-remote` 查询最新提交，stable 仅核验发布元数据。查询期间释放锁，重新取得锁后复核安装身份、源和当前操作。查询失败或观察结果已变化时保留原准备。明确指定的完整提交直接参与比较，7 到 39 位前缀由 Git 在新检出的仓库中解析，不能仅凭前缀推断相等。

1. 渠道和完整提交与已安装记录一致（stable 还需版本及构建标识一致）时返回「已是最新」或「已安装指定提交」。保留最近操作，包括另一目标的待应用准备。
2. 否则，目标、源、提交和 stable 制品摘要吻合的 `ready` 必须有专用 Python 预检记录、可用的独立解释器和完整的离线文件。只读核对安装包摘要、wheel 清单、文件内容和离线要求。新准备还核对试装环境的文件路径、权限、大小和变更时间。通过后复用原操作 ID。
3. 没有可复用的准备且无法确认已安装，或用户强制准备时，启动一次后台准备。main 固定目标提交，stable 固定发布清单的制品 SHA-256。确认应用前不改变现有安装。

main 在新的临时仓库中按完整 SHA 浅拉取一层，包含检出所需的全部文件对象。短 SHA 或远端拒绝直接提供该对象时，拉取 main 历史并核验唯一匹配且属于该分支的原提交。无法核验时停止，不用新的分支顶端替代。检出前后核对完整 SHA，构建的安装包也必须匹配。

main 操作会在临时目录构建 Web production assets
和 local bundle；stable 操作下载并验证正式 Release bundle。两者都在停服前完成：

- 对 main：Git、Node/npm 与 Python 可用性以及 package index、代理、证书的实际请求；对 stable：Git/Node
  构建步骤标记为不适用，但仍执行 bundle、Python、package index、代理与证书检查；
- staging 受管环境中的 pip 安装和 `pip check`；
- 下载完整 wheelhouse 并记录文件清单，使应用阶段使用 `--no-index` 离线安装，
  不会在停服后意外发起第二次网络请求；
- 目标文件系统的可用字节、inode、临时目录和 bundle staging 空间；
- bundle 中的 Focus wheel、依赖锁和 source revision 一致性。

Python 预检读取目标 wheel 的完整运行时 policy，并在固定 `.python` 缓存中准备该版本；
缺少的运行时先下载到本次 operation 的 staging，完成解释器与标准库验证后再原子发布到共用缓存；
取消或下载中断留下的半成品只属于该 operation，不能覆盖、删除或原地修补已有运行时。
所有依赖下载、离线试安装、`pip check`、关键模块导入与 CLI 启动检查都使用这份目标 Python。
标准库与基础解释器必须位于 Focus 专属目录，不能以当前旧环境的 wheel 兼容性代替证明。
预检成功才写入 `ready`，并在既有 `preflight` 中记录 `python_runtime`；缓存准备失败不改变旧服务。

main 和 stable 的离线依赖准备沿用目标 Python 的 pip 解析依赖锁、平台标签、软件源、代理和证书。
更新器只接管 HTTP(S) wheel 的传输。下载命令连续 5 分钟没有新收到的 wheel 字节才触发更新器超时，
持续下载不设总时限。日志、复用的旧字节和重复读取进度均不延长时限。单次网络请求仍可能超时或被拒绝。
同一文件最多尝试 3 次。只有软件源提供 SHA-256 时才允许续传，重试仍由 pip 选择候选文件。
收到 `206` 必须核对范围，忽略 Range 的 `200` 从头写入。范围无效或摘要不符时舍弃错误文件。
完整文件复用前重新计算摘要，之后照常封存、校验和离线试装。更新专用 Python 时需用它自带的 pip
验证单文件下载及使用独立元数据的批量下载。

实际构建 main 时，updater 只解析一次 Node/npm 工具链，并在该次 check 的所有
Web 命令中复用同一对已验证的可执行文件。解析优先使用 updater 明确收到的稳定
工具链路径（`FOCUS_NODE_BIN`/`FOCUS_NPM_BIN`）和 PATH，其次才使用 fnm/nvm 的稳定默认 alias；不会读取或执行 shell
启动文件，也不会在已安装版本中盲选最高版本。解析结果（路径、版本和来源）会
写入预检记录；apply 使用已经准备好的离线 bundle，不会重新解析 Node/npm。

独立 updater 会继承部署用户明确配置的 Git/SSH、HTTP(S)/SOCKS 代理、pip/npm
index 与证书环境，以及 Focus 根目录；不会把 provider/API 凭据等任意 service 环境
转发给 source-controlled build hook。预检因此使用与该部署用户安装相同的网络与依赖
来源。

后台准备失败时 operation 为 `failed`，旧服务继续运行。成功时 operation 为 `ready`，
只保留一个精确 target/commit 的 staging 结果，不接受隐式 fallback。

`checking` 与 `applying` 是持久化的长操作状态，不等同于启动 updater 的 HTTP 请求已经结束。
浏览器必须持续轮询并显示当前目标、阶段消息、operation id 与最近记录；在这两个状态期间，
检查另一个目标、修改更新源和应用其它 operation 都必须禁用。关闭设置中的「服务端更新」不会取消操作，
重新打开后应先读取同一份 journal。多个浏览器标签页仍可能同时发起请求，因此后端的 single-flight
拒绝必须保留；收到该拒绝时，浏览器应读取当前状态并说明已有操作，而不是重发第二个检查。

准备期间提供“取消准备”，main/stable 两个检查按钮保持独立。`POST /api/update/cancel` 只接受
exact `{operation_id}`，复用认证、同源、CSRF 与 document admission。取消只作用于该 ID 的 check unit，
不停止 Focus service，也不取消 `applying` 或结果不明的安装。准备完成后可确认「放弃已准备的更新」，复用相同的取消接口和完整操作 ID。进入 apply 的操作必须拒绝取消。

取消先在同一 journal 锁下写入 `cancelling`，阻止迟到 worker 发布 ready/failed 或开始应用，再请求
systemd 停止该检查的整个 cgroup。check unit 使用 `KillMode=control-group` 和有界停止超时，包含自行
创建 session 的 Git/npm/pip/uv 子进程。浏览器显示“正在取消”并继续轮询；该状态仍禁止新的检查、
修改更新源与应用。只有确认 unit 已 inactive/failed、没有排队的 systemd job，且本 operation staging 清理完成后，才记录
`cancelled` 并允许另一个检查。已发布的共用 `.python` 缓存与当前安装均保留。

重复取消同一 ID 不产生第二个任务，旧 ID 不能取消新检查。取消请求或 unit 状态不明、清理失败时
保持 `cancelling`，保留 staging 与阻断条件并显示错误；允许用户显式重试取消。HTTP response 丢失时
浏览器只读取 journal，不自动重发取消或开始下一次检查。关闭面板、重载页面或服务重启后继续观察同一 journal。

updater 在 journal 中持久化受限的固定 `phase`、阶段开始时间、最近实际进展时间和可选字节进度。
Stable 下载阶段在响应提供大小时报告已收/总字节；Git/npm/pip 的原始输出不进入浏览器或公共 journal，
以避免凭据 URL 泄漏。阶段计时是诊断事实，不代表可以安全地按百分比推断未报告的构建或依赖步骤。
main 分开报告提交核对 `source_revision`、源码下载 `source_clone` 和本地检出 `source_checkout`。下载阶段按 Git pack 新增字节更新进度和近期速度，总量未知。300 秒没有新增字节时终止下载。可识别的 DNS、连接、超时、认证和证书错误只返回固定分类。
在 `dependency_download` 阶段，`message` 提供当前包名和可测得的最近下载速度，`progress`
按当前文件给出已收字节和可选总大小。批量查询在消息中补充字节数。百分比只表示该文件的进度。

如果状态读取暂时失败，浏览器可以按有限频率继续轮询，但必须把最后已知状态标记为过期，不能把网络错误
解释为操作已结束。`unknown` 结果表示边界不明；在主机检查 service 和 journal 前，浏览器不得
开始新的检查或应用。

如果一次 check 的启动结果为 `unknown`，但对应的 check transient unit 已明确 inactive
且尚未进入安装阶段，用户再次显式点击检查可以替换这个旧 operation；apply 阶段的
`unknown` 始终需要人工检查，不会被新的检查覆盖。

### 暂存文件回收

每套安装的 `_global/web-updates/<operation_id>` 只保存可丢弃的更新文件。安装包通过验证后回收源码（含 Web 依赖）和临时构建环境，离线试装通过后回收预检解压目录。应用时使用保留的安装包、wheelhouse、清单、离线要求和 `preflight-venv`。准备失败时尝试回收，替换就绪准备时只移除原操作的目录。

更新进程把 pip 临时目录放在本次操作内，并禁用本次下载的 pip 缓存。不得扫描或删除用户的共享缓存或系统临时目录。
准备失败后仅为重试短期保留 `_global/web-updates/retry/<sha256>.part`，按安装合计最多 128 MiB、256 个文件，
优先保留最近写入的文件。缺少 SHA-256、未知长度或超过预算的下载仍可在操作目录完成。
每个文件自最后一次写入起满 24 小时过期。服务启动、再次检查及查看失败状态时尝试回收，不在后台定时扫描。
准备成功或确认取消进程退出后清除重试文件，活动中或结果不明时不得由其他实例清理。重试文件计入暂存占用。

发起应用的服务及重启后的服务均可在后台等待独立更新进程退出。服务启动和后续检查也会尝试回收已结束及遗留目录。仅处理受管目录内 32 位小写十六进制 ID，跳过符号链接，确认对应检查与应用单元均已停止且没有排队任务，在锁内复核操作后删除。正在检查、取消、等待应用、安装、结果未知的操作受保护。服务离线时遗留文件可在下次启动回收。回收错误记入日志并留待重试，不改写安装结果，不影响共用 Python、生产环境和更新记录。

## 3. 应用、重启与结果

设置保留四个顶级选项。在「服务端更新」内可展开「关于 Focus Web」查看安装版本和 Codex app-server 身份。更新区显示当前实例、目标和本机重启范围。用户单独点击确认，页面提交打开确认框时记录的完整 ID，无需抄录。剪贴板失败时可长按选取 ID。

`POST /api/update/apply` 必须携带 ready operation id（浏览器会单独显示并允许复制），并由用户再次确认。在 Linux
上 Focus 以独立的 systemd user transient unit 启动可信 updater；其他平台在停服前
明确拒绝应用。该 updater 由既有 managed install transaction 证明所有实例 idle，
关闭 ingress，停服，安装已验证 bundle，再启动原先运行的实例并等待 service 状态。
更新会影响本机所有 Focus 实例。

apply transient unit 使用已经试安装目标 Focus 的 `preflight-venv`，而不是即将被重建的
生产 `.venv`。停服前重新校验 bundle digest、wheelhouse、专属运行时和执行环境，再由同一
目标 Python 创建生产 `.venv`；apply 不重新下载运行时，也不解析另一个 Python。旧 `ready`
记录缺少专属 Python 预检证据时必须重新检查。

旧安装的第一次浏览器更新仍由旧更新器执行，因此只安装新代码并保持原 Python 可用；新版
启动不强制要求迁移已完成。刷新页面后，对同一个完整 commit 选择「强制重新准备」并应用一次，新更新器
才执行上述迁移。不得在服务启动、bootstrap-install 或第一次旧更新器的停服阶段补做网络迁移。
完成第二次更新后，冷启动和后续更新应只依赖专属 Python；原 bootstrap Python 不再是运行依赖。

预检失败不会停服。停服后安装或启动失败不会自动回滚，也不会自动重试 unknown；
operation 会记录 `failed` 或 `unknown`，已停止的 service 可能保持离线，操作者需
检查 service 状态后手工处理。成功后 operation 记录 `succeeded`，浏览器必须在
service 恢复后完整 reload document，才能使用新的静态资源。

## 4. Wire 与生命周期

`GET /api/update` 返回 machine-level source 与当前 operation journal（含 target 与 operation id）。
`staging_bytes` 按需统计暂存占用，活动轮询或暂时无法统计时为 null。`check_result` 仅在本次单实例检查命中已安装或复用时返回 `{outcome,target,revision,version}`，outcome 为 `current` 或 `reused`，其余情况为 null。两者不写入操作记录。「刷新状态」只读取本机状态。source、
check、cancel、apply 都是 authenticated same-origin、CSRF 保护的用户动作，并续期当前 Web session。
journal 不授予 thread、writer、approval 或 recovery authority；
更新期间连接断开只是 service lifecycle 的结果，不得把断线当作安装成功。

## 多安装批量更新

手机从每个已授权入口的独立轻量文档读取 `GET /api/update/installation`，取得本安装的随机标识、已安装构建与当前操作摘要。标识由更新控制器在全局数据目录的 journal 锁下创建，随安装数据保存，删除该目录后重新生成。复制数据目录来创建独立部署时应移除 `web-update-installation-id`。读取损坏的标识会报错。

`POST /api/update/prepare-latest` 接受 exact `{installation_id,target,previous_operation_id,request_id}`。目标可选 `installed`、`main` 或 `stable`。沿用渠道时，本地构建选 main、正式发布选 stable，缺失安装身份时要求显式选择。main 仅查询选定 Git 源的完整分支 SHA，stable 仅读取并校验发布清单、tag 与制品元数据。已在目标渠道及构建时返回 current。进入准备时，main 固定 commit，stable 固定清单中的制品 SHA-256，已有完全匹配的 ready 可复用。远端查询期间释放 journal 锁，准备前重新核验安装、渠道源及观察到的操作。正在执行、取消或结果不明的操作须先核实。

操作摘要包含 `last_progress_at`。管理页按安装取消准备，先重读安装标识、操作 ID 和状态，匹配后向已有取消接口仅提交该操作 ID。放弃已就绪的更新需要确认。取消回执不明时只核对状态。

手机预存 request_id，用于在准备回执丢失时从 journal 认领同一次准备。更新器独立生成 operation_id，只有用户勾选并确认的确切 ready ID 才能调用原有 apply。应用阶段继续使用原有全机空闲证明与停服事务。批量读写走各自站点的会话、同源和文档校验，写请求需要 CSRF。断线、进程重启及返回前台仅重读状态。

准备返回结构化的 `409 update_rejected` 时，手机保留拒绝原因并读取当前安装记录。如果请求编号已匹配，继续观察该操作。如果查询目标在创建操作前失败，原操作仍可核对，用户可以重新检查。连接中断或旧管理网页仅返回错误文字时，保留待核对的请求编号。用户主动重试时先读取当前操作，再使用刚读到的 ID 请求准备。

## 5. 维护闭环

更新来源、状态词汇、预检边界或安装事务变更时，必须同步更新本合同、英文 peer、
wire catalog/generated projection、Gateway、browser decoder/UI 和 focused tests。

## 本地安装器负责更新

当启动环境设置 `FOCUS_LOCAL_UPDATES_ONLY=1` 时，Gateway 拒绝浏览器服务端更新操作。对应 Web 构建设置 `VITE_FOCUS_LOCAL_DELIVERY=1`，设置页显示本地安装包提示并保留版本信息。
