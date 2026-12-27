# dsh-plugin-runtime-gate — 实现细节

本文描述 `0.4.1` 的架构、验证管线、隔离边界与测试策略。面向使用者的说明见根目录 `README.md` / `README.en.md`。

## 1. 总览

项目包含两个运行形态，共用同一套核心库：

1. **CLI**（`bin/dsh-plugin-runtime-gate.mjs` → `lib/cli.mjs`）：独立 Node 程序，负责打包、临时 profile 安装、Mock LLM、断言、收据/矩阵/注册表。
2. **DSH Host 插件**（`index.mjs`，bundle row `runtime-gate`）：挂载设置页 API 与只读工具，把显式验证请求转成后台 CLI 子进程；不直接导入 DSH 官方内部包，不修改用户 profile。

客户端（`lib/client.js`）是 DSH Web 模块加载器格式的浏览器脚本：配置读写通过 DSH 共享的 `ctx.configForms`，状态板与显式验证/取消通过受保护的 `/runtime-gate/api` 与 Host 通信。插件设置页始终通过 `plugins.bundle.config`（以包名 `dsh-plugin-runtime-gate` 为 key）渲染在插件包详情的「设置」页签；DSH 设置弹窗入口（`settings.section` 与导航图标）由配置项 `showInSettings` 控制，默认关闭，开启后即时注册、关闭后即时移除。

## 2. 模块表

| 模块 | 职责 |
|---|---|
| `lib/version.mjs` | 包名、bundle/probe 常量、读取自身 manifest |
| `lib/config.mjs` | Host 配置默认值、规范化、字段表、冲突检查、补丁校验 |
| `lib/schema.mjs` | vendored schemastery 的 volatile 根 schema |
| `lib/scenario.mjs` | L4 `dsh-plugin-runtime-gate.config.json` 校验与查找（含 tarball 包内自动发现） |
| `lib/composition.mjs` | 解析 DSH rc.5 顶层扁平 `- id:` 覆盖与 `- insert:` 行（含 group 嵌套子行，兼容旧块式 `update`/`remove`），检测重复 insert id、跨插件覆盖及外部覆盖 warning |
| `lib/tar.mjs` | 零依赖 ustar+gzip 创建/读取、`filesSha256`、SRI SHA-512、读取 tar 内 manifest |
| `lib/env.mjs` | 正向允许列表环境构造、Windows 系统根变量归一化/展开、PATH 前置、大小写不敏感读取 |
| `lib/process.mjs` | 无 shell 子进程、有界尾部输出、超时进程树终止、结构化诊断提取（`ERR_PNPM_*`/网络码/DSH 日志指针）与路径/token 脱敏 |
| `lib/runtime.mjs` | DSH Runtime Locator：npm 包、桌面 exe、桌面/ npm 垫片、ASAR 子路径语法定位、semver 范围求值与 `^0.3.0-rc.4 \|\| ^0.4.0-rc.1` 基线 |
| `lib/pack.mjs` | `npm pack`（本地目录）、直接打包（已安装目录）、tarball 读取与产物哈希；返回解包 entries 供场景提取与补丁审计 |
| `lib/probe.mjs` / `lib/probe-package.mjs` | 内部探针插件源码与内存生成 probe `.tgz` |
| `lib/mock-llm.mjs` | 回环 Mock LLM，Messages SSE 协议，主/辅助请求区分与脚本状态 |
| `lib/assertions.mjs` | 工作区快照/差分、通用门禁、L4 场景、L5 卸载断言 |
| `lib/verify.mjs` | 验证编排：临时目录、打包辅助输入、临时豁免、升级/伴生安装、overlay、headless 运行、收据生成、清理/注册 |
| `lib/receipt.mjs` | 收据规范化哈希、校验、状态分类、矩阵聚合与 Markdown |
| `lib/registry.mjs` | `$DSH_HOME/runtime-gate/registry.json` 原子读写、插件状态匹配、收据扫描 |
| `lib/report.mjs` | 单收据 Markdown 摘要 |
| `lib/matrix.mjs` | 矩阵/收据文件输出与目录命名 |
| `lib/host-status.mjs` | 已安装第三方插件发现、DSH 版本读取、状态板与计数 |
| `lib/settings-api.mjs` | 状态/任务 API、回环/鉴权/同源/头校验、验证任务控制器与 `autoVerify` |
| `lib/tool.mjs` | 可选只读 `runtime_gate` 工具 |
| `lib/cli.mjs` | 参数解析、verify/matrix/runtime 命令、输出与退出码 |
| `lib/client.js` | 设置页 React 模块（使用 DSH 共享 `Menu` / `IconChevronDownOutlineRegular` 原语与 CSS tokens，配置走 `ctx.configForms`） |
| `index.mjs` | DSH Host 入口，导出 `name`/`Config`/`inject`/`apply` |

## 3. 验证管线（`verifyPlugin`）

