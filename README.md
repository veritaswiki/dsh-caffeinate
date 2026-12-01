# dsh-caffeinate — 只在 Agent 轮次执行时让 Mac 保持清醒

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-blue.svg)](./.github/workflows/ci.yml)
[![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.1%20~%200.2.x-blue.svg)](./package.json)
[![npm](https://img.shields.io/npm/v/dsh-caffeinate)](https://www.npmjs.com/package/dsh-caffeinate)

## 这是什么

一个仅 macOS 的 DSH 插件：**在有 Agent 轮次执行时调用系统自带 `/usr/bin/caffeinate` 防休眠**，任务结束即释放。

它解决的是「Mac 空闲休眠把正在跑的 Agent 轮次打断」这一件事，代价接近零：不引入依赖、不常驻后台、不留孤儿进程。

它**不做什么**：不跨平台（Windows / Linux 上不启动任何东西）；不提供独立面板或可视化状态页（设置走宿主的标准设置表单，状态走 `/keepawake`）；不做「屏幕永远亮着」这类组合开关之外的自动策略（既没有宽限期，也没有会话引用计数）。

## 30 秒上手

**一句话**：在 DSH 里对 Agent 说「装 `dsh-caffeinate`」，它用 `plugin_manager` 走 `install_bundle`（target 填 `github:veritaswiki/dsh-caffeinate` 或 `dsh-caffeinate`）→ `set_bundle` 启用。

手动两条路径：

1. **从 GitHub 装**：`plugin_manager` 里 `action: "install_bundle"`、`target: "github:veritaswiki/dsh-caffeinate"`，再 `action: "set_bundle"`。
2. **从本地 clone 装**：`target: "file:/abs/path/to/dsh-caffeinate"`；或直接编辑 profile 的 `package.json`（`~/.dsh/profiles/<profile>/package.json`）——`dependencies` 加 `"dsh-caffeinate": "link:/abs/path/to/dsh-caffeinate"`，`dsh.profile.bundles` 数组加 `"dsh-caffeinate"`，然后在 profile 目录装依赖（DSH 下次启动也会自己装）。

装完即生效：默认 `enabled: true` + `mode: running-only`，不需要再点任何开关。文件管理器里的标题与描述来自 `locale/zh.json`、`locale/en.json`。

依赖：`index.js` 需要 `@deepseek-ai/schemastery`（`package.json` 里是 `peerDependencies`），**DSH 自带**，正常安装无需另装；本仓库不带 `node_modules`。

## 它如何工作

### 宿主接口

插件只碰三样宿主能力：`commands` 服务（注册 `/keepawake` 与 `/caffeinate`）、可选的 `agents` 服务（判断有没有轮次在跑）、`ctx.effect`（卸载清理）。`agents` 走 `ctx.get("agents")`，**不是注入依赖**——宿主没这个服务时插件照常加载，只是 `running-only` 模式恒为「没有轮次在跑」，因而不防休眠（宁可不防，也不乱防）。

### 数据（内存状态机）

加载时按配置决定是否 `spawn("/usr/bin/caffeinate", args)`：

- 参数由四个开关拼成，顺序固定 `-i` `-s` `-m` `-d`（只拼开启的），四项全关时兜底一个 `-i`；
- 末尾固定 `-w <宿主进程 PID>`——`process.pid`，即加载插件的那个 DSH 宿主进程，不是 `caffeinate` 自己的 pid；
- `stdio: "ignore"`、`detached: false`，随后 `unref()`，不拖住宿主退出；
- 每 15 秒跑一次 `reconcile()`（定时器 `unref()`）：`always` 模式下子进程没了就重拉，`running-only` 模式下按「有没有 `status === "running"` 的 agent」起停；
- 卸载时 `clearInterval` 并对子进程发 `SIGTERM`；宿主直接退出则由 `-w` 让 `caffeinate` 自己退，断言随之释放。

`-w` 的语义来自 `caffeinate(8)`：「等待指定 pid 退出，进程退出后断言一并释放」。所以崩溃或被杀之后，不会留下一个继续压着系统的孤儿 `caffeinate`。

### 界面

两处，都很轻：

1. **宿主设置表单**：六个配置项，每项说明自带默认值与后果（见「配置」）；
2. **斜杠指令**：`/keepawake` 报状态、切模式，输出四个固定分节（见「指令与界面」）。

本插件没有 `client.js`，不注册任何 Web 界面元素，也不读写宿主主题。

## 配置

配置项即 Schemastery `Config`，在宿主设置表单里渲染：

| 键 | 类型 | 默认 | 后果（改了会怎样） |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | `false`：立即停止本插件的 `caffeinate` 并释放它的断言，系统上其它 `caffeinate` 不受影响。恢复靠回到设置或 `/keepawake always\|running`。 |
| `mode` | `"always"` \| `"running-only"` | `"running-only"` | `always`：整个 DSH 会话期间防休眠，没有任务在跑也保持；`running-only`：仅 Agent 轮次执行时防休眠，起停最多延迟 15 秒。 |
| `preventIdleSystemSleep` | boolean | `true` | `false`：不再带 `-i`（阻止系统空闲休眠）。四项全关时启动仍兜底带 `-i`。 |
| `preventSystemSleepOnAC` | boolean | `true` | `false`：不再带 `-s`（阻止整机睡眠）。这条断言只在接入电源时生效，用电池时本来也不拦。 |
| `preventDiskSleep` | boolean | `true` | `false`：不再带 `-m`（阻止磁盘空闲休眠）。 |
| `preventDisplaySleep` | boolean | `false` | `true`：多带 `-d`，显示器不再息屏，也就不会因息屏自动锁屏。 |

默认组合拼出来是（`-d` 默认关闭）：

```text
/usr/bin/caffeinate -i -s -m -w <宿主进程 PID>
```

**非法值行为**（`normalizeConfig` 兜底，单列说明）：

- 布尔四项：除显式 `false` 外一律按开启；`preventDisplaySleep` 走 `Boolean()`，任何真值都算开启（包括字符串 `"false"`）；
- `mode`：只有显式 `"always"` 才按 `always`，拼错、空值、其它类型一律落到 `running-only`；
- `enabled`：除显式 `false` 外按开启。

**生效时机**：配置在 `apply()` 时读一次即定型，代码里没有配置变更监听。改完设置后要**重载插件或重启 DSH** 才生效；真要立刻切，用 `/keepawake`。

0.1.2 没有改动任何配置键与默认值，升级不涉及迁移。默认值随包发布（`cordis.patch.yml` 里的 `config`）；如果你在设置里明确选过 `always`，升级后核对一次 `mode`——0.1.1 起的默认是 `running-only`，而 `/keepawake running` 只切本次运行。

## 指令与界面

### 斜杠指令

`/keepawake` 与 `/caffeinate` 注册的是同一个 handler：

| 输入 | 内存状态 | 子进程 |
| --- | --- | --- |
| `/keepawake`（空）· `status` | 不变 | 只报告 |
| `always` / `on` / `start` | `enabled=true`、`mode=always`、屏幕策略恢复为配置里的 `preventDisplaySleep` | 先停再起：PID 与运行时长归零 |
| `display` / `screen` | `enabled=true`、`mode=always`、`preventDisplaySleep=true` | 先停再起 |
| `nodisplay` / `headless` | `enabled=true`、`mode=always`、`preventDisplaySleep=false` | 先停再起 |
| `running` / `auto` | `enabled=true`、`mode=running-only`；**屏幕策略保持上一次的值** | 交给 `reconcile()`，不强制重启 |
| `off` / `stop` | `enabled=false` | 停止 |
| 其它任何词 | 不变 | 只报告，并在「本次改动」里写明未识别、没有改动状态 |

指令改动**不落盘**：只改内存，重载插件后回到配置文件里的值。

`display` / `nodisplay` 会把 `mode` 一并设成 `always`——单独一条指令没有「显示器不息屏 + 仅轮次执行时防休眠」这个组合。要凑出来得两条：先 `display` 再 `running`（后者保留屏幕策略）。这条路径存在，但指令本身没为它做直达入口。

### 界面元素

| 元素 | 出现位置 | 内容 |
| --- | --- | --- |
| 六个配置项 | 宿主设置表单 | 每个说明自带默认值 + 后果，见「配置」 |
| 插件卡片 | 插件列表 | `locale/*.json` 的 `meta.title` 与 `meta.description` |
| `keepawake`、`caffeinate` 两行 | 斜杠指令列表 | 一句描述 + 输入提示 `[status \| always \| display \| nodisplay \| running \| off]` |
| 防休眠报告 | 指令输出 | 固定四节，见下 |

### 报告长什么样

每次执行都返回同一套分节，顺序固定：**守护状态 → 系统断言 → 异常（有才出现）→ 可用指令**。

```text
**dsh-caffeinate · 防休眠报告**

**守护状态**

- 状态：🟢 运行中
- 模式：`running-only`（默认：仅 Agent 轮次执行时防休眠，起停最多延迟 15 秒）
- 进程：caffeinate PID `51234` → 绑定宿主进程 PID `44322`
- 已运行：128 秒
- 参数：`/usr/bin/caffeinate -i -s -m -w 44322`
- 屏幕：允许显示器息屏（不带 -d）
- 本次改动：无
```

「系统断言」节把 `pmset` 过滤结果原样放进等宽块（下面是节选）：

```text
   pid 51234(caffeinate): [...] 00:02:08 PreventUserIdleSystemSleep named: "caffeinate command-line tool"
   Details: caffeinate asserting on behalf of Process ID 44322
```

「可用指令」节始终是一行清单：`status` 只报告 · `always` 整个会话防休眠 · `display` 再压住显示器 · `nodisplay` 允许息屏 · `running` 回到默认模式 · `off` 关闭。

状态词只有五个，永远同一句话：`运行中` / `待命`（未运行，最长 15 秒内自检重试）/ `已关闭` / `启动失败` / `不支持`。`参数` 在子进程未运行时标注「（上次启动）」，避免把旧命令行当成当前生效值。`pmset` 摘要固定放进等宽块，过滤 `PreventUserIdleSystemSleep`、`PreventSystemSleep`、`PreventUserIdleDisplaySleep`、`caffeinate`、`powerd` 这几类行。

## 交互与动效

本插件没有自绘 UI，**没有任何动画、过渡或关键帧**——终端输出里加动效只会干扰阅读，所以这一层是刻意为零。可读性靠结构而不是效果：固定分节、固定键序、状态词固定、机器可读值放等宽块、PID 与参数放行内代码。`prefers-reduced-motion` 对本插件无作用面（没有需要收敛的动效）；宿主设置表单与指令面板的动效由宿主自己负责，插件不覆盖。

若将来引入任何动效，遵循宪章语法：进场 `cubic-bezier(0.23, 1, 0.32, 1)`、退场 `cubic-bezier(0.32, 0, 0.67, 0)`（时长为进场 × 0.72）、档位 0 / 110 / 150 / 200 / 260 / 320 ms、只动 `transform` 与 `opacity`、零弹跳、用 `transition` 而非一次性 `@keyframes`、`prefers-reduced-motion` 下归零但状态仍可辨识。

## 已知限制与失败行为

### 失败行为：统一三段式

口径固定为「发生了什么 → 当前状态 → 下一步」，报告里的「异常」与「系统断言」两节就按这个写。

| 场景 | 发生了什么 | 当前状态 | 下一步 |
| --- | --- | --- | --- |
| 非 macOS | `spawn` 不执行；`always` 分支只记下 `不支持的操作系统平台: <platform>` | 没有 `caffeinate`、没有断言；报告状态显示 `不支持` | 在 macOS 上使用，或换成跨平台实现（见下） |
| 平台没有 `caffeinate` / 启动失败 | `spawn` 的 `error` 或异常进 `state.lastError` | 报告状态显示 `启动失败`，`进程` 行为「未运行」 | 确认 `/usr/bin/caffeinate` 存在且可执行，再重发 `/keepawake always` |
| 宿主没有 `agents` 服务 | `running-only` 判定恒为「没有轮次在跑」 | 不防休眠；报告显示 `待命` | 用 `mode: always` 或 `/keepawake always` 主动防休眠 |
| `pmset` 读取失败或 4 秒超时 | 「系统断言」节失败，给出原因 | 插件自身守护状态不受影响 | 稍后重发 `/keepawake`，或在终端跑 `pmset -g assertions` 核对 |
| 改了设置不生效 | 配置只在 `apply()` 读一次 | 仍在用旧配置运行 | 重载插件或重启 DSH；急用走 `/keepawake` |

### 逐条限制

- **仅 macOS**。非 `darwin` 平台不 `spawn`，也没有任何断言。
- **`-w` 绑的是宿主主进程**。DSH fork 出去的进程不在绑定范围内：它们消失不会让 `caffeinate` 续命，它们还在也不会让它多活——主进程一走，这一层断言就结束。
- **`running-only` 是 15 秒轮询**，不是事件驱动；起停最多延迟 15 秒。任务短于轮询窗口时可能一次都没压住。
- **配置不热更新**：见上表。
- **指令改动不落盘**：重载插件后回到配置文件的值。
- **`display` / `nodisplay` 会强制 `mode: always`**；想同时「显示器不息屏」+「仅轮次执行时防休眠」，只能先 `display` 再 `running`。
- **`always` 会把屏幕策略恢复成配置值**：配置里 `preventDisplaySleep: false` 时，`/keepawake always` 带来的就是允许息屏。
- **`-s` 只在接入电源时有效**，这是 `caffeinate` 自身语义，插件不读电源状态。
- **断言不合并**：机器上另有系统级 `caffeinate`（例如 `examples/com.user.caffeinate.plist` 那种常驻 LaunchAgent）时，两层断言同时存在，`/keepawake off` 只关插件这一层。
- **报告会等 `pmset`**：`pmset -g assertions` 最长 4 秒，卡住时指令响应也会等到超时。
- **报告文案是中文**，不随宿主语言切换；`locale/*.json` 只覆盖插件列表的标题与描述。
- **没有单元测试**：门禁是 `node --check` + 脱敏扫描，`scripts/sanitize-check.mjs` 只查文本，不查行为。

### 什么时候该用另一份实现

同一个问题在 npm 上还有两份实现，取舍写清，省得来回比较（两者事实取自其 README 与 npm 元数据，截至 2026-12-01）：

| | 本包 `dsh-caffeinate` 0.1.2 | `bearice/dsh-keep-awake` 0.4.0 | `wjvalue/dsh-mac-keep-awake` 1.4.2 |
| --- | --- | --- | --- |
| 平台 | 仅 macOS | Windows / macOS / Linux | 仅 macOS |
| 何时防休眠 | `running-only`（有轮次在跑）或 `always`（整个会话） | 有 agent、subagent 或后台任务在跑；全部空闲后按宽限期（默认 60 秒）释放 | 只要有 DSH 会话在跑；按 session id 引用计数 |
| 判定方式 | 15 秒轮询 `agents.list()` | 5 秒轮询 + 事件重扫（`agent/status`、subagent、job 集变更） | 订阅 `agent/status` 等信号 |
| 断言参数 | `-i -s -m`（可选 `-d`）+ `-w <宿主 pid>` | macOS 上 `caffeinate [-d] -i -s` | `caffeinate -i`（可选 `-d`、`-t`）+ `-w <宿主 pid>` |
| 控制面 | 宿主设置表单 + `/keepawake` | 多语言 Web 设置页（含手动保持、定时任务保温） | 配置项，无独立页面 |
| 失败处理 | 记入 `lastError`，下次自检重试 | 见其 README | 指数退避，上限 60 秒，永不放弃 |
| Node / DSH | `>=20` / `0.2.2-rc.1 ~ 0.2.x` | `>=22` / `0.2.0-rc.1 ~ 0.2.x` | `>=20` / 未声明 `engines.dsh` |

选择建议：需要 Windows / Linux，或需要「全部空闲后等一会儿再释放」的宽限期，用 `dsh-keep-awake`；需要每条序列都精确绑定到会话、且在意断言被 `SIGTERM` 忽略时的强制回收，用 `dsh-mac-keep-awake`；只需要在 Mac 上「有活儿就压住、没活儿就松手」，并且希望控制面是斜杠指令、代码量最小，用本包。本包叫 `dsh-caffeinate` 而不是 `dsh-keep-awake`，是因为后者在 npm 上已被占用。

## 兼容性

| 项 | 要求 |
| --- | --- |
| 平台 | macOS（`darwin`）；需要 `/usr/bin/caffeinate`（系统自带） |
| DSH | `>=0.2.2-rc.1 <0.3.0`（`package.json` 的 `engines.dsh`）；开发与验证于 0.2.2-rc.5 |
| Node | `>=20`（本插件声明）；宿主本身可能更高——DSH 0.2.2-rc.5 要求 `>=24.9.0` |
| `@deepseek-ai/schemastery` | `>=3.0.0-0`（`peerDependencies`，DSH 自带） |
| DSH 服务 | `commands`（必需）、`agents`（可选，缺失时 `running-only` 不生效） |

`agents` 的读取先试 `list()`，再退回只有 `values()` 的注册表；DSH 0.2.2-rc.5 提供的是 `list()`。

## 更新计划

见 [`ROADMAP.md`](./ROADMAP.md)。当前版本 0.1.2 的维护计划在**第 1 节（v0.2.0：宿主 0.3.0 适配 + 事件驱动 + 报告结构化）**，第 3 节写明本轮**不做**的方向（跨平台、独立面板、屏幕防休眠的更多组合）。

## 卸载与回滚

- **卸载（推荐）**：`plugin_manager` 里 `action: "set_bundle"`（`enabled: false`）停用，或 `action: "remove_bundle"`。
- **手动卸载**：从 profile 的 `package.json` 里删掉 `dependencies` 与 `dsh.profile.bundles` 中的 `dsh-caffeinate`，重启 DSH。
- **断言怎么收**：插件卸载走 `ctx.effect` 清理 → `clearInterval` + 对子进程 `SIGTERM`；宿主直接退出时由 `-w` 让 `caffeinate` 自己退。两种路径都不留孤儿进程。
- **回滚到 0.1.1**：`npm i dsh-caffeinate@0.1.1`，或把 profile 里的 `link:` 指到 `git checkout v0.1.1` 之后的目录。0.1.2 只改了文案、报告分节与打包清单，配置键与指令语义未变，回滚不需要迁移。
- **系统级 LaunchAgent 不归本插件管**：`examples/com.user.caffeinate.plist` 若被你自己装过，要用 `launchctl bootout` 自己卸。

## License

MIT © 2026 veritaswiki
