# dsh-plugin-runtime-gate

DSH 插件运行时验证与兼容性矩阵。它在**隔离的临时 DSH profile** 中安装你的插件，启动真实的 headless agent loop，用本地回环 Mock LLM 驱动一次工具往返，检查 Hook 瀑布是否被吞、目标插件是否激活、工作区是否出现意外副作用，并把结果写成**哈希绑定的收据（receipt）**与**兼容性矩阵（matrix）**。同时提供一个 DSH Host 设置页，在图形界面里查看已安装第三方插件的证据与过期状态。

> **非官方声明**：这是社区工具，不是 DeepSeek 官方项目，不代表官方兼容性背书，也不是安全审计。验证会在临时 `DSH_HOME` 中执行插件代码，插件拥有当前用户权限；它不是沙箱。L4 场景由插件作者声明，纯客户端 UI 行为不在 headless 门禁覆盖范围内。

## 1. 它做什么 / 不做什么

**做：**

- 用真实 `npm pack` 产物（或已安装目录）在临时 `DSH_HOME` 里执行 `dsh plugin add`，观察官方安装器是否接纳 `engines.dsh`。
- 启动真实 DSH `--profile headless` agent loop，使用回环地址的 Mock LLM（DeepSeek/Anthropic Messages SSE 协议），不需要真实 API Key。
- 通过内部探针插件记录 7 个核心 Hook 是否全部被调用（识别吞掉 `next()` 的监听器）、`gate_probe` 工具是否完成真实 tool_use → tool_result 往返、工作区是否只出现预期文件。
- 支持作者声明的 L4 场景（`dsh-plugin-runtime-gate.config.json`）：脚本化模型工具调用/文本回复，并对工具可用性、工具调用状态与输入、工具结果、系统提示词片段、工作区变更、最终文本、退出码做断言。
- `--full` 执行 L5 卸载检查：`dsh plugin remove` 后 profile 仍能启动且目标 Loader 条目消失。
- 生成 `receipt.json`、`summary.md`、`matrix.json`、`matrix.md`，可写入本地注册表 `$DSH_HOME/runtime-gate/registry.json`。
- DSH 设置页（`设置 → 运行时门禁`）展示已安装第三方插件的状态、最近证据、过期原因，并可显式触发重新验证（后台运行同一 CLI）。

**不做：**

- 不替代安全审计、沙箱或代码审查；不保证插件没有恶意行为。
- 不调用真实大模型，不评估提示词质量、回答质量、真实网络/多模态行为。
- 不渲染或测试插件的前端 UI；纯客户端插件会得到 `inconclusive / client-only-not-covered`，而不是 pass。
- 不自动安装、启用、移除或修改用户 profile 中的插件；设置页触发的验证只在临时 `DSH_HOME` 中操作，并由 CLI 清理。
- 不绕过 DSH 官方版本兼容检查（`engines.dsh` / `allow-version`）；安装被拒会直接记为 `declared-incompatible`。
- 不修改 DSH 官方代码，不依赖运行时 npm 包（`vendor/` 为有意提交的 vendored 副本）。

## 2. 环境要求

- **DSH**：`^0.3.0-rc.4`（本版按 `0.3.0-rc.4` 实测）。Runtime Locator 会过滤掉不支持的旧版本（例如 `0.2.2-rc.5`）。
- **Node.js**：CLI 自身要求 `>=24.9`。注意 DSH `0.3.0-rc.4` 自身要求 `^24.22.3 || >=26.13.1`；用 npm 安装的 DSH 作为运行时，请确保 Node 满足 DSH 要求。DeepSeek Harness Desktop 自带满足要求的 Node/Electron 运行时。
- **打包本地插件目录**：需要可用的 `npm`（执行 `npm pack`，尊重 `files`/`.npmignore`/prepack）。也可以直接传入已打包的 `.tgz`，或用 `--installed` 直接打包已安装目录（不运行生命周期脚本）。
- **DSH `plugin add`**：桌面版 CLI 自动使用内置 pnpm；npm 版 DSH 需要 `pnpm` 在 `PATH` 中（由 DSH 自身要求决定）。

## 3. 安装与启用

### 3.1 作为 DSH 插件安装（带设置页）

```bash
dsh plugin add dsh-plugin-runtime-gate
```

或在 DeepSeek Harness Desktop 的插件管理中安装。包声明了 `dsh.bundle.patch`，DSH 会把它加入 profile bundles，并在设置中注册 `运行时门禁`（`Runtime Gate`）分区。

