# 仓库导航与变更锥纪律

文档角色：中文规范源。英文同步副本：`docs/architecture/development-navigation.md`。

本文规定日常诊断、review、功能实现、行为变更与重构时如何限制读取范围、
识别事实源、扩展变更锥并闭合导航影响。功能或行为变更必须在改变事实的同一
transaction 中对齐相关合同、代码、测试、guard 与导航影响。本文不定义产品
行为，也不授予修改权限、commit 预算或 campaign 例外。

## 1. 两套纪律的边界

仓库导航纪律适用于每个开发任务，回答“先读什么、何时多读一跳、改完要同步
哪些派生入口、应验证到哪里”。大型变更 campaign 纪律只在广泛变更时追加，
回答“目标与非目标是什么、允许多少提交、何时停止或请示”。两者组合使用，
但不得互相复制状态或规则。

从仓库根目录开始。任务范围、汇报与停止条件以当前用户指令及实际适用的 `AGENTS.md`
为准。依赖、第三方和生成目录只在任务涉及它们时进入。可以直接使用本文的命令，
也可以通过 `$develop-focus` 或 `$navigate-focus-development` 进入同一流程。
架构演进与兼容取舍遵循[技术设计 §7](./focus-design.zh-CN.md#7-演进规则)。

### 1.1 按请求选择阶段

只读调查（`inspect`）交付发现。实现（`change`）交付改动及验证。
源码集成（`integrate`）按请求提交或推送。发布（`publish`）交付指定产品和渠道。
一次请求可包含多个阶段。开始工作时核对工作区基线、工具链、依赖及本次验证范围。

涉及上游行为时，先核对官方协议或固定版本的源码。默认在任务单独使用的只读 checkout
中调查，保留原有差异。持久文档引用上游源码时使用完整的 40 位提交 SHA。

### 1.2 开工与新线程接续

1. 从当前请求确认目标、非目标、授权阶段与停止条件。首次进入时记录仓库根、
   分支、`git rev-parse HEAD`、`git status --short --branch`，区分既有改动和本任务负责的路径。
2. 用户要求接续时，读取指定的交接摘要或当前任务明确启用的唯一台账。交接信息提供线索，
   不能自行扩大授权。缺少交接时，从当前请求、Git 和正式合同重建可验证的进度，不遍历历史台账。
3. 将交接基线与当前 HEAD、暂存区、未暂存和未跟踪文件核对。保留他人改动，重新定位有变化的
   owner 和直接消费者。只沿用仍适用于相同源码、环境和范围的验证结果。遇到无法判定的冲突，
   先推进独立工作，再报告需要决定的部分。
4. 中断后先按作业 ID、提交 SHA、目标分支或发布标识查回实际结果。仍在运行的任务继续跟踪，
   结果未知的推送、发布或其他外部操作不能直接重放。按第 4 节重新定位下一项工作。

## 2. 事实角色与优先级

| 内容 | 权威来源 | 导航中的角色 |
| --- | --- | --- |
| 规范行为、架构意图与边界 | `docs/contracts/`、`docs/architecture/`、`docs/decisions/` 中相关正式文档 | 只链接，不转述 |
| 可变 runtime fact 与外部 effect authority | production code 中唯一 owner | 定位 owner symbol 或原生实现文件 |
| 配置值与 schema | canonical 配置入口及其校验 | 只定位入口或 owner |
| 回归与静态证据 | tests 与 guards | 只组成验证锥 |
| 能力入口、owner、合同和验证锥的定位 | [能力索引](../../scripts/focus_capabilities.json) | 人工复核的派生索引 |
| agent 操作入口 | `develop-focus`、`navigate-focus-development` skills 与适用的 `AGENTS.md` | 只路由到当前权威来源和固定工具 |
| 临时 campaign 状态 | 当前 `docs/_work/` ledger | 不进入长期导航 |

capability catalog 是人工复核、非完备、可丢弃重建的派生索引，用于缩小首轮读取
范围。`owner` ref 只定位正式文档与 production implementation 已确立的 owner，
不创造 ownership；capability 缺失不证明对应能力不存在。catalog 与权威来源冲突时，
按第 6 节处理。代码与正式合同冲突则是合同缺口，导航与测试证据均不能裁决规范。

## 3. Code-first 导航 invariant

production 结构应让开发者沿 public entry、明确命名的 owner、直接依赖和对应测试
定位变更，无需依赖 catalog 中的额外叙述。事实角色仍按第 2 节区分。

代码和测试应持续满足以下可发现性约束：

- package、module、symbol 以 capability 或 owner 词汇命名；一个 mutable fact 或
  external effect 只有一个明显的 production owner；
- public entry 与跨边界依赖显式、直接且有方向，避免用宽泛 re-export、动态注册、
  compatibility alias、`common.py` 或 `utils.py` 隐藏真正 authority；
- owner API、类型与正式合同使用同一词汇；module docstring 只说明局部角色并链接
  正式合同，不复制行为、默认值或可变事实；
- focused tests 按 capability 或 owner 形成可预测拓扑，跨 owner invariant 由明确
  sentinel 或 direction guard 保护；
- 只在 ownership、change locality 或依赖方向确实更清晰时分包或拆文件；不得为了
  指标拆散一个必须共同维护 invariant 的 owner。

若稳定任务无法沿这些入口找到 owner、call chain 或测试，应在有边界的
transaction/campaign 中修正代码结构或正式合同的可发现性缺口。

## 4. 读取锥纪律

1. 先读当前路径适用的 `AGENTS.md`，再用 `focus_nav.py list` / `show` 查询最接近
   的 reviewed capability。命中结果只是读取假设，不是 ownership 证明。
   例如 `python scripts/focus_nav.py list --under mobile` 从当前引用列出涉及移动端的能力，
   `python scripts/focus_nav.py show <能力>` 展示其实现、合同和验证入口。
2. 首轮只读命中项中的入口、实现、合同和适用于本次改动的验证引用，先确定本任务
   涉及的事实类型、authority 和外部 effect。
3. 只有出现以下证据时才扩展一跳：调用或 import 跨出当前边界；同一 mutable
   fact 或 effect 被另一 owner 读写；正式合同指向上位合同；失败测试或 guard
   指向相邻模块；修改影响一个已知 public entry 或直接 consumer。
4. Python 边界优先用 `focus_nav.py module` 实时查看直接 imports/importers。
   其他语言或非 import 关系使用精确 symbol、route、event、config key 或测试名做
   窄 `rg`。每次只沿已出现的证据扩展一跳，不按目录批量预读相邻文件。
5. catalog 无命中时，从用户词汇、public entry、正式合同或失败测试开始窄搜索；
   不猜 owner，不伪造 capability ref。只有人工完成 owner、合同与验证锥复核后才
   登记新的 capability。
6. `docs/_work/` 仅供明确处于 active governance 的任务读取；普通开发不得把
   历史 ledger 当当前架构或行为证据。

当已有证据足以解释目标行为、定位唯一修改 authority 并选择回归锥时，停止扩大
读取范围。目录大小或“也许相关”本身不是扩锥证据。

## 5. 修改与导航影响闭环

编辑前，明确本次 change cone 中的正式合同、production owner、public entry、
直接 consumer、focused tests、sentinels、方向 guard 和受影响平台的验收步骤。修改应留在这个锥内；
只有第 4 节的证据触发条件成立时才扩大。

出现以下任一变化时，在同一笔变更中复核受影响的 capability refs。
仅当定位或验证范围随之改变时编辑索引。

- entry 或 owner 的路径、symbol、职责或 effect authority 改变；
- 正式合同路径、heading、优先级或行为边界改变；
- focused-test、sentinel、平台验收入口或测试 package 拓扑改变；
- import 方向、直接 consumer 或适用 guard 改变；
- capability 被新增、合并、拆分或删除。

如果 catalog 中没有受影响 capability，可以结束 navigation-impact 复核而不新增
条目；新增项仍须满足第 4 节的人工复核要求，并对重复开发有明确价值。

提交前人工复核本笔显式 changed paths，以下实时反查可辅助复核：

```bash
python scripts/focus_nav.py paths <repo-relative-path>... [--locations]
```

工具不读取 Git，也不从路径猜 capability 或 semantic owner。它只返回当前 catalog
中精确命中的 capability、role 与 ref；pytest `::node` ref 按其基础文件匹配，
`--locations` 从当前源码解析 symbol、heading section 或 test target 的行范围。
按整份文件引用的原生代码和资源，行范围覆盖当前文件。任何
selector 无法唯一定位、或目录级 test target 没有精确行范围时，`--locations` 整次
查询 fail closed。`unmapped` 只表示没有 catalog ref 命中，不能证明没有语义影响，
也不能替代人工 navigation-impact 复核。catalog 无法载入时按第 6 节处理。

路径迁移必须原子删除旧 ref。除非正式外部合同明确要求兼容，不保留旧导航路径、
shim、宽泛 re-export 或新旧双入口。行为修复、owner extraction 与 package move
仍按各自 transaction 边界处理；导航投影随实际改变它的那笔 transaction 更新。

## 6. Stale 索引的 fail-closed 处理

路径或 symbol 仍存在，只能证明引用可解析，不能证明 owner、合同或回归锥仍然
正确。出现引用缺失、代码证据与分类冲突、owner 已迁移、测试不再覆盖目标行为，
或一个 capability 指向多条含糊路径时：

1. 停止把该 catalog 项用作证据；
2. 从正式文档、production code 和 tests 窄范围重建 change cone；
3. 在本次 transaction 中修正或删除本任务涉及的 stale refs；
4. 重新运行 catalog 校验和受影响验证锥。

不得以 stale catalog 的结论反向修改代码或合同来“适配导航”。若无关 stale ref
导致整个 catalog 无法载入，从正式合同、代码与 tests 完成人工复核并记录该限制，
不把无关修复自动扩入当前 scope。

## 7. 长期导航允许与禁止承载的内容

capability catalog 只允许 reviewed entry、owner、contract、focused-test、sentinel、guard
与可选的 `platform-check` refs。平台验收引用定位构建脚本、设备测试或操作指南中的具体章节。
多项能力共用的验收引用可在同一索引文件的 `shared-platform-checks` 中定义一次，按名称引用。
`list --under`、`show`、路径反查及验证计划读取同一份展开结果。README 和 skill 指向这些查询。

长期导航不得保存：

- 行为叙述、invariant、架构理由或产品默认值；
- branch、HEAD、计数、digest、manifest、marker 或 campaign evidence；
- 完整或传递 import/call/test graph；
- 任意 shell 命令、可变环境事实或 `docs/_work/` 引用；
- 未经 owner、合同与验证锥复核的推测性条目。

直接 Python imports/importers、changed-path 反查和 ref locations 必须从当前源码与
显式输入实时计算，不得持久化 graph、反向索引或行号。catalog 的严格 schema 与
引用校验负责阻止不允许的形状，但语义正确性仍由 change-impact review 负责。

## 8. 验证锥与完成条件

`focus_verify.py <capability>` 是 reviewed 最小验证锥，不是 transaction 或 campaign
退出门禁的替代品。实际变更还必须加入本次修改产生的直接 consumer 回归、失败
证据指向的测试、适用静态 guard、合同/文档检查，以及变更风险要求的更宽门禁。

`python scripts/focus_verify.py <能力> --dry-run` 输出的 `commands` 是自动检查。
`platform-check` 给出按受影响发布物单独执行的验收步骤，`show` 也能查看。在可用的
浏览器、模拟器或真机上验证对应的界面行为，记录实际环境。各项结果标为 `passed`、`failed`、
`not-run` 或 `blocked-by-environment`。

维护导航本身时，运行 `python scripts/focus_capabilities.py` 校验当前引用，
`python -m pytest -q tests/repo_navigation` 验证导航工具，`bash scripts/check-docs.sh` 检查文档链接和双语结构。

一笔开发 transaction 只有同时满足以下条件才完成：

- 权威合同、代码与测试对本次语义保持一致；
- 已复核受影响能力的导航引用，修正失效引用，或确认当前索引没有命中；
- 本次变更涉及的旧路径与 stale refs 归零；
- focused verification 与本 transaction 所需的更宽门禁均为绿色。

### 8.1 源码集成与发布

集成前复核工作区基线与最终差异，只提交本次负责的文件。按实际适用的
[CI 工作流](../../.github/workflows)执行本地检查。

推送后按准确的源码提交 SHA 查询 GitHub Actions，等该提交适用的运行全部成功。
失败或取消时检查日志，区分代码与外部基础设施问题，只重试已确认可安全重试的临时故障。
远端状态无法读取时如实报告。源码推送的交付凭据是提交 SHA 和对应的远端结果。

任务还包含发布时，在源码 CI 通过后继续，按产品合同核对远端发布物与来源并交付凭据。
发布请求的回执不确定时，先读回远端状态再决定是否重试。最终报告本次已验证的阶段、
仍影响交付的缺口及所需决定。[服务端制品发布](../contracts/install-artifact-delivery.zh-CN.md#6-构建与发布是两件事) · [Android 发布者流程](../../mobile/README.md#android-发布者流程)

### 8.2 收尾与跨线程交接

退出前对照请求逐阶段检查交付物，复核最终差异与外部结果。完成时报告结果、验证和剩余风险。
需要暂停、遇阻或换线程时，在回复中提供一份可直接给下一线程的摘要，按需填写下表。

| 项目 | 交接内容 |
| --- | --- |
| 任务 | 目标、非目标、授权阶段、停止条件和用户最新修正 |
| 基线与进度 | 工作区、分支、起始和当前 SHA、已完成事项、决定及理由 |
| 现场 | 既有改动、本次已提交与未提交路径、不可覆盖的工作、相关合同和测试入口 |
| 验证与外部操作 | 检查命令、环境、结果与未验证原因，运行中的任务 ID、远端回执或待查结果 |
| 接续 | 剩余工作、风险、待决问题、下一步要核实的事实与具体操作 |

普通任务和只读调查通过回复交接。明确启用跨线程治理且允许写入时，约定一个
`docs/_work/` 台账路径，在阶段完成、暂停和接管时更新同一份记录，摘要注明路径。
完成时标记关闭，将长期有效的结论归入合同、代码和测试。交接材料不保存密钥、认证链接或用户原始数据。
新线程可用 `$develop-focus 接续以下任务` 加上摘要或指定的活动台账路径进入第 1.2 节。