1. **解析运行时**：`resolveRuntime` 选择候选并读取 `--version`；显式指定不支持版本抛 `runtime-unsupported`，完全无候选抛 `runtime-unavailable`，找到候选但不可执行/`--version` 探测失败抛 `runtime-probe-failed`（均 CLI 退出 2，不生成收据）。集成测试把 `runtime-probe-failed` 与 `runtime-unsupported` 一样视为必须失败，而不是跳过。
2. **打包与 L0 身份**：在 `os.tmpdir()/dsh-plugin-runtime-gate-*/pack` 中执行 `npm pack --json --pack-destination`（本地目录）或直接读取 `.tgz`；`--installed` 使用 `createTarGz` 直接打包目录（跳过 `node_modules`/`.git`，不执行生命周期脚本），并把内存中的 tar 写回临时 `pack/` 后交给 DSH 安装器。读取 tar 内 manifest，计算 `tarballSha512`/`filesSha256`，返回 `entries`。目录输入在可用时记录 `git rev-parse HEAD` 与 `git status --porcelain` 为 `sourceGit`。启用 `--expect-tarball-sha512`/`--expect-files-sha256`/`--expect-git-head` 时在安装前比较；`--expect-git-head` 除 commit 外还要求 `sourceGit.dirty === false`（否则 mismatch 为 `gitHeadDirty`）；不一致产生 `L0.expectations` fail 并跳过 L1–L5。无论通过或失败，`L0.expectations.evidence` 都记录 `provided`、`expected`、`actual`、`mismatches` 与 `matched`，使收据自身绑定本次核对的审核值。
3. **隔离目录**：创建 `home/`、`workspaces/`、`artifacts/`、`pack/`。所有 DSH 子进程使用 `DSH_HOME=<temp>/home`。若显式传入 `--strict-dep-builds` / `--allow-build` / `--ignore-build`，先用 `dsh plugin --profile headless version-exemptions` 初始化临时 profile，再只向临时 `pnpm-workspace.yaml` 追加受控策略，不复制真实 profile；`--pnpm-store` / `--prefer-offline` / `--offline` 仅通过显式 `pnpm_config_*` 子进程环境传入。
4. **L1 安装（升级/豁免/伴生）**：`--from <old>` 先把旧版打入 `pack/upgrade-from/` 并安装到同一临时 profile，检查旧版 bundle 基线后写 `L1.upgrade-from`；随后安装目标。安装失败若被识别为兼容性拒绝，且显式传入 `--allow-version`，则在该临时 profile 中运行 `dsh plugin --profile headless allow-version <name@version> --dsh-version <exact> --accept-risk` 并重试一次 `add`；成功时 `declared = { admitted:false, exempted:true, exemption:'temp-exact-version' }` 并写 warning。安装失败时从 stdout/stderr 合并提取 `ERR_PNPM_*`/网络错误码与脱敏摘录，必要时仅在 `tempRoot` 内读取 `diagnostics:` 指针日志尾部，写入 `evidence.diagnostics`；默认隔离 pnpm 策略导致的 `build-script-blocked` 为 `inconclusive` 并写 warning，显式策略下仍阻塞才为 `fail`；`install-timeout`、识别出的网络码与显式离线缓存未命中（`ERR_PNPM_NO_OFFLINE_*`）同样归为 `inconclusive`，`ERR_PNPM_FETCH_404` 等确定性错误保留 `fail` 但附带结构化错误码。bundle 目标必须出现在 `dsh.profile.bundles`（升级场景缺失代码为 `upgrade-bundle-dropped`）；读取 `profiles/headless/node_modules/<name>/package.json` 核对已安装版本。`--with <path>` 逐个打包并安装伴生插件到同一临时 profile，校验 bundle 选中，记录 `observations.companions`。最后运行 `auditComposition` 审计目标与伴生包的 bundle patch：重复 insert id 或跨插件覆盖使 `L1.composition` fail；外部/核心行覆盖与自覆盖进入 warnings 和 `observations.composition`。随后安装内存生成的 `dsh-runtime-gate-probe` 普通依赖。
5. **Overlay 与 L4 配置发现**：写 `profile-overlay.yml`，先 `insert` plain 目标行（若没有 `dsh.bundle`）与 `runtime-gate-companion-N` 伴生行，最后才 `insert` 探针行 `id: runtime-gate-probe, name: 'dsh-runtime-gate-probe'`。探针 `apply` 是异步的，先等待 500 ms 再安装入口与尾部哨兵；这 500 ms 只是让常见早注册监听器先排到 probe 之前的优化，**不是**正确性时间窗。任意时刻追加到 tail 之后的监听器由第 4 节的 Cordis 监听器表检查确定性捕获。显式 `--host-services web` 时另写 `profile-overlay-host-services.yml`，在临时 headless profile 中重新启用 `credentials` 行并插入真实官方 `@deepseek-ai/dsh-api-workspace-files`、`@deepseek-ai/dsh-host-webserver`（回环 `127.0.0.1:0`）与 `@deepseek-ai/dsh-client-connection`（`trustedHosts: []`）提供者；该 overlay 排在目标 overlay 前、场景 `profilePatch` 前。L5 卸载后的基线启动仍只带探针 overlay。L4 配置优先使用 `--config`，其次在目录输入中查找，最后从 tarball 的 `entries` 提取 `package/dsh-plugin-runtime-gate.config.json` 到 `pack/scenario-source/`；若配置声明 `profilePatch`，只允许包内相对路径并把对应 entry 提取到同一相对位置后再交给 `readScenarioConfig`。卸载检查使用仅含探针的 overlay。
6. **Mock LLM**：启动 `127.0.0.1:0` 服务器，设置脚本并运行 headless：
   ```text
   <dsh> --profile headless --patch <overlay> [--patch <profilePatch>] --json \
         --permission-mode workspace-write --approval-policy never <prompt>
   ```
   cwd 为全新临时工作区；环境加入 `DSH_HOME`、`DEEPSEEK_BASE_URL=<mock>`、`DEEPSEEK_API_KEY=dsh-runtime-gate-mock`、`DSH_RUNTIME_GATE_OBS=<artifacts>/obs-*.json`、`NO_PROXY` 回环项。