默认 Host 配置（`cordis.patch.yml`）：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 关闭后状态页只读，设置接口拒绝触发验证 |
| `maxAgeDays` | `7` | 收据超过该天数显示为“证据过旧”（不删除历史） |
| `autoVerify` | `off` | `off` 或 `on-stale`；后者只自动重验**已有收据且已 stale** 的插件，不会运行从未验证过的插件 |
| `runtimePath` | `''` | 可选显式 DSH 运行时路径；留空使用当前 profile 的安装或自动探测 |
| `keepHistory` | `50` | 本地注册表保留的收据上限 |

### 3.2 仅使用 CLI

```bash
npx dsh-plugin-runtime-gate --help
# 或在本仓库中：
node bin/dsh-plugin-runtime-gate.mjs verify ./path/to/plugin --full --out runtime-gate-out
```

## 4. 快速开始

```bash
# 通用验证（L0–L3）；若插件根目录有 dsh-plugin-runtime-gate.config.json 自动进入 L4
npx dsh-plugin-runtime-gate verify ./my-plugin --out runtime-gate-out

# 含 L5 卸载检查、输出 JSON、写入本地注册表
npx dsh-plugin-runtime-gate verify ./my-plugin --full --json --register --out runtime-gate-out

# 显式指定 DeepSeek Harness Desktop 运行时（Windows 示例）
npx dsh-plugin-runtime-gate verify ./my-plugin --dsh "D:\Program Files\DeepSeek Harness\DeepSeek Harness.exe" --full

# 查看自动探测到的运行时
npx dsh-plugin-runtime-gate runtime --json

# 同一插件在多个 DSH 运行时上验证并生成矩阵
npx dsh-plugin-runtime-gate matrix ./my-plugin --dsh <runtime-A> --dsh <runtime-B> --full --out matrix-out

# 仅合并已有收据（目录或 JSON 文件）生成矩阵
npx dsh-plugin-runtime-gate matrix --merge runtime-gate-out --merge other-out --out matrix-out
```

验证完成后：

- `runtime-gate-out/receipt.json`：机器可读收据（`dsh-plugin-runtime-gate/receipt`）。
- `runtime-gate-out/summary.md`：人类可读摘要。
- `matrix-out/matrix.json` 与 `matrix.md`：按插件与 `(DSH, 平台, 架构)` 聚合的矩阵；`matrix` 还会把本次新收据写入 `matrix-out/receipts/.../receipt.json`。

## 5. CLI 参考

```text
dsh-plugin-runtime-gate <command> [options]

命令：
  verify [plugin]    打包/读取一个插件，在隔离的临时 headless DSH profile 中验证
  matrix [plugin]    在多个 DSH 运行时上验证，和/或合并已有收据生成兼容性矩阵
  runtime            打印解析到的 DSH 运行时
  help               显示帮助
```

### 5.1 选项

| 选项 | 说明 |
|---|---|
| `--dsh <spec>` | DSH 包目录、`lib/bin.js`、`package.json`、DeepSeek Harness 可执行文件，或版本号（如 `0.3.0-rc.4`）。`matrix` 可重复传入多个 |
| `--config <file>` | L4 场景配置路径；缺省查找 `<plugin>/dsh-plugin-runtime-gate.config.json` |
| `--out <dir>` | `verify` 写 `receipt.json`/`summary.md`；`matrix` 写 `matrix.json`/`matrix.md` 及新收据 |
| `--json` | stdout 只输出 JSON；进度日志走 stderr |
| `--full` | 执行 L5 卸载检查 |
| `--installed` | 把目录视为已安装包直接打包（不运行 npm 生命周期脚本）；Host 设置页内部使用 |
| `--ignore-scripts` | 本地目录 `npm pack` 时加 `--ignore-scripts` |
| `--keep-temp` | 保留临时 `DSH_HOME`/工作区以便排查（stderr 会打印路径） |
| `--timeout <seconds>` | 每条命令/每次运行的超时（默认 180 秒；L4 `timeoutSec` 可覆盖场景运行） |
| `--register` | 将收据写入 `$DSH_HOME/runtime-gate/registry.json` |
| `--state-dir <dir>` | 覆盖注册表状态目录 |
| `--keep-history <n>` | 注册表保留条数上限（默认 50） |
| `--merge <path>` | 仅 `matrix`：合并收据文件/目录；可重复 |
| `--quiet` | 抑制人类可读摘要输出 |

