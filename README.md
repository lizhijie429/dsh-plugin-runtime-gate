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

- **真实安装与运行**：对 `npm pack` 产物（也支持 `.tgz` 或 `--installed` 目录）执行 `dsh plugin add`，再启动真实 headless agent loop；Mock LLM 仅监听 `127.0.0.1`，无需真实 API Key。
- **分层门禁**：覆盖产物声明、安装、激活、Hook / 探针工具 / 工作区、作者场景与干净卸载。
- **场景断言**：通过 `dsh-plugin-runtime-gate.config.json` 声明模型脚本、工具调用、系统提示、工作区与最终文本断言。
- **证据输出**：生成哈希绑定的 `receipt.json` / `summary.md` 与多运行时 `matrix.json` / `matrix.md`，可写入本地注册表。
- **设置页**：在 DSH“设置 → 运行时门禁”查看已安装第三方插件的状态、证据过期原因，并手动重新验证或取消任务。

## 工作方式

```text
verify <plugin>
  → npm pack / 读取 .tgz / --installed 打包
  → 临时 DSH_HOME 中执行 dsh plugin add
  → 注入探针并启动真实 headless agent loop
  → 回环 Mock LLM 驱动 gate_probe 与作者场景
  → 断言安装、激活、Hook、工作区、卸载
  → 输出 receipt / matrix，清理临时目录
```

## 安装

桌面端：**插件页 → 添加插件**，输入 `dsh-plugin-runtime-gate`；Web / headless / 自建 profile：

```powershell
dsh plugin add dsh-plugin-runtime-gate
```

仅使用 CLI：`npx dsh-plugin-runtime-gate --help`。安装为 DSH 插件后，打开 **设置 → 运行时门禁** 使用设置页。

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

输出：`runtime-gate-out/receipt.json`、`summary.md`；`matrix-out/matrix.json`、`matrix.md` 与 `receipts/`。退出码：`0` 通过，`1` 失败，`2` 用法/环境错误，`3` 不确定。

常用选项：`--dsh <spec>` 指定运行时；`--full` 增加 L5 卸载检查；`--installed` 直接打包已安装目录；`--config <file>` 指定场景配置；`--out <dir>` 输出目录；`--json` 输出 JSON；`--register` 写入注册表；`--merge <path>` 合并已有收据。完整选项见 `--help`。

## 验证等级

| 等级 | 内容 |
|---|---|
| `L0` | 读取打包后的 manifest 与 `engines.dsh` 声明 |
| `L1` | 真实安装成功，bundle 被 profile 选中 |
| `L2` | 目标插件在 Loader 中激活 |
| `L3` | 真实 headless loop 完成；7 个核心 Hook 全部经过；`gate_probe` 往返成功；工作区无意外变更 |
| `L4` | 作者声明的场景脚本与断言全部通过 |
| `L5` | `dsh plugin remove` 后 profile 不再引用目标，且仍可正常启动 |

## L4 场景配置

在插件根目录放置 `dsh-plugin-runtime-gate.config.json`（或用 `--config` 指定）：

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

顶层可选 `activationWorkspaceChanges` 用于声明目标插件在通用激活/探针阶段会主动创建的工作区文件（glob，例如临时目录与 `.gitignore`）；未声明的变更仍会使 `L3.workspace` 失败，探针标记文件始终必须存在。通用门禁保持严格，只有作者明确声明的激活准备才被接受。

`expect` 还支持 `systemPromptContains`、`workspaceChanges`、`exitCode` 等断言；完整字段见 [`schema/scenario.v1.schema.json`](schema/scenario.v1.schema.json) 与 [`examples/dsh-plugin-runtime-gate.config.json`](examples/dsh-plugin-runtime-gate.config.json)。

## 基本配置

DSH 设置页（**设置 → 运行时门禁**）可修改：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关；关闭后设置接口拒绝触发验证 |
| `maxAgeDays` | `7` | 收据超过该天数显示为证据过旧 |
| `autoVerify` | `off` | `on-stale` 仅自动重验已有收据且已过期的插件 |
| `runtimePath` | `''` | 显式 DSH 运行时路径；留空自动探测 |
| `keepHistory` | `50` | 本地注册表保留的收据数上限 |

## 边界与限制

- 不是安全审计或沙箱；插件代码仍以当前用户权限运行。
- 使用 Mock LLM，不评估真实模型回答质量、真实网络工具或多模态行为。
- 不执行前端 UI；纯客户端插件会得到 `inconclusive`，而不是 `pass`。
- 不修改真实用户 profile；设置页触发的验证也只使用临时 `DSH_HOME`。

## 兼容性与开发

- DSH `^0.3.0-rc.5`，Node.js `>=24.9`；零运行时 npm 依赖（已在 DSH 0.3.0-rc.5 实测通过）。
- `npm test`：单元测试 + 真实 DSH 集成测试（无 DSH 时自动跳过）。
- `npm run verify`：测试 + 真实 `npm pack` 发布物检查。
- 发布：推送与 `package.json` 版本一致的 `v*` tag，由 `.github/workflows/publish.yml` 通过 npm Trusted Publishing（OIDC）自动验证并发布。
- 架构与实现细节见 [`docs/DETAIL.md`](docs/DETAIL.md)。

## License

MIT