7. **观测**：解析 stdout NDJSON 事件（`tool_call`、`tool_result`、`final` 等）；读取探针 JSON（Hook 尾部计数 `hooks`、入口计数 `hookEntries`、`chainTracking`/`chainViolations`、顺序、Loader 快照、探针调用、错误）；对工作区前后做文件/目录/符号链接快照差分。探针只在含 active 条目且无 `UNLOADING` 条目的稳定快照上更新 `loader`，并用待激活条目自身 inject-aware context 判断 `missingServices`，避免 shutdown teardown 把已卸载的 base 服务误报为缺失。通用脚本先让模型调用内置 `write` 创建 `gate-fs-probe.txt`、`edit` 修改它，再调用 `gate_probe`（其 `execute` 在写 marker 后删除该文件），以真实触发 `fs/write-intent` 与 `fs/edit-intent`。
8. **断言**：`evaluateGenericGate` 产生 L2/L3 检查（含 `L2.companions`、`L3.fs-chain`、`L3.hook-chain`、`L3.lifecycle`）；对每个必需 waterfall 同时要求入口计数与尾部计数均 ≥1 且相等，并且 `chainViolations` 为空、`chainTracking === true`。任何 tail 之后追加的监听器（任意定时器延迟或生命周期回调惰性注册）都会记录 violation 并使 `L3.hook-chain` 判 `hook-chain-broken`，即使当前快照的入口/尾部计数碰巧相等。目标未激活时把 L3 标记为 `skip`（不把探针自身 loop 通过冒充目标通过）并提前结束。`env-service-missing` 保留精确服务名；未开 `--host-services` 时在 L2 消息与 warnings 中提示可 opt-in 的官方提供者，开启后仍未激活则明确提示覆盖仍不完整。激活通过时再执行 L4 场景与 L5 卸载。
9. **收据/清理**：清理临时目录（或保留），生成 `receiptDigest`；可选写入注册表。收据顶层含 `environment`：pnpm 策略来源/`strictDepBuilds`/`allowBuilds`、安装超时与离线/store 模式、`hostServices`。生成前对 checks、evidence、compact observations、warnings 与 `environment` 递归脱敏本机绝对路径（诊断文本也由 `sanitizeDiagnostic` 去除 Windows 盘符、UNC 与常见 POSIX 根路径），失败路径同样不泄露临时目录。失败/异常路径通过 `finally` 关闭 Mock 服务、清理临时目录。

## 4. 探针（`lib/probe.mjs`）

探针是普通 Cordis Host 插件（`name = 'runtime-gate-probe'`，`inject = ['tools']`），被安装到临时 profile 后通过 overlay 激活。它：

- 探针 `apply` 先等待 500 ms 让常见早注册先落位（仅优化，不是正确性保证），再为每个 waterfall 注册两个哨兵：`{ prepend: true }` 入口记录 `hookEntries[event]`，尾部监听器记录 `hooks[event]`；两者都原样 `return next()`（`llm/stream` 直接返回 `next()` 的 AsyncIterable，不 `await`）。此外，探针保存每个 tail hook 对象，并在入口、tail、`tools/result` 与每个生命周期检查点读取 Cordis `EventsService._hooks[event]` 实时数组：
  - 若 tail 之后存在未移除的监听器（无论是 800 ms 定时器、`session/created` 惰性注册还是更晚），把 tail 在实时数组中移回末尾，并把 `{event, phase, after, rehung}` 写入 `chainViolations`；即使当前派发快照中 tail 仍在晚注册监听器之前，也由 `chainViolations` 保证 fail。
  - 若 Cordis 监听器表不可读，记录 `chain-introspection-unavailable`、置 `chainTracking=false`，并使依赖 waterfall 的断言失败，绝不静默通过。
  - 入口/尾部计数仍必须同时到达且相等；`chainViolations` 为空且 `chainTracking === true` 才通过。通用 L3 必需项：
  - 模型/agent：`system-prompt/assemble`、`agent/pre-step`、`agent/request`、`llm/stream`；
  - 工具：`tools/pre-execute`、`tools/execute`、`tools/post-execute`、`tools/result`（只读 observer）；
  - 文件系统与 cwd：`fs/write-intent`、`fs/edit-intent`、`working-directory/access`；
  - 稳定生命周期（emit/serial，无 next）：`session/created`、`session/event`、`session/flush`、`session/disposed`、`agent/created`、`agent/status`、`agent/inbox/inserted`、`agent/inbox/claimed`、`agent/assistant-stream`、`agent/turn-stopping`、`agent/disposed`。