### 5.2 退出码

| 退出码 | 含义 |
|---|---|
| `0` | `pass`（`matrix`：所有收据均 pass） |
| `1` | `fail`（`matrix`：任一收据 fail） |
| `2` | 用法错误、运行时不可用/不支持、打包/内部设置错误 |
| `3` | `inconclusive`（`matrix`：无 fail 但有不确定项） |

## 6. DSH 运行时解析

`--dsh` 显式指定优先；否则检查环境变量 `DSH_RUNTIME_PATH` / `DSH_INSTALL_DIR`；否则自动探测：

1. 从插件目录与当前目录向上查找 `node_modules/@deepseek-ai/dsh`。
2. 常见 DeepSeek Harness Desktop 安装位置（`DSH_DESKTOP_EXE` / `DSH_DESKTOP_INSTALL_DIR`、Windows Program Files / LocalAppData Programs、macOS Applications）。
3. `PATH` 中的 `dsh` / `dsh.cmd` 垫片：识别桌面 wrapper（指向 `resources/app.asar/.../dsh-desktop-host/lib/cli.js`）与 npm 安装（`node_modules/@deepseek-ai/dsh/lib/bin.js`）。

所有候选都会运行 `--version` 并按 `^0.3.0-rc.4` 过滤；自动模式在支持的候选里选择版本最高者。桌面运行时通过 `DeepSeek Harness.exe --expose-internals <desktop-cli.js>` 且 `ELECTRON_RUN_AS_NODE=1` 调用，无需 shell。

## 7. 验证等级

| 等级 | 名称 | 判定内容 |
|---|---|---|
| `L0` | 产物与声明 | 读取打包后的 manifest；`engines.dsh` 等声明进入收据 |
| `L1` | 安装 | 真实 `dsh plugin --profile headless add <tgz>` 成功；bundle 被 profile 选中（若声明为 bundle）；探针包安装成功 |
| `L2` | 激活 | 探针观察到目标包在 Loader 中有条目且 `state === 2` 且未 disabled |
| `L3` | 通用真实 loop | 真实 headless agent loop 完成；7 个核心 Hook 全部经过；`gate_probe` 恰好一次成功往返；工作区只出现探针标记文件；无未处理运行时错误 |
| `L4` | 作者声明场景 | `dsh-plugin-runtime-gate.config.json` 中每个场景的脚本与断言全部通过 |
| `L5` | 干净卸载 | `dsh plugin remove` 后 profile manifest 不再引用目标，headless 仍可启动且目标 Loader 条目消失 |

`verdict` 规则：任一检查 `fail` → `fail`；否则任一 `inconclusive` → `inconclusive`；否则 `pass`。`highestLevel` 按顺序累计：L2 未通过时不会把 L3 探针 loop 的通过算作目标插件通过；L3 未通过不会进入 L4/L5 声明。

**激活分类：**

- 无目标 Loader 条目且 manifest 仅声明 `dsh.client`（没有 `dsh.bundle`）→ `inconclusive / client-only-not-covered`。
- 条目存在但缺少服务（例如未组合的 web 服务）→ `inconclusive / env-service-missing`。
- 条目存在但 disabled 或状态非激活（例如 `apply` 抛错）→ `fail / entry-inactive`。
- 完全找不到条目 → `fail / entry-missing`。

**通用 loop 细节：**

- 每个验证使用全新临时目录（`os.tmpdir()/dsh-plugin-runtime-gate-*`）下的 `home/`、`workspaces/`、`artifacts/`、`pack/`；`DSH_HOME` 指向临时 `home/`。
- 探针包 `dsh-runtime-gate-probe` 作为普通依赖安装，并通过 `--patch` overlay 插入 Loader；目标若没有 `dsh.bundle`（普通依赖）也会被 overlay 插入以便激活。
- Mock LLM 只监听 `127.0.0.1` 临时端口。带 `tools` 的请求视为**主 agent 请求**并消费脚本步骤；不带 `tools` 的辅助请求（如会话标题）固定返回纯文本，不消耗脚本。
- 通用探针要求模型脚本先调用一次 `gate_probe`（`marker: "runtime-gate"`），随后返回文本。探针工具在会话工作区写入 `gate-probe-runtime-gate.txt`；任何其他新增/修改/删除都会触发 `unexpected-workspace-change`。

## 8. L4 作者场景配置

