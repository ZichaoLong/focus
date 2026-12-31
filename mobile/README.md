# Focus 手机客户端

Android 使用系统 WebView，HarmonyOS 使用 ArkUI Stage 工程和 ArkWeb。两端都从所选实例加载 Focus Web。对话、管理、设置、Focus 服务升级、审批和附件使用实例当前提供的实现。安装包与实例可独立升级。恢复和系统保存文件需要实例部署包含移动容器协议的 Web 版本。[移动容器合同](../docs/contracts/focus-mobile.zh-CN.md)

## 平台与兼容性

| 运行环境 | 安装与使用 |
| --- | --- |
| [Android 9 及以上](#android-构建签名与安装) | 安装 APK。系统 WebView 支持多配置时可同时保留多个实例页面，旧引擎一次打开一个实例。 |
| [HarmonyOS 原生应用](#harmonyos-构建签名与安装) | 使用 API 12 工程构建并签名 HAP。ArkWeb 按主机共享 Cookie，添加多个实例时请使用不同主机名。 |
| Android 兼容环境（如卓易通） | 在同一兼容环境内安装和更新 APK。分别检查宿主系统和兼容环境的网络、文件选择器及后台恢复行为。 |

先[配置入口](#配置入口)，再按需启用[本机离线记录](#本机离线记录)或[更新客户端和服务端](#手机上更新)。部署环境发生变化时，可按[移动端真机验收](#移动端真机验收)复测。

## 移动端开发导航

在仓库根目录列出涉及移动端的能力，包含与实例 Web 共用的能力。

```sh
python scripts/focus_nav.py list --under mobile
```

用 `python scripts/focus_nav.py show <能力>` 查看合同、实现文件、测试以及本页对应的构建和验收章节。已知文件时，可用 `python scripts/focus_nav.py paths <文件> --locations` 反查。`python scripts/focus_verify.py <能力> --dry-run` 展示自动检查及单独执行的平台验收，去掉 `--dry-run` 即可运行自动检查。[仓库职责地图](../docs/architecture/focus-design.zh-CN.md#6-仓库职责地图) · [仓库开发与验证规范](../docs/architecture/development-navigation.zh-CN.md)

## 批量更新 Focus 服务端

已是最新时只核对版本。若已有匹配且有效的准备，继续使用原操作。要重装同一版本，进入对应实例的「设置 → 服务端更新」，选择「强制重新准备」。

准备中可在安装卡片上点「取消准备」，其他安装继续进行。等到「已取消」后可以重新检查。就绪后可点「放弃已准备的更新」，核对目标并确认，释放暂存空间。取消勾选「更新」只会把这套安装排除在本次更新之外。旧服务端请点「打开实例」，从「设置 → 服务端更新」取消。

打开左侧实例抽屉，进入「管理实例 → 服务端更新」。默认沿用每套安装的渠道，也可以选择 main 或 stable。点「检查并准备全部」可检查所有入口。如果某个实例检查失败，点该行「重新检查」即可单独重试。也可以勾选一个或多个入口的「检查」，点「检查并准备所选」。其他已就绪的安装可以先确认更新。

每套安装先显示当前状态。确认「已是最新」后只显示已装版本。点「查看状态」、退出再打开或回到前台时，若安装和操作记录仍匹配，会显示「上次检查时已是最新」。要查询远端是否又有新版本，请重新检查。浏览器发起的新操作也会在手机上显示当前进度。看到其他端已准备的更新时，先点「核对更新目标」，再确认安装。

展开「操作记录」可以查看操作 ID 和旧失败，离线时也可查看「上次记录」。后续更新成功会清除手机保存的旧失败。新的失败、待核实的操作和连接问题直接显示在卡片上。

列表会合并共用一套安装的入口，显示安装版本、目标 commit 及准备进度。切回对话后，已经收到请求的服务端会继续准备。就绪安装的「更新」默认勾选，可按需取消。点「确认更新已就绪的 N 套安装」后才会逐套提交更新。更新前结束该安装下仍在运行的任务，或稍后再更新。

首次使用时，较旧的服务端要先在该实例的「设置 → 服务端更新」里升级一次。需要 Basic、SSO 或 Focus 授权时，点对应行的「打开实例」完成。网络暂断或服务重启时，回到批量页会核对原操作。已经发出但结果待核实的更新不会自动重发；退出页面时还没提交的安装可在回来后再次勾选确认。如果切换到尚未支持批量管理的旧 stable，可展开「操作记录」查看操作 ID，在该实例的更新页核对结果。手机里的 APK 仍在「关于 Focus Mobile」更新。

### 批量更新设备验收

在测试安装上添加两个指向同一安装的入口和一个独立安装。暂时断开独立安装，选择 main 并检查准备全部，核对别名只准备一次。记下就绪操作 ID，取消该行的「更新」。恢复连接后，只勾选独立安装的「检查」并点「检查并准备所选」，核对只有这套安装收到检查请求，另一套仍显示原就绪操作且「更新」未勾选。退出后重进，核验原操作，再确认选中的一套安装并核对版本。在 Android 和鸿蒙上各走一次壳内管理页。

在两套安装准备期间取消其中一套，核对只有对应操作 ID 收到取消，清理完成才显示「已取消」。检查另一套的进度和就绪结果，先保留、再确认放弃已准备的更新。断线重进后只读状态，核对取消请求未重发。确认安装阶段没有取消入口。

用测试服务让一套安装在准备时返回 git fetch 失败。退出页面后断网重开，核对「上次记录」中的原因和原 ID。联网后点「重新检查」，核对只有这套安装收到一次新的准备请求。另在浏览器发起一次检查，核对手机能跟到结束。准备或安装回执丢失时，重开页面应只读取状态。分别计数到达服务端的 HTTP 请求和更新控制器实际启动的安装，同一个已确认的操作 ID 只能启动一次安装。

保留失败操作，改由其他方式装好目标版本。重新检查后应显示「已是最新」，仅展开「操作记录」时才看到旧错误和 ID。退出重开时应显示「上次检查时已是最新」。让另一操作失败，核对新错误和重试入口可见。随后成功安装，确认旧失败已清除。

## 配置入口

1. 先连上通常用来访问实例的网络。在使用 Tailscale 的手机上手动打开它。
2. 打开 Focus，选「添加实例」，输入显示名和 HTTPS 站点根地址，例如 `https://focus.example.net`。可使用自定义端口。本地模式支持手机回环的 HTTP 地址（仅限 `127.0.0.1`、`localhost`、`[::1]`）。远端域名或 IP 必须与手机信任的 TLS 证书匹配。
3. 打开该实例。窄屏和阅读模式点顶栏的「切换实例」图标，宽屏从侧栏进入。左侧抽屉列出所有实例，当前实例带勾。点另一行直接切换，点当前行或右侧遮罩可立即收起。Android 也可在抽屉内向左滑动收起。点底部「管理实例」进入完整列表。点「返回对话」或用系统返回键可回到进入管理前的对话。若已删除该入口或更换地址，可从列表选择仍有效的实例。每行的「⋮」提供重新连接、编辑、使用 Focus 授权链接和删除。切换时直接显示目标页面。若加载较慢、旧版网页没有入口或连接失败，可点左上角的「切换实例」打开同一抽屉。在对话顶层也可用系统返回打开抽屉。更换地址会创建新的本地身份。
4. 为其他实例重复上述步骤。为独立入口使用不同的主机名，尤其是代理使用 Cookie 登录时。ArkWeb API 12 的 Cookie 存储以主机划分，此版鸿蒙端会拒绝同主机的第二个条目。Android 对支持多配置的系统 WebView 使用独立的命名配置，同一主机的不同端口也可隔离。旧引擎一次打开一个实例，继续使用各自的数据目录。
5. 有两个或更多实例时，进入「管理实例 → 调整顺序」。在 Android 上拖动左侧手柄，或点按手柄选「上移」「下移」。在鸿蒙上长按手柄后拖动。点「完成」后，本机的管理列表和实例抽屉都会记住新顺序。点「取消」或用系统返回可放弃本次调整。编辑实例保留原位，新增实例排在末尾。

| 入口已有的认证 | 手机上的操作 |
| --- | --- |
| Focus 自身授权 | 确认手机回环入口可用，在「⋮ → 使用 Focus 授权链接」粘贴与入口协议、主机和端口一致的完整 `/#token=…` 链接。会话过期后，可重新粘贴有效的[协作者链接](../docs/decisions/focus-web-external-access.zh-CN.md#41-协作者登录链接)。使用 `focusctl web open` 时需重新获取一次性链接。 |
| 可信代理或私网 ACL 放行 | 直接打开。代理继续在服务器端完成 Focus 的可信入口准入。 |
| 标准 HTTP Basic | 第一次收到匹配的挑战时，核对对话框中的站点与 realm，输入用户名密码。勾选「安全保存凭据」可在下次启动时复用。Android 使用 Keystore 加密，鸿蒙使用 Asset Store。拒绝后选择更新凭据或重新连接。 |
| 网页登录或 SSO | 在该条目的编辑界面勾选「允许跨站登录（SSO）」，在网页内完成 HTTPS 登录和回跳。仅使用 HTTP Basic 或同站网页登录的入口可以关闭此项。身份提供方须允许嵌入式浏览器。可用性还取决于 IdP 的 Cookie、二次认证和回跳策略。 |

Basic 凭据只在 HTTPS 上响应。Basic 处理适用于首页、静态资源、API 和 WebSocket 共用同一个 HTTP 保护空间的入口。客户端在配置的站点上验证标准挑战，再由引擎为同保护空间的请求完成认证。成功前不会持久保存新输入的密码。网络故障保留已保存的凭据。删除实例清除该条目的安全凭据和 Focus 页面数据。网页登录的共享 IdP 仍可以保有自己的会话。

使用已有 HTTPS 代理时只填写最终访问地址。代理到 Focus 的连接和 proxy proof 由服务器端处理。[Focus 外部访问合同](../docs/decisions/focus-web-external-access.zh-CN.md)

### 在 Android 上使用 SSH

Focus Mobile 安卓版 1.18 起可以自己建立 SSH 本地转发。原有的 HTTPS 实例、可信代理以及手工转发入口可以继续使用。手机所在网络须能直达 SSH 服务。需要 VPN 时请先连接。鸿蒙原生版仍使用现有入口。

1. 部署者为每位可信协作者运行 `focusctl web token create --name alice --ttl 30d`，安全交付完整的 `http://127.0.0.1:端口/#token=…` 链接。可用 `--no-expiry` 替换 `--ttl 30d`。此处需要可重复登录的协作者链接。`web open --no-browser` 生成的一次性链接无法用于自动恢复。[签发和单独吊销](../README.md#给可信协作者发放-ssh-登录链接)
2. 手机使用专用 SSH 密钥。请将公钥交给部署者，并确认 SSH 账户有权向链接中的部署机回环地址和端口做本地转发。账户可以与部署 Focus 的账户不同。建议用 `PermitOpen` 限制目标，并限制该密钥的其他用途。能以服务账户登录或读取其数据的人可能自行取得其他凭据。**协作者登录后可以完整操作实例。**
3. 选「管理实例 → 添加实例 → 通过 SSH 添加」。填写名称、SSH 主机、端口和用户名，从系统文件选择器导入 OpenSSH Ed25519 或 RSA 私钥。加密私钥须填写私钥口令。粘贴协作者链接，核对自动填写的部署机 Focus 端口，点「验证并保存」。
4. 通过可信渠道核对部署者提供的 SSH 主机公钥 SHA-256 指纹，确认一致再信任。保存时检查公钥登录和端口转发。回到列表打开实例时才使用协作者链接登录 Focus。手机本地端口由应用分配。若提示端口被占用，请先释放该端口再重试。

重开应用会自动连接。临时断网后前台会重试。切走实例或退到后台一段时间会释放空闲 SSH 连接。会话过期时，能安全重建的页面自动重新登录。若有待核实的操作，先确认结果再重新连接。链接被拒绝后可在「⋮ → 编辑」粘贴新链接。管理页检查更新或离线记录要求登录时，先打开对应实例。

同一入口只改名称、更换私钥或更换链接，可保留本机记录。更换主机、SSH 端口、用户名或转发目标须重新选择私钥和粘贴链接。服务使用动态端口时，建议先约定固定端口。主机指纹变化会停止连接，须重新核实后在编辑页确认。**保存新入口或更换指纹会清除旧页面、草稿和离线记录。**

应用用 Android Keystore 中的密钥加密保存导入的私钥、口令和协作者凭据，方便自动重连。请保护设备解锁权限，另行保管或清理文件选择器中的私钥原件。删除实例只清除应用内的副本。手机丢失时请同时移除服务器上的对应 SSH 公钥并吊销 Focus 链接。此功能只为 Focus 建立转发，不提供终端、SFTP、跳板机、SSH 密码登录或常驻后台服务。

## 外链和系统返回

在对话或 Markdown 文件中点击外部 HTTPS 链接，App 会在原页上方打开独立网页，顶栏显示正在访问的站点。点「‹ 回到 Focus」或按一次系统返回即可关掉整页，即使外站发生过重定向。也可点「用浏览器打开」。此功能独立于跨站登录选择。外链页使用独立的浏览数据，Android 的外站可以在外链专用目录中保留自己的登录 Cookie，鸿蒙使用 ArkWeb 临时上下文。HTML 附件预览沿用沙箱的外链限制。

文件预览内按系统返回会先关闭眼前的层。例如从 `A.md` 点开 `B.pdf`，返回一次会重读 `A.md`，再返回一次回到原对话。键盘、系统文件选择器、文件名浮层、下载表单或放大的图表在前面时，先退这一层。「×」可结束整条文件预览。原页面被回收时，按下文的线程、草稿和阅读位置记录恢复，临时文件预览历史只留在内存中。

在对话顶层，按一次系统返回键或做一次系统返回手势会打开左侧实例抽屉。要马上回到对话，可点右侧遮罩。在 Android 上也可从面板内向左拖过约三分之一宽度，或快速向左一甩。慢慢拖一小段就松手，抽屉会弹回原位。上下滑动可滚动实例列表。

用系统返回打开抽屉后，2 秒内再次使用系统返回，Focus 会退到后台。超过 2 秒再返回则回到当前对话。点图标手动打开抽屉后，按返回会直接回到对话。下次点 App 图标优先回到上次的实例。从其他应用进入或在兼容环境中运行时，系统或宿主决定退后台后显示哪个界面。要使用预览返回和完整的外链分流，请同时更新 App 和实例的 Focus Web。旧 Web 仍可使用原生网页历史，跨站登录开启时旧网页的外链也可能留在实例自己的 WebView。

## 恢复与文件

进入前台会触发现有 WebSocket 健康检查。断线时退避重连，握手后重新读取服务端状态。若原页面注册已清理，满足安全条件的可见页面会限频重新注册。被其他标签替换的身份须显式刷新。有待核验操作时，先按 Focus 提示查看结果。服务端任务继续按原生命周期运行。在「管理实例 → 保留实例页面数」可选 1 至 5 页，默认 2 页，含当前页。支持多配置的 Android WebView 和鸿蒙 ArkWeb 按使用顺序保留各实例最近一页。旧版 Android 引擎一次打开一页。展开或关闭抽屉时原页仍在线。选中另一个实例或进入管理界面，原实例才暂停 WebSocket、状态轮询和重试。切回后重新握手并核对服务端状态。超出容量或调低上限时先释放最久未访问的页。页面被淘汰、系统回收内存、网页未确认暂停或手动「重新连接」后，下次打开会重建。

在「设置 → 运行时」可以调整「重启后保留已打开的线程」。默认开启，同一实例的手机和电脑共享打开列表。服务重启后，各客户端在使用时恢复自己上次查看的线程，其他线程等到选中才加载。关闭选项只影响后续重启。首次从旧版本升级时，需要手动重新打开此前的线程。遇到可能自动继续执行的目标，先显示历史，确认后再恢复实时连接。

每个实例可恢复上次已确认的线程、阅读或普通模式、文字草稿和可验证的历史消息位置。共享 Web 在引擎支持时使用 IndexedDB 的严格落盘事务保留这些显示数据，沿用既有草稿清理策略。升级各实例提供的 Focus Web 后才会提供新的切换入口和模式恢复。离线期间可以看到仍在内存里的页面。Android 1.10 配合新版实例 Web，冷启动可在普通聊天界面接着读已保存的消息，联网后自动接续。点「查看离线副本」也可进入本机记录的专用阅读器。历史内容已删除、服务器拒绝打开线程或用户另选了位置时，按服务器当前结果显示。结果未知的 prompt 使用既有定位记录查询，审批、回答、中断和其他业务操作由原有处理流程核验。选中的附件和提交权限仍属于原 writer。Tailscale、SSH 或代理恢复连通后，页面才有条件接续。

在实例的 Web 设置中，「每个实例记住的最近线程数」可选 5、10、20，默认 10。每个位置只保存消息标识、偏移和阅读或普通模式。切回线程先确认服务端状态，分页对话直接读取锚点附近的一页；原消息已删除时回到最新页。沿用同一浏览器标签刷新可恢复书签，App 重建页面也可恢复。Android 已保存的消息可先从本机读取，首次打开和遇到未保存的历史位置时仍需联网。草稿按原有清理策略管理，调低书签上限只淘汰阅读记录。

同一轮连续的工具调用摘要从第一条起收在一个组头内，显示数量、运行状态和失败数。点击组头展开后，新调用会留在已展开的组里。来回切线程、浏览器标签或尚在内存的实例时可保留手动选择；页面刷新或回收后重新默认折叠。

普通模式和阅读模式中，点「最新消息」会先向当前实例确认最新内容，并尽量保留已经读过的连续上下文。若折叠工具后仍有大片空白，页面会尝试补足一屏。在 App 里切回原本跟随最新消息的实例，会等连接握手、最新页和对话区布局就绪后判断。若切回时窗口较小，窗口变大后会再看一次；若连接再次握手或补页位置临时过期，会按新确认的位置继续。每次补屏最多三次请求，成功响应单次最多 128 KiB、合计最多 256 KiB。整体重同步替掉先前可读的正文时，从新确认的分页位置恢复这一屏。切走前正在读历史消息时，切回来仍定位到那条消息。工具调用连续很多页时仍可能只显示一个组头，可用滚轮、滑动或「加载更早消息」继续向前翻。此项改动随各实例的 Focus Web 更新。

附件由系统文件选择器交给现有上传入口。下载使用 Web 中「另存为」，选择系统目标后，Web 用当前会话读取内容，原生分块暂存并写入目标。可在预览里查看文本、图片、PDF 等已有格式。HTML 预览保留现有沙箱。Web 不向外部网页提供原生文件桥接。

从会话菜单选「打印或保存 PDF」，选择轮次和内容后点「打开预览」。在「打印预览」里可编辑文档标题并点「打印」。若系统明确拒绝，会立即显示原因。若一直留在预览，约三秒后会提示当前环境可能不支持系统打印，可点「试试下载 PDF」。选择保存位置即可继续，同一实例的服务器会显示进度、实际使用的排版方式及已检测到的字体或内容问题。实例需更新到支持服务器 PDF 的共享 Web。「返回对话」回到原线程。

## 手机上更新

**更新当前机器的 Focus 服务**。打开会话设置 → 服务端更新，选 main（也可指定 commit）或 stable 并准备。就绪后点「应用更新并重启」，核对实例、主机、目标和提交，再确认。在同一页展开「关于 Focus Web」可查看版本和后端身份。服务端会检查完整的 operation ID 和运行状态，停服影响该机的全部 Focus 实例。响应丢失时重新读取该操作的状态。页面仍显示可选取、复制的完整 ID，供诊断使用。

**更新 Android App**。首次安装或从 1.1 升级，可用手机或电脑打开 [Android main 清单](https://github.com/ZichaoLong/focus-mobile-dist/blob/main/channels/main.json)，从同一仓库的 `android/<sha256>.apk` 下载并覆盖安装。已有新壳后，将所用实例也更新到支持移动分发的 Focus，然后从「切换实例 → 关于 Focus Mobile」选 main 或 stable，点「检查客户端更新」。检查时会显示实例正在准备安装包。下载时会显示手机已写入的大小、总大小和百分比，传输结束后校验安装包。点「下载安装」后按系统提示允许该来源并确认覆盖安装；也可点「另存 APK」，用系统文件选择器保存已验证的文件，再交给安装器打开。相同内容显示已安装，低于已装版本号的渠道只显示状态。渠道还未首次发布时会提示暂无版本。

部署机器需要能用 Git 读取移动分发仓库。默认地址为 `https://github.com/ZichaoLong/focus-mobile-dist.git`。服务账户可沿用其 Git 代理、凭据助手或 SSH 配置。fork 的运营者在启动 Focus 服务的环境中设置 `FOCUS_MOBILE_DIST_URL` 为自己的 HTTPS 或 SSH Git URL 后重启服务。该设置与 Web 的「Git 更新源」独立。分发仓库有一个 `main` 分支，`channels/main.json` 和 `channels/stable.json` 可指向同一或不同的 APK。各源的清单与安装包保存在 `<FOCUS_DATA_ROOT>/mobile-updates/<源地址哈希>/`。只在用户检查时联网；源暂时不可达时显示上次校验时间。普通用户的 Focus 机器和手机均无需 Android SDK 或发布密钥。

检查更新时会自动回收临时目录和过期缓存。两个渠道各自当前使用的 APK 会保留，被替换或撤回的包再保留七天，供已选好版本的手机完成下载。

### Android 客户端更新验收

在专用测试实例和 Android 模拟器或手机上，以测试签名安装前一版，从测试分发源提供签名兼容的新包。分别走「另存 APK」和系统覆盖安装，核对文件摘要、安装版本及原实例数据。使用不同签名的测试包时，核对安装请求被拒绝。分发源配置见上节。

## Android 构建、签名与安装

需要 Node.js 22、Web 构建依赖（在 `web` 下执行 `npm ci`）、Python 3、带 `javac` 和 `keytool` 的 JDK（建议 17 或更新）、Android SDK Platform 35、Build Tools 35.0.0 和 Platform Tools。使用 Android Studio 的 SDK Manager 或已配置的命令行工具安装上述组件。

```sh
sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0"
python mobile/android/build.py --sdk "$ANDROID_HOME"
adb install -r mobile/android/build/focus-debug.apk
```

首次构建下载 Google Maven 的 AndroidX WebKit 1.12.1 和 Maven Central 的 JSch 2.28.10、Bouncy Castle bcprov-jdk18on 1.87。构建脚本校验每个文件的 SHA-256，APK 包含对应许可文本。离线构建可传 `--webkit-aar /path/to/webkit-1.12.1.aar`，并将 `jsch-2.28.10.jar`、`bcprov-jdk18on-1.87.jar` 放入 `mobile/android/build/`。

输出 `mobile/android/build/focus-debug.apk`，支持 Android 9（API 28）及以上。也可把该 APK 下载到手机，通过系统安装器打开并按系统提示允许此下载来源。首次构建在本用户的 `.android/debug.keystore` 生成调试密钥。覆盖升级需使用已安装应用认可的签名或轮换链。独立发布时使用自己的密钥签署已对齐的 APK，口令由工具交互读取。

```sh
python mobile/android/build.py --sdk "$ANDROID_HOME" --unsigned
"$ANDROID_HOME/build-tools/35.0.0/apksigner" sign --ks /path/to/release.jks --out focus-release.apk mobile/android/build/focus-unsigned.apk
"$ANDROID_HOME/build-tools/35.0.0/apksigner" verify --verbose focus-release.apk
```

使用相同包名和签名覆盖安装可保留现有实例和 Keystore 凭据。首次升级到多配置时，App 用本地空页面按原站点迁移 Focus 的草稿、恢复记录和根地址 Cookie，临时副本加密并在导入成功后删除。迁移遇到当前引擎不接受的数据时，会继续使用原有目录。已启用网页登录的旧条目沿用原配置，以保留 IdP 会话，切换时冷恢复。若已有命名配置后系统 WebView 被降级到不支持该能力的版本，恢复兼容的系统 WebView 即可重新使用原数据。

### Android 发布者流程

源代码在 Focus 仓库。正式 APK 和两份渠道清单在独立分发仓库的 Git 中跟踪。每次客户端发版才写入分发仓库。服务端源码提交、服务端 stable Release、Android main 和 Android stable 各自发布。仓库管理者可用以下方式发布。

1. 推送目标源码并确认准确提交的 CI 通过。用干净的 Android 源码构建已对齐的 unsigned APK，内嵌完整源码提交。用安全保存的发布密钥和 apksigner 签名。保留密钥、口令以及已有的轮换链，并保存可恢复的异地备份。
2. 校验包名、版本和预期的证书指纹。官方包名为 `org.focus.mobile`。Android 1.2 起的正式证书 SHA-256 为 `823ff9afe9baad124cbb73cb223cfa1dc18478a07158b7be039b99e0fed66dd4`。由以前的 `c58399d84703f71170c280c618e5c3bc6a618b03a593ff5bb9fd9aa86ffe8966` 签名的 1.1 用签名轮换链在 Android 9+ 覆盖升级。签名兼容仍由设备安装器最终裁决。
3. 在项目根运行发布工具。下面环境变量分别指定可推送的分发仓库、预期公钥证书指纹和通过 CI 的 40 位源码提交。工具在一个 Git 提交写入 APK 和渠道清单，然后独立读取远端字节、重验签名。固定分发提交的文件链接可长期下载。新的浅克隆只需当前渠道使用的包。

```sh
python scripts/publish_android.py --channel main --repository "$DIST_GIT" \
  --sdk "$ANDROID_HOME" --apk mobile/android/build/focus-release.apk \
  --certificate-sha256 "$CERT_SHA256" --source-revision "$SOURCE_COMMIT"

# 独立决定发布 stable 时，可晋升已验证的 main，无需重签或重建。
python scripts/publish_android.py --channel stable --promote-main --repository "$DIST_GIT" \
  --sdk "$ANDROID_HOME" --certificate-sha256 "$CERT_SHA256" --source-revision "$SOURCE_COMMIT"
```

发布回执包含渠道、源码提交、分发提交、固定到分发提交的 APK 下载链接，以及读回的 APK SHA-256 和签名证书 SHA-256。

维护官方的轮换签名时，给 apksigner 传已有的 `--lineage` 和 `--rotation-min-sdk-version 28`，使用正式密钥作为当前签名者。仅使用当前私钥签这一 API 28+ APK 时启用 v3、关闭 v1/v2。首次独立发布的 fork 可从第一次分发起使用自有包名或签名、分发仓库和证书指纹。不同签名使用独立包名可与官方安装并存。使用官方客户端的用户始终可以从自己的 Focus 服务获取官方签名包。

## HarmonyOS 构建、签名与安装

1. 在支持的 Windows 或 macOS 开发机安装 DevEco Studio 和 HarmonyOS SDK，打开 `mobile/harmony` 所在的工程根目录。工程使用 Stage、API 12、包名 `org.focus.mobile`。选择配有此 SDK 的 DevEco 工具链。模拟器还需要相应镜像和虚拟化支持。[DevEco Studio](https://developer.huawei.com/consumer/cn/deveco-studio/)
2. 在 **Project Structure → Signing Configs** 为 default 产品配置签名。可使用 DevEco 的自动签名，或选择自己的调试密钥、证书和包含目标设备的调试 profile。证书、包名、设备范围须匹配。保留签名文件在开发者自己的环境。
3. 选择 entry/default 的 debug 构建，执行 **Build Hap(s)**。已配置 DevEco 命令行环境时可在工程根执行 `hvigorw --mode module -p product=default -p module=entry@default assembleHap`。签名成功后通常输出 `entry/build/default/outputs/default/entry-default-signed.hap`。同目录的 `*-unsigned.hap` 可用于检查包内容。
4. DevEco **Run** 可安装到已连接的模拟器或具备调试安装条件的手机。命令行使用 `hdc list targets`，再执行 `hdc -t <目标标识> install -r <已签名HAP路径>`。商用设备对发行和调试安装分别有签名、profile 及系统安装渠道要求。只把调试 HAP 下载到手机，不能保证系统文件管理器允许安装。要走免调试的下载分发，需要对应的发布签名及系统接受的分发渠道。

模拟器运行真正的 ArkWeb，可以检查登录、文件选择器和界面。Windows/macOS 虚拟机可以承担源码编译和签名。运行内层设备模拟器还取决于宿主的虚拟化支持。开发机、模拟器和真机的网络路由可能不同。涉及 VPN 或兼容环境时，请在目标应用内做[通路检查](#鸿蒙原生应用通路检查)。

## Linux 上的公开 SDK 编译检查

安装 Node 22、JDK、公开 OpenHarmony 5.0 API 12 Linux SDK 和 Hvigor。SDK 根目录下需有 `12/{ets,js,native,toolchains}`。以下命令在隔离的工具目录安装官方 Hvigor。已有工具链时可以直接传入对应的 `node_modules`。

```sh
npm install --prefix /path/to/focus-hvigor --registry=https://repo.harmonyos.com/npm/ @ohos/hvigor@5.2.2 @ohos/hvigor-ohos-plugin@5.2.2
python mobile/harmony/verify_openharmony.py --sdk /path/to/openharmony-sdk --modules /path/to/focus-hvigor/node_modules
```

脚本复制同一份 ArkTS、页面和资源，以公开 SDK 的 `OpenHarmony/default` 设备类型执行资源编译、ArkTS 编译、SysCap 检查和 HAP 打包，校验 `ets/modules.abc`。产物为 `mobile/harmony/build/focus-openharmony-api12-unsigned.hap`。商用 HarmonyOS 设备安装需要按上文完成签名并核对分发条件。

## 移动端真机验收

在目标设备安装待测 APK 或已签名的 HAP，使用实际部署的网络访问测试实例。原生应用和兼容环境中的 APK 分别验收。首次连接后发送一条测试消息，在另一端核对同一线程收到的内容。

验收结果可随对应版本的提交或测试报告保存。注明客户端和实例 Web 的版本、系统和网页引擎版本、运行环境、复现步骤及预期与实际结果。仅在问题与特定机型相关时补充型号，省略个人信息、凭据和授权链接。

| 操作 | 检查要点 |
| --- | --- |
| 给两个入口保存不同密码，分别在同名线程写不同草稿，切换并关闭 App 后重新打开 | 当前线程、草稿和访问权限随实例恢复。无外层认证的入口直接进入。 |
| 在有历史的线程上滚到中段，输入草稿，短暂和较长时间锁屏、切后台，再解锁 | 页面可读、可继续输入。观察原消息位置及新事件，记录是否弹窗或需要刷新。折叠与展开屏幕各测一次。 |
| 暂时断开并恢复手机访问测试实例使用的网络或 VPN | 断网阶段保留现场，连通后重新确认最新服务端状态。 |
| 在有维护窗口的测试环境暂时停用上游转发，或重启测试 Focus，保持客户端打开 | 观察 5xx、重连、重新注册和原线程恢复。转发由原部署恢复。 |
| 在测试入口更改 Basic 密码，并单独使 Focus 会话过期 | 拒绝的密码进入更新入口，错误密码不会循环弹窗。Focus 授权过期使用 Focus 原有入口。 |
| 在服务端可能已接收 prompt 或审批后断网 | 用线程、待处理请求、mutation result 等服务端证据核对，若无法确认，保留结果未知。检查是否发生重复请求或中断了其他任务。 |
| 打开含多组连续工具调用的长线程，在阅读模式下跟随最新消息，切换实例再切回。随后上翻到一条旧消息，重复切换 | 跟随最新消息时若折叠后不足一屏，检查能否补入可用的历史内容。阅读旧消息时核对原消息和阅读位置，切换窗口大小后再检查。 |
| 在两个入口各打开线程，接收流式更新，选择并上传文件，再预览和另存较大文件 | 核对两端文件内容、传输完成状态和保存位置。取消选择、暂离 App、外链和 HTML 预览也各检查一次。 |
| 使用已有网页登录入口，同时在普通浏览器打开 Focus | 验证自己的 IdP 流程、旧版 Web 与无桥接浏览器的实际表现。 |

### 系统返回真机验收

在一个实例的嵌套文件预览里点外链，用系统返回依次关掉外链、退回上一文件、回到对话。切换到第二个实例，分别试手动打开抽屉后返回、从对话顶层连续两次返回并重开。记录每一步的落点、键盘或预览是否只退一层、重开后选中的实例。设备同时支持系统按键和手势导航时，两种方式各测一次。

### 鸿蒙原生应用通路检查

VPN 在 Android 兼容环境内连通时，原生 ArkWeb 可能使用不同的路由。可在安装了已签名 HAP 的设备上逐个检查 HTTPS 入口。

1. 进入「管理实例 → ⋮ → 通路检查」。检查页在同一应用内使用临时 ArkWeb 上下文访问 `/focus-connect.txt`，不会提交 Basic 凭据。
2. 核对页面中的 Focus 字样或预期的 HTTP 认证挑战。若超时或出现 TLS 错误，记录错误码，并用系统浏览器在同一网络下访问同一地址。
3. 回到实例列表打开完整客户端，验证登录、API、WebSocket 和文件传输。在折叠屏设备上分别检查折叠和展开布局。

## 在隔离环境复现 Android 网络检查

`mobile/tests/emulator_gateway.py` 创建三个监听 loopback 的真实 WebGateway，其中两个经临时 HTTPS 代理访问，第三个使用 Focus 本地授权，业务后端使用仓库的测试 harness。Android 模拟器通过 `10.0.2.2` 访问。需要系统可执行的 Caddy、OpenSSL、安装好仓库依赖的 Python 和已经构建的 Web。以下命令在仓库根运行，使用单独的测试目录。

```sh
(cd web && npm ci && npm run build)
lab=$(mktemp -d)
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$lab/ca.key" -out "$lab/ca.pem" -subj "/CN=Focus temporary test CA" -addext "basicConstraints=critical,CA:TRUE"
openssl req -new -newkey rsa:2048 -nodes -keyout "$lab/server.key" -out "$lab/server.csr" -subj "/CN=10.0.2.2"
echo "subjectAltName=IP:10.0.2.2" > "$lab/extensions"
openssl x509 -req -in "$lab/server.csr" -CA "$lab/ca.pem" -CAkey "$lab/ca.key" -CAcreateserial -days 2 -extfile "$lab/extensions" -out "$lab/server.pem"
python mobile/android/build.py --sdk "$ANDROID_HOME" --debug-ca "$lab/ca.pem"
adb install -r mobile/android/build/focus-debug-test-ca.apk
.venv/bin/python mobile/tests/emulator_gateway.py "$lab"
```

在该目录的 `instances.json` 读取两个临时地址和第一个入口的临时测试密码，用户名为 `tester`。第二个入口由测试代理放行。第三个条目用于本地模式测试，可用 `adb reverse tcp:<第三个条目的端口> tcp:<同一端口>` 建立模拟器回环通路，再通过 App 的「使用 Focus 授权链接」打开测试目录的 `local-link.txt`。每次重启测试服务会生成新的一次性链接。测试包有不同的 Android 包名和专用信任锚。系统选择器保存 Demo 线程里的 `sample.txt` 后可与测试目录中的文件比较 SHA-256。退出测试进程即可关闭测试入口。

### Android SSH 验收

使用上面的隔离网关，在启动 `emulator_gateway.py` 时增加 `--ssh --session-lifetime 60`。专用测试目录的 `ssh-link.txt` 包含一小时有效的协作者链接。仅在隔离环境开一个独立的回环 SSH 服务，使用临时主机密钥，只允许临时公钥登录和转发到该链接的回环端口。在专用模拟器安装经过 R8 压缩的 test-CA APK，按[配置说明](#在-android-上使用-ssh)连接 `10.0.2.2` 上的测试 SSH 服务。先核对主机指纹，使用带口令的 Ed25519 私钥和临时链接。打开实例后运行以下命令。

```sh
.venv/bin/python mobile/tests/android_webview_smoke.py --ssh --serial emulator-5554 --wait-session-expiry --cycle-network "$lab"
```

脚本检查页面、WebSocket、草稿、进程重启、会话到期和断网恢复。它会临时切换模拟器飞行模式。再用 RSA 私钥重复登录。测试拒绝错误口令、主机指纹变化、转发被禁、手机端口被占用、链接过期和单独吊销。核对未登录客户端直接访问该回环入口的 `/api/meta` 得到 401，切换到另一个实例可以独立使用。

检查编辑、删除、离线记录和更新状态。使用默认的会话时长测试附件上传和下载。在系统文件选择器停留超过 30 秒，返回后核对只发起一次传输，下载文件与原文件的 SHA-256 相同。完成后清理模拟器和临时文件。

完成构建后，可用 JDK 17 和 OpenSSH 的 `ssh-keygen` 在 Linux / macOS 上单独检查链接、私钥、端口与 Cookie 规则。

```sh
out=$(mktemp -d)
src=mobile/android/src/org/focus/mobile
javac -encoding UTF-8 -cp 'mobile/android/build/*' -d "$out" "$src"/SshTarget.java "$src"/SshTransport.java "$src"/SshBootstrap.java mobile/tests/SshTransportTest.java
java -cp "$out:mobile/android/build/*" org.focus.mobile.SshTransportTest
```

### Android 打印重试验收

在 Android 15 userdebug 专用模拟器中打开上节隔离网关的第二个 HTTPS 入口，保持竖屏普通模式。用 `adb -s emulator-5554 root` 允许测试临时切换用户的系统打印限制。

```sh
.venv/bin/python mobile/tests/android_print_smoke.py "$lab" --serial emulator-5554
```

脚本在打开的问答预览中临时禁止系统打印，验证失败提示、系统文件选择器和服务端 PDF 的实际正文。恢复权限后，用系统打印面板保存同一份问答并再次提取文字。模拟器的文件选择器应使用本机共享存储。也可使用隔离网关的回环授权入口，经 adb reverse 转发后给脚本加 `--loopback`。

### Android 模拟器验证返回和外链

按上节准备隔离网关，启动时加 `--navigation` 以提供跨站跳转夹具。在专用测试 APK 中添加前两个 HTTPS 入口并完成首次登录后执行：

```sh
.venv/bin/python mobile/tests/android_navigation_smoke.py "$lab" --adb /path/to/adb --serial emulator-5588
```

脚本使用 Android 系统返回键、实际 WebView 链接、独立 HTTPS 外站和一次测试身份页回跳。模拟器已开启手势导航时，加 `--edge-gesture` 可用系统边缘侧滑运行相同场景。除文件逐层返回、外站 Cookie 和凭据隔离外，也检查从另一实例行上慢拖、快甩，点遮罩或当前行回到原对话，连续系统返回退后台和重开。要验证列表实际滚动，可在这两个测试实例之后再添加条目，直至抽屉超过一屏。

### Android 实例排序验收

按上文准备隔离网关和测试 APK，使用能在竖屏同时显示四行的专用模拟器。以下命令会清空模拟器上的 `org.focus.mobile.testca` 数据，并写入四个测试实例。使用默认的第二个 HTTPS 入口打开对话，SSH 条目只用来校验配置保留。

```sh
.venv/bin/python mobile/tests/android_order_smoke.py "$lab" --adb /path/to/adb --serial emulator-5588
```

脚本检查点按手柄、跨行拖动、取消、系统返回和保存。返回对话时核对原文档和草稿，重启进程后核对当前实例、草稿、抽屉和管理页的顺序。另可手动添加条目至列表超过一屏，拖动手柄到上下边缘并停留，确认能连续滚动到目标位置。

### 连接恢复和实例切换验收

如需复现 SSH 中断，在上述夹具命令后加 `--basic-forward-port <临时转发监听端口>`。启动后，夹具把 Basic 入口的 Focus 后端端口写入 `$lab/forward-target.txt`。在隔离的 SSH 测试环境中，把本地转发监听端口连到该后端的回环地址。仅停用并重启这条测试转发，即可观察代理返回 502 和恢复后的 WebSocket 握手。

在已完成首次登录的 Android 模拟器保持待测实例打开，运行以下脚本可观察静态资源、注册、meta、WebSocket 101/hello，并验证系统 Home、模拟器息屏唤醒和强制停止后的线程及文字草稿。脚本只接受模拟器、测试包名和上述临时入口，会在 Demo 线程填写一条测试草稿。测试第二个入口时先切换实例再指定 `--entry 1`。

```sh
.venv/bin/python mobile/tests/android_webview_smoke.py --serial emulator-5554 --entry 0 "$lab"
```

检查 5 页容量时，用 `--https-count 6` 启动隔离网关，先在测试壳中完成第一个入口的 Basic 登录（加了 `--second-basic` 时还需登录第二个）。运行下列命令。脚本仅使用指定的专用模拟器和测试包，添加缺少的测试入口，测量宿主与 renderer 的 PSS，验证管理返回、调低上限和冷恢复。

```sh
.venv/bin/python mobile/tests/android_page_retention.py "$lab" --serial emulator-5584
```

在专用模拟器的飞行模式关闭时，可给 `android_webview_smoke.py` 的 HTTPS 入口测试加上 `--cycle-network`。脚本切换飞行模式、临时关闭 Wi-Fi，确认断网期间 HTTPS 无法读取，恢复原网络设置后检查同一页面的 WebSocket 握手。想复现会话过期，可在启动服务夹具时加 `--session-lifetime 60`，在 `android_webview_smoke.py` 命令中加 `--wait-session-expiry`。服务夹具还可加 `--second-basic`，为第二个 HTTPS 入口设置独立密码，适合用同一主机的两个端口测试 Android 凭据隔离。

为两个 HTTPS 入口分别完成首次登录并选中第一个实例后，用下列命令验证热切换和进程回收。若已配置第三个模拟器回环入口，可加 `--third-origin http://127.0.0.1:<该端口>` 验证淘汰和冷恢复。脚本先检查旧网页延迟出现的原生入口与页面接手后的可用高度，再从顶栏或侧栏进入实例抽屉，观察两个 document 的标识、真实 WebSocket 握手和关闭、POST、草稿及历史消息相对位置。

```sh
.venv/bin/python mobile/tests/android_tabs_smoke.py --serial emulator-5554 "$lab"
```

JDK 可独立运行 Android 的站点、端口和 Basic realm 策略测试。

```sh
out=$(mktemp -d)
javac -d "$out" mobile/android/src/org/focus/mobile/Site.java mobile/tests/SitePolicyTest.java
java -cp "$out" org.focus.mobile.SitePolicyTest
```

## 后续范围

推送服务、设备登记与撤销、通知分类及权限、无人值守更新、鸿蒙 App 内分发和应用商店发布独立交付。服务端升级仍走 Focus Web 当前的管理流程。

## 本机离线记录

将需要保存的实例更新到支持 `records-v1` 的 Focus 服务端，并安装 Focus Mobile 1.7 或更新版本。在「管理实例 → 本机离线记录」选择实例，打开「自动保存正在浏览的线程」，再在线打开想保存的线程。也可以点会话标题，从会话选择器进入本机记录。实例各自设置。可验证分页的线程会由近到远补齐，离开实例或 App 时暂停。「部分已保存」和「已完整保存至…」显示本地副本的进度。

Android 1.10 起会在收到消息页时保存这一页。下次打开线程，聊天界面先显示上次阅读位置附近的消息，同时连接实例取得新消息。上翻优先使用已保存的页，补齐更多历史在前台空闲时进行。

Android 1.11 配合支持 `conversation-layout` 的实例 Web，本机首屏沿用该实例的主题、字号、语言和线程阅读模式。普通模式下，输入区先占位，连上后恢复原草稿和编辑。正在翻看一条长回复时，联网后从原段落接着读。手机顶栏提示连接状态。点会话标题，再点「查看离线副本」可打开专用阅读器。升级前保存的线程仍可打开，在线访问一次后会记住新版显示设置。

停留在专用阅读器时，在线页继续重连。工具组以计数行显示。点击计数会保留展开意图，网络恢复、Focus 会话有效且位置核验成功时在原处显示调用摘要。再点击一条才读取完整内容。重启 Focus 可能换发新会话，此时 App 会重新保存当前获准读取的内容。公式、媒体和交互图表可回到在线对话查看。

点「选择要清理的离线记录」查看折叠分组和已选数量。已归档、已确认删除和服务端已找不到的记录默认勾选；仅关闭、长期未读和待核实记录可逐条勾选。收起分组会保留选择。当前在读记录可在「全部记录」中手动勾选。管理页可切到所有实例。锁定记录仅显示汇总。支持元数据核对的 Focus 服务端可找出经其他工具移除的线程，旧服务端仍可按本机已有状态清理。清理仅删除本机副本和离线阅读位置。[本机离线记录合同](../docs/contracts/focus-mobile.zh-CN.md#本机离线记录)

### 离线记录真机验收

1. 选两个认证设置不同的测试实例，分别保存含中间回复和多组工具调用的长线程，留下不同的草稿。使用测试数据时，可让两个实例使用相同的线程 ID 和不同的正文，便于检查数据隔离。
2. 等到显示已完整保存，打开「查看离线副本」并记下阅读位置。断网后从系统强制停止 App，重开离线副本，检查阅读位置，向前翻到从未在线翻过的开头。切换实例，核对各自的正文。
3. 离线点开一组工具调用，再改选另一组或收起。恢复网络，核对展开的组与最后一次选择一致，点击单条调用检查详情。回到在线对话，检查各实例的草稿。
4. 在支持本机首屏的 Android 客户端，断网后从另一端向同一线程发送消息。手机停留在旧消息中段时恢复网络，确认阅读位置稳定，跳到最新消息后新增回复只出现一次。
5. 分别测试锁屏唤醒、修改 Basic 密码和服务重启。离线删除一个线程的副本，切回先前停放的页面，核对已删记录没有被旧页面重新写入，另一实例的副本仍可阅读。

### 离线记录模拟器验收

自动验收覆盖普通和阅读模式。先用深色主题和 17px 字号打开带中英文长段落的会话并留下草稿，强停、断网后重新打开，从段落中间读三秒，再恢复网络。逐行比较交接前后的文字矩形及消息视口，核对草稿和输入权限。

Android 自动验收使用独立模拟器和短期测试 CA。按[隔离网关步骤](#在隔离环境复现-android-网络检查)准备测试证书、安装匹配的 test-CA APK 并构建 Web。在仓库根分两个终端运行以下命令，两边的 `lab` 指向同一测试目录。脚本会重置专用模拟器内的测试 App，并切换该模拟器的飞行模式。

```sh
.venv/bin/python mobile/tests/emulator_gateway.py "$lab" --records
.venv/bin/python mobile/tests/android_records_smoke.py --lab "$lab" --serial emulator-5594
```