- 不再注册已移除或非必需的 Hook：`agent/request-error`（0.3.0-rc.4 起由 `agent/request-finish` 取代）、`compaction/summary-error`、`fs/delete-intent`、`approval/request`、`user-questions/request`、`workspace/session-activity`、`agent/inbox/discarded`、`agent/error`。`agent/request` 虽在 0.4 标记为 deprecated，但仍是必需且真实派发的 Hook，保留至后续迁移。`tools/result` 为 emit observer，只记录尾部计数。
- 每次记录同步写 `DSH_RUNTIME_GATE_OBS`（`probeVersion: 4`），包含 `nodeVersion`/`platform`/`arch`、`loader` 快照（`id`、`name`、`disabled`、`state`、`missingServices`）、`hooks`/`hookEntries`、`chainTracking`/`chainViolations` 以及 `hookOrder`（最多 500 条，防止 `session/event` 高频事件膨胀收据）。`persist` 在 shutdown 时若 loader 快照为空而此前已有内容，则保留最后一份非空快照。
- 注册 `gate_probe` 工具：参数 `marker`，在工作区写 `gate-probe-<marker>.txt`，并清理通用脚本创建的 `gate-fs-probe.txt`，返回 `{ ok: true, text: 'gate probe ok' }`；输出 schema 与 render 符合 DSH 工具协议。
- Loader 快照在 shutdown 阶段可能暂时为空；`persist` 保持上一份非空快照，避免把有效激活证据覆盖为空。

`state` 数值来自对 DSH `0.3.0-rc.4`、`0.3.0-rc.5` 与 `0.4.0-rc.1` 的实测（同值）（`2` 激活、`1` 等待/启动中、`3` 失败）；这是内部细节，DSH 升级需重新确认。缺服务检测使用 `Object.keys(fiber.inject).filter(name => fiber.ctx.get(name) === undefined)`。

## 5. Mock LLM（`lib/mock-llm.mjs`）

- 仅 `POST */v1/messages`；请求体上限 8 MiB；其它路径 404，坏 JSON 400。
- 主请求判定：`Array.isArray(body.tools) && body.tools.length > 0`。辅助请求（无 tools，如会话标题）不消费脚本，固定返回文本。
- SSE 帧：`message_start` → `content_block_start`（`text` 或 `tool_use`）→ `content_block_delta`（`text_delta` 或 `input_json_delta`）→ `content_block_stop` → `message_delta`（`stop_reason: end_turn|tool_use`）→ `message_stop`；每帧 `event:` 名与 `data.type` 一致。
- 状态记录：`mainRequests`（含 tools 列表与 system 文本，用于断言）、`auxiliaryRequests`、`toolUseResponses`、`missingTools`、`unexpectedRequests`。脚本耗尽或工具不在可用列表时记录并返回纯文本，由断言判定失败。

## 6. 工作区与断言细节

- `snapshotDirectory` 递归记录目录（带尾 `/`）、普通文件（大小+SHA-256）、符号链接目标；`diffSnapshots` 输出 `{path, kind: added|changed|removed}` 并按路径排序。
- `matchWorkspacePattern`：`*` → `.*`，`?` → `.`，其余正则元字符转义，整路径锚定；路径与模式都统一 `/` 并去前导 `./` 与尾 `/`。
- 通用门禁始终要求 `gate-probe-runtime-gate.txt` 被创建，要求 `gate-fs-probe.txt` 已清理（否则算未声明变更），并拒绝所有未声明变更；作者可在场景配置顶层用 `activationWorkspaceChanges` 声明目标插件激活时有意创建的文件（glob），收据 `L3.workspace.evidence.expectedAllowed` 会列出实际放行范围；仅含通配符的过宽模式（如 `*`/`**`）会写 warning。场景门禁要求所有变更匹配 `expect.workspaceChanges` 中至少一个模式。
- 场景 `toolCalls` 的 `input` 采用深子集匹配；`status: 'ok'` 要求对应 `tool_result.status === 'completed'`，`'error'` 要求 `'error'`。
- `evaluateHookChain` 对通用 L3 要求 `REQUIRED_HOOKS`（11 个 agent/tool/fs/cwd 观测点）尾部计数均 ≥1；对 `WATERFALL_HOOKS` 还要求入口计数 ≥1、与尾部计数相等、相应 `chainViolations` 为空且 `chainTracking === true`，不平衡表示某个监听器吞掉 `next()`，late-registration violation 表示监听器表顺序已越过 tail。`L3.lifecycle` 另要求 11 个稳定生命周期事件；`L3.fs-chain` 另要求内置 `write`/`edit` 调用成功且 fs 两个 intent Hook 经过、临时文件已清理。L4 场景：纯文本要求 4 个 `MODEL_HOOKS`；有工具步骤追加 4 个 `TOOL_HOOKS`；脚本包含内置 `write`/`edit` 时再追加 `FS_HOOKS`。缺失/不平衡/晚注册/无法内省均为 `hook-chain-broken`，缺失生命周期为 `lifecycle-event-missing`；场景内同类问题为 `scenario.*.hook-chain`。
- `evaluateActivation`：先按精确包名或 `pkg/...` 前缀匹配 Loader 条目；无条目时若 manifest 有 `dsh.client` 返回 `inconclusive/client-only-not-covered`，否则 `entry-missing`；有未激活条目时若 `missingServices` 非空返回 `inconclusive/env-service-missing`，否则 `entry-inactive`。