在插件根目录放置 `dsh-plugin-runtime-gate.config.json`（或通过 `--config` 指定）。完整 JSON Schema 见 [`schema/scenario.v1.schema.json`](schema/scenario.v1.schema.json)，示例见 [`examples/dsh-plugin-runtime-gate.config.json`](examples/dsh-plugin-runtime-gate.config.json)。

```json
{
  "schemaVersion": 1,
  "timeoutSec": 120,
  "profilePatch": "optional-extra-overlay.yml",
  "scenarios": [
    {
      "name": "hello tool greeting",
      "prompt": "Call the hello tool for Ada, then reply Done.",
      "llm": [
        { "tool": "hello", "input": { "name": "Ada" } },
        { "text": "Done." }
      ],
      "expect": {
        "toolsAvailable": ["hello", "gate_probe"],
        "toolCalls": [{ "name": "hello", "status": "ok", "input": { "name": "Ada" } }],
        "toolResultContains": "Hello, Ada",
        "systemPromptContains": ["..."],
        "workspaceChanges": ["out/*.txt"],
        "exitCode": 0,
        "finalTextContains": "Done."
      }
    }
  ]
}
```

字段说明：

- `schemaVersion` 必须为 `1`；`scenarios` 1–20 项，名称不可重复。
- `timeoutSec`（可选，1–600）：覆盖本配置中各场景的运行超时；`profilePatch`（可选）：相对配置文件所在目录的额外 DSH `--patch` 文件，必须存在。
- `llm`（1–50 步）：每步只能是 `{ "tool", "input"? }` 或 `{ "text" }` 之一。`tool` 必须出现在该次请求的 tools 列表中，否则记录 `missingTools` 并失败。脚本步骤耗尽后仍有主请求 → `unexpectedRequests` 失败。
- `expect`（可省略）：

| 字段 | 断言 |
|---|---|
| `toolsAvailable` | 首次主请求提供给模型的 tools 必须包含全部列出的工具 |
| `toolCalls` | 每项可为工具名或 `{ name, status: "ok"\|"error", input? }`；要求存在匹配调用，其 `input` 是期望对象的子集，且对应 `tool_result` 状态为 `completed`（ok）或 `error` |
| `toolResultContains` | 至少一个工具结果文本包含该子串 |
| `systemPromptContains` | 至少一个主请求的 system 文本包含每个片段 |
| `workspaceChanges` | 场景工作区中所有新增/修改/删除路径都必须匹配其中某个 glob（`*`、`?`）；未声明任何路径意味着不允许工作区变更 |
| `exitCode` | headless 进程退出码（默认 0）；为 0 时还要求 `final` 事件且 reason 为 `completed` |
| `finalTextContains` | 最终 `final` 事件文本包含该子串（仅当 `exitCode === 0` 时检查） |

场景运行同样要求 7 个核心 Hook 全部被观察到。场景配置只应在插件作者信任的代码上使用——它会让 Mock LLM 调用你声明的工具，而工具就是插件自己的代码。


## 9. 收据、注册表与兼容性矩阵

### 9.1 收据（receipt）

`receipt.json` 的关键字段（完整 Schema 见 [`schema/receipt.v1.schema.json`](schema/receipt.v1.schema.json)）：

| 字段 | 说明 |
|---|---|
| `schemaVersion` / `kind` | `1` / `dsh-plugin-runtime-gate/receipt` |
| `runner` | 运行器名称、版本、profile（`headless`）与 CLI 进程 Node 版本 |
| `subject` | 插件名、版本、`enginesDsh`、相关 peer 范围、`tarballSha512`、`filesSha256`、`fileCount`、`manifestKind`、来源类型与打包方式 |
| `runtime` | 被测 DSH 版本、平台、架构、DSH 内部 Node 版本（来自探针观测） |
| `declared` | `engines.dsh` 范围、`admitted`（真实安装器是否接纳）、来源 `dsh-install` |
| `verdict` / `highestLevel` | `pass`/`fail`/`inconclusive` 与 `L0`–`L5` |
| `checks` | 逐项检查：`id`、`level`、`status`、可选 `code`/`message`/`evidence` |
| `observations` | 通用 loop 观测：Hook 计数、目标 Loader 条目、探针调用次数、工作区变更、Mock 请求计数、场景摘要 |
| `summary` | 检查状态计数、场景数 |
| `receiptDigest` | 对除 `receiptDigest` 外的收据内容做键排序后的 `sha256:<hex>` |

绑定关系：

