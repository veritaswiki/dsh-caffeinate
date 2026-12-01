# dsh-caffeinate — keep the Mac awake only while an agent turn runs

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-blue.svg)](./.github/workflows/ci.yml)
[![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.1%20~%200.2.x-blue.svg)](./package.json)
[![npm](https://img.shields.io/npm/v/dsh-caffeinate)](https://www.npmjs.com/package/dsh-caffeinate)

## What this is

A macOS-only DSH plugin: **it calls the system `/usr/bin/caffeinate` while an agent turn is running**, and releases it the moment the turn ends.

It solves exactly one problem — an idle-sleeping Mac cutting off a running agent turn — at near-zero cost: no dependencies, no background daemon, no orphan processes.

**What it does not do**: it does not work on Windows or Linux (nothing is started there); it ships no separate panel and no visual status page (settings live in the host's standard config form, status comes from `/keepawake`); it adds no automatic policy beyond the mode switch (no grace period, no per-session reference counting).

## 30-second setup

**One sentence**: ask the agent inside DSH to install `dsh-caffeinate`; it calls `plugin_manager` with `install_bundle` (target `github:veritaswiki/dsh-caffeinate` or `dsh-caffeinate`) and then `set_bundle`.

Two manual paths:

1. **From GitHub**: in `plugin_manager`, `action: "install_bundle"` with `target: "github:veritaswiki/dsh-caffeinate"`, then `action: "set_bundle"`.
2. **From a local clone**: `target: "file:/abs/path/to/dsh-caffeinate"`; or edit the profile's `package.json` (`~/.dsh/profiles/<profile>/package.json`) — add `"dsh-caffeinate": "link:/abs/path/to/dsh-caffeinate"` to `dependencies` and `"dsh-caffeinate"` to the `dsh.profile.bundles` array, then install dependencies in the profile directory (DSH also does that on next start).

It takes effect on load: defaults are `enabled: true` and `mode: running-only`, so no extra switch is needed. The plugin-list title and description come from `locale/zh.json` and `locale/en.json`.

Dependency: `index.js` needs `@deepseek-ai/schemastery` (declared under `peerDependencies`). **DSH ships it**, so a normal install needs nothing extra; this repo contains no `node_modules`.

## How it works

### Host interfaces

The plugin touches three host capabilities: the `commands` service (registers `/keepawake` and `/caffeinate`), the optional `agents` service (is any turn running?), and `ctx.effect` (unload cleanup). `agents` is read through `ctx.get("agents")` and is **not an injected dependency** — when the host has no such service the plugin still loads, but `running-only` then always answers "no turn running", so nothing is held (it fails toward not holding the machine awake).

### Data (in-memory state machine)

On load it decides whether to `spawn("/usr/bin/caffeinate", args)`:

- arguments are assembled from the four switches in a fixed order `-i` `-s` `-m` `-d` (enabled ones only); when all four are off, a fallback `-i` is added;
- the tail is always `-w <host process PID>` — `process.pid`, the DSH host process that loaded the plugin, not `caffeinate`'s own pid;
- `stdio: "ignore"`, `detached: false`, then `unref()`, so it never holds the host open;
- `reconcile()` runs every 15 seconds (the timer is `unref()`ed): in `always` mode a missing child is restarted, in `running-only` mode the child starts and stops based on whether any agent has `status === "running"`;
- on unload it runs `clearInterval` and sends `SIGTERM` to the child; if the host exits on its own, `-w` makes `caffeinate` exit and release the assertion.

`-w` is `caffeinate(8)`'s "wait for the process with the specified pid to exit; the assertion is released when it does". A crash or kill therefore leaves no orphaned `caffeinate` holding the machine awake.

### UI

Two surfaces, both thin:

1. **Host config form**: six settings, each carrying its default and its consequence (see "Configuration");
2. **Slash commands**: `/keepawake` reports state and switches modes; the report has four fixed sections (see "Commands and UI").

There is no `client.js`: the plugin registers no Web UI element and reads no host theme tokens.

## Configuration

These are Schemastery `Config` fields, rendered in the host's settings form:

| Key | Type | Default | Consequence of changing it |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | `false`: immediately stops this plugin's `caffeinate` and releases its assertion; other `caffeinate` processes are untouched. Undo via settings or `/keepawake always\|running`. |
| `mode` | `"always"` \| `"running-only"` | `"running-only"` | `always`: awake for the whole DSH session, even with no task running; `running-only`: awake only while an agent turn runs, with up to 15 seconds of start/stop delay. |
| `preventIdleSystemSleep` | boolean | `true` | `false`: drops `-i` (system idle sleep). If all four are off, the start still adds `-i`. |
| `preventSystemSleepOnAC` | boolean | `true` | `false`: drops `-s` (system sleep). That assertion only applies on AC power, so on battery it would not hold anyway. |
| `preventDiskSleep` | boolean | `true` | `false`: drops `-m` (disk idle sleep). |
| `preventDisplaySleep` | boolean | `false` | `true`: adds `-d`; the display stops sleeping, so auto-lock-on-display-sleep no longer happens either. |

The default build is (`-d` off by default):

```text
/usr/bin/caffeinate -i -s -m -w <host process PID>
```

**Invalid values** (`normalizeConfig` fallbacks, listed separately):

- booleans: everything except an explicit `false` counts as on; `preventDisplaySleep` goes through `Boolean()`, so any truthy value counts as on (including the string `"false"`);
- `mode`: only a literal `"always"` selects `always`; typos, empty values and other types all fall back to `running-only`;
- `enabled`: everything except an explicit `false` counts as on.

**When it takes effect**: config is read once in `apply()`; there is no config-change listener. After editing settings, **reload the plugin or restart DSH**; to switch immediately, use `/keepawake`.

0.1.2 touches no config key and no default, so upgrading needs no migration. Defaults ship with the package (`config` in `cordis.patch.yml`); if you explicitly chose `always` in the settings form, re-check `mode` after an upgrade — the default since 0.1.1 is `running-only`, and `/keepawake running` only switches the current run.

## Commands and UI

### Slash commands

`/keepawake` and `/caffeinate` register the same handler:

| Input | In-memory state | Child process |
| --- | --- | --- |
| `/keepawake` (empty) · `status` | unchanged | report only |
| `always` / `on` / `start` | `enabled=true`, `mode=always`, display policy reset to the configured `preventDisplaySleep` | stop then start: PID and uptime reset |
| `display` / `screen` | `enabled=true`, `mode=always`, `preventDisplaySleep=true` | stop then start |
| `nodisplay` / `headless` | `enabled=true`, `mode=always`, `preventDisplaySleep=false` | stop then start |
| `running` / `auto` | `enabled=true`, `mode=running-only`; **display policy keeps its previous value** | left to `reconcile()`, no forced restart |
| `off` / `stop` | `enabled=false` | stopped |
| any other word | unchanged | report only, and the «本次改动» line states it was unrecognized and changed nothing |

Command changes are **not persisted**: they only mutate memory, and a reload returns to the configured values.

`display` / `nodisplay` also set `mode` to `always` — a single command does not express "display stays awake + awake only during turns". That combination takes two commands: `display` first, then `running` (which keeps the display policy). The path exists, but no single command leads straight to it.

### UI elements

| Element | Where | Content |
| --- | --- | --- |
| Six settings | Host settings form | each description carries its default and consequence, see "Configuration" |
| Plugin card | Plugin list | `meta.title` and `meta.description` from `locale/*.json` |
| `keepawake`, `caffeinate` entries | Slash-command list | one-line description plus the input hint `[status \| always \| display \| nodisplay \| running \| off]` |
| Sleep-guard report | Command output | four fixed sections, see below |

### What the report looks like

Every invocation returns the same sections in the same order: **state → system assertions → exception (only when there is one) → available commands**.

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

The assertion section pastes the filtered `pmset` output into a monospace block (excerpt):

```text
   pid 51234(caffeinate): [...] 00:02:08 PreventUserIdleSystemSleep named: "caffeinate command-line tool"
   Details: caffeinate asserting on behalf of Process ID 44322
```

The command section is always one line: `status` reports only · `always` keeps the whole session awake · `display` also holds the display · `nodisplay` lets the display sleep · `running` returns to the default mode · `off` turns it off.

Report field names stay in Chinese because the plugin's output language is Chinese; the digest above is the literal text a user sees.

Status words come from a fixed set of five, always the same sentence: `运行中` (running) / `待命` (standby, not running, re-checked within 15 s) / `已关闭` (off) / `启动失败` (failed to start) / `不支持` (unsupported). When the child is not running, the parameter line is labelled «（上次启动）» so an old command line is not mistaken for the effective one.

## Interaction and motion

The plugin draws no UI and contains **no animation, transition or keyframe** — motion in terminal output only gets in the way of reading, so this layer is deliberately zero. Readability comes from structure, not effects: fixed sections, fixed key order, fixed status words, machine-readable values in monospace blocks, PIDs and arguments in inline code. `prefers-reduced-motion` has no surface here (there is nothing to reduce); the host settings form and command palette animate on the host's own terms, which the plugin does not override.

If any motion is ever introduced, it follows the charter grammar: enter `cubic-bezier(0.23, 1, 0.32, 1)`, exit `cubic-bezier(0.32, 0, 0.67, 0)` (duration = enter × 0.72), steps of 0 / 110 / 150 / 200 / 260 / 320 ms, `transform` and `opacity` only, no bounce, `transition` rather than one-shot `@keyframes`, and a zero-duration `prefers-reduced-motion` branch that still leaves the state distinguishable.

## Known limitations and failure behaviour

### Failure behaviour: one three-part voice

The voice is fixed as "what happened → what the state is now → what to do next"; the report's exception and assertion sections are written that way.

| Case | What happened | Current state | Next step |
| --- | --- | --- | --- |
| Not macOS | no `spawn` happens; the `always` branch only records `不支持的操作系统平台: <platform>` | no `caffeinate`, no assertion; the report shows `不支持` | use it on macOS, or switch to a cross-platform implementation (below) |
| No `caffeinate` / start failure | `spawn`'s `error` or a thrown exception lands in `state.lastError` | the report shows `启动失败`, and the process line reads "not running" | make sure `/usr/bin/caffeinate` exists and is executable, then re-send `/keepawake always` |
| Host exposes no `agents` service | `running-only` always answers "no turn running" | nothing is held; the report shows `待命` | use `mode: always` or `/keepawake always` |
| `pmset` fails or times out after 4 s | the assertion section fails and states the reason | the plugin's own state is unaffected | re-send `/keepawake` later, or run `pmset -g assertions` in a terminal |
| Settings edited but nothing changed | config is read once in `apply()` | still running on the old config | reload the plugin or restart DSH; use `/keepawake` for anything urgent |

### Limitations, one by one

- **macOS only.** Any platform other than `darwin` spawns nothing and holds no assertion.
- **`-w` watches the host main process.** Processes DSH forks are outside the binding: their absence cannot keep `caffeinate` alive and their presence cannot extend it — when the main process goes, this layer of assertion ends.
- **`running-only` is 15-second polling**, not event driven; start/stop can lag up to 15 seconds. A turn shorter than that window may never be covered.
- **Config is not hot-reloaded** (see the table above).
- **Command changes are not persisted**: a reload returns to the configured values.
- **`display` / `nodisplay` force `mode: always`**; combining "display stays awake" with "awake only during turns" takes `display` then `running`.
- **`always` resets the display policy to the configured value**: with `preventDisplaySleep: false`, `/keepawake always` allows the display to sleep.
- **`-s` only applies on AC power** — `caffeinate`'s own semantics; the plugin does not read power state.
- **Assertions do not merge**: with a system-level `caffeinate` present (for example the resident LaunchAgent in `examples/com.user.caffeinate.plist`), both layers hold assertions and `/keepawake off` turns off only the plugin's layer.
- **The report waits on `pmset`**: `pmset -g assertions` takes up to 4 seconds, and the command response waits for that timeout.
- **Report copy is Chinese** and does not follow the host language; `locale/*.json` covers only the plugin-list title and description.
- **No unit tests**: the gate is `node --check` plus the sanitization scan; `scripts/sanitize-check.mjs` checks text, not behaviour.

### When to use another implementation

Two other implementations of the same problem exist on npm. The trade-offs are stated here so nobody has to compare by hand (facts below come from their READMEs and npm metadata as of 2026-12-01):

| | This package `dsh-caffeinate` 0.1.2 | `bearice/dsh-keep-awake` 0.4.0 | `wjvalue/dsh-mac-keep-awake` 1.4.2 |
| --- | --- | --- | --- |
| Platform | macOS only | Windows / macOS / Linux | macOS only |
| When it holds | `running-only` (a turn is running) or `always` (whole session) | running agents, subagents and background jobs; released after a grace period (default 60 s) once everything is idle | any running DSH session, ref-counted per session id |
| Detection | 15-second polling of `agents.list()` | 5-second polling plus event rescans (`agent/status`, subagent, job-set changes) | subscribes to `agent/status` and similar signals |
| Assertion | `-i -s -m` (optional `-d`) + `-w <host pid>` | `caffeinate [-d] -i -s` on macOS | `caffeinate -i` (optional `-d`, `-t`) + `-w <host pid>` |
| Control surface | host config form + `/keepawake` | localized Web settings page (manual hold, schedule hold) | config only, no separate page |
| Failure handling | recorded in `lastError`, retried on the next pass | see its README | exponential backoff capped at 60 s, never gives up |
| Node / DSH | `>=20` / `0.2.2-rc.1 ~ 0.2.x` | `>=22` / `0.2.0-rc.1 ~ 0.2.x` | `>=20` / no `engines.dsh` |

How to choose: needs Windows or Linux, or wants a grace period before releasing, take `dsh-keep-awake`; wants each session bound precisely and cares about force-reclaiming an assertion that ignores `SIGTERM`, take `dsh-mac-keep-awake`; only wants "work in progress holds it, nothing running releases it" on a Mac with a slash-command control surface and the smallest code, take this package. It is named `dsh-caffeinate` rather than `dsh-keep-awake` because the latter is taken on npm.

## Compatibility

| Item | Requirement |
| --- | --- |
| Platform | macOS (`darwin`); `/usr/bin/caffeinate` (bundled with the system) |
| DSH | `>=0.2.2-rc.1 <0.3.0` (`engines.dsh`); developed and verified on 0.2.2-rc.5 |
| Node | `>=20` (this plugin); the host may require more — DSH 0.2.2-rc.5 needs `>=24.9.0` |
| `@deepseek-ai/schemastery` | `>=3.0.0-0` (`peerDependencies`, shipped with DSH) |
| Host services | `commands` (required), `agents` (optional; without it `running-only` does not hold) |

The `agents` read tries `list()` first and falls back to registries that only expose `values()`; DSH 0.2.2-rc.5 provides `list()`.

## Roadmap

See [`ROADMAP.md`](./ROADMAP.md). The maintenance plan for the current version 0.1.2 is **section 1 (v0.2.0: host 0.3.0 compatibility + event-driven detection + structured report)**; section 3 records what this round **does not** do (cross-platform, a separate panel, more display-assertion combinations).

## Uninstall and rollback

- **Uninstall (recommended)**: in `plugin_manager`, `action: "set_bundle"` with `enabled: false`, or `action: "remove_bundle"`.
- **Manual uninstall**: remove `dsh-caffeinate` from the profile's `package.json` (`dependencies` and `dsh.profile.bundles`), then restart DSH.
- **How the assertion is released**: plugin unload runs the `ctx.effect` disposer → `clearInterval` plus `SIGTERM` to the child; if the host exits directly, `-w` makes `caffeinate` exit on its own. Neither path leaves an orphan.
- **Roll back to 0.1.1**: `npm i dsh-caffeinate@0.1.1`, or point the profile's `link:` at a directory checked out at `git checkout v0.1.1`. 0.1.2 changes copy, report sections and the packaging list only; config keys and command semantics are unchanged, so no migration is needed.
- **A system-level LaunchAgent is not ours to manage**: if you installed `examples/com.user.caffeinate.plist` yourself, unload it with `launchctl bootout`.

## License

MIT © 2026 veritaswiki
