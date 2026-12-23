/**
 * Browser half of dsh-plugin-runtime-gate: Settings -> Runtime Gate.
 * Renders the installed-plugin evidence board and editable Host config using the
 * loopback settings API. No third-party UI dependencies; uses DSH theme tokens.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-runtime-gate',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect } = React
    const NS = 'settings.runtime-gate'
    const API = '/runtime-gate/api'
    const CLIENT_HEADER = 'X-Runtime-Gate'
    const SECTION_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="2.2" y="2.6" width="11.6" height="10.8" rx="2.4"/><path d="M5 6.2h6M5 8.4h4M5 10.6h2.2" stroke-linecap="round"/><path d="m9.5 9.6 1.2 1.2 2-2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'

    const zh = {
      label: '运行时门禁',
      title: '插件运行时门禁',
      subtitle: '在隔离的临时 DSH profile 中验证插件能否安装、激活并跑通真实 agent loop；展示证据、矩阵与过期状态。',
      unofficial: '社区工具，非官方背书、非安全审计。验证会在临时 DSH_HOME 中执行插件代码（当前用户权限）并在结束后清理；L4 场景由插件作者声明，纯 UI 行为不在覆盖范围。',
      loading: '正在读取验证状态…',
      loadFailed: '读取失败：',
      unavailable: '当前部署未开放 Runtime Gate 状态接口（仅回环地址可用）。可在终端运行 npx dsh-plugin-runtime-gate 查看或生成报告。',
      refresh: '刷新',
      summaryTitle: '验证概览',
      summaryHint: '仅代表记录环境下的观测',
      countVerified: '已验证',
      countBootOnly: '仅启动',
      countStale: '待重验',
      countAged: '证据过旧',
      countFailed: '失败',
      countInconclusive: '环境边界',
      countUnverified: '未验证',
      configTitle: '门禁设置',
      configHint: '保存到 DSH profile 并即时生效',
      fieldEnabled: '启用 Runtime Gate',
      fieldEnabledHint: '关闭后状态页只读，接口拒绝触发验证',
      fieldMaxAgeDays: '证据最长有效天数',
      fieldMaxAgeDaysHint: '超过后显示“证据过旧”，不会删除历史收据',
      fieldAutoVerify: 'DSH 启动/插件变化时自动重验',
      fieldAutoVerifyHint: 'on-stale 只重验已有收据且已过期的插件；默认关闭，不自动执行未知插件',
      autoOff: '关闭（推荐）',
      autoOnStale: '仅重验已有证据且已过期的插件',
      fieldRuntimePath: 'DSH 运行时路径（可选）',
      fieldRuntimePathHint: '留空则使用当前 profile 的 DSH 安装或自动探测；可填包目录、lib/bin.js、package.json 或桌面程序',
      fieldKeepHistory: '本地保留收据上限',
      save: '保存设置',
      saving: '保存中…',
      reset: '恢复默认',
      confirmReset: '确定恢复全部 Runtime Gate 设置为继承值/默认值？',
      saved: '设置已保存。',
      resetDone: '已恢复默认设置。',
      discard: '放弃修改',
      discarded: '已放弃未保存的修改。',
      dirty: '有 {count} 项未保存修改',
      noChanges: '没有需要保存的修改。',
      invalidNumber: '{field} 必须是 {min}–{max} 的整数',
      conflict: '配置已在别处修改，已重新读取，请确认后再保存。',
      pluginsTitle: '已安装的第三方插件',
      pluginsHint: '证据绑定精确的插件哈希、DSH 版本与平台',
      noPlugins: '当前 profile 没有发现第三方插件。',
      colPlugin: '插件',
      colStatus: '证据状态',
      colEvidence: '最近证据',
      colActions: '操作',
      verify: '重新验证',
      verifying: '验证中…',
      copyCommand: '复制命令',
      copied: '验证命令已复制到剪贴板。',
      copyFailed: '无法访问剪贴板，请从终端运行验证。',
      notAvailable: '插件文件不可读，无法验证',
      confirmVerify: '将在临时 DSH_HOME 中安装并运行 {name}@{version} 的代码（当前用户权限），结束后清理临时目录。是否继续？',
      startFailed: '无法启动验证：',
      started: '已开始验证 {name}，正在隔离环境中运行…',
      runningTitle: '正在验证 {name}',
      runningHint: '临时 profile 中执行中，请稍候…',
      cancel: '取消',
      cancelRequested: '已请求取消验证。',
      lastRunOk: '上次验证完成：{message}',
      lastRunFailed: '上次验证失败：{message}',
      evidenceLine: 'DSH {dsh} · {platform} · {level} · {time}',
      noEvidence: '尚无收据',
      receiptCount: '{count} 份收据',
      kindBundle: '组合包',
      kindClient: '客户端',
      kindPlain: '普通依赖',
      state_verified: '已验证（含场景）',
      state_loop: '已验证（真实 loop）',
      state_boot: '仅启动',
      state_aged: '证据过旧',
      state_stale: '版本变化，待重验',
      state_failed: '验证失败',
      state_inconclusive: '不确定 / 环境边界',
      state_unverified: '未验证',
      reason_dsh: 'DSH 版本变化',
      reason_plugin: '插件版本变化',
      reason_platform: '平台变化',
      reason_arch: '架构变化',
      reason_age: '超过最长有效天数',
      reason_none: '没有收据',
      reason_failed: '上次运行失败',
      reason_inconclusive: '上次结果不确定',
      runtimeLine: '当前 DSH：{dsh} · 运行器 v{runner} · {reported} 份收据',
      runtimeUnknown: '当前 DSH 版本未知',
      footerNote: '收据只是一个精确元组上的运行观测；它不证明安全、不保证所有功能，也不能替代真实模型与完整 UI 测试。',
    }

    const en = {
      label: 'Runtime Gate',
      title: 'Plugin Runtime Gate',
      subtitle: 'Verify that plugins install, activate and survive a real headless agent loop in an isolated temporary DSH profile; inspect evidence, matrix and staleness.',
      unofficial: 'Community tool; not official endorsement or a security audit. Verification runs plugin code with your user permissions in a temporary DSH_HOME and cleans up. L4 scenarios are author-declared; pure UI behavior is not covered.',
      loading: 'Reading verification status…',
      loadFailed: 'Load failed: ',
      unavailable: 'This deployment does not expose the Runtime Gate status API (loopback only). Run npx dsh-plugin-runtime-gate in a terminal to inspect or generate reports.',
      refresh: 'Refresh',
      summaryTitle: 'Verification overview',
      summaryHint: 'Observed only for the recorded tuple',
      countVerified: 'Verified',
      countBootOnly: 'Boot only',
      countStale: 'Stale',
      countAged: 'Aged',
      countFailed: 'Failed',
      countInconclusive: 'Env boundary',
      countUnverified: 'Unverified',
      configTitle: 'Gate settings',
      configHint: 'Saved to the DSH profile and applied immediately',
      fieldEnabled: 'Enable Runtime Gate',
      fieldEnabledHint: 'When off, the board is read-only and verify requests are refused',
      fieldMaxAgeDays: 'Evidence max age (days)',
      fieldMaxAgeDaysHint: 'Older receipts show as aged; history is not deleted',
      fieldAutoVerify: 'Re-verify on DSH start / plugin change',
      fieldAutoVerifyHint: 'on-stale only re-checks plugins with an existing receipt that became stale; off by default, never runs unknown plugins',
      autoOff: 'Off (recommended)',
      autoOnStale: 'Only stale plugins that already have evidence',
      fieldRuntimePath: 'DSH runtime path (optional)',
      fieldRuntimePathHint: 'Blank uses the current profile installation or auto-detection; package dir, lib/bin.js, package.json or desktop executable',
      fieldKeepHistory: 'Retained local receipts',
      save: 'Save settings',
      saving: 'Saving…',
      reset: 'Reset defaults',
      confirmReset: 'Reset all Runtime Gate settings to inherited/default values?',
      saved: 'Settings saved.',
      resetDone: 'Settings reset to defaults.',
      discard: 'Discard changes',
      discarded: 'Unsaved changes discarded.',
      dirty: '{count} unsaved change(s)',
      noChanges: 'No changes to save.',
      invalidNumber: '{field} must be an integer from {min} to {max}',
      conflict: 'Configuration changed elsewhere; reloaded. Review and save again.',
      pluginsTitle: 'Installed third-party plugins',
      pluginsHint: 'Evidence is bound to exact plugin hashes, DSH version and platform',
      noPlugins: 'No third-party plugins were found in this profile.',
      colPlugin: 'Plugin',
      colStatus: 'Evidence status',
      colEvidence: 'Latest evidence',
      colActions: 'Actions',
      verify: 'Verify again',
      verifying: 'Verifying…',
      copyCommand: 'Copy command',
      copied: 'Verification command copied.',
      copyFailed: 'Clipboard unavailable; run the verification command in a terminal.',
      notAvailable: 'Plugin files are not readable; cannot verify',
      confirmVerify: 'Install and run the code of {name}@{version} in a temporary DSH_HOME with your user permissions, then clean up?',
      startFailed: 'Could not start verification: ',
      started: 'Started verification of {name} in the isolated profile…',
      runningTitle: 'Verifying {name}',
      runningHint: 'Running in a temporary profile…',
      cancel: 'Cancel',
      cancelRequested: 'Cancellation requested.',
      lastRunOk: 'Last run finished: {message}',
      lastRunFailed: 'Last run failed: {message}',
      evidenceLine: 'DSH {dsh} · {platform} · {level} · {time}',
      noEvidence: 'No receipt yet',
      receiptCount: '{count} receipt(s)',
      kindBundle: 'bundle',
      kindClient: 'client',
      kindPlain: 'plain dependency',
      state_verified: 'Verified with scenarios',
      state_loop: 'Verified in real loop',
      state_boot: 'Boot only',
      state_aged: 'Evidence aged',
      state_stale: 'Version changed; re-verify',
      state_failed: 'Verification failed',
      state_inconclusive: 'Inconclusive / env boundary',
      state_unverified: 'Unverified',
      reason_dsh: 'DSH version changed',
      reason_plugin: 'Plugin version changed',
      reason_platform: 'Platform changed',
      reason_arch: 'Arch changed',
      reason_age: 'Older than max age',
      reason_none: 'No receipt',
      reason_failed: 'Last run failed',
      reason_inconclusive: 'Last run was inconclusive',
      runtimeLine: 'Current DSH: {dsh} · runner v{runner} · {reported} receipt(s)',
      runtimeUnknown: 'Current DSH version unknown',
      footerNote: 'A receipt is one observed run for an exact tuple; it does not prove safety, guarantee all features, or replace real-model and full UI testing.',
    }

    const STATUS_META = {
      'verified-scenarios': { tone: 'ok', key: 'state_verified' },
      'verified-loop': { tone: 'ok', key: 'state_loop' },
      'boot-only': { tone: 'info', key: 'state_boot' },
      aged: { tone: 'warn', key: 'state_aged' },
      stale: { tone: 'warn', key: 'state_stale' },
      failed: { tone: 'error', key: 'state_failed' },
      inconclusive: { tone: 'warn', key: 'state_inconclusive' },
      unverified: { tone: 'neutral', key: 'state_unverified' },
    }

    const REASON_META = {
      'dsh-version-changed': 'reason_dsh',
      'plugin-version-changed': 'reason_plugin',
      'platform-mismatch': 'reason_platform',
      'arch-mismatch': 'reason_arch',
      'older-than-max-age': 'reason_age',
      'no-receipt': 'reason_none',
      'verification-failed': 'reason_failed',
      inconclusive: 'reason_inconclusive',
    }

    const CSS = `
.rg-page { display: grid; gap: 16px; width: 100%; max-width: 1120px; color: var(--dsw-alias-label-primary, inherit); font: inherit; }
.rg-hero { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.rg-title { margin: 0 0 4px; font-size: 22px; line-height: 30px; font-weight: 600; }
.rg-subtitle { margin: 0; max-width: 760px; color: var(--dsw-alias-label-secondary, rgba(127,127,127,.95)); font-size: 13px; line-height: 20px; }
.rg-badge { flex: 0 0 auto; padding: 4px 10px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.1)); color: var(--dsw-alias-brand-primary, #4c8dff); font-size: 12px; font-weight: 600; white-space: nowrap; }
.rg-button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; padding: 0 12px; border: .5px solid var(--dsw-alias-border-l4, rgba(127,127,127,.38)); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, transparent); color: var(--dsw-alias-label-primary, inherit); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; white-space: nowrap; }
.rg-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.rg-button:disabled { opacity: .5; cursor: not-allowed; }
.rg-button--primary { border-color: transparent; background: var(--dsw-alias-brand-primary, #4c8dff); color: #fff; }
.rg-button--primary:hover:not(:disabled) { filter: brightness(.96); background: var(--dsw-alias-brand-primary, #4c8dff); }
.rg-button--danger { color: var(--dsw-alias-state-error-primary, #d9534f); }
.rg-card { display: grid; gap: 12px; min-width: 0; padding: 16px; border: .5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(127,127,127,.38))); border-radius: var(--dsw-radius-xl, 20px); background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, transparent)); }
.rg-card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.rg-card-title { margin: 0; font-size: 15px; line-height: 22px; font-weight: 600; }
.rg-hint { color: var(--dsw-alias-label-secondary, rgba(127,127,127,.95)); font-size: 12px; line-height: 18px; }
.rg-note { margin: 0; color: var(--dsw-alias-label-secondary, rgba(127,127,127,.95)); font-size: 12px; line-height: 18px; }
.rg-note--warn { color: var(--dsw-alias-state-business-primary, #b36b00); }
.rg-error { margin: 0; color: var(--dsw-alias-state-error-primary, #d9534f); font-size: 12px; line-height: 18px; }
.rg-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(112px, 1fr)); gap: 10px; }
.rg-stat { display: grid; gap: 2px; padding: 10px 12px; border: .5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.18)); border-radius: 12px; background: var(--dsw-alias-bg-layer-1, transparent); }
.rg-stat-value { font-size: 20px; line-height: 26px; font-weight: 600; }
.rg-stat-label { color: var(--dsw-alias-label-secondary, rgba(127,127,127,.95)); font-size: 11px; line-height: 16px; }
.rg-stat--ok .rg-stat-value { color: var(--dsw-alias-state-success-primary, #1f9d55); }
.rg-stat--warn .rg-stat-value { color: var(--dsw-alias-state-business-primary, #b36b00); }
.rg-stat--error .rg-stat-value { color: var(--dsw-alias-state-error-primary, #d9534f); }
.rg-fields { display: grid; gap: 0; }
.rg-row { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(200px, 320px); gap: 4px 16px; align-items: center; padding: 9px 0; border-bottom: .5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.18)); }
.rg-row:last-child { border-bottom: 0; }
.rg-row-label { display: grid; gap: 2px; min-width: 0; }
.rg-row-name { font-size: 13px; line-height: 18px; }
.rg-row-hint { color: var(--dsw-alias-label-secondary, rgba(127,127,127,.95)); font-size: 11px; line-height: 16px; }
.rg-row-control { display: flex; align-items: center; justify-content: flex-end; min-width: 0; }
.rg-input, .rg-select { width: 100%; max-width: 320px; box-sizing: border-box; height: 32px; padding: 0 10px; border: .5px solid var(--dsw-alias-border-l4, rgba(127,127,127,.38)); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, transparent); color: var(--dsw-alias-label-primary, inherit); font: inherit; font-size: 13px; line-height: 20px; }
.rg-input:focus-visible, .rg-select:focus-visible { border-color: var(--dsw-alias-brand-primary, #4c8dff); outline: 2px solid var(--dsw-alias-brand-primary, #4c8dff); outline-offset: 1px; }
.rg-input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary, #d9534f); }
.rg-switch { width: 18px; height: 18px; accent-color: var(--dsw-alias-brand-primary, #4c8dff); }
.rg-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rg-spacer { flex: 1 1 auto; }
.rg-plugin-list { display: grid; gap: 10px; }
.rg-plugin { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr) minmax(0, 1.2fr) auto; gap: 10px 14px; align-items: start; padding: 12px; border: .5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.18)); border-radius: 14px; background: var(--dsw-alias-bg-layer-1, transparent); }
.rg-plugin-name { font-size: 13px; line-height: 18px; font-weight: 600; overflow-wrap: anywhere; }
.rg-plugin-sub { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 4px; color: var(--dsw-alias-label-secondary, rgba(127,127,127,.95)); font-size: 11px; line-height: 16px; }
.rg-chip { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12)); color: var(--dsw-alias-label-secondary, rgba(127,127,127,.95)); font-size: 11px; line-height: 16px; white-space: nowrap; }
.rg-status { display: inline-flex; align-items: center; width: fit-content; max-width: 100%; padding: 3px 9px; border-radius: 999px; font-size: 12px; line-height: 17px; font-weight: 600; }
.rg-status--ok { background: rgba(31,157,85,.13); color: var(--dsw-alias-state-success-primary, #1f9d55); }
.rg-status--info { background: rgba(65,118,230,.13); color: var(--dsw-alias-state-business-primary, #4176e6); }
.rg-status--warn { background: rgba(179,107,0,.14); color: var(--dsw-alias-state-business-primary, #b36b00); }
.rg-status--error { background: rgba(217,83,79,.13); color: var(--dsw-alias-state-error-primary, #d9534f); }
.rg-status--neutral { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12)); color: var(--dsw-alias-label-secondary, rgba(127,127,127,.95)); }
.rg-reasons { margin-top: 4px; color: var(--dsw-alias-state-business-primary, #b36b00); font-size: 11px; line-height: 16px; }
.rg-mono { font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace; font-size: 11px; overflow-wrap: anywhere; }
.rg-running { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; border: .5px solid var(--dsw-alias-state-business-primary, #4176e6); border-radius: 12px; background: rgba(65,118,230,.08); font-size: 12px; line-height: 18px; }
.rg-toast { padding: 9px 12px; border-radius: 10px; font-size: 12px; line-height: 18px; border: .5px solid transparent; }
.rg-toast--ok { background: rgba(31,157,85,.12); color: var(--dsw-alias-state-success-primary, #1f9d55); border-color: rgba(31,157,85,.25); }
.rg-toast--error { background: rgba(217,83,79,.12); color: var(--dsw-alias-state-error-primary, #d9534f); border-color: rgba(217,83,79,.25); }
.rg-toast--info { background: rgba(65,118,230,.1); color: var(--dsw-alias-state-business-primary, #4176e6); border-color: rgba(65,118,230,.22); }
@media (max-width: 760px) { .rg-row { grid-template-columns: minmax(0, 1fr); } .rg-row-control { justify-content: flex-start; } .rg-plugin { grid-template-columns: minmax(0, 1fr); } }
`

    function failureError(message, status, payload, invalid = false) {
      const error = new Error(message)
      error.status = status
      error.payload = payload
      error.invalidResponse = invalid
      return error
    }

    async function request(path, options) {
      const response = await fetch(path, {
        ...options,
        headers: { 'Content-Type': 'application/json', [CLIENT_HEADER]: '1', ...(options && options.headers) },
        cache: 'no-store',
      })
      let payload
      try { payload = await response.json() } catch { throw failureError('HTTP ' + response.status, response.status, undefined, true) }
      if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
        throw failureError(payload && typeof payload.error === 'string' ? payload.error : 'HTTP ' + response.status, response.status, payload)
      }
      return payload
    }

    function draftFromConfig(config) {
      return {
        enabled: config.enabled !== false,
        maxAgeDays: String(config.maxAgeDays ?? 7),
        autoVerify: config.autoVerify === 'on-stale' ? 'on-stale' : 'off',
        runtimePath: typeof config.runtimePath === 'string' ? config.runtimePath : '',
        keepHistory: String(config.keepHistory ?? 50),
      }
    }

    function draftValues(draft) {
      const errors = {}
      const enabled = draft.enabled === true
      const maxAgeDays = Number(draft.maxAgeDays)
      if (!Number.isInteger(maxAgeDays) || maxAgeDays < 1 || maxAgeDays > 365) errors.maxAgeDays = 'range'
      const autoVerify = draft.autoVerify === 'on-stale' ? 'on-stale' : 'off'
      const runtimePath = typeof draft.runtimePath === 'string' ? draft.runtimePath.trim() : ''
      if (runtimePath.length > 2048) errors.runtimePath = 'range'
      const keepHistory = Number(draft.keepHistory)
      if (!Number.isInteger(keepHistory) || keepHistory < 1 || keepHistory > 500) errors.keepHistory = 'range'
      return { ok: Object.keys(errors).length === 0, values: { enabled, maxAgeDays, autoVerify, runtimePath, keepHistory }, errors }
    }

    function countDraftChanges(draft, config) {
      if (!draft || !config) return 0
      let count = 0
      if ((draft.enabled === true) !== (config.enabled !== false)) count += 1
      if (Number(draft.maxAgeDays) !== Number(config.maxAgeDays)) count += 1
      if ((draft.autoVerify === 'on-stale' ? 'on-stale' : 'off') !== (config.autoVerify === 'on-stale' ? 'on-stale' : 'off')) count += 1
      if (String(draft.runtimePath ?? '').trim() !== String(config.runtimePath ?? '')) count += 1
      if (Number(draft.keepHistory) !== Number(config.keepHistory)) count += 1
      return count
    }

    function statusMeta(state) {
      return STATUS_META[state] ?? STATUS_META.unverified
    }

    function reasonLabel(t, reason) {
      const key = REASON_META[reason]
      return key === undefined ? String(reason) : t(key)
    }

    function formatTime(value) {
      if (typeof value !== 'string' || value === '') return '—'
      const time = Date.parse(value)
      if (!Number.isFinite(time)) return value
      try { return new Date(time).toLocaleString() } catch { return value }
    }

    function shortHash(value) {
      if (typeof value !== 'string' || value === '') return '—'
      const text = value.includes('-') ? value.slice(value.indexOf('-') + 1) : value.startsWith('sha256:') ? value.slice(7) : value
      return text.length > 12 ? text.slice(0, 12) + '…' : text
    }

    function kindLabels(t, kinds) {
      if (!Array.isArray(kinds) || kinds.length === 0) return t('kindPlain')
      return kinds.map(kind => kind === 'bundle' ? t('kindBundle') : kind === 'client' ? t('kindClient') : t('kindPlain')).join(' + ')
    }

    function cliCommand(row) {
      const target = typeof row.packageDir === 'string' && row.packageDir !== '' ? '"' + row.packageDir + '"' : '<plugin-dir>'
      return 'npx dsh-plugin-runtime-gate verify ' + target + ' --full --register'
    }

    function evidenceText(t, latest) {
      if (latest === null || typeof latest !== 'object') return t('noEvidence')
      return t('evidenceLine').replace('{dsh}', String(latest.dshVersion ?? '?')).replace('{platform}', String((latest.platform ?? '?') + '-' + (latest.arch ?? '?'))).replace('{level}', String(latest.highestLevel ?? 'L0')).replace('{time}', formatTime(latest.startedAt))
    }

    function errorMessage(t, error) {
      if (error && error.invalidResponse) return t('unavailable')
      if (error && error.status === 409) return t('conflict')
      if (error && error.payload && typeof error.payload.error === 'string') return t('loadFailed') + error.payload.error
      return t('loadFailed') + (error && error.message ? error.message : String(error))
    }

    function fieldError(t, field, draft) {
      if (!draft) return null
      const parsed = draftValues(draft)
      if (parsed.ok) return null
      if (field === 'maxAgeDays' && parsed.errors.maxAgeDays) return t('invalidNumber').replace('{field}', t('fieldMaxAgeDays')).replace('{min}', '1').replace('{max}', '365')
      if (field === 'keepHistory' && parsed.errors.keepHistory) return t('invalidNumber').replace('{field}', t('fieldKeepHistory')).replace('{min}', '1').replace('{max}', '500')
      if (field === 'runtimePath' && parsed.errors.runtimePath) return t('invalidNumber').replace('{field}', t('fieldRuntimePath')).replace('{min}', '0').replace('{max}', '2048')
      return null
    }

    function ConfigRow({ label, hint, error, wide, children }) {
      return h('div', { className: 'rg-row' },
        h('div', { className: 'rg-row-label' },
          h('span', { className: 'rg-row-name' }, label),
          hint ? h('span', { className: 'rg-row-hint' }, hint) : null
        ),
        h('div', { className: 'rg-row-control', style: { flexDirection: 'column', alignItems: wide ? 'stretch' : 'flex-end', gap: '4px', maxWidth: wide ? '100%' : undefined } },
          children,
          error ? h('span', { className: 'rg-error', role: 'alert' }, error) : null
        )
      )
    }

    function StatCard({ label, value, tone }) {
      return h('div', { className: 'rg-stat rg-stat--' + tone },
        h('span', { className: 'rg-stat-value' }, String(value)),
        h('span', { className: 'rg-stat-label' }, label)
      )
    }

    function PluginRow({ t, row, running, busy, onVerify, onCopy }) {
      const meta = statusMeta(row.status)
      const isRunning = running !== null && running !== undefined && running.name === row.name
      const verifyDisabled = isRunning || busy || row.availableForVerify !== true
      const reasons = Array.isArray(row.reasons) && row.reasons.length > 0
        ? h('div', { className: 'rg-reasons' }, row.reasons.map(reason => reasonLabel(t, reason)).join(' · '))
        : null
      const evidence = h('div', { style: { display: 'grid', gap: '4px' } },
        h('span', { className: 'rg-row-name' }, evidenceText(t, row.latest)),
        row.latest
          ? h('span', { className: 'rg-hint rg-mono' }, shortHash(row.latest.filesSha256) + ' · ' + shortHash(row.latest.receiptDigest) + (row.latest.runnerVersion ? ' · v' + row.latest.runnerVersion : ''))
          : null,
        row.availableForVerify !== true
          ? h('span', { className: 'rg-reasons' }, t('notAvailable'))
          : null
      )
      return h('div', { className: 'rg-plugin' },
        h('div', { style: { minWidth: 0 } },
          h('div', { className: 'rg-plugin-name' }, row.name),
          h('div', { className: 'rg-plugin-sub' },
            h('span', { className: 'rg-chip' }, 'v' + (row.version || '?')),
            h('span', { className: 'rg-chip' }, kindLabels(t, row.kinds))
          )
        ),
        h('div', { style: { display: 'grid', gap: '2px', minWidth: 0 } },
          h('span', { className: 'rg-status rg-status--' + meta.tone }, t(meta.key)),
          reasons,
          row.receiptCount > 0 ? h('div', { className: 'rg-hint' }, t('receiptCount').replace('{count}', String(row.receiptCount))) : null
        ),
        evidence,
        h('div', { className: 'rg-actions', style: { justifyContent: 'flex-end' } },
          h('button', { type: 'button', className: 'rg-button rg-button--primary', disabled: verifyDisabled, title: row.availableForVerify === true ? undefined : t('notAvailable'), onClick: () => onVerify(row) }, isRunning ? t('verifying') : t('verify')),
          h('button', { type: 'button', className: 'rg-button', onClick: () => onCopy(row) }, t('copyCommand'))
        )
      )
    }

    function RuntimeGatePage({ t }) {
      const [data, setData] = useState(null)
      const [draft, setDraft] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [toast, setToast] = useState(null)

      function notify(kind, text) {
        setToast({ kind, text })
        if (typeof setTimeout === 'function') {
          setTimeout(() => { setToast(current => current && current.text === text ? null : current) }, 5000)
        }
      }

      async function load(options) {
        const opts = options || {}
        if (!opts.silent) setBusy(true)
        try {
          const payload = await request(API, { method: 'GET' })
          setData(payload)
          setError(null)
          setDraft(current => opts.reseed === true || current === null ? draftFromConfig(payload.config || {}) : current)
        } catch (failure) {
          if (!opts.silent || (failure && failure.status && failure.status !== 0)) setError(failure)
        } finally {
          if (!opts.silent) setBusy(false)
        }
      }

      useEffect(() => { void load({ reseed: true }) }, [])

      const runningKey = data && data.running ? String(data.running.startedAt || data.running.name) : null
      useEffect(() => {
        if (!runningKey) return undefined
        const timer = setInterval(() => { void load({ silent: true }) }, 1500)
        return () => clearInterval(timer)
      }, [runningKey])

      function setField(name, value) {
        setDraft(current => ({ ...(current || draftFromConfig((data && data.config) || {})), [name]: value }))
      }

      async function save() {
        const parsed = draftValues(draft || {})
        if (!parsed.ok) { notify('error', fieldError(t, 'maxAgeDays', draft) || fieldError(t, 'keepHistory', draft) || fieldError(t, 'runtimePath', draft) || t('invalidNumber')); return }
        setBusy(true)
        try {
          await request(API, { method: 'POST', body: JSON.stringify({ action: 'save-config', values: parsed.values, base: (data && data.config) || {} }) })
          await load({ reseed: true })
          notify('ok', t('saved'))
        } catch (failure) {
          setBusy(false)
          if (failure && failure.status === 409) {
            await load({ reseed: true })
            notify('error', t('conflict'))
          } else {
            notify('error', t('loadFailed') + (failure && failure.payload && failure.payload.error ? failure.payload.error : (failure && failure.message ? failure.message : '')))
          }
        }
      }

      async function reset() {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(t('confirmReset'))) return
        setBusy(true)
        try {
          await request(API, { method: 'POST', body: JSON.stringify({ action: 'reset-config' }) })
          await load({ reseed: true })
          notify('ok', t('resetDone'))
        } catch (failure) {
          setBusy(false)
          notify('error', t('loadFailed') + (failure && failure.payload && failure.payload.error ? failure.payload.error : (failure && failure.message ? failure.message : '')))
        }
      }

      function discard() {
        setDraft(draftFromConfig((data && data.config) || {}))
        notify('info', t('discarded'))
      }

      async function verify(row) {
        if (row.availableForVerify !== true) return
        const question = t('confirmVerify').replace('{name}', row.name).replace('{version}', row.version || '?')
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(question)) return
        try {
          await request(API, { method: 'POST', body: JSON.stringify({ action: 'verify', name: row.name }) })
          await load({ silent: true })
          notify('info', t('started').replace('{name}', row.name))
        } catch (failure) {
          notify('error', t('startFailed') + (failure && failure.payload && failure.payload.error ? failure.payload.error : (failure && failure.message ? failure.message : '')))
        }
      }

      async function cancel() {
        try {
          await request(API, { method: 'POST', body: JSON.stringify({ action: 'cancel' }) })
          notify('info', t('cancelRequested'))
          await load({ silent: true })
        } catch (failure) {
          notify('error', t('startFailed') + (failure && failure.payload && failure.payload.error ? failure.payload.error : (failure && failure.message ? failure.message : '')))
        }
      }

      async function copyCommand(row) {
        const command = cliCommand(row)
        try {
          if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('clipboard unavailable')
          await navigator.clipboard.writeText(command)
          notify('ok', t('copied'))
        } catch {
          notify('error', t('copyFailed'))
        }
      }

      const config = (data && data.config) || {}
      const summary = (data && data.summary) || {}
      const changed = draft ? countDraftChanges(draft, config) : 0
      const parsed = draftValues(draft || {})
      const plugins = data && Array.isArray(data.plugins) ? data.plugins : []
      const running = data ? data.running : null
      const lastRun = data ? data.lastRun : null

      const hero = h('div', { className: 'rg-hero' },
        h('div', { style: { minWidth: 0 } },
          h('h1', { className: 'rg-title' }, t('title')),
          h('p', { className: 'rg-subtitle' }, t('subtitle'))
        ),
        h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
          h('span', { className: 'rg-badge' }, 'Runtime Gate v' + ((data && data.version) || '…')),
          h('button', { type: 'button', className: 'rg-button', disabled: busy, onClick: () => load({ reseed: false }) }, busy ? t('loading') : t('refresh'))
        )
      )

      if (error && !data) {
        return h('div', { className: 'rg-page' },
          h('style', null, CSS),
          hero,
          h('p', { className: 'rg-error', role: 'alert' }, errorMessage(t, error)),
          h('p', { className: 'rg-note' }, t('unavailable')),
          h('p', { className: 'rg-note' }, t('unofficial'))
        )
      }
      if (!data) {
        return h('div', { className: 'rg-page' },
          h('style', null, CSS),
          hero,
          h('p', { className: 'rg-note' }, t('loading'))
        )
      }

      const toastNode = toast
        ? h('div', { className: 'rg-toast rg-toast--' + toast.kind, role: 'status', 'aria-live': 'polite' }, toast.text)
        : null

      const stats = h('div', { className: 'rg-summary' },
        h(StatCard, { label: t('countVerified'), value: summary.verified || 0, tone: 'ok' }),
        h(StatCard, { label: t('countBootOnly'), value: summary.bootOnly || 0, tone: 'info' }),
        h(StatCard, { label: t('countStale'), value: summary.stale || 0, tone: 'warn' }),
        h(StatCard, { label: t('countAged'), value: summary.aged || 0, tone: 'warn' }),
        h(StatCard, { label: t('countFailed'), value: summary.failed || 0, tone: 'error' }),
        h(StatCard, { label: t('countInconclusive'), value: summary.inconclusive || 0, tone: 'warn' }),
        h(StatCard, { label: t('countUnverified'), value: summary.unverified || 0, tone: 'neutral' })
      )

      const summaryCard = h('section', { className: 'rg-card' },
        h('div', { className: 'rg-card-head' },
          h('h2', { className: 'rg-card-title' }, t('summaryTitle')),
          h('span', { className: 'rg-hint' }, t('summaryHint'))
        ),
        stats,
        h('div', { className: 'rg-hint' },
          t('runtimeLine').replace('{dsh}', (data.currentDshVersion || 'unknown')).replace('{runner}', data.version || '?').replace('{reported}', String((data.registry && data.registry.receiptCount) || 0))
        )
      )

      const configCard = h('section', { className: 'rg-card' },
        h('div', { className: 'rg-card-head' },
          h('h2', { className: 'rg-card-title' }, t('configTitle')),
          h('span', { className: 'rg-hint' }, changed > 0 ? t('dirty').replace('{count}', String(changed)) : t('configHint'))
        ),
        draft ? h('div', { className: 'rg-fields' },
          h(ConfigRow, { label: t('fieldEnabled'), hint: t('fieldEnabledHint') },
            h('input', { type: 'checkbox', className: 'rg-switch', checked: draft.enabled === true, 'aria-label': t('fieldEnabled'), onChange: event => setField('enabled', !!(event && event.target && event.target.checked)) })
          ),
          h(ConfigRow, { label: t('fieldMaxAgeDays'), hint: t('fieldMaxAgeDaysHint'), error: fieldError(t, 'maxAgeDays', draft) },
            h('input', { type: 'number', className: 'rg-input', min: 1, max: 365, step: 1, value: draft.maxAgeDays, 'aria-label': t('fieldMaxAgeDays'), 'aria-invalid': parsed.errors.maxAgeDays ? 'true' : 'false', style: { maxWidth: '140px' }, onChange: event => setField('maxAgeDays', event && event.target ? event.target.value : '') })
          ),
          h(ConfigRow, { label: t('fieldAutoVerify'), hint: t('fieldAutoVerifyHint'), wide: true },
            h('select', { className: 'rg-select', value: draft.autoVerify, 'aria-label': t('fieldAutoVerify'), onChange: event => setField('autoVerify', event && event.target ? event.target.value : 'off') },
              h('option', { value: 'off' }, t('autoOff')),
              h('option', { value: 'on-stale' }, t('autoOnStale'))
            )
          ),
          h(ConfigRow, { label: t('fieldRuntimePath'), hint: t('fieldRuntimePathHint'), error: fieldError(t, 'runtimePath', draft), wide: true },
            h('input', { type: 'text', className: 'rg-input', value: draft.runtimePath, maxLength: 2048, spellCheck: false, autoComplete: 'off', placeholder: 'auto', 'aria-label': t('fieldRuntimePath'), 'aria-invalid': parsed.errors.runtimePath ? 'true' : 'false', onChange: event => setField('runtimePath', event && event.target ? event.target.value : '') })
          ),
          h(ConfigRow, { label: t('fieldKeepHistory'), error: fieldError(t, 'keepHistory', draft) },
            h('input', { type: 'number', className: 'rg-input', min: 1, max: 500, step: 1, value: draft.keepHistory, 'aria-label': t('fieldKeepHistory'), 'aria-invalid': parsed.errors.keepHistory ? 'true' : 'false', style: { maxWidth: '140px' }, onChange: event => setField('keepHistory', event && event.target ? event.target.value : '') })
          )
        ) : null,
        h('div', { className: 'rg-actions' },
          h('button', { type: 'button', className: 'rg-button rg-button--primary', disabled: busy || changed === 0 || !parsed.ok, onClick: save }, busy ? t('saving') : t('save')),
          h('button', { type: 'button', className: 'rg-button', disabled: busy, onClick: reset }, t('reset')),
          h('button', { type: 'button', className: 'rg-button', disabled: busy || changed === 0, onClick: discard }, t('discard')),
          h('span', { className: 'rg-spacer' }),
          h('span', { className: 'rg-hint' }, changed > 0 ? t('dirty').replace('{count}', String(changed)) : t('noChanges'))
        )
      )

      const runningNode = running
        ? h('div', { className: 'rg-running', role: 'status' },
            h('div', null,
              h('strong', null, t('runningTitle').replace('{name}', running.name)),
              h('div', { className: 'rg-note' }, t('runningHint'))
            ),
            h('button', { type: 'button', className: 'rg-button rg-button--danger', onClick: cancel }, t('cancel'))
          )
        : null

      const lastRunNode = lastRun
        ? h('div', { className: 'rg-toast rg-toast--' + (lastRun.ok ? 'ok' : 'error'), role: 'status' },
            t(lastRun.ok ? 'lastRunOk' : 'lastRunFailed').replace('{message}', lastRun.message || '')
          )
        : null

      const pluginRows = plugins.length === 0
        ? h('p', { className: 'rg-note' }, t('noPlugins'))
        : h('div', { className: 'rg-plugin-list' },
            plugins.map(row => h(PluginRow, { key: row.name, t, row, running, busy, onVerify: verify, onCopy: copyCommand }))
          )

      const pluginsCard = h('section', { className: 'rg-card' },
        h('div', { className: 'rg-card-head' },
          h('h2', { className: 'rg-card-title' }, t('pluginsTitle')),
          h('span', { className: 'rg-hint' }, t('pluginsHint'))
        ),
        runningNode,
        lastRunNode,
        pluginRows
      )

      return h('div', { className: 'rg-page' },
        h('style', null, CSS),
        hero,
        toastNode,
        summaryCard,
        configCard,
        pluginsCard,
        h('p', { className: 'rg-note rg-note--warn' }, t('unofficial')),
        h('p', { className: 'rg-note' }, t('footerNote'))
      )
    }

    const inject = ['slots', 'locale']

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'runtime-gate: locale')
      ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: 'runtime-gate',
      }, ({ size = 18, active = false } = {}) => h('span', {
        style: { display: 'inline-flex', width: size, height: size, color: 'inherit', opacity: active ? 1 : 0.82 },
        dangerouslySetInnerHTML: { __html: SECTION_ICON },
      }))), 'runtime-gate: settings section icon')
      ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'runtime-gate',
        order: 90,
        label: () => t('label'),
      }, () => h(RuntimeGatePage, { t }))), 'runtime-gate: settings section')
    }

    const moduleExports = { apply, inject, NS }
    moduleExports.__settings = {
      zh, en, STATUS_META, API, CLIENT_HEADER,
      draftFromConfig, draftValues, countDraftChanges, statusMeta, reasonLabel,
      formatTime, shortHash, kindLabels, cliCommand, evidenceText, errorMessage,
      RuntimeGatePage, PluginRow, StatCard, ConfigRow,
    }
    return moduleExports
  },
})