- `filesSha256` 对打包内所有文件的相对路径、字节长度与内容哈希做确定性排序摘要，与 tar 元数据/顺序无关。
- `tarballSha512` 是实际传入 DSH 安装器的 `.tgz` 字节的 SRI SHA-512。
- `receiptDigest` 覆盖整份收据（含上述哈希与全部检查）；任何字段被改写都会导致校验失败。
- 收据不保存绝对路径、环境变量值或完整 system prompt；诊断消息会被截断并脱敏常见 token 形态。

### 9.2 本地注册表

- 默认目录：`$DSH_HOME/runtime-gate/`（`DSH_HOME` 为空/未设置时为 `~/.dsh/runtime-gate/`）。
- `registry.json`：`{ schemaVersion: 1, receipts: [...] }`，按 `name@version + filesSha256/tarballSha512 + dshVersion + platform + arch + runner.version` 去重替换，按 `startedAt` 倒序截断到 `keepHistory`。
- `reports/<name>@<version>-<timestamp>/`：设置页触发验证时 CLI 写入的 `receipt.json` 与 `summary.md`。
- 读取损坏或形状不符的 `registry.json` 时不会崩溃：忽略其内容并返回 warnings。

### 9.3 设置页状态分类

| 状态 | 含义 |
|---|---|
| `verified-scenarios` | 收据 pass 且包含通过的 L4 场景检查 |
| `verified-loop` | 收据 pass 且达到 L3（或仅有 L5 卸载而无场景） |
| `boot-only` | 收据 pass 但只到 L1/L2 |
| `stale` | 收据的 DSH 版本、插件版本、平台或架构与当前不一致 |
| `aged` | 超过 `maxAgeDays` |
| `failed` | 最近收据 verdict 为 fail |
| `inconclusive` | 最近收据 verdict 为 inconclusive |
| `unverified` | 没有收据 |

### 9.4 兼容性矩阵

`matrix.json`（Schema：[`schema/matrix.v1.schema.json`](schema/matrix.v1.schema.json)）按 `name + version + filesSha256` 聚合 `subjects`，每个 subject 下按 `(dshVersion, platform, arch, runnerVersion)` 保留最新一份收据作为一个 cell。`declaredAdmitted` 来自真实安装结果，`verdict`/`highestLevel` 来自观测，二者分开呈现，避免把“声明可安装”误读为“运行时已验证”。

## 10. DSH 设置页（Host 插件）

安装后，本插件在 DSH 0.3 中提供两个入口；两者都由客户端在 `ctx.configForms.whileServed(['runtime-gate'], ...)` 内注册，Host 不再提供该配置命名空间时自动注销：

- **设置 → 运行时门禁**：`settings.section`（id `runtime-gate`，order 90）及导航图标 `settings.section.icon`（同 id；16px 单色 outline，`currentColor`）。
- **插件管理 → 本插件行配置**：`plugins.row.config`（key `dsh-plugin-runtime-gate#runtime-gate`，locale 命名空间 `settings.runtime-gate`，`view: 'summary'` 返回摘要，页面视图隐藏重复标题）。

`package.json` 的 `dsh.client.inject` 声明 `@deepseek-ai/dsh-client-locale`、`@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-client-ui-settings` 与 `@deepseek-ai/dsh-client-ui-plugin-manager`；客户端自身 `inject` 为 `['slots', 'locale', 'configForms']`。页面使用 DSH 共享 `Menu` + `IconChevronDownOutlineRegular` 原语渲染下拉框，所有颜色与圆角取自 `--dsw-alias-*` / `--dsw-radius-*` tokens。