## 7. 收据与哈希

- `stableStringify` 递归按键排序、忽略 `undefined` 对象值；`computeReceiptDigest` 删除 `receiptDigest` 后对规范 JSON 做 SHA-256。
- `validateReceipt` 校验 schemaVersion/kind、runner/subject/runtime、`startedAt` 有效日期、`durationMs`、`declared`（含可选 `exempted`/`exemption`）、可选 `environment` 形状、verdict/highestLevel、checks 的 level/status、observations/warnings/summary（含可选 `sourceGit`/`upgradeFrom`/`companions`/`composition`/`hookEntryCounts`/`hookChainViolations` 形状）与 `receiptDigest` 一致性；`hookChainViolations` 每项必须是对象，且 `event`/`phase` 为字符串、`after` 为非负整数、`rehung` 为布尔值（与收据 JSON Schema 同步）。`registry` 读取、`matrix --merge` 扫描、`buildMatrix` 与 `upsertReceipt` 均复用该校验，被篡改或摘要不符的收据会被忽略并记 warning（写入时直接拒绝）。
- `classifyReceipt` 先判版本/平台/架构失配（`stale`），再判 `failed`/`inconclusive`，再判超龄（`aged`），最后根据是否含通过的 L4 检查与 `highestLevel` 给出 `verified-scenarios`/`verified-loop`/`boot-only`/`unverified`。
- `buildMatrix` 以 `name|version|filesSha256` 聚合 subject；tuple key 为 `dshVersion|platform|arch|runnerVersion`，同一 tuple 保留 `startedAt` 较新的 cell；输出前移除内部 `tupleKey`。对被丢弃的无效/摘要不符收据，`buildMatrix` 在返回的矩阵中写入可选 `warnings`（并接受调用前的 `warnings` 合并项）；`matrix --merge` 与 `writeMatrixFiles` 将这些诊断保留在 `matrix.json`，`matrixToMarkdown` 在 `matrix.md` 的 `## Warnings` 段逐条渲染。`declaredAdmitted` 与 `verdict/highestLevel` 独立，因此 `declared.admitted=false` + `exempted=true` 的收据在矩阵中显示 `Declared=rejected` 与 `Observed=pass@L3`。
- `receiptDigest` 只证明收据内容完整性，不是签名；`subject.sourceGit`、`subject.upgradeFrom`、`upgrade` 对比与 `--expect-*` 为审核 SHA/产物对齐提供本地证据，npm provenance 仍由 registry 侧核验。对外消费字段、`tarballSha512` 与 `filesSha256` 的跨模式语义、advisory 行为与推荐流程见 `docs/RECEIPT-CONSUMER-CONTRACT.md`。

## 8. Host 插件与设置页

### 8.1 挂载

`index.mjs` 导出 `name = 'runtime-gate'`、`Config`（volatile schema）、`inject = []`、`apply(ctx, rawConfig)`。`apply`：

- `configNow()` 每次读取 `currentConfigValue(rawConfig)` 并 `normalizeConfig`，因此保存后无需重挂载即可生效。
- 创建 `createVerifyController`，注册 `registerSettingsWeb` 与只读工具 `registerRuntimeGateTool`。
- 监听 `plugin-manager/changed` 与 `loader/volatile-update`（设置页保存后）以触发 `scheduleAutoVerify(1500)`，并在 volatile 更新后重新记录配置警告；用 `ctx.effect` 注册 controller dispose；若 `autoVerify === 'on-stale'` 启动延迟 2.5 秒的检查。
- 自动重验用 `autoAttempts` 记录 stale 元组（包名、插件版本、状态、收据摘要、当前 DSH 版本、平台、架构），同一元组在一次 Host 生命周期内最多自动尝试一次，防止重验后收据仍未写入时循环执行。

### 8.2 已安装插件发现（`discoverInstalledPlugins`）

合并三类来源：`ctx.get('pluginManager').listBundles()`（过滤 `installed === false`）、profile `package.json` 的 `dependencies`、以及 Loader 中非官方条目。过滤 `@deepseek-ai/*`、本插件自身与探针；包名必须匹配安全正则。版本/类型来自 `profileDir/node_modules/<name>/package.json`；`active` 来自 Loader 中未 disabled 且 `state === 2` 的条目；`availableForVerify` 要求 manifest 可读且 `packageDir` 存在。

### 8.3 验证任务

`startVerify(name)` 重新读取状态板确认包已安装，构造 CLI 参数：`verify <packageDir> --installed --register --state-dir <stateDir> --out <reportDir> --json --keep-history <config.keepHistory> [--dsh <runtimeArg>]`。

