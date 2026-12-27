# dsh-plugin-runtime-gate

[![test](https://github.com/lizhijie429/dsh-plugin-runtime-gate/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/lizhijie429/dsh-plugin-runtime-gate/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/dsh-plugin-runtime-gate.svg)](https://www.npmjs.com/package/dsh-plugin-runtime-gate)
[![release](https://img.shields.io/github/v/tag/lizhijie429/dsh-plugin-runtime-gate?label=release&logo=github)](https://github.com/lizhijie429/dsh-plugin-runtime-gate/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[简体中文](README.md) | [English](README.en.md) | [项目主页](https://lizhijie429.github.io/dsh-plugin-runtime-gate/)

在隔离的临时 DSH profile 中真实安装并运行你的插件，验证能否激活、Hook 链与工具调用是否正常，并输出可追溯的收据与兼容性矩阵。

> 社区工具，非 DeepSeek 官方项目；不是安全审计或沙箱。验证会在临时 `DSH_HOME` 中以当前用户权限执行插件代码，不修改真实用户 profile。

## 解决的问题

- 插件能打包、能安装，但未必能在真实 DSH headless 会话中激活或完成工具往返。
- Hook 监听器吞掉 `next()`、工作区意外写入、运行时异常等问题，普通单元测试难以发现。
- 不同 DSH 版本 / 平台上的兼容性缺少可追溯证据，手工验证容易漏项。
- 直接在真实 profile 中测试有污染风险，需要隔离环境与无需 API Key 的本地模型。

## 核心能力

- **真实安装与运行**：对 `npm pack` 产物（也支持 `.tgz` 或 `--installed` 目录）执行 `dsh plugin add`，再启动真实 headless agent loop；Mock LLM 仅监听 `127.0.0.1`，无需真实 API Key。`.tgz` 输入会自动读取包内的 `dsh-plugin-runtime-gate.config.json`。
- **完整 Hook 观测**：通用脚本真实调用内置 `write`、`edit` 与 `gate_probe`，要求 11 个 agent/tool/fs/cwd 观测点与 11 个稳定生命周期事件全部经过（含 `agent/request`、`fs/write-intent`、`fs/edit-intent`、`working-directory/access`、session/agent created/event/flush/disposed 等）。每个 waterfall 同时注册 `{ prepend: true }` 入口哨兵与尾部哨兵，既要求两端计数相等，也在入口、tail、`tools/result` 与生命周期检查点读取 Cordis `EventsService._hooks` 的实时监听列表，确认 tail 仍是该事件最后一个 active 监听器。任何在 tail 之后注册的监听器（无论定时器延迟多久，或在 `session/created` 等回调中惰性注册）都会记入 `chainViolations`、把 tail 重挂到末尾，并使 `L3.hook-chain` 失败；监听器表不可读时同样失败。500 ms 注册等待只是让常见早注册先落位的优化，不是正确性边界。已移除的 `agent/request-error` 与不参与必需契约的额外事件不再注册。
- **声明与实测分离**：收据区分 `declared.admitted`（官方安装器是否接纳）与观测结论；`--allow-version` 仅在临时 profile 内授予 exact-version 豁免，用于证明“声明过窄但实测可运行”，绝不改动真实 profile。
- **升级与伴生组合**：`--from <old>` 先装旧版再升级，检查版本替换与 bundle 行是否被丢弃；`--with <path>`（可重复）在同一临时 profile 装入伴生插件并检查其激活，另审计 `cordis.patch.yml` 的重复 insert id 与跨插件覆盖。
- **作者场景**：通过 `dsh-plugin-runtime-gate.config.json` 声明模型脚本、工具调用、系统提示、工作区与最终文本断言；纯文本、工具与内置写/改场景按实际可达 Hook 分级要求。
- **可审计证据**：生成哈希绑定的 `receipt.json` / `summary.md` 与多运行时 `matrix.json` / `matrix.md`；支持 `--expect-tarball-sha512` / `--expect-files-sha256` / `--expect-git-head` 在安装前拦截非审核产物，并把 `expected` / `actual` / `matched` 写入 `L0.expectations` 证据；`--expect-git-head` 还要求目录输入工作树干净，目录输入的 Git commit/dirty 状态会写入收据。
- **CI 与设置页**：根目录提供可复用 composite GitHub Action；在插件设置页查看已安装第三方插件的状态、证据过期原因，并手动重新验证或取消任务。设置页始终可从「插件」页的插件包详情「设置」页签打开；`showInSettings` 默认关闭，开启后也会出现在 DSH「设置 → 运行时门禁」。
- **审阅对接**：`--advisory` 与 Action `advisory: 'true'` 在保留真实 verdict 的同时，不让正常验证产生的 fail/inconclusive 阻断 CI；打包失败等 setup 错误仍会失败。Action 额外输出 `files-sha256`、`tarball-sha512`、`receipt-digest`。完整消费语义见 [Receipt Consumer Contract](https://github.com/lizhijie429/dsh-plugin-runtime-gate/blob/main/docs/RECEIPT-CONSUMER-CONTRACT.md)。

## 收据消费契约

审计收据可被 CI、审核队列或发布工具消费，但需要区分两种身份：

- `tarballSha512` 是被验证 tarball **精确字节**的 SRI；`--installed` / 设置页触发的直接重打包会得到不同字节的 tarball，不能直接与 npm `dist.integrity` 比较。
- `filesSha256` 按排序后的相对路径、长度与文件内容摘要计算，跨打包模式稳定；安装后复验应使用它与审核内容摘要对照。
- `receiptDigest` 是收据完整性摘要，不是签名；它包含时间戳与观测结果，每次运行都会不同。
- 收据不包含 npm provenance、仓库 URL、workflow 或审核决定；这些由发布/listing 侧核验。

完整字段表、审核/listing/安装消费流程与版本策略见 [docs/RECEIPT-CONSUMER-CONTRACT.md](https://github.com/lizhijie429/dsh-plugin-runtime-gate/blob/main/docs/RECEIPT-CONSUMER-CONTRACT.md)。

## 工作方式

```text
verify <plugin>
  → npm pack / 读取 .tgz / --installed 打包
  → 临时 DSH_HOME 中执行 dsh plugin add
  → 注入探针并启动真实 headless agent loop
  → 回环 Mock LLM 驱动内置 write/edit、gate_probe 与作者场景
  → 断言安装/升级/伴生激活、Hook 与生命周期、工作区、卸载
  → 输出 receipt / matrix，清理临时目录
```

## 安装

桌面端：**插件页 → 添加插件**，输入 `dsh-plugin-runtime-gate`；Web / headless / 自建 profile：

```powershell
dsh plugin --profile web add dsh-plugin-runtime-gate
# 等价的简洁形式：dsh plugin add dsh-plugin-runtime-gate
```

仅使用 CLI：`npx dsh-plugin-runtime-gate --help`。安装为 DSH 插件后，在 **插件** 页打开已安装插件包的「设置」页签即可进入设置页；DSH 设置弹窗入口默认关闭（`showInSettings: false`），可在设置页勾选开启。

## 使用

```powershell
# 通用验证（L0–L3；有场景配置时自动进入 L4）
npx dsh-plugin-runtime-gate verify ./my-plugin --out runtime-gate-out

# 含 L5 卸载检查、JSON 输出并写入本地注册表
npx dsh-plugin-runtime-gate verify ./my-plugin --full --json --register --out runtime-gate-out

# 指定 DeepSeek Harness Desktop 运行时（Windows 示例）
npx dsh-plugin-runtime-gate verify ./my-plugin --dsh "D:\Program Files\DeepSeek Harness\DeepSeek Harness.exe" --full

# 同一插件在多个运行时上验证并生成兼容性矩阵
npx dsh-plugin-runtime-gate matrix ./my-plugin --dsh <runtime-A> --dsh <runtime-B> --full --out matrix-out

# 仅合并已有收据
npx dsh-plugin-runtime-gate matrix --merge runtime-gate-out --out matrix-out
```

未传 `--dsh` 时自动探测项目内 `@deepseek-ai/dsh`、DeepSeek Harness Desktop 与 `PATH` 上的 `dsh`。

输出：`runtime-gate-out/receipt.json`、`summary.md`；`matrix-out/matrix.json`、`matrix.md` 与 `receipts/`。严格模式退出码：`0` 通过，`1` 失败（打包失败产出 fail 收据并返回 1），`2` 用法/环境错误，`3` 不确定；`--advisory` 仅将正常验证的 fail/inconclusive 映射为 0，打包失败与无效 `matrix --merge` 输入仍作为 setup 错误返回 2。

```powershell
# 验证已构建 tarball：自动读取包内 L4 配置
npx dsh-plugin-runtime-gate verify ./dsh-gate-hello-1.0.0.tgz --full --json

# 声明过窄但仍想观察真实运行：仅在临时 profile 内授予 exact-version 豁免
npx dsh-plugin-runtime-gate verify ./my-plugin.tgz --allow-version --full --json

# 升级验证与伴生插件组合验证（--with 可重复）
npx dsh-plugin-runtime-gate verify ./my-plugin-1.1.0.tgz --from ./my-plugin-1.0.0.tgz --with ./companion.tgz --full

# 发布/审核门禁：产物字节不是审核过的版本时在 L0 直接失败
npx dsh-plugin-runtime-gate verify ./my-plugin.tgz --expect-tarball-sha512 sha512-... --expect-files-sha256 sha256:...

# advisory 试运行：验证 fail/inconclusive 仍输出真实收据但退出 0；打包失败等 setup 错误仍退出 2
npx dsh-plugin-runtime-gate verify ./my-plugin.tgz --expect-tarball-sha512 sha512-... --advisory --json --out runtime-gate-out
```

常用选项：`--dsh <spec>` 指定运行时；`--full` 增加 L5 卸载检查；`--installed` 直接打包已安装目录；`--config <file>` 指定场景配置（tarball 自动发现包内配置，显式 `--config` 优先）；`--allow-version` 临时 exact-version 豁免；`--from <old>` 升级基线；`--with <path>` 伴生插件（可重复）；`--expect-tarball-sha512` / `--expect-files-sha256` / `--expect-git-head` 审核身份断言；`--out <dir>` 输出目录；`--json` 输出 JSON；`--register` 写入注册表；`--merge <path>` 合并已有收据（路径必须存在且最终至少含一份有效收据）；`--advisory` 对正常验证生成的 fail/inconclusive 收据/矩阵返回退出码 0（打包失败等 setup 错误仍为 2）。另可用 `--install-timeout <seconds>` 单独控制插件安装/移除命令超时；`--host-services <none|web>` 在临时 headless profile 中组合真实官方 `webServer` / `connection` / `workspaceFiles` 提供者；`--strict-dep-builds <true|false>`、`--allow-build <pkg>`、`--ignore-build <pkg>` 显式复现目标 profile 的 pnpm 构建策略；`--pnpm-store <dir>`、`--prefer-offline`、`--offline` 控制依赖安装缓存复用与离线行为。完整选项见 `--help`。

## 验证等级

| 等级 | 内容 |
|---|---|
| `L0` | 读取打包后的 manifest、`engines.dsh`、产物哈希与 Git 元数据；启用 `--expect-*` 时先核对审核身份，并把 `expected` / `actual` / `matched` 写入 `L0.expectations` 证据 |
| `L1` | 真实安装成功（或临时豁免后成功），bundle 被 profile 选中，已安装版本匹配；可选 `--from` 升级基线与 `--with` 伴生安装/补丁组合审计通过 |
| `L2` | 目标插件（及 `--with` 伴生插件）在 Loader 中激活 |
| `L3` | 真实 headless loop 完成；11 个 agent/tool/fs/cwd Hook/观测点与 11 个稳定生命周期事件全部经过；内置 `write`/`edit` 与 `gate_probe` 往返成功；工作区无意外变更 |
| `L4` | 作者声明的场景脚本与断言全部通过（tarball 包内配置自动加载） |
| `L5` | `dsh plugin remove` 后 profile 不再引用目标，且仍可正常启动 |

> 隔离默认 pnpm 策略阻止构建脚本时，`L1.install` 返回 `inconclusive/build-script-blocked`，并在 `evidence.diagnostics` 中保留 `ERR_PNPM_*` 等结构化错误码与脱敏摘录；只有显式传入 `--strict-dep-builds` / `--allow-build` / `--ignore-build` 后，才按所复现的 profile 策略判定。桌面/Web 插件缺少宿主服务时默认仍为 `inconclusive/env-service-missing`；`--host-services web` 可用真实官方提供者扩展覆盖，缺失服务列表来自运行期稳定 Loader 快照。

## L4 场景配置

在插件根目录放置 `dsh-plugin-runtime-gate.config.json`（或用 `--config` 指定）。验证 `.tgz` 时自动从包内 `package/dsh-plugin-runtime-gate.config.json` 读取，`profilePatch` 必须留在包内相对路径：

```json
{
  "schemaVersion": 1,
  "scenarios": [{
    "name": "hello tool",
    "prompt": "Call hello for Ada, then reply Done.",
    "llm": [
      { "tool": "hello", "input": { "name": "Ada" } },
      { "text": "Done." }
    ],
    "expect": {
      "toolsAvailable": ["hello", "gate_probe"],
      "toolCalls": [{ "name": "hello", "status": "ok" }],
      "toolResultContains": "Hello, Ada",
      "finalTextContains": "Done."
    }
  }]
}
```

顶层可选 `activationWorkspaceChanges` 用于声明目标插件在通用激活/探针阶段会主动创建的工作区文件（glob，例如临时目录与 `.gitignore`）；未声明的变更仍会使 `L3.workspace` 失败，探针标记文件始终必须存在。该字段会放宽通用激活期检查，因此请使用明确路径；`**`/`*` 这类过宽模式会记录 warning，收据 `L3.workspace.evidence.expectedAllowed` 会列出实际放宽范围。

场景 Hook 要求：纯文本场景要求 4 个模型 Hook（`system-prompt/assemble`、`agent/pre-step`、`agent/request`、`llm/stream`）；调用工具的场景追加 4 个 tools Hook；脚本调用内置 `write`/`edit` 时再追加 `fs/write-intent`、`fs/edit-intent`。通用 L3 始终要求 11 个 Hook/观测点与 11 个生命周期事件。

`expect` 还支持 `systemPromptContains`、`workspaceChanges`、`exitCode` 等断言；完整字段见 [`schema/scenario.v1.schema.json`](schema/scenario.v1.schema.json) 与 [`examples/dsh-plugin-runtime-gate.config.json`](examples/dsh-plugin-runtime-gate.config.json)。

## 设置入口

插件设置页始终可以从 **插件** 页打开：进入已安装的插件包，打开「设置」页签即可看到 Runtime Gate 的配置与状态板。

**DSH 设置弹窗入口**（`showInSettings`，默认 `false`）：在插件设置页勾选「在 DSH 设置弹窗中显示入口」并保存后，**设置** 弹窗左侧导航会显示「运行时门禁」；取消勾选并保存即可移除。修改保存后即时生效。

## 基本配置

插件设置页（**插件** 页 → 已安装插件包 → **设置** 页签；开启 `showInSettings` 后也可从 **设置 → 运行时门禁** 打开）可修改：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关；关闭后设置接口拒绝触发验证 |
| `showInSettings` | `false` | 是否在 DSH 设置弹窗左侧导航显示入口；默认关闭，开启后仍保留插件包详情的「设置」页签入口 |
| `maxAgeDays` | `7` | 收据超过该天数显示为证据过旧 |
| `autoVerify` | `off` | `on-stale` 仅自动重验已有收据且已过期的插件 |
| `runtimePath` | `''` | 显式 DSH 运行时路径；留空自动探测 |
| `keepHistory` | `50` | 本地注册表保留的收据数上限 |

## 边界与限制

- 不是安全审计或沙箱；插件代码仍以当前用户权限运行。收据哈希只证明内容未被误改，不是签名；npm provenance 需由 npm registry 侧核验。字段消费语义见 [Receipt Consumer Contract](https://github.com/lizhijie429/dsh-plugin-runtime-gate/blob/main/docs/RECEIPT-CONSUMER-CONTRACT.md)。
- 使用 Mock LLM，不评估真实模型回答质量、真实网络工具或多模态行为。
- 不执行前端 UI、slash command、child session 或可交互审批面板；纯客户端插件会得到 `inconclusive`。headless 固定 `--approval-policy never`，不进行交互式批准流程；探针只注册必需 Hook，不再收集可选 `approval/request`/`user-questions/request` 等额外事件。
- `--with` 的组合审计只覆盖本次 target + 显式传入的伴生包，不会自动读取真实 profile 中其他已安装插件；需要联动审计时必须把相关插件作为 `--with` 加入。它解析 DSH 0.3/0.4 的扁平 `- id:` 覆盖与 `- insert:` 补丁（含 group 子行，并兼容旧块式 `update`/`remove`）；对核心/外部行的覆盖只记 warning，不替代完整 profile 级冲突分析。
- 不修改真实用户 profile；`--allow-version` 的 exact-version 豁免、pnpm 构建策略和 store/offline 设置也只作用于临时 `DSH_HOME` 并在收据 `environment` 中记录来源，不自动继承真实 profile 策略，也不自动允许构建脚本。
- `--host-services web` 只组合真实官方 DSH 提供者（`webServer`、`connection`、`workspaceFiles`，并在临时 profile 内启用 credentials 源），不使用假 stub；它仍不等同于完整桌面 profile，其他桌面专属服务可能继续报告 `env-service-missing`。
- 安装失败诊断只保留有限长度的错误码与脱敏摘录，不包含绝对路径、凭据或完整日志；需要原始 pnpm 日志时使用 `--keep-temp`。
- 版本基线为 DSH `^0.3.0-rc.4 || ^0.4.0-rc.1`（real-DSH 集成测试覆盖 0.3.0-rc.4、0.3.0-rc.5 与 0.4.0-rc.1）；`0.2.2-rc.x`、`0.4.0-alpha.*` 等范围外版本会被明确拒绝。多运行时矩阵只覆盖本机已安装且满足基线的运行时。

## CI（GitHub Action）

根目录 `action.yml` 提供 composite Action：默认安装 DSH `0.4.0-rc.1` 与 pnpm 11（默认 Node `24.22.3`），运行验证、上传收据/摘要 artifact，并输出 `verdict`、`highest-level`、`receipt-path`、`exit-code`、`files-sha256`、`tarball-sha512`、`receipt-digest`。`advisory: 'true'` 时对正常验证生成的 fail/inconclusive 收据返回成功，打包/运行时等 setup 错误仍失败；示例见 [`examples/advisory-review.yml`](examples/advisory-review.yml)。在发布对应 tag 后使用：

```yaml
- uses: actions/checkout@v4
- uses: lizhijie429/dsh-plugin-runtime-gate@v0.4.1
  with:
    plugin-path: .
    full: 'true'
    out: runtime-gate-out
```

可用输入还包括 `dsh-version`、`node-version`、`config`、`allow-version`、`host-services`、`strict-dep-builds`、`allow-build` / `ignore-build`（每行一个包名）、`pnpm-store`、`prefer-offline`、`offline`、`install-timeout`、`upgrade-from`、`companions`（每行一个路径）、`expect-tarball-sha512`、`expect-files-sha256`、`expect-git-head`、`advisory`、`register`、`dsh-path` 与 `skip-dsh-install`。本仓库 Ubuntu CI 会用 DSH `0.3.0-rc.4`、`0.3.0-rc.5` 与 `0.4.0-rc.1` 三个版本运行真实集成测试；发布门禁安装 DSH `0.4.0-rc.1`，设置 `RUNTIME_GATE_REQUIRE_DSH=1` 后运行 `npm run verify`，并断言 `skipped 0` 与真实 `integration: real DSH verifies a plugin` 用例出现。Windows 仍运行单元测试与 `pack:check`。

## 兼容性与开发

- DSH `^0.3.0-rc.4 || ^0.4.0-rc.1`，Node.js `^24.22.3 || >=26.13.1`（与 DSH 0.4 自身要求一致）；零运行时 npm 依赖（已用真实 DSH 0.3.0-rc.4、0.3.0-rc.5 与 0.4.0-rc.1 实测通过）。
- `npm test`：单元测试 + 真实 DSH 集成测试；完全未安装 DSH 时跳过，但找到不受支持的 DSH（`runtime-unsupported`）或找到候选但 `--version` 无法执行/解析（`runtime-probe-failed`）都会直接失败而不是静默跳过。设置 `RUNTIME_GATE_REQUIRE_DSH=1` 时连“完全找不到 DSH”也失败；Ubuntu CI 同时断言 `skipped 0` 且真实 `integration: real DSH verifies a plugin` 用例出现。
- `npm run verify`：测试 + 真实 `npm pack` 发布物检查。
- 发布：推送与 `package.json` 版本一致的 `v*` tag，由 `.github/workflows/publish.yml` 通过 npm Trusted Publishing（OIDC）自动验证并发布；发布门禁会安装 DSH、强制真实集成实际执行并拒绝任何 skipped 测试。
- 架构与实现细节见 [`docs/DETAIL.md`](docs/DETAIL.md)。

## 插件市场与社区收录

- 统一插件市场索引（format 1）：<https://lizhijie429.github.io/dsh-plugins/index.json>。在 DSH **插件 → 实验性插件 → 开启「自定义插件市场」→ 发现 → 添加索引源**，粘贴该地址即可订阅本作者的四个插件。
- 单插件索引（format 1）：<https://lizhijie429.github.io/dsh-plugin-runtime-gate/index.json>。由 `npm run market:index` 从 npm 已发布版本生成；发布前脚本会拒绝把尚未发布的 `package.json` 版本写进索引（`MARKET_INDEX_ALLOW_UNPUBLISHED=1` 仅供调试）。
- 版本与安装包以 npm `dsh-plugin-runtime-gate` 的已发布版本为准。
- 本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

## License

MIT

## 其他插件

- [DSH 任务通知](https://github.com/lizhijie429/dsh-task-notifier)
- [临时文件](https://github.com/lizhijie429/dsh-root-temp-guard)
- [推送隐私检查](https://github.com/lizhijie429/dsh-push-privacy-guard)