- **概览**：已验证 / 仅启动 / 待重验 / 证据过旧 / 失败 / 环境边界 / 未验证计数；当前 DSH 版本与注册表收据数；刷新按钮。状态接口不可用（例如非回环部署）时只降级状态区并给出说明，配置表单仍可使用。
- **门禁设置**：编辑 `enabled`、`maxAgeDays`、`autoVerify`、`runtimePath`、`keepHistory`。表单读取 `ctx.configForms.get('runtime-gate')` 的 `getSnapshot()`（`loading` / `ready` / `error`）、`writable`、`revision` 并订阅 `subscribe`；保存通过 `form.mutate(ops, revision)` 原子提交变化字段的 `{op:'set', path:[key], value}`；“恢复默认”提交全部 5 个字段的 `{op:'unset', path:[key]}`；“放弃修改”重新采用最新快照。保存冲突（`mutate` 返回 false）时表单已刷新但保留草稿，提示确认后再次保存；只读、加载中、配置不可用（可重试）分别显示。
- **已安装第三方插件**：只列出当前 profile 的第三方插件（排除 `@deepseek-ai/*` 与本插件自身）；每行显示版本、类型、状态徽标、原因、最近证据（DSH 版本/平台/等级/时间/短哈希/运行器版本）与收据数。
- **重新验证**：点击后先确认，再调用本插件 CLI 在临时 `DSH_HOME` 中验证；同一时间只允许一个任务，页面轮询状态；可请求取消（子进程尚未 spawn 时也能取消）。按钮只会把已发现的已安装包名传给后端，前端不能传任意路径。
- **复制命令**：复制等价的手工 CLI 验证命令（含 `--full --register`）。
- **交互与视觉**：配置项旁 `ⓘ` 悬停/聚焦显示 fixed 定位并按视口夹取的提示气泡；操作结果以右下角 toast（`--dsw-alias-bg-overlay` 背景）呈现；页脚操作顺序为 保存（primary）→ 放弃修改 → 恢复默认。主图标 `assets/icon.svg` 为 36×36 透明底、浅蓝→深蓝渐变播放圆 + 青色对勾徽章，与同仓插件图标规范一致。

### 10.1 状态/任务接口

- 路径：`/runtime-gate/api`（仅当 `webServer.host` 为回环地址时注册）。
- 安全边界：`auth: 'required'` 走 DSH Web 自身鉴权；要求 `X-Runtime-Gate: 1` 请求头；有 `Origin` 时必须与 `Host` 同源且协议匹配；响应 `Cache-Control: no-store`。
- `GET`：返回状态板（`plugins`、`summary`、`config`、`defaults`、`fields`、`runtime`、`running`、`lastRun` 等）。
- `POST` JSON：
  - `{ "action": "verify", "name": "<已安装包名>" }`
  - `{ "action": "cancel" }`
- **配置写入不经过该 HTTP API**：浏览器端只通过 DSH `ctx.configForms.mutate(...)` 写入 volatile `Config`；Host 不持有 `configEditor`，也不再接受 `save-config` / `reset-config`（未知 action 返回 400）。这样配置的校验、revision/CAS 与恢复继承默认值均由 DSH 统一负责，不存在第二套设置存储或写接口。

### 10.2 `autoVerify: on-stale` 语义

默认 `off`。设为 `on-stale` 后，在 Host 挂载后延迟约 2.5 秒、`plugin-manager/changed` 事件后约 1.5 秒、以及 `loader/volatile-update`（设置页保存后）延迟约 1.5 秒检查一次：只挑选**已有收据（`receiptCount > 0`）且状态为 `stale`** 的已安装插件，并且同一时间最多运行一个验证任务；重验后会刷新收据状态。同一 stale 元组（包名、插件版本、状态、收据摘要、当前 DSH 版本、平台、架构）在一次 Host 生命周期内最多自动重验一次，避免注册表写入失败或运行器差异导致无限重验。它不会自动验证从未验证过的插件，也不会自动重试 `failed`/`inconclusive` 的插件。

### 10.3 只读工具（可选）

Host 插件在 `tools` 服务可用时注册只读工具 `runtime_gate`：`action: "status"` 返回摘要计数，`action: "list"` 返回逐插件状态；其它 action 返回 `ok: false`。它不触发验证、不执行插件代码。

## 11. 安全、隐私与隔离

- **子进程环境**：默认正向允许列表（系统必需变量、`PATH`、locale、代理等）；任何含 `TOKEN`/`SECRET`/`PASSWORD`/`API_KEY`/`PRIVATE`/`AUTH`/`COOKIE`/`SESSION` 的变量与 `ACTIONS_*`/`GITHUB_*`/`RUNNER_*` 等 CI 注入变量都会被丢弃，然后只加入临时 `DSH_HOME`、回环 Mock URL 与假 Key `dsh-runtime-gate-mock`。Windows 下还会归一化系统根变量：`SystemRoot`/`windir`/`SystemDrive`/`ProgramData`/`ComSpec` 始终为展开后的绝对路径（例如 `%SystemDrive%\ProgramData` → `C:\ProgramData`），无法解析的缓存/临时变量会被丢弃，避免 PowerShell/CLR 把 `%SystemDrive%\ProgramData\Microsoft\Windows\Caches` 当成相对路径写进当前工作目录。
- **用户 profile**：验证始终使用全新临时 `DSH_HOME`；不读取也不写入真实用户 profile。`--register` 只写注册表/报告目录。
- **临时目录**：默认在结束后递归删除；`--keep-temp` 保留并在 stderr 打印路径。子进程有超时与进程树终止（Windows `taskkill /T /F`，POSIX 进程组）。
- **Mock LLM**：只绑定 `127.0.0.1` 随机端口；不发起外网请求；`NO_PROXY` 自动包含回环地址避免企业代理劫持。
- **Host 设置页**：仅回环 Web 服务注册；继承 DSH Web 鉴权；自定义头 + 同源校验降低跨站请求风险；不把包名当路径拼接（包名正则校验，且必须出现在已发现列表）。
- **收据/日志**：不包含绝对路径、环境值、完整提示词；诊断文本会脱敏常见 token 形态并截断。
- **重要限制**：插件代码在临时 DSH_HOME 中仍以当前用户权限运行，可以访问文件系统、网络和环境；本工具不是沙箱，不能替代人工审查与权限隔离。