- Node 启动命令：普通 Node 下为 `process.execPath`；Electron 下为 `process.execPath` + `ELECTRON_RUN_AS_NODE=1`，使 CLI 能读取 `app.asar` 内的 `installAnchor` 并解析桌面运行时。
- 环境使用 `buildCleanEnv(process.env)`，不把浏览器的任何输入放进环境；Windows 下 `normalizeWindowsEnv` 会先把 `SystemRoot`/`windir`/`SystemDrive`/`ProgramData`/`ComSpec` 归一化为展开后的绝对路径并丢弃无法解析的缓存/临时变量，防止 PowerShell/CLR 在子进程 cwd 生成字面量 `%SystemDrive%` 缓存目录。
- 单任务：`running` 非空时返回 409；`runProcess` 的 `onChild` 暴露子进程句柄供 `cancel` 调用 `killTree`。`cancel` 先置 `cancelRequested`，若子进程句柄尚未到达，`onChild` 到达时立即终止，避免取消竞态。
- 任务完成后用 `validateReceipt` 解析并校验 stdout 中 CLI 输出的收据（失败 verdict 的退出码非零时仍解析），记录 `lastRun`（verdict、highestLevel、reportDir、message、`cancelled`），并安排下一次 `on-stale` 检查。

### 8.4 API 安全

`registerSettingsWeb` 通过 `ctx.inject(['webServer','connection'], ...)` 挂载，并把注入后的 `sub` 上下文交给 API handler；所有服务读取都经 `ctx.get('webServer')` / `ctx.get('connection')`，不在未注入的外层 `ctx` 上直接读取兄弟服务（DSH 0.4 Cordis 4.3 会抛错）。`isLoopbackHost` 接受 `localhost`、IPv4 `127.0.0.0/8`、IPv6 `::1` 与 IPv4-mapped `::ffff:127.x.x.x`；非回环直接跳过注册。处理器顺序：

1. `admissionRejection`：有 `peer.principal.kind` 放行；否则调用 `connection.admit(Request)`，返回 401/403。
2. `sameOrigin`：有 `Origin` 时要求 `host` 与请求 `Host` 相同且协议与 `webServer.protocol`（默认 `http:`）一致。
3. 要求请求头 `X-Runtime-Gate: 1`。
4. 仅 GET/POST；GET 返回状态板；POST 只接受 `verify` 与 `cancel`，body 上限 256 KiB，必须为 JSON 对象；未知 action（包括已移除的 `save-config` / `reset-config`）400。配置写入完全由 DSH `configForms` 负责，Host 不持有 `configEditor`。
5. 所有响应 `Cache-Control: no-store`；错误只返回脱敏后的短消息。

### 8.5 客户端模块

`lib/client.js` 调用 `window.__ModuleLoader__.load({ id: 'dsh-plugin-runtime-gate', factory(require) { ... } })`，`require('react')` 与 `require('@deepseek-ai/dsh-client-ui-primitives/client')`（`Menu`、`IconChevronDownOutlineRegular`），用 `React.createElement` 构建界面。`inject = ['slots', 'locale', 'configForms']`；`apply(ctx)`：

- `ctx.locale.register('settings.runtime-gate', { zh, en })`；
- 在 `ctx.configForms.whileServed(['runtime-gate'], ...)` 内取 `ctx.configForms.get('runtime-gate')`，始终注册 `plugins.bundle.config`（key `dsh-plugin-runtime-gate`，locale NS）；该 keyed slot 不向组件传 `form`，因此把取到的 `form` 传给页面，并以 `showHeader: false` 渲染（插件包详情页已画标题）；订阅配置快照，仅当 `showInSettings === true`（默认 `false`）时通过 `ctx.slots.inject` 注册 `settings.section`（id `runtime-gate`，order 90，label `t('label')`）与 `settings.section.icon`（同 id，16px 单色 outline），配置变化时自动增删；缺少 `configForms` 时只注册字典；
- 配置状态：订阅 `form.getSnapshot()` 的 `status/value/writable/revision`；`edit` 草稿通过 `adoptDraft` 在快照刷新时保留未保存修改；保存只提交变化字段的 `{op:'set', path:[key], value}`，恢复默认提交 6 个 `{op:'unset', path:[key]}`，均带 snapshot revision；`mutate` 返回 false 视为冲突并保留草稿；
- 状态板状态：`board`、`boardError`、`boardBusy`、`actionBusy`、`toast`；`running` 存在时每 1.5 秒静默轮询；`verify`/`cancel`/复制命令；API 不可用只降级状态区，不影响配置表单；
- 页面视觉：1080px 最大宽度、hero + 即时生效 badge、token-only 卡片/表格/按钮、fixed 视口夹取提示气泡、右下角 overlay toast；设置项（开关、下拉、数字与文本）均保持标签左对齐、控件右对齐的单行布局；
- 纯 helper 与 `CSS`/`SECTION_ICON` 挂在 `exports.__settings` 供 Node 测试直接加载验证。

## 9. 测试策略

