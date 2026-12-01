# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/) 与[语义化版本](https://semver.org/)。

## [Unreleased]

## [0.1.2] - 2026-12-01

本版**只动文案、报告分节与打包清单**：配置键、默认值、指令语义、子进程起停逻辑与 0.1.1 完全一致，回滚无需迁移。

### 变更

- **设置表单六项说明改为「默认值 + 后果」**：每项写明默认值与改掉的直接结果（例如 `preventDisplaySleep` 默认关闭、开启后显示器不再息屏且不再因息屏自动锁屏；`-s` 只在接入电源时生效）。能从平台读出的事实不再出现在文案里当作选项。
- **`/keepawake` 报告改为固定分节**：`守护状态` → `系统断言` → `异常`（有才出现）→ `可用指令`，字段顺序固定（状态 / 模式 / 进程 / 已运行 / 参数 / 屏幕 / 本次改动）。
- **状态词收敛为五个**，同一状态永远同一句话：`运行中` / `待命` / `已关闭` / `启动失败` / `不支持`。
- **「参数」行区分新旧**：子进程未运行时标注「（上次启动）」，不把旧命令行当成当前生效值。
- **`pmset` 摘要固定进等宽块**；读取失败或 4 秒超时改按三段式作答（发生了什么 / 当前状态 / 下一步），不再只丢一行错误。
- **新增「本次改动」行**：每次指令都回答「按了什么、改了什么」，未识别的子命令明说没有改动任何状态。
- **两条指令的描述与输入提示与真实子命令一致**：`[status | always | display | nodisplay | running | off]`，别名在 README 表中列出。
- **术语统一**：防休眠 / 断言 / 宿主进程；屏幕相关一律说「阻止显示器息屏」或「允许显示器息屏」。同步更新 `locale/zh.json`、`locale/en.json` 与 `cordis.patch.yml` 的注释。
- **README.md / README.en.md 按交付宪章十二节重写**，补 npm 徽章、失败行为三段式表、与 `dsh-keep-awake`、`dsh-mac-keep-awake` 的取舍对照；新增 `ROADMAP.md`（维护级计划 + 明确不做 + 风险登记）。
- `package.json` 的 `files` 增加 `ROADMAP.md`，避免 npm 包里的相对链接指向缺失文件。

### 修复

- **空输入**（直接发 `/keepawake`）原本落到「未识别的词」路径，现在与 `status` 等同：只报告，不提示未识别。
- **README 曾声称 `display` 与 `running` 二选一**，与代码不符：`/keepawake running` 保留屏幕策略，所以「`-d` + `running-only`」两条指令即可凑出。文档改为按代码行为描述，并把「一条指令到不了这个组合」写进已知限制。

## [0.1.1] - 2026-11-29

### Changed

- **Behaviour change:** the default `mode` is now `running-only` in the Config schema,
  bundle patch and runtime normalization; omitted or invalid modes also fall back to
  `running-only`. `enabled` remains `true`. On macOS, sleep is prevented only while
  an agent turn runs, with up to 15 seconds of start/stop polling delay.
- `mode: always` remains an explicit opt-in to keeping the machine awake for the
  whole DSH session; existing explicit `always` configurations retain that behaviour.
- Added `/keepawake always` (existing `on` / `start` aliases retained); runtime
  switching uses `/keepawake always|running|off`. Updated help, status, both READMEs
  and locales to describe the defaults and macOS-only support.
- Read the host agent registry through `list()` (with a `values()` fallback) and
  slash-command input through `rawInput` (with an `args` fallback) to match DSH 0.2.2-rc.5.
- Declared engines: Node `>=20` and DSH `>=0.2.2-rc.1 <0.3.0`.

## [0.1.0] - 2026-11-11

First public release.

> Version note: earlier iterations used internal sequence numbers (the section below). The public series restarts here at 0.1.0; internal numbers are not carried over.

## 旧内部版本（2026-11，不属公开序列）

## [1.0.0] - 2026-11-10

首个内部版本。

### Added

- Host 侧守护：插件加载后 `spawn` 一个 `/usr/bin/caffeinate` 子进程，参数按设置拼装，
  末尾固定追加 `-w <Host PID>`；默认组合为 `-i -s -m -w <pid>`。
- 断言绑定宿主进程生命周期：宿主退出或崩溃后由 `caffeinate(8)` 的 `-w` 语义释放断言；
  插件卸载时额外 `clearInterval` + 对子进程 `SIGTERM`。
- 6 个 Schemastery 配置键：`enabled`、`mode`（`always` / `running-only`）、
  `preventIdleSystemSleep`、`preventSystemSleepOnAC`、`preventDiskSleep`、`preventDisplaySleep`。
- 每 15 秒一次 `reconcile()`：`always` 模式补拉子进程，`running-only` 模式按是否存在
  `status === 'running'` 的 agent 决定起停；定时器 `unref()`，不阻塞宿主退出。
- 斜杠指令 `/keepawake`（别名 `/caffeinate`）：`on` / `display` / `nodisplay` / `running` / `off`
  即时切换，其余输入落到状态报告；报告包含子进程 PID、绑定的 Host PID、已运行秒数、
  当前启动参数，以及 `pmset -g assertions` 过滤后的片段。
- `examples/com.user.caffeinate.plist`：可选的系统级 LaunchAgent 示例，插件不安装也不依赖它。

### Changed

- 公开包名统一为 `dsh-caffeinate`：`package.json` 的 `name`、`index.js` 的 `name` 导出、
  `cordis.patch.yml` 的 `insert.name` 与 `id`、以及指令输出的插件标识全部逐字一致。
- 依赖 `@deepseek-ai/schemastery` 由 DSH 自带：原先 `package.json` 里根本没声明，现补为
  `peerDependencies`（`>=3.0.0-0`）。仓库本来就不带 `node_modules`。
- 补齐开源元数据：`license`、`author`、`keywords`、`repository`、`homepage`、`bugs`、
  `publishConfig`、`files`。
- 新增 `README.en.md`、`LICENSE`、`CHANGELOG.md`、`.gitignore`、`assets/icon-180.png`、
  CI（语法 + 脱敏两道）与 `scripts/sanitize-check.mjs`。

### Notes

- 仅 macOS：非 `darwin` 平台不启动子进程，`lastError` 记录「不支持的操作系统平台」。
- 配置在 `apply()` 时读取一次，代码不监听设置变更；修改设置后何时生效取决于宿主是否重载插件。