## 12. 失败码

| 代码 | 触发点 |
|---|---|
| `pack-failed` | 路径不存在、manifest 非法、npm pack 失败或产物不可读 |
| `install-failed` / `install-timeout` | `dsh plugin add` 非兼容性原因失败/超时 |
| `declared-incompatible` | DSH 官方安装器拒绝 `engines.dsh`（`admitted: false`） |
| `build-script-blocked` | 安装输出显示 pnpm 构建脚本被策略阻止（按 DSH/pnpm 提示处理） |
| `bundle-not-selected` / `unsupported-platform` | 包安装成功但 bundle 未被临时 profile 选中，或平台不在 `dsh.bundle.platforms` |
| `probe-install-failed` | 内部探针包安装失败（运行器环境问题） |
| `probe-observations-missing` | 探针未写出观测文件 |
| `entry-missing` / `entry-inactive` | 目标在 Loader 中无条目 / 条目未激活（例如 `apply` 抛错） |
| `client-only-not-covered` / `env-service-missing` | 纯客户端插件或缺少可选服务 → `inconclusive` |
| `loop-timeout` / `loop-failed` | headless loop 超时或未以 `completed` 结束 |
| `probe-tool-not-called` / `probe-tool-error` / `probe-tool-assertion-failed` / `unexpected-model-request` | `gate_probe` 往返或 Mock 脚本异常 |
| `hook-chain-broken` | 7 个核心 Hook 有缺失（常见原因：监听器未调用 `next()`） |
| `unexpected-workspace-change` / `probe-marker-missing` | 工作区出现未声明变更 / 探针标记文件未创建 |
| `unhandled-rejection` | stderr 出现未处理异常/致命错误，或探针记录到错误 |
| `scenario-config-invalid` / `scenario-assertion-failed` / `scenario-tool-missing` | L4 配置非法、场景断言失败、期望工具未提供给模型 |
| `uninstall-failed` | L5 remove 失败、profile 仍引用目标，或卸载后目标条目仍存在 |
| `cleanup-failed` | 临时目录清理失败 |
| `runtime-unavailable` / `runtime-unsupported` | 找不到运行时 / 版本不在 `^0.3.0-rc.4` 基线 |
| `usage-error` / `internal-error` | CLI 用法错误 / 未预期内部错误（退出码 2） |

## 13. 已知限制与残余风险

- **Mock LLM 不是真实模型**：只验证 DSH 的模型调用链、工具往返与插件可观察行为，不评估真实推理/生成质量或真实网络工具。
- **客户端 UI 未被执行**：headless 门禁不加载 Web 前端；纯客户端插件为 `inconclusive`。设置页本身使用 DSH 客户端模块/slots 约定，DSH 0.3.0-rc 期间客户端 API 仍可能变化。
- **DSH rc 内部行为**：探针依赖实测到的 Hook 签名与 Loader 条目状态（`state === 2` 表示 active）；DSH 版本升级可能改变这些内部细节，需更新探针与基线。
- **场景由作者声明**：L4 只能证明列出的场景通过，不代表覆盖全部功能；`toolCalls` 输入是子集匹配，`workspaceChanges` 允许的路径也是作者声明。
- **环境差异**：真实桌面 Web 部署、企业代理、pnpm 构建脚本策略、原生依赖、需要联网的工具都可能产生与 CI 不同的结果；`build-script-blocked` 在首版只做识别，不自动授予构建许可。
- **Windows 进程启动偶发 `EPERM`**：CLI 对 `dsh plugin add/remove` 的瞬态 `EPERM/EBUSY/EAGAIN` 做一次延迟重试；若持续出现需检查安全软件/文件占用。

