import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import z from "@deepseek-ai/schemastery";

const execFileAsync = promisify(execFile);

export const name = "dsh-caffeinate";
export const inject = [];

/** 两种模式的口径，报告与设置表单共用同一句。 */
const MODE_NOTE = {
  "running-only": "默认：仅 Agent 轮次执行时防休眠，起停最多延迟 15 秒",
  always: "主动选择：整个 DSH 会话期间防休眠，没有任务在跑也照样压住",
};

/** 子命令与别名 → 规范动作。未列出的词不改状态，只报告。 */
const ALIASES = new Map([
  ["status", "status"],
  ["always", "always"],
  ["on", "always"],
  ["start", "always"],
  ["display", "display"],
  ["screen", "display"],
  ["nodisplay", "nodisplay"],
  ["headless", "nodisplay"],
  ["running", "running"],
  ["auto", "running"],
  ["off", "off"],
  ["stop", "off"],
]);

/** 报告里「本次改动」一行的固定措辞：只写状态变化，不预判子进程结果（结果由「进程」行给出）。 */
const CHANGES = {
  status: "无",
  always: "切到 always：整个 DSH 会话期间防休眠",
  display: "切到 always，并阻止显示器息屏",
  nodisplay: "切到 always，并允许显示器息屏",
  running: "切到 running-only：仅 Agent 轮次执行时防休眠（交给下一轮自检）",
  off: "关闭本插件的防休眠",
};

const USAGE =
  "`status` 只报告 · `always` 整个会话防休眠 · `display` 再压住显示器 · `nodisplay` 允许息屏 · `running` 回到默认模式 · `off` 关闭";

export const Config = z.object({
  enabled: z
    .boolean()
    .default(true)
    .description(
      "默认开启。关闭后立刻停止本插件的 caffeinate 子进程并释放它的断言；系统上其它 caffeinate 不受影响。",
    ),
  mode: z
    .union(["always", "running-only"])
    .default("running-only")
    .description(
      "默认 running-only：仅当有 Agent 轮次执行时防休眠，起停最多延迟 15 秒。改成 always 则整个 DSH 会话期间都防休眠，没有任务在跑也照样压住。仅 macOS。",
    ),
  preventIdleSystemSleep: z
    .boolean()
    .default(true)
    .description(
      "默认开启，对应 -i：阻止系统空闲休眠，显示器照常息屏。四项全关时启动仍会兜底带上 -i。",
    ),
  preventSystemSleepOnAC: z
    .boolean()
    .default(true)
    .description(
      "默认开启，对应 -s：阻止整机睡眠。这条断言只在接入电源时生效，用电池时不拦（caffeinate 自身语义），插件不判断电源状态。",
    ),
  preventDiskSleep: z
    .boolean()
    .default(true)
    .description("默认开启，对应 -m：阻止磁盘空闲休眠。"),
  preventDisplaySleep: z
    .boolean()
    .default(false)
    .description(
      "默认关闭，对应 -d：开启后显示器不再息屏，也就不会因息屏自动锁屏。只在确实需要屏幕不自动息屏的场合打开。",
    ),
});

function normalizeConfig(raw = {}) {
  const cfg = typeof raw === "object" && raw !== null ? raw : {};
  return {
    enabled: cfg.enabled !== false,
    mode: cfg.mode === "always" ? "always" : "running-only",
    preventIdleSystemSleep: cfg.preventIdleSystemSleep !== false,
    preventSystemSleepOnAC: cfg.preventSystemSleepOnAC !== false,
    preventDiskSleep: cfg.preventDiskSleep !== false,
    preventDisplaySleep: Boolean(cfg.preventDisplaySleep),
  };
}

function buildCaffeinateArgs(state, hostPid) {
  const flags = [];
  if (state.preventIdleSystemSleep) flags.push("-i");
  if (state.preventSystemSleepOnAC) flags.push("-s");
  if (state.preventDiskSleep) flags.push("-m");
  if (state.preventDisplaySleep) flags.push("-d");
  if (flags.length === 0) flags.push("-i");
  flags.push("-w", String(hostPid));
  return flags;
}

/**
 * 读系统断言。返回 { ok, text }：ok 为真时 text 是给等宽块用的原始行，
 * 为假时 text 是一句可直接接在「发生了什么」后面的原因。
 */