- **单元测试**（无 DSH 依赖）：`tar`、`env/process`、`mock-llm`、`config/scenario`、`runtime`、`composition`（patch 解析、重复 insert id、跨插件/外部覆盖、缺失补丁、路径遍历防护）、`receipt/matrix/registry`、`assertions`（含 fs/lifecycle/伴生检查）、`host-status/controller/API`、`client`、`cli`、`manifest`。
- **真实集成测试**（`test/verify.integration.test.mjs`，仅完全找不到 DSH 时 skip；找到但超出声明范围或 `--version` 探测失败（`runtime-unsupported`/`runtime-probe-failed`）会失败而不是静默跳过；设置 `RUNTIME_GATE_REQUIRE_DSH=1` 时完全找不到 DSH 也失败）：
  - `hello` 正例复制到含中文与空格的临时路径，经 CLI 执行 `verify --full --json --out --register`，断言 L5、L4 场景、注册表、矩阵合并、用户 `DSH_HOME` 快照不变、临时目录清理；fixture 在 `apply` 中检测父进程 `FAKE_PARENT_SECRET` 是否泄漏。
  - `--installed` 模式对已安装形态目录直接打包并验证 L4，覆盖 Host 设置页触发的实际打包路径（不依赖 npm）。
  - `bad-hook`：bundle 目标吞掉 `tools/pre-execute` 的 `next()` → `hook-chain-broken`，最高 L2。
  - `bad-hook-plain`、`bad-hook-late`、`bad-hook-late-800`、`bad-hook-lazy`、`bad-companion`：普通目标同步吞链、200 ms 延迟注册（在 500 ms settle window 内、tail 之前注册）、800 ms 延迟注册（在首次 `agent/pre-step` 内启动 800 ms 定时器并将该步保持 1 秒，确保 tail 之后、首次工具调用之前注册）、`session/created` 回调中惰性注册、`--with` 伴生吞链都必须失败。`bad-hook-late` 断言入口计数大于尾部计数；`bad-hook-late-800` 与 `bad-hook-lazy` 断言 `L3.hook-chain` 为 fail 且 `observations.hookChainViolations` 含 `tools/pre-execute`（tail 之后出现监听器），证明检测不依赖 500 ms 时间窗或 headless loop 运行速度。`bad-companion` 仅由 `hook-chain-broken` 判定（不额外断言计数）。
  - `bad-fs-hook`：监听器吞掉 `fs/edit-intent` 的 `next()` → `L3.fs-chain` 为 `fs-hook-chain-broken` 且 `L3.hook-chain` 失败，证明扩展后的非核心 7 Hook 覆盖有效。
  - tarball L4：把 `hello` 打成 tarball 后只传 `.tgz`，断言自动读取包内配置并达到 L4；同时正向验证 `--expect-tarball-sha512` / `--expect-files-sha256`，并断言 `L0.expectations.evidence` 的 `expected` / `actual` / `matched`。
  - L0 身份失败：错误 tarball 哈希与错误 Git head 均在安装前失败并跳过 L1；失败收据同样记录 `expected` 与 `matched=false`。
  - `--allow-version`：`incompatible` fixture 在临时豁免后达到 `pass@L3`，`declared.admitted=false`、`exempted=true`，warning 记录临时豁免。
  - `--from` 升级：先安装旧版 0.9.0 再安装新版 1.0.0，断言 `L1.upgrade-from`、安装版本替换与 L5 卸载。
  - `--with` 伴生：把 plain companion 装入同一临时 profile，断言 `L1.companions`、`L1.composition`、`L2.companions` 通过且 `observations.companions[0].entryActive=true`。
  - `build-script`：隔离默认 pnpm 策略下 `L1.install` 为 `inconclusive/build-script-blocked`，`evidence.diagnostics.code` 为 `ERR_PNPM_IGNORED_BUILDS`；显式 `strictDepBuilds:false` + `ignoreBuild` 后安装并达到 `pass@L5`。
  - `host-services`：目标 inject `webServer`/`connection`/`workspaceFiles`/`workingDirectory`/`sandboxPolicy`；默认只报告前三项缺失（证明探针不被 teardown 误报），`--host-services web` 后用真实官方提供者激活并达到 `pass@L5`。
  - `bad-file`：激活时写未声明的工作区文件 → `unexpected-workspace-change`，最高 L2；声明在 `activationWorkspaceChanges` 中的激活脚手架（如 `dsh-root-temp-guard` 的 `.gitignore` / `tmp`）放行，但探针文件仍必须创建。
- 新增单元回归：打包失败收据不含本机绝对路径、`activationWorkspaceChanges` 放行与部分声明拒绝、纯文本场景的 Hook 范围、Host 透传非默认 `keepHistory`、CLI `--advisory` 对正常验证生成的 fail/inconclusive 收据与矩阵映射为 0，打包失败（`L0.pack` / `upgrade-from-pack-failed` / `companion-pack-failed`）仍写出诊断收据但退出 2；`matrix --merge` 缺路径或无有效收据退出 2。
  - `crash`：`apply` 抛错 → Loader `state === 3` → `entry-inactive`，最高 L1。
  - `incompatible`：`engines.dsh: 0.2.2-rc.5` → 官方安装器拒绝 → `declared-incompatible`，最高 L0。