## 14. 开发与验证

```bash
cd dsh-plugin-runtime-gate
npm test              # 单元测试 + 真实 DSH 集成测试（找不到受支持 DSH 时自动 skip）
npm run pack:check    # 实际 npm pack 并检查发布白名单/必需文件/无 BOM
npm run verify        # test + pack:check
```

集成测试使用 `test/fixtures/` 下的正例 `hello`、`--installed` 直装目录模式与反例 `bad-hook`、`bad-file`、`crash`、`incompatible`；每个用例使用 `os.tmpdir()` 下的独立沙箱与沙箱内专属临时父目录，确认不污染伪用户 `DSH_HOME` 且自己的临时验证目录已清空。测试需要本机存在 DSH `^0.3.0-rc.4`（npm 安装或 DeepSeek Harness Desktop），否则自动跳过。

更详细的架构与实现说明见 [`docs/DETAIL.md`](docs/DETAIL.md)。

## 15. 发布与 CI（维护者）

本仓库通过 GitHub Actions 与 npm Trusted Publishing（OIDC）发布，不需要在仓库或 Secrets 中保存 npm token。

### 15.1 npm Trusted Publisher 配置

在 npmjs.com 打开本包页面 → **Settings → Trusted Publisher → GitHub Actions**：

| 字段 | 值 |
|---|---|
| Repository | `lizhijie429/dsh-plugin-runtime-gate` |
| Workflow filename | `publish.yml` |
| Permissions | 至少启用 `npm publish`（npm 页面同时列出的 `npm stage publish`、`npm dist-tag` 可按需保留；当前工作流只执行 `npm publish`） |

仓库内的 `.github/workflows/publish.yml` 与上述配置一一对应：它以 `permissions: id-token: write` 获取 OIDC 令牌，在 Node 24 + npm 11 上先执行 `npm run verify`（单元测试、无 DSH 时自动 skip 的真实集成测试，以及 `pack:check`），校验 tag 与 `package.json` 版本一致后，用 `npm publish --provenance --access public` 发布；已在 npm 上存在的版本会被跳过而不是重复发布。

新添加的 Trusted Publisher 在 npm 上显示为 **Pending validation**，需要在 npm 页面给出的截止时间前成功发布一次以完成验证；否则配置会失效，需要重新添加。若改用访问令牌，可在仓库 Secrets 中保存 `NPM_TOKEN`，并在 `Publish to npm` 步骤增加 `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}`。不要提交 `.npmrc` 或任何 token。

### 15.2 发布步骤

```powershell
cd dsh-plugin-runtime-gate
# 1. 同步版本号、CHANGELOG 与文档，确认工作区干净
npm run verify                                     # 本地有真实 DSH 时同时覆盖 L1–L5 集成测试与 pack:check
git add .
git commit -m "release: v0.1.1"
git tag v0.1.1                                      # tag 必须等于 package.json version（去掉前缀 v）
git push origin main --tags                         # 推送 tag 触发 publish.yml
```

- 推送 `v*` tag 触发 `.github/workflows/publish.yml`；也可在 GitHub Actions 页面手动 `workflow_dispatch`（手动运行不校验 tag，直接发布当前 `package.json` 版本）。
- 发布前建议在装有 DSH `^0.3.0-rc.4` 的本机执行 `npm run verify`：GitHub 托管 runner 没有 DSH 运行时，真实 DSH 集成用例会自动 skip，CI 主要覆盖单元测试与 `pack:check`。
- `prepublishOnly` 是 `npm run verify`，本地执行 `npm publish`（需要 npm 登录/OTP）同样先过测试与打包检查。

### 15.3 CI

`.github/workflows/test.yml` 在 push、PR 与手动触发时，于 `ubuntu-latest` / `windows-latest` 的 Node.js 24 上运行 `npm test` 与 `npm run pack:check`。仓库零运行时依赖且 `vendor/` 已提交，因此没有 `npm ci` 步骤。`pack:check` 会验证发布白名单、必需文件与文本文件无 BOM，并拒绝 `.github/`、`test/`、`scripts/`、`docs/`、`tmp/` 等非发布内容进入 tarball。

## 16. 许可

MIT。`vendor/` 下为上游 MIT 许可的 vendored 副本，详见 `vendor/README.md` 与各 `LICENSE`。