async function queryPmsetAssertions() {
  if (process.platform !== "darwin") {
    return { ok: false, text: `当前平台 ${process.platform} 没有 \`pmset\`（仅 macOS 提供）` };
  }
  try {
    const { stdout } = await execFileAsync("/usr/bin/pmset", ["-g", "assertions"], {
      timeout: 4000,
    });
    const lines = stdout
      .split("\n")
      .map((line) => line.trimEnd())
      .filter((line) =>
        /PreventUserIdleSystemSleep|PreventSystemSleep|PreventUserIdleDisplaySleep|caffeinate|powerd/i.test(
          line,
        ),
      );
    const body = lines.length > 0 ? lines.join("\n") : stdout.slice(0, 600).trimEnd();
    return { ok: true, text: body.length > 0 ? body : "（pmset 未输出任何断言行）" };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, text: `\`pmset -g assertions\` 读取失败，4 秒超时或执行出错：${reason}` };
  }
}

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig);
  const state = {
    ...config,
    child: null,
    startedAt: null,
    lastArgs: [],
    lastError: null,
  };

  function stopCaffeinate() {
    const proc = state.child;
    state.child = null;
    state.startedAt = null;
    if (proc && !proc.killed) {
      try {
        proc.kill("SIGTERM");
      } catch {}
    }
  }

  function startCaffeinate() {
    if (process.platform !== "darwin") {
      state.lastError = `不支持的操作系统平台: ${process.platform}`;
      return false;
    }
    stopCaffeinate();
    const args = buildCaffeinateArgs(state, process.pid);
    try {
      const proc = spawn("/usr/bin/caffeinate", args, {
        stdio: "ignore",
        detached: false,
      });
      proc.on("error", (err) => {
        state.lastError = err instanceof Error ? err.message : String(err);
        if (state.child === proc) {
          state.child = null;
          state.startedAt = null;
        }
      });
      proc.on("exit", () => {
        if (state.child === proc) {
          state.child = null;
          state.startedAt = null;
        }
      });
      proc.unref();
      state.child = proc;
      state.startedAt = new Date();
      state.lastArgs = args;
      state.lastError = null;
      return true;
    } catch (err) {
      state.lastError = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  function hasRunningAgent() {
    try {
      const agents = ctx.get?.("agents");
      const entries = typeof agents?.list === "function"
        ? agents.list()
        : typeof agents?.values === "function" ? agents.values() : [];
      for (const agent of entries) {
        if (agent?.status === "running") return true;
      }
    } catch {}
    return false;
  }

  function reconcile() {
    if (!state.enabled) {
      stopCaffeinate();
      return;
    }
    if (state.mode === "always") {
      if (!state.child) startCaffeinate();
      return;
    }
    // Default running-only mode: hold assertions only while an agent turn runs.
    if (hasRunningAgent()) {
      if (!state.child) startCaffeinate();
    } else {
      stopCaffeinate();
    }
  }

  // Initial activation
  reconcile();

  // Periodic health & running-only check every 15s
  const timer = setInterval(() => {
    reconcile();
  }, 15_000);
  if (typeof timer.unref === "function") timer.unref();

  ctx.effect(() => () => {
    clearInterval(timer);
    stopCaffeinate();
  });

  function isRunning() {
    return Boolean(state.child && state.child.pid);
  }

  /** 状态行：平台 → 运行 → 关闭 → 失败 → 待命，顺序固定，同一状态永远同一句话。 */
  function statusLine() {
    if (process.platform !== "darwin") {
      return { icon: "⚪", label: `不支持（当前平台 ${process.platform}，仅 macOS）` };
    }
    if (isRunning()) return { icon: "🟢", label: "运行中" };
    if (!state.enabled) return { icon: "⚪", label: "已关闭" };
    if (state.lastError) return { icon: "🔴", label: "启动失败" };
    return { icon: "🟡", label: "待命（caffeinate 未运行，最长 15 秒内自检重试）" };
  }

  function buildReport({ action, rawWord, assertions }) {
    const running = isRunning();
    const status = statusLine();
    const uptimeSec = state.startedAt
      ? Math.max(0, Math.round((Date.now() - state.startedAt.getTime()) / 1000))
      : 0;

    const changeLine =
      action === null
        ? `无（未识别的子命令 \`${rawWord}\`，没有改动任何状态）`
        : CHANGES[action ?? "status"];

    const processLine = running
      ? `caffeinate PID \`${state.child.pid}\` → 绑定宿主进程 PID \`${process.pid}\``
      : "无（caffeinate 未运行）";

    const argsLine =
      state.lastArgs.length > 0
        ? `\`/usr/bin/caffeinate ${state.lastArgs.join(" ")}\`${running ? "" : "（上次启动）"}`
        : "—（尚未启动过）";

    const displayLine = state.preventDisplaySleep
      ? "阻止显示器息屏（带 -d）"
      : "允许显示器息屏（不带 -d）";

    const assertionSection = assertions.ok
      ? [
          "**系统断言**（`pmset -g assertions` 过滤结果）",
          "",
          "```text",
          assertions.text,
          "```",
        ]
      : [
          "**系统断言**",
          "",
          `- 发生了什么：${assertions.text}`,
          "- 当前状态：本插件的守护状态不受影响，仍按上面的「守护状态」执行",
          process.platform === "darwin"
            ? "- 下一步：稍后重发 `/keepawake` 重试，或直接在终端运行 `pmset -g assertions` 核对"
            : "- 下一步：在 macOS 上重发 `/keepawake` 才有断言可读",
        ];

    const errorSection = state.lastError
      ? [
          "**异常**",
          "",
          `- 发生了什么：${state.lastError}`,
          running
            ? `- 当前状态：caffeinate 仍在运行（PID \`${state.child.pid}\`），已持有的断言继续有效`
            : "- 当前状态：未持有断言，caffeinate 未运行",
          process.platform === "darwin"
            ? "- 下一步：确认 `/usr/bin/caffeinate` 存在且可执行，然后重发 `/keepawake always` 重试"
            : "- 下一步：本插件只在 macOS 上生效，其他平台请改用跨平台实现（见 README「与其它实现的关系」）",
        ]
      : [];

    const lines = [
      "**dsh-caffeinate · 防休眠报告**",
      "",
      "**守护状态**",
      "",
      `- 状态：${status.icon} ${status.label}`,
      `- 模式：\`${state.mode}\`（${MODE_NOTE[state.mode]}）`,
      `- 进程：${processLine}`,
      `- 已运行：${running ? `${uptimeSec} 秒` : "—（未运行）"}`,
      `- 参数：${argsLine}`,
      `- 屏幕：${displayLine}`,
      `- 本次改动：${changeLine}`,
      "",
      ...assertionSection,
    ];

    if (errorSection.length > 0) lines.push("", ...errorSection);

    lines.push(
      "",
      "**可用指令**（`/caffeinate` 与 `/keepawake` 等价）",
      "",
      `- ${USAGE}`,
    );

    return { kind: "success", text: lines.join("\n") };
  }

  async function handleCommand({ rawInput, args }) {
    const raw = String(rawInput ?? args ?? "").trim();
    const word = raw.toLowerCase();
    // 空输入等同 status：只报告，不提示"未识别"。
    const action = raw.length === 0 ? "status" : ALIASES.get(word) ?? null;

    if (action === "always") {
      state.enabled = true;
      state.mode = "always";
      state.preventDisplaySleep = config.preventDisplaySleep;
      startCaffeinate();
    } else if (action === "display") {
      state.enabled = true;
      state.mode = "always";
      state.preventDisplaySleep = true;
      startCaffeinate();
    } else if (action === "nodisplay") {
      state.enabled = true;
      state.mode = "always";
      state.preventDisplaySleep = false;
      startCaffeinate();
    } else if (action === "running") {
      state.enabled = true;
      state.mode = "running-only";
      reconcile();
    } else if (action === "off") {
      state.enabled = false;
      stopCaffeinate();
    }
    // action === "status" 或未识别：不改任何状态，只报告。

    const assertions = await queryPmsetAssertions();
    return buildReport({ action, rawWord: raw, assertions });
  }

  ctx.inject(["commands"], (cmdCtx) => {
    const definition = {
      description:
        "查看或切换 DSH 防休眠（仅 macOS）：默认 running-only，仅 Agent 轮次执行时防休眠；always 为整个 DSH 会话期间防休眠。改动只作用于本次运行，不落盘。",
      input: {
        hint: "[status | always | display | nodisplay | running | off]",
        attachments: false,
      },
      handler: handleCommand,
    };
    cmdCtx.commands.register({ name: "keepawake", ...definition });
    cmdCtx.commands.register({ name: "caffeinate", ...definition });
  });
}

export default { name, inject, apply, Config };