- **打包检查**（`scripts/check-pack.mjs`）：真实 `npm pack` 后解包检查必需文件、禁止目录（`test/`、`scripts/`、`docs/`、`.github/`、`tmp/` 等不进入发布物）与文本文件无 BOM。
- **GitHub Action 与 CI/发布**：根 `action.yml` 是可复用 composite Action，默认安装 DSH `0.4.0-rc.1`/Node `24.22.3`/pnpm、运行 `verify --json --out`、上传证据并输出 verdict/level/receipt/exit-code 与 `files-sha256`/`tarball-sha512`/`receipt-digest`；`advisory` 输入仅对正常验证生成的 fail/inconclusive 收据放行，打包/运行时等 setup 错误仍失败；Action `exit-code` 输出描述明确 advisory 模式下需结合 `verdict` 读取。`.github/workflows/test.yml` 在 Ubuntu 用 DSH `0.3.0-rc.4`、`0.3.0-rc.5` 与 `0.4.0-rc.1` 三个版本分别安装 `@deepseek-ai/dsh@${{ matrix.dsh }}` + `pnpm@11` 后运行 `npm test` 与 `npm run pack:check`；Ubuntu 步骤设置 `RUNTIME_GATE_REQUIRE_DSH=1` 并解析测试输出，断言 `skipped 0` 且真实 `integration: real DSH verifies a plugin` 用例出现。Windows 跑单测与 pack check（没有 DSH 时集成 skip）。`publish.yml` 安装 DSH `0.4.0-rc.1`，设置 `RUNTIME_GATE_REQUIRE_DSH=1` 后运行 `npm run verify`，同样解析输出并断言 tests/pass 非零、`skipped 0` 且真实集成用例出现，再执行 Trusted Publishing（`id-token: write`、npm 11、tag/版本校验、已发布跳过、`npm publish --provenance --access public`）。

## 10. 已知设计取舍

- **不导入官方内部包**：`declared` 的接纳结论来自真实 `dsh plugin add` 输出，而不是自行重实现 semver 规则；`evaluatePluginCompatibility` 的来源字段保留 `dsh-evaluator` 枚举但首版未使用。
- **临时豁免只存在临时 profile**：`--allow-version` 调用 DSH 自己的 `allow-version --accept-risk` 写入临时 profile 的兼容性豁免文件，不触碰真实 `DSH_HOME`；收据保留 `admitted:false`，避免把“被官方拒绝但实测可跑”误写成声明通过。
- **升级与伴生验证的边界**：`--from` 与 `--with` 仍全部发生在全新临时 profile 中；不验证真实用户 profile 的迁移，也不读取真实 profile 中未作为 `--with` 传入的其他插件；组合审计范围严格等于 target + 显式伴生集合。
- **组合审计采用保守的结构化行解析**：按 DSH 0.3/0.4 的 `PatchOptions` 识别顶层 `- id:` 覆盖/禁用与 `- insert:` 行及其 `group: true` 子行，同时兼容旧块式 `- update:`/`- remove:`；普通行 config 内部的数据列表 `id` 会被忽略。这不是完整 YAML 解析器，flow 写法等解析不到的写法会漏报而不是误报。外部/核心行覆盖仅作 warning，不武断视为错误。
- **旧版本运行时不支持**：`^0.3.0-rc.4 || ^0.4.0-rc.1` 基线由 `engines.dsh` 与运行时 semver 过滤器共同强制；已用真实 DSH 0.3.0-rc.4、0.3.0-rc.5 与 0.4.0-rc.1 实测验证，0.2.x 与范围外新版本仍明确拒绝。
- **直接打包已安装目录**：Host 设置页只有已安装内容且可能没有 npm，因此用 `--installed` 直接构造 tar（跳过 `node_modules`/`.git`）；CLI 对作者目录仍使用 `npm pack` 以尊重发布白名单与 prepack。
- **不自动继承或授予 pnpm 构建许可**：默认隔离策略仍阻止未批准构建脚本，结果记为 `inconclusive/build-script-blocked`；只有显式 opt-in 的 `--strict-dep-builds` / `--allow-build` / `--ignore-build` 才在临时 profile 内复现目标策略，且全部记录在收据 `environment.pnpm` 中。
- **host services 只组合真实官方提供者**：`--host-services web` 不注入假 stub，也不等同完整 desktop profile；`credentials` 仅在临时 `DSH_HOME` 内启用，未覆盖的服务仍如实报告为 `env-service-missing`。
- **纯客户端插件不判 pass**：headless 无法覆盖 UI；宁可 inconclusive 也不虚报通过。
- **`--full` 无场景时最高 L5**：L4 为可选的作者声明层；未配置场景时 `L4.scenarios` 为 skip，L5 仍可在 L3 通过后达成，矩阵以 `pass@L5` 呈现并在 checks 中明确 L4 被跳过。
- **Host 设置页的真实桌面交互**：客户端已按同仓插件现行规范迁移到 `ctx.configForms` + `plugins.bundle.config` + `settings.section.icon`，客户端注册、草稿/ops/冲突、Menu 与页面状态由单元测试覆盖；在 Electron-as-Node 下已实测从控制器的 `startVerify` → CLI（`--installed` + asar `installAnchor` 解析桌面运行时）→ 临时 profile 中 L4 通过、收据写入 `reports/`/注册表，但真实 DSH Desktop Web GUI 的浏览器点击级端到端测试仍需在安装发布前人工或后续自动化补做。
