<div align="center">

# 🔔 dsh-notify

**DeepSeek Harness 通用通知插件** — 新会话 / 待审批 / 任务完成 / 任务中断，一个都不错过；可选 QQ 机器人通道（默认关闭）。

![Version](https://img.shields.io/badge/version-0.9.2-4c7ef3?style=flat-square)
![Platform](https://img.shields.io/badge/platform-Windows%2010%2B%20%7C%20macOS-0078d6?style=flat-square)
![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)
![Runtime](https://img.shields.io/badge/runtime-DSH%20Web%20GUI-ff6b6b?style=flat-square)
![DSH](https://img.shields.io/badge/DSH-%E2%89%A50.1.7--rc.2-blueviolet?style=flat-square)
![Dependencies](https://img.shields.io/badge/dependencies-zero%20extra-9cf?style=flat-square)

</div>

---

## ✨ 特性

| | | |
|---|---|---|
| 🔔 **应用内通知**<br>焦点在 DSH 时，右上角弹出 Telegram 风格 Toast 并播放提示音 | 🪟 **Windows 原生通知**<br>焦点离开 DSH 时，由系统通知中心弹出并发出提示音（PowerShell + WinRT，无需管理员） | 🍎 **macOS 原生通知**<br>焦点离开 DSH 时，由 macOS 通知中心弹出（osascript，零依赖） |
| 🎛️ **设置面板**<br>Web UI 设置 → 通知：总开关、通道开关、场景开关 | 📋 **通知日志**<br>记录内容 + 本地时区时间（如 `GMT+8`），最多 100 条 | 🚀 **重启不刷屏**<br>首次加载仅播种基线，历史状态不会重复补通知 |
| 🤖 **子代理静音**<br>子代理会话不产生「新会话」「任务完成」通知，fan-out 工作流不会刷屏 | 📉 **任务订阅有界**<br>只订阅可能还有任务在跑的会话，不给全部历史会话开流 | ⚖️ **按需降级**<br>可选服务缺失时只关掉对应功能，插件本身永远能加载 |
| 💬 **QQ 机器人通道**<br>可选、默认关闭；开启后所有通知同时推送到 QQ 群聊 / 私聊 / 频道 | 🔐 **AppSecret 不落页面**<br>AppSecret 标记为 secret 只存本机，客户端不回显也拿不到明文 | 🎯 **任务结束直推**<br>任务完成 / 中断由服务端直接推 QQ，网页关着也能收到 |
| 🕒 **三通道正文一致**<br>应用内 / 系统原生 / QQ 共用同一份标题与带本地时间戳的正文 | 📝 **QQ 附带 AI 输出**<br>可选项，任务完成时在 QQ 消息末尾附带 AI 最终输出（默认关闭） | |
| 🔔 **完整提示音**<br>修复提示音只「滴」一声就没的截断问题，完整播完；内置 8 个合成音效可选 | 🎧 **试听 + 自定义导入**<br>设置页直接试听；可导入自己的音频（MP3 / OGG / WAV / AAC / FLAC / WMA / AIFF 等） | |

> 原生通知**只负责提醒**，不做点击回调 / 一键审批 / 带回前台（已移除 wscript + VBS 激活链路，避免被 360 等安全软件误报为木马）。待审批请回到 DSH 界面，在应用内通知或审批面板中处理。

## 🚀 快速开始

### 打包安装

```powershell
# 在项目目录下打包（默认输出到本项目的 dist/ 目录）
npm run build
# 或：pnpm pack --pack-destination dist

# 安装到 DSH profile（新版桌面端是 desktop，旧版 Web 是 web）
dsh plugin --profile desktop add dist/having5548-dsh-notify-0.9.2.tgz
```

安装完成后**重启 DSH Web GUI** 生效（重启会中断当前会话，请先保存手头任务）。

### 使用

- 打开 **设置 → 通知** 管理开关、测试通知、查看日志
- 什么都不用配置即可开箱即用：**前台后台都会响提示音**——焦点在内时弹应用内通知并在页面内发声，焦点在外时由系统原生通知发声（每条通知各响一次，不会重复）
- 在 **设置 → 通知 → 提示音** 里可以挑选内置音效、试听，或导入自己的音频文件（导入后自动转为浏览器兼容的 WAV）
- 待审批时：焦点在内会弹应用内通知（含批准 / 拒绝按钮）；焦点在外会收到系统原生通知提醒，回到 DSH 处理
- QQ 通知默认关闭；需要时在 **设置 → 通知 → QQ 机器人通知** 里打开并填写 AppID / AppSecret / 接收端，详见下文

## 🧩 触发场景

| 场景 | 触发方式 | 通知内容 |
| --- | --- | --- |
| 新会话 | 会话列表出现非空会话 / 空白会话发出首条消息（**子代理会话除外**） | `DSH-<项目名>` · 新会话已创建 |
| 待审批 | `ctx.uiSession.sessionStatus` 里该会话的 `pendingInteraction.kind === 'approval'` | 应用内通知含 批准 / 拒绝 按钮 |
| 待回答 / 计划审阅 | 同上，`kind` 为 `'question'` / `'plan-review'` | 应用内通知内**直接作答**：列出全部选项 / 自由输入回车提交 / 提交与拒绝按钮（见下节） |
| 任务完成 | 服务端 `turn/end` reason=`completed`（**子代理会话除外**） | 任务完成 |
| 任务中断 / 失败 | 服务端 `turn/end` reason=`aborted/error/interrupted` | 任务被中断 / 任务失败 |
| 后台任务 | `ctx.jobs` 名册里该任务转为 `completed/killed/failed` | 后台任务完成 / 被中断 / 失败 |

> 任务完成 / 中断通知不再因为「你正看着这个会话」而被丢弃（0.8.0 修复）：旧版 `turn/end` 带焦点守卫，当前会话在前台时通知会直接消失，表现为「会话明明完成了却没提醒」。现在只要不是子代理会话，`turn/end` 一定会通知。

> **统一通知正文**：所有通知正文统一为「内容 · `YY/MM/DD HH:MM GMT±N`」的短时间戳格式（按本机时区），应用内通知、系统原生通知与 QQ 推送使用同一份标题和正文；任务完成 / 中断通知的标题取自会话标题（如 `DSH-<会话名>`）。长正文按上限截断时优先保留时间戳。

## 💬 QQ 机器人通知

QQ 机器人通道**默认关闭**，开启后每条通知都会同时推送到 QQ（与本地应用内 / 系统通知并行，不会互相替代）。实现参考 [microsoft-rewards-docker-main](../microsoft-rewards-docker-main/src/core/notifier.js)：AppID + AppSecret 换取 `access_token`，再调用 QQ OpenAPI 发送纯文本消息。

### 开启步骤

1. 在 [QQ 开放平台](https://q.qq.com/) 创建机器人，拿到 **AppID** 与 **AppSecret**
2. 打开 **设置 → 通知 → QQ 机器人通知**，勾选「启用 QQ 机器人通知」
3. 填写 **AppID**、**AppSecret**（失焦即保存，保存后输入框自动清空，不会回显）
4. 选择 **接收端类型**，然后点 **🔗 自动获取 OpenID**：页面会显示 4 位验证码并连接 QQ 网关；群聊到群里 `@机器人` 发送验证码，私聊直接私聊机器人发送验证码，OpenID 会自动填入并保存（频道不支持自动获取，请直接填写 `channel_id`）
5. 点「测试 QQ 通知」验证连通性；也可以直接等真实事件触发

### 实现要点

- 配置字段：`qqEnabled`（默认 `false`）、`qqAppId`、`qqAppSecret`（`.role('secret')`）、`qqOpenIdType`（`group` / `user` / `channel`，默认 `group`）、`qqOpenId`、`qqIncludeOutput`（默认 `false`，任务完成时在 QQ 消息末尾附带 AI 最终输出）
- **AppSecret 只保存在服务端配置里**：DSH 的 `redactSecrets` 会在配置跨 wire 时剥离 secret 字段，客户端只负责写配置与触发推送（`POST /dsh-notify/qq`），发送逻辑全在服务端
- **任务完成 / 中断由服务端直推 QQ**：在 `session/event` 收到 `turn/end` 时直接调用 QQ OpenAPI，不依赖网页端 SSE 是否还连着；客户端对 `turn-end` 不再重复推 QQ，避免一条通知推两次
- **附带 AI 最终输出（可选）**：打开 `qqIncludeOutput` 后，服务端在 `turn/end` 完成时从会话事件里取最后一条 `assistant/message` 的文本块，拼在 QQ 正文末尾再按 1200 字上限截断；其他通道（应用内 / 系统原生）不受影响
- **自动获取 OpenID（`POST /dsh-notify/qq/bind`）**：服务端生成 4 位验证码、用 AppID / AppSecret 换 `access_token` 后连接 QQ 官方网关（WebSocket，intents 仅群聊 + 单聊）；收到带当前验证码的 `GROUP_AT_MESSAGE_CREATE` / `GROUP_MESSAGE_CREATE` / `C2C_MESSAGE_CREATE` 事件后取出 `group_openid` / `user_openid` 返回给页面，`GROUP_ADD_ROBOT` / `FRIEND_ADD` 也可直接拿到。60 秒超时、支持取消；非等待中的会话 5 分钟后自动清理
- **其余通知（新会话 / 待审批 / 待回答 / 后台任务）由客户端触发**：`notify()` 在开启 QQ 后统一 `POST /dsh-notify/qq`，多页面通过 tag 在服务端 800ms 去重
- **token 缓存**：按 AppID 缓存到过期前 60 秒；401 / token 相关错误会强制刷新一次再重试，额度与权限类错误不重试
- **入口容错**：依次尝试 `https://api.sgroup.qq.com` 与 `https://api.bot.qq.com`；群聊 / 私聊带 `msg_type: 0`，频道不带；正文上限 1200 字，超长截断并追加「…（内容过长已截断）」
- 发送失败只写一条 `console.warn`，不影响主流程，也不会阻塞本地通知

## 💬 问题通知内联作答

「待回答 / 计划审阅」不再只是一个跳转入口——通知卡片本身就是作答面板，焦点在 DSH 窗口内时可以直接把问题答完，不必切回会话：

- **选项全量展示**：题目下的选项按原样列出（`(推荐)` 后缀会转成高亮样式而非文字），推荐项默认选中单选的第一条 / 多选的全部推荐项，与官方审批面板的初始状态一致
- **自由输入**：输入框可自行填写答案，**回车提交**（`Shift+Enter` 换行）；输入法组字过程中的回车会被忽略，不会把半截拼音提交上去
- **按钮**：底部为 拒绝 / 上一题 / 提交；未作答就点提交会就地提示，不会发出空请求
- **多题向导**：一个问题包含多题时分步展示（`第 1 / 2 题`），最后一题才提交，两题的答案一起回传
- **窗口自适应**：卡片宽度随窗口收窄（≤460px 贴边显示），题面过长时选项区内部滚动（上限 `min(46vh, 320px)`），卡片整体高度不超过视口，短窗口（≤520px）自动压掉间距
- **常驻不被挤掉**：待回答卡片不会因为后续的完成通知而消失，只有你自己答完 / 拒绝后才收起
- **作答后回执**：提交成功弹一条「已作答：<你的答案>」，失败则显示原因并保留卡片
- **系统通知只做提醒**：Windows / macOS 通知正文含题目、选项摘要（超过 3 项写「等 N 项」）与「请回到 DSH 窗口作答」，不提供系统级按钮——作答统一在窗口内完成

## 🔔 提示音与自定义音效

- **修复「滴一声就没了」**：旧版播放后没有持有 `Audio` 引用，声音可能在播完前被垃圾回收；现在每条通知使用独立 `Audio` 实例，并把正在播放的实例保存在 `window.__dshNotifyAudios` 中直到 `ended`/`error`，同时设置 `preload='auto'`。最多同时保留 6 个实例（超过时停掉最早的），不会因为一条新通知就把前一条截断。
- **内置 8 个音效**：`chime`（清脆叮咚，默认）、`bell`（明亮铃音）、`glass`（玻璃风铃）、`marimba`（木琴轻敲）、`bubble`（气泡轻弹）、`drop`（清泉水滴）、`rise`（上行三音）、`soft`（柔和提示），全部为 `tools/generate-audio.mjs` 合成、无版权，随包放在 `assets/sounds/`。
- **单击即切换**：在音效卡片上**单击任意位置**即可选中并试听该音效（选中态高亮描边 + 勾选标记 + 顶部「当前」音效胶囊）；卡片上的**试听按钮只试听、不切换**当前音效；支持键盘 Enter / Space 切换。双击时不会误选拖蓝整页文字
- **卡片式选择区**：内置音效与自定义音效统一为双列卡片网格（图标色块 + 音效名称与描述 + 独立圆形试听按钮），选中态带柔和光晕；自定义音效可在卡片上删除（点击删除不会触发切换）
- **完整播放不截断**：每条通知使用独立 `Audio` 实例，并把正在播放的实例保存在 `window.__dshNotifyAudios` 中直到 `ended`/`error`；最多同时保留 6 个实例（超过时停掉最早的），不会因为一条新通知就把前一条截断
- **导入自定义音效**：在音效列表下方点「导入音效」，可选 `MP3 / OGG (oga, opus) / WAV / AAC / M4A / FLAC / WMA / AIFF (aif, aifc)`（点击选择文件或把文件拖进虚线区域），单个文件上限 15 MB，最多保留 50 个自定义音效。
- **格式与存储**：
  - WAV 原样保存并校验文件头；AIFF 有 ffmpeg 时用 ffmpeg 转 WAV，没有 ffmpeg 时用内置纯 JS 解码（未压缩 PCM）转 WAV
  - WMA 必须由本机 `ffmpeg` 转 WAV，没有 ffmpeg 时导入会直接提示
  - MP3 / OGG / AAC / M4A / FLAC：本机有 `ffmpeg` 时统一转 WAV（浏览器与系统原生通道都能可靠播放）；没有 ffmpeg 时保存原文件，由浏览器直接播放
  - 自定义音效存放在 `$DSH_HOME/dsh-notify/sounds/`（未设置 `DSH_HOME` 时为 `%USERPROFILE%\.dsh\dsh-notify\sounds\`），索引文件 `index.json`，删除音效会同时删除文件
  - 通过扩展名 + 文件头魔数识别格式；改了扩展名的伪音频会被拒绝，缺失扩展名但文件头可识别为 WAV 等格式时仍可导入
- **选择持久化**：选中的音效保存在配置 `soundId` 里，默认 `chime`；自定义音效被删除后自动回退到默认音效
- **安全**：导入文件名会被清洗为显示名，磁盘文件名仅使用自动生成的随机 ID；`/dsh-notify/sound?id=...` 只接受内置音效 ID 或 `index.json` 中的自定义 ID，拒绝一切路径穿越

## ⚙️ 设置面板

插件在 **DSH Web UI 设置 → 通知** 注册管理页：

- **总开关**：启用通知（关闭后不再发出任何通知，客户端 + 服务端双重拦截）
- **通道开关**：应用内通知 / 提示音 / 系统通知（失焦时）。提示音开关同时控制前台（页面内发声）和后台（系统通知发声）
- **提示音音效**：内置 8 个合成音效（清脆叮咚、明亮铃音、玻璃风铃、木琴轻敲、气泡轻弹、清泉水滴、上行三音、柔和提示）以双列卡片展示，单击卡片即选中并试听，右侧圆形播放键只试听不切换；下方「导入音效」虚线卡片可点击/拖拽上传（内置音效不可删）
- **场景开关**：新会话、待审批、待回答·计划审阅、任务完成、任务中断·失败、后台任务
- **QQ 机器人通知**：启用开关、AppID、AppSecret（密码框、不回显）、接收端类型（分段按钮）、OpenID（支持 🔗 自动获取）
- **现代化界面**：卡片式分组 + 胶囊开关（`role=switch`）+ 38px 圆角输入框，贴合 Claude 风格；使用 DSH 语义化 CSS 变量自动适配明暗主题
- **附带 AI 最终输出**：勾选后任务完成通知在 QQ 消息末尾附带 AI 的输出内容（仅 QQ，默认关闭）
- **测试按钮**：测试应用内通知、测试系统通知、测试审批通知、测试 QQ 通知
- **通知日志（已通知）**：内容 + 本地时区时间（如 `2026-08-23 22:45:01 GMT+8`），最多 100 条，可清空
- 设置通过 DSH 官方设置系统持久化：服务端以模块导出的 `Config` schema 声明，客户端经 `ctx.configForms.describe()` 解析实际命名空间（DSH 0.3.x 桌面端为 `include:dsh-notify`）并绑定表单读写，与 Web UI 其他设置一致

## 🖥️ 系统原生通知说明

> 前台（页面内通知）使用 `/dsh-notify/sound?id=<音效ID>` 播放当前选中的内置或自定义音效。后台（系统原生通知）沿用同一音效：Windows 由 toast 脚本通过系统 MCI 播放选中音效的本地 WAV 文件（内置音效与已转为 WAV 的自定义音效都能播；纯浏览器端导入的 MP3/OGG 等若未转码为 WAV，则回退为系统提示音），macOS 先用 `afplay` 播放该文件，再发一条不带声音的通知。提示音不会重复：只有前台页面发声时后台不再发声，反之亦然；若系统通知未能送达，后台会退回页面内发声。

### Windows 10 / 11

- 纯 **PowerShell 5.1** + .NET Framework 内置 WinRT API（`Windows.UI.Notifications`）
- **只写 HKCU 注册表**（AUMID），**不创建 .lnk**、**不注册自定义协议**、**不调用 wscript / VBS**，不会被 360 / 火绒等安全软件拦截，也无需管理员权限
- 通知仅含标题 + 正文，点击不会跳转、不会审批、不会带回前台
- **提示音**：由 PowerShell 调用系统 MCI 播放选中的音效文件（WAV），完整播完；关闭「提示音」时静音

### macOS

- 通过系统自带的 `osascript` 调 `display notification`，走 macOS 通知中心，零第三方依赖
- 提示音通过 `sound name "default"` 触发；关闭「提示音」时省略该子句（不写就是静音）
- 通知标题 = `DSH-<项目名>`，正文 = 事件内容；点击通知不会跳转（如需图标 / 跳转可后续接入 `terminal-notifier`）
- 首次使用时 macOS 可能提示是否允许「脚本编辑器 / osascript」发送通知，允许一次即可

## 🔧 工作原理

```mermaid
flowchart LR
    A[DSH 服务端<br/>session/event] -->|SSE /dsh-notify/events<br/>turn/end| B[Web/WebView2 客户端]
    P[ctx.uiSession.sessionStatus] -->|待审批 / 待回答 / 计划审阅| B
    J[ctx.jobs] -->|后台任务| B
    L[ctx.sessions.list] -->|新会话| B
    B -->|焦点在内| C[应用内 Toast + 页面内提示音]
    B -->|焦点在外| D[POST /dsh-notify/native]
    D -->|Windows| E[dsh-toast.ps1 弹原生 Toast + MCI 播放当前提示音]
    D -->|macOS| F[osascript 弹原生通知 + afplay/系统提示音]
    B -->|QQ 通道开启| Q[POST /dsh-notify/qq]
    A -->|QQ 通道开启<br/>turn/end 由服务端直推| Q
    Q -->|token 缓存 + OpenAPI| G[QQ 机器人 · 群聊 / 私聊 / 频道]
```

要点：

- 服务端按运行平台自动选择通知通道：`win32` → PowerShell WinRT Toast；`darwin` → osascript；其他平台跳过
- **提示音前台后台都响，但每条通知只响一次**：焦点在内时由页面内的 `<audio>` 发声；焦点在外时页面不再发声，改由系统通知发声（Windows 用 MCI 播放当前选中的音效文件，macOS 用 `afplay` / `sound name "default"`）。之所以不两边都响，是为了避免同一条通知响两次
  - 浏览器会限流后台标签页的播放，所以后台不适合依赖页面内发声——这正是把声音交给系统通知的原因
  - 若「系统通知」通道被关掉，后台退回页面内发声（尽力而为，可能被浏览器限流）
  - **提示音独立于应用内通知**：只开「提示音」关掉「应用内通知」时，通知到达仍会响铃；系统通知返回失败（如平台不支持）时也会退回页面放音
- 服务端 SSE 只推 `turn/end`；**待审批 / 待回答 / 计划审阅由客户端直接从 `ctx.uiSession.sessionStatus` 读取**——那是官方审批面板与侧边栏角标用的同一个事实源，服务端再广播一份只会造成一次审批弹两条通知
- **任务完成通知不再按焦点丢弃**：旧版 `handleTurnEnd` 里有一条 `if (focused && currentSessionId() === sessionId) return`，导致你正看着的会话结束时什么都不弹。0.8.0 已移除该守卫，子代理过滤保留
- **QQ 通道与本地通道并行**：开启后 `notify()` 除了应用内 / 系统通知，还会推一份到 QQ；本地通道全部关闭时 QQ 仍会推送，且不再额外播放本地提示音
- 客户端只把 `sessions` / `slots` 放进 `inject`，其余服务（`configForms` / `uiSession` / `jobs` / `locale`）一律惰性解析：DSH 小版本升级常会改名或移除客户端服务，硬依赖会让整个插件停在 `pending`、连通知都发不出来。**宁可少一个功能，也不能整个插件不加载**
- **惰性解析必须配合「服务迟到」处理（0.7.1 修的一个真实事故）**：cordis 在 `inject` 依赖就绪的**当下同步**执行 `apply`，而 `uiSession` / `jobs` 是别的插件提供的服务，那一刻往往还没注册。0.7.0 在 `apply` 里一次性 `ctx.get()` 取到 `undefined`，随后把订阅绑在 `null` 上，于是**待审批 / 待回答 / 计划审阅 / 后台任务通知全部静默**，只在控制台留两条 warn。现在改为：先监听 cordis 的 `internal/service` 事件，服务一注册立刻挂订阅；再用 2 秒、每 200ms 一次的短轮询兜底（覆盖「监听注册前服务已到位」）；两者都失败才认定是真缺席并降级告警。事件监听不随轮询停止，所以慢加载的插件服务仍能被捕获
- 应用内通知的「批准 / 拒绝」按钮直接调用 `PendingApproval.answer('allowed-once' | 'rejected')`，不需要先打开会话；待办在别处被应答或取消后，对应 Toast 会自动撤掉
- **子代理会话被静音**：DSH 的子代理各自拥有独立会话（客户端 `SessionSummary.origin`、服务端 `session.header.origin` 均为 `'subagent'`），它们的每一轮都会 `turn/end`——一次 fan-out 工作流能刷出几十条通知。服务端在广播前就拦掉，「新会话」「任务完成」两侧也各自过滤。**审批 / 待回答不过滤**：漏掉一次授权的代价远大于多一条通知
- 后台任务名册是**按会话订阅**的（`ctx.jobs.watchRows`），每个订阅在服务端是一条常开的 `job.list` 流。插件只订阅「可能还有任务在跑」的会话：当前会话、正在运行的会话、12 小时内活跃过的会话、以及名册里当前仍有任务的会话，其余不订阅
- 应用内通知的「查看」按钮（以及点通知正文）通过 **`ctx.uiWorkspace.openSession(id)`** 跳转到对应会话。DSH 0.2.x 起 `sessions.open(id)` 已被移除，旧写法会抛错再被吞掉、表现为「点了没反应」——插件对旧版保留了 `sessions.open` 回退
- 应用内通知的「查看」按钮仅作用于当前页面（纯 JS），不涉及任何系统激活
- 多页面（浏览器 + 桌面壳）同时打开时按 `tag` 去重，避免重复通知

## 📁 项目结构

```
dsh-notify/
├─ lib/index.js            # 服务端：路由 + SSE + 会话事件监听 + 原生通知 + QQ 机器人推送 + 音效接口
├─ lib/client.js           # 客户端：应用内 Toast + 音频 + 焦点检测 + 审批应答 + QQ 触发 + 设置页
├─ lib/sounds.js           # 音效仓库：内置音效清单、自定义导入/删除、格式嗅探、AIFF→WAV 转换、ffmpeg 转码
├─ scripts/dsh-toast.ps1    # Windows 原生 Toast（PowerShell + WinRT，纯通知无激活）
├─ assets/notify.wav        # 旧版提示音（0.8.x 的默认音效，保留兼容）
├─ assets/sounds/*.wav      # 8 个内置提示音（合成，无版权）
├─ assets/dsh-notify.ico    # 通知图标（合成，无版权）
├─ tools/generate-audio.mjs # 重新生成内置音效
├─ tools/generate-icon.mjs  # 重新生成图标
├─ tools/smoke-client.mjs   # 客户端接线回归测试（打桩跑，无需浏览器）
├─ tools/smoke-sounds.mjs   # 音效仓库回归测试（无需 DSH 运行时）
├─ cordis.patch.yml         # DSH bundle patch
└─ package.json
```

## 🛠️ 开发

```bash
# 客户端接线回归测试（DSH 升级后必跑）
node tools/smoke-client.mjs

# 音效仓库回归测试
node tools/smoke-sounds.mjs

# 重新生成提示音 / 图标
node tools/generate-audio.mjs
node tools/generate-icon.mjs

# 语法自检
node --check lib/index.js
node --check lib/client.js
node --check lib/sounds.js

# 打包（产物写入项目内 dist/ 目录）
npm run build
```

> **DSH 升级后请务必跑一遍 `tools/smoke-client.mjs`。** DSH 小版本之间会改名或移除客户端服务
> （0.1.5 → 0.1.7 就删掉了 `settingsScope`、把 `uiSession.pendingInteractions` 并进了
> `sessionStatus`、把 `jobsBySession` 搬到了 `ctx.jobs`）。插件的 `inject` 里只要有一个服务
> 不存在，cordis 就会让它在 `pending` 里一直等——**插件完全不加载，而且没有任何报错**。
>
> 反过来的坑同样要命：服务**存在但当时还没注册**（0.7.1 修的正是这个），插件会正常加载、
> 控制台只有两条 warn，功能却全静默。所以测试里现在有一条专门的「服务迟到」用例
> （`9) 服务迟到`），它会在旧实现上失败——改动这块代码时别把它删了。

## 📄 License

[MIT](LICENSE) © dsh-notify by having5548
