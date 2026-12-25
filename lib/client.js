/**
 * Browser half of dsh-plugin-runtime-gate: DSH 0.3 settings surfaces.
 *
 * Two sanctioned seats, both kept alive only while the Host serves the row's
 * config namespace (`ctx.configForms.whileServed(['runtime-gate'])`):
 *   - Plugins -> installed package -> runtime-gate row -> Configure
 *     (`plugins.row.config`, key `dsh-plugin-runtime-gate#runtime-gate`),
 *     always registered;
 *   - Settings -> Runtime Gate (`settings.section`, order 90) plus its
 *     monochrome `settings.section.icon`, registered only while the row's
 *     `showInSettings` config is true (default false).
 *
 * Configuration is read and written only through `ctx.configForms` so DSH owns
 * Config validation, revision/CAS and restoring inherited defaults via `unset`.
 * The loopback status API (`/runtime-gate/api`) only supplies the read-only
 * verification board and the explicit verify/cancel job actions.
 *
 * Visual language follows the sibling plugins: a hero with an Applies-live
 * badge, token-only cards/rows, the shared `Menu` primitive for select controls,
 * a fixed viewport-clamped hint bubble, and a bottom-right toast.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-runtime-gate',
  factory(require) {
    const React = require('react')
    const { Menu, IconChevronDownOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const h = React.createElement
    const { useState, useEffect } = React

    /** Locale namespace of this page's copy. */
    const NS = 'settings.runtime-gate'
    /** Loader row id; also the settings section id and configForms namespace. */
    const ROW_ID = 'runtime-gate'
    /** Package name; the plugin-manager row key is `<package>#<row id>`. */
    const PACKAGE_NAME = 'dsh-plugin-runtime-gate'
    /** Loopback board and job API served by the Host half. */
    const API = '/runtime-gate/api'
    const CLIENT_HEADER = 'X-Runtime-Gate'

    /** Client-side defaults; must stay equal to lib/config.mjs DEFAULTS. */
    const DEFAULT = Object.freeze({ enabled: true, showInSettings: false, maxAgeDays: 7, autoVerify: 'off', runtimePath: '', keepHistory: 50 })
    const FIELDS = Object.freeze([
      Object.freeze({ key: 'enabled', kind: 'boolean' }),
      Object.freeze({ key: 'showInSettings', kind: 'boolean' }),
      Object.freeze({ key: 'maxAgeDays', kind: 'number', min: 1, max: 365 }),
      Object.freeze({ key: 'autoVerify', kind: 'select', options: Object.freeze(['off', 'on-stale']), wide: true }),
      Object.freeze({ key: 'runtimePath', kind: 'text', maxLength: 2048, wide: true }),
      Object.freeze({ key: 'keepHistory', kind: 'number', min: 1, max: 500 }),
    ])
    const FIELD_TEXT = Object.freeze({
      enabled: Object.freeze(['fieldEnabled', 'fieldEnabledHint']),
      showInSettings: Object.freeze(['fieldShowInSettings', 'fieldShowInSettingsHint']),
      maxAgeDays: Object.freeze(['fieldMaxAgeDays', 'fieldMaxAgeDaysHint']),
      autoVerify: Object.freeze(['fieldAutoVerify', 'fieldAutoVerifyHint']),
      runtimePath: Object.freeze(['fieldRuntimePath', 'fieldRuntimePathHint']),
      keepHistory: Object.freeze(['fieldKeepHistory', 'fieldKeepHistoryHint']),
    })

    /**
     * Settings-navigation artwork: a DSH-style 16px outline play-circle. The
     * plugin manager keeps the full-colour assets/icon.svg; this monochrome
     * glyph only paints the settings rail and inherits the shell text colour.
     */
    const SECTION_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="100%" height="100%" fill="none" stroke-width="1.3" aria-hidden="true"><circle cx="8" cy="8" r="5.35" stroke="currentColor"></circle><path vector-effect="non-scaling-stroke" d="M6.72 5.34C6.42 5.17 6.05 5.39 6.05 5.74V10.26C6.05 10.61 6.42 10.83 6.72 10.66L10.71 8.41C11.01 8.24 11.01 7.76 10.71 7.59L6.72 5.34Z" stroke="currentColor" stroke-linejoin="round"></path></svg>'

    const zh = {
      label: '运行时门禁',
      title: '运行时门禁',
      subtitle: '在隔离的临时 DSH profile 中验证插件能否安装、激活并跑通真实 agent loop；集中查看证据、过期状态并管理门禁设置。',
      badge: '即时生效',
      summary: '查看当前插件在 DSH 中的运行时验证证据，并管理运行时门禁设置。',
      loading: '正在读取配置…',
      loadingBoard: '正在读取验证状态…',
      retry: '重试',
      unavailable: '当前部署未提供可编辑的配置（configForms 不可用）。',
      readOnly: '当前配置只读。',
      apiUnavailable: '当前部署未开放 Runtime Gate 状态接口（仅回环地址可用）；配置仍可在上方表单修改，CLI 报告可在终端生成。',
      loadFailed: '读取失败：',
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
      configHint: '保存到 DSH profile 并即时生效，无需重启',
      fieldEnabled: '启用 Runtime Gate',
      fieldEnabledHint: '关闭后状态页只读，验证接口拒绝触发重新验证。',
      fieldShowInSettings: '在 DSH 设置弹窗中显示入口',
      fieldShowInSettingsHint: '开启后，DSH 设置弹窗左侧导航会显示「运行时门禁」；关闭后仍可从「插件」页点击插件行打开本页面。保存后立即生效。',
      fieldMaxAgeDays: '证据最长有效天数',
      fieldMaxAgeDaysHint: '超过后显示“证据过旧”，不会删除历史收据。',
      fieldAutoVerify: '自动重验',
      fieldAutoVerifyHint: 'on-stale 只重验已有收据且已过期的插件；默认关闭，不自动执行从未验证过的插件。',
      autoOff: '关闭（推荐）',
      autoOnStale: '仅重验已有证据且已过期的插件',
      fieldRuntimePath: 'DSH 运行时路径（可选）',
      fieldRuntimePathHint: '留空使用当前 profile 的 DSH 安装或自动探测；可填包目录、lib/bin.js、package.json 或桌面程序。',
      fieldKeepHistory: '本地保留收据上限',
      fieldKeepHistoryHint: '本地注册表最多保留的收据数量（1–500）。',
      save: '保存',
      saving: '保存中…',
      reset: '恢复默认',
      confirmReset: '确定恢复默认？这会清除本插件在 profile 中的设置覆盖，回到继承/内置默认值。',
      saved: '设置已保存。',
      resetDone: '已恢复默认设置。',
      discard: '放弃修改',
      discarded: '已放弃未保存的修改。',
      unsaved: '有 {count} 项修改未保存',
      noChanges: '没有需要保存的修改。',
      saveFailed: '保存失败，请查看 DSH 日志。',
      conflict: '配置已在别处修改，表单已刷新；你的修改仍保留，请确认后再次保存。',
      invalidNumber: '{field} 必须是 {min}–{max} 的整数',
      invalidRuntimePath: '{field} 长度不能超过 {max} 个字符，且不能包含 NUL。',
      invalid: '请先修正标红的字段。',
      footer: '保存后写回 DSH profile 的 Cordis patch，并立即应用到运行中的插件（无需重启）。',
      pluginsTitle: '已安装的第三方插件',
      pluginsHint: '证据绑定精确的插件哈希、DSH 版本、平台与架构',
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
      startFailed: '操作失败：',
      started: '已开始验证 {name}，正在隔离环境中运行…',
      runningTitle: '正在验证 {name}',
      runningHint: '临时 profile 中执行中，请稍候…',
      cancel: '取消',
      cancelRequested: '已请求取消验证。',
      lastRunOk: '上次验证：{message}',
      lastRunFailed: '上次验证失败：{message}',
      lastRunCancelled: '上次验证已取消。',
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
      runtimeUnknown: '未知',
      unofficial: '社区工具，非官方背书、非安全审计。验证会在临时 DSH_HOME 中执行插件代码（当前用户权限）并在结束后清理；L4 场景由插件作者声明，纯 UI 行为不在覆盖范围。',
      footerNote: '收据只是一个精确元组上的运行观测；它不证明安全、不保证所有功能，也不能替代真实模型与完整 UI 测试。',
    }

    const en = {
      label: 'Runtime Gate',
      title: 'Runtime Gate',
      subtitle: 'Verify that plugins install, activate and survive a real headless agent loop in an isolated temporary DSH profile; inspect evidence, staleness and gate settings in one place.',
      badge: 'Applies live',
      summary: 'Inspect runtime verification evidence for this plugin and manage the Runtime Gate settings.',
      loading: 'Reading configuration…',
      loadingBoard: 'Reading verification status…',
      retry: 'Retry',
      unavailable: 'This deployment does not expose an editable configuration (configForms unavailable).',
      readOnly: 'Configuration is read-only.',
      apiUnavailable: 'This deployment does not expose the Runtime Gate status API (loopback only); configuration can still be edited above and CLI reports can be generated in a terminal.',
      loadFailed: 'Load failed: ',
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
      configHint: 'Saved to the DSH profile and applied live without a restart',
      fieldEnabled: 'Enable Runtime Gate',
      fieldEnabledHint: 'When off, the board is read-only and verify requests are refused.',
      fieldShowInSettings: 'Show entry in DSH Settings dialog',
      fieldShowInSettingsHint: 'When on, “Runtime Gate” appears in the DSH Settings dialog navigation. When off, open this page from the plugin row on the Plugins page. Applies after saving.',
      fieldMaxAgeDays: 'Evidence max age (days)',
      fieldMaxAgeDaysHint: 'Older receipts show as aged; history is not deleted.',
      fieldAutoVerify: 'Re-verify automatically',
      fieldAutoVerifyHint: 'on-stale only re-checks plugins with an existing receipt that became stale; off by default, never runs never-verified plugins.',
      autoOff: 'Off (recommended)',
      autoOnStale: 'Only stale plugins that already have evidence',
      fieldRuntimePath: 'DSH runtime path (optional)',
      fieldRuntimePathHint: 'Blank uses the current profile installation or auto-detection; package dir, lib/bin.js, package.json or desktop executable.',
      fieldKeepHistory: 'Retained local receipts',
      fieldKeepHistoryHint: 'Maximum receipts kept in the local registry (1–500).',
      save: 'Save',
      saving: 'Saving…',
      reset: 'Restore defaults',
      confirmReset: 'Restore defaults? This clears this plugin\'s profile overrides and returns to inherited/built-in defaults.',
      saved: 'Settings saved.',
      resetDone: 'Defaults restored.',
      discard: 'Discard changes',
      discarded: 'Unsaved changes discarded.',
      unsaved: '{count} unsaved change(s)',
      noChanges: 'No changes to save.',
      saveFailed: 'Save failed; check the DSH log.',
      conflict: 'Configuration changed elsewhere and the form was refreshed; your edits were kept for review. Save again to confirm.',
      invalidNumber: '{field} must be an integer from {min} to {max}',
      invalidRuntimePath: '{field} must be at most {max} characters and must not contain NUL.',
      invalid: 'Fix the highlighted fields first.',
      footer: 'Saving writes the profile\'s Cordis patch and applies immediately to the running plugin, with no restart.',
      pluginsTitle: 'Installed third-party plugins',
      pluginsHint: 'Evidence is bound to exact plugin hashes, DSH version, platform and arch',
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
      startFailed: 'Action failed: ',
      started: 'Started verification of {name} in the isolated profile…',
      runningTitle: 'Verifying {name}',
      runningHint: 'Running in a temporary profile…',
      cancel: 'Cancel',
      cancelRequested: 'Cancellation requested.',
      lastRunOk: 'Last run finished: {message}',
      lastRunFailed: 'Last run failed: {message}',
      lastRunCancelled: 'Last verification was cancelled.',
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
      runtimeUnknown: 'unknown',
      unofficial: 'Community tool; not official endorsement or a security audit. Verification runs plugin code with your user permissions in a temporary DSH_HOME and cleans up. L4 scenarios are author-declared; pure UI behavior is not covered.',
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

    /** Page CSS. Only the `--dsw-alias-*` tokens DSH publishes are referenced. */
    const CSS = `
.rg-page { display: grid; gap: 16px; width: 100%; max-width: 1080px; color: var(--dsw-alias-label-primary, inherit); font: inherit; }
.rg-hero { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.rg-title { margin: 0 0 4px; font-size: 22px; line-height: 30px; font-weight: 600; }
.rg-subtitle { margin: 0; color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.95)); font-size: 13px; line-height: 20px; }
.rg-badge { flex: 0 0 auto; padding: 4px 10px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1)); color: var(--dsw-alias-brand-primary, #4c8dff); font-size: 12px; font-weight: 600; white-space: nowrap; }
.rg-card { display: grid; gap: 10px; min-width: 0; padding: 16px; border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(127, 127, 127, 0.38))); border-radius: var(--dsw-radius-xl, 20px); background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, transparent)); }
.rg-card--wide { grid-column: 1 / -1; }
.rg-card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.rg-card-title-wrap { display: grid; gap: 2px; min-width: 0; }
.rg-card-heading { margin: 0; font-size: 15px; line-height: 22px; font-weight: 600; }
.rg-card-hint { margin: 0; color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.95)); font-size: 12px; line-height: 18px; font-weight: 400; }
.rg-hint { margin: 0; color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.95)); font-size: 12px; line-height: 18px; }
.rg-note { margin: 0; color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.95)); font-size: 12px; line-height: 18px; }
.rg-note--warn { color: var(--dsw-alias-state-warn-primary, #b7791f); }
.rg-error { margin: 0; color: var(--dsw-alias-state-error-primary, #d9534f); font-size: 11px; line-height: 16px; }
.rg-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(108px, 1fr)); gap: 10px; }
.rg-stat { display: grid; gap: 2px; padding: 10px 12px; border: 0.5px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.18)); border-radius: 12px; background: var(--dsw-alias-bg-layer-1, transparent); }
.rg-stat-value { font-size: 20px; line-height: 26px; font-weight: 600; }
.rg-stat-label { color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.95)); font-size: 11px; line-height: 16px; }
.rg-stat--ok .rg-stat-value { color: var(--dsw-alias-state-success-primary, #3fa45b); }
.rg-stat--info .rg-stat-value { color: var(--dsw-alias-state-business-primary, #4176e6); }
.rg-stat--warn .rg-stat-value { color: var(--dsw-alias-state-warn-primary, #b7791f); }
.rg-stat--error .rg-stat-value { color: var(--dsw-alias-state-error-primary, #d9534f); }
.rg-stat--neutral .rg-stat-value { color: var(--dsw-alias-state-idle-primary, var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.95))); }
.rg-fields { display: grid; gap: 0; }
.rg-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; align-items: start; padding: 7px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.18)); }
.rg-row:last-child { border-bottom: 0; }
.rg-row-label { grid-column: 1; grid-row: 1; display: flex; align-items: center; gap: 6px; min-width: 0; padding-top: 6px; font-size: 13px; line-height: 18px; }
.rg-row-label-text { min-width: 0; cursor: default; }
.rg-info { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; margin: 0 -4px 0 -2px; border-radius: 50%; color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.8)); }
.rg-info:hover, .rg-info:focus-within { color: var(--dsw-alias-brand-primary, #4c8dff); }
.rg-info-button { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: inherit; cursor: help; }
.rg-info-button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4c8dff); outline-offset: 1px; }
.rg-info svg { display: block; width: 14px; height: 14px; }
.rg-tip { position: fixed; left: 0; top: 0; z-index: 60; box-sizing: border-box; width: max-content; max-width: min(280px, calc(100vw - 16px)); padding: 8px 12px; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 6px; background: #303133; color: #fff; font-size: 12px; line-height: 18px; font-weight: 400; text-align: left; white-space: normal; overflow-wrap: anywhere; box-shadow: 0 8px 20px rgba(0, 0, 0, 0.18); opacity: 0; visibility: hidden; transform: translateY(4px); pointer-events: none; transition: opacity 0.18s ease, transform 0.18s ease, visibility 0.18s; }
.rg-tip[data-placement="below"] { transform: translateY(-4px); }
.rg-tip[data-open] { opacity: 1; visibility: visible; transform: translateY(0); }
.rg-tip::after { content: ''; position: absolute; left: var(--rg-tip-arrow, 50%); width: 8px; height: 8px; border-radius: 1px; background: #303133; }
.rg-tip:not([data-placement="below"])::after { top: 100%; transform: translate(-50%, -50%) rotate(45deg); }
.rg-tip[data-placement="below"]::after { top: 0; transform: translate(-50%, -50%) rotate(45deg); }
.rg-row-control { display: flex; grid-column: 2; grid-row: 1; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; }
.rg-row-message { display: grid; grid-column: 2; grid-row: 2; width: 260px; max-width: 100%; }
.rg-row--wide { grid-template-columns: minmax(0, 1fr); }
.rg-row--wide .rg-row-label { grid-column: 1; grid-row: 1; padding-top: 0; }
.rg-row--wide .rg-row-control { grid-column: 1; grid-row: 2; justify-content: flex-start; }
.rg-row--wide .rg-row-message { grid-column: 1; grid-row: 3; width: auto; }
.rg-control { display: flex; justify-content: flex-end; width: 260px; max-width: 100%; min-width: 0; }
.rg-input { width: 100%; max-width: 100%; box-sizing: border-box; height: 32px; padding: 0 10px; border: 0.5px solid var(--dsw-alias-border-l4, rgba(127, 127, 127, 0.38)); border-radius: 12px; background: var(--dsw-alias-bg-layer-1, transparent); color: var(--dsw-alias-label-primary, inherit); font: inherit; font-size: 14px; line-height: 22px; }
.rg-input--number { width: 120px; }
.rg-input:hover:not(:disabled) { border-color: var(--dsw-alias-border-l3, rgba(127, 127, 127, 0.48)); }
.rg-input:focus-visible { border-color: var(--dsw-alias-state-business-primary, #4176e6); outline: 2px solid var(--dsw-alias-state-business-primary, #4176e6); outline-offset: 1px; }
.rg-input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary, #d9534f); }
.rg-input:disabled { opacity: 0.6; cursor: not-allowed; }
.rg-select { display: inline-flex; align-items: center; gap: 12px; max-width: 100%; height: 36px; padding: 0 14px; border: 0; border-radius: var(--dsw-radius-md, 12px); background: var(--dsw-alias-bg-module-platform, #f5f6f7); color: var(--dsw-alias-label-primary, inherit); font: inherit; font-size: 14px; line-height: 22px; white-space: nowrap; cursor: pointer; }
.rg-select:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-module-platform, #f5f6f7)); }
.rg-select:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #4176e6); outline-offset: 1px; }
.rg-select[aria-invalid="true"] { box-shadow: inset 0 0 0 1px var(--dsw-alias-state-error-primary, #d9534f); }
.rg-select:disabled { opacity: 0.6; cursor: not-allowed; }
.rg-select-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.rg-select-chevron { flex: none; }
.rg-check { width: 34px; height: 18px; margin: 0; accent-color: var(--dsw-alias-brand-primary, #4c8dff); cursor: pointer; }
.rg-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 4px; }
.rg-button { padding: 6px 14px; border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.32)); border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary, inherit); font: inherit; font-size: 13px; line-height: 18px; white-space: nowrap; cursor: pointer; }
.rg-button:hover:not(:disabled) { border-color: var(--dsw-alias-brand-primary, #4c8dff); color: var(--dsw-alias-brand-primary, #4c8dff); }
.rg-button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4c8dff); outline-offset: 2px; }
.rg-button:disabled { opacity: 0.55; cursor: not-allowed; }
.rg-button--primary { border-color: var(--dsw-alias-brand-primary, #4c8dff); background: var(--dsw-alias-brand-primary, #4c8dff); color: #fff; font-weight: 600; }
.rg-button--primary:hover:not(:disabled) { color: #fff; filter: brightness(1.06); }
.rg-button--danger { border-color: transparent; background: transparent; color: var(--dsw-alias-state-error-primary, #d9534f); }
.rg-button--danger:hover:not(:disabled) { border-color: transparent; color: var(--dsw-alias-state-error-primary, #d9534f); filter: brightness(1.08); }
.rg-pill { display: inline-block; padding: 1px 7px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1)); color: var(--dsw-alias-brand-primary, #4c8dff); font-size: 11px; line-height: 16px; white-space: nowrap; }
.rg-table-wrap { width: 100%; overflow-x: auto; }
.rg-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.rg-table th, .rg-table td { padding: 7px 6px; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.28)); text-align: left; vertical-align: top; }
.rg-table th { color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.95)); font-size: 11px; font-weight: 600; letter-spacing: 0.02em; text-transform: uppercase; }
.rg-table tr:last-child td { border-bottom: 0; }
.rg-table-actions { white-space: nowrap; }
.rg-table-actions .rg-button + .rg-button { margin-left: 6px; }
.rg-plugin-name { font-size: 13px; line-height: 18px; font-weight: 600; overflow-wrap: anywhere; }
.rg-plugin-sub { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 4px; color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.95)); font-size: 11px; line-height: 16px; }
.rg-chip { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1)); color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.95)); font-size: 11px; line-height: 16px; white-space: nowrap; }
.rg-status { display: inline-flex; align-items: center; width: fit-content; max-width: 100%; padding: 1px 7px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1)); font-size: 11px; line-height: 16px; font-weight: 600; white-space: nowrap; }
.rg-status--ok { color: var(--dsw-alias-state-success-primary, #3fa45b); }
.rg-status--info { color: var(--dsw-alias-state-business-primary, #4176e6); }
.rg-status--warn { color: var(--dsw-alias-state-warn-primary, #b7791f); }
.rg-status--error { color: var(--dsw-alias-state-error-primary, #d9534f); }
.rg-status--neutral { color: var(--dsw-alias-state-idle-primary, var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.95))); }
.rg-reasons { margin-top: 4px; color: var(--dsw-alias-state-warn-primary, #b7791f); font-size: 11px; line-height: 16px; }
.rg-mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; overflow-wrap: anywhere; }
.rg-running { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; border: 0.5px solid var(--dsw-alias-state-business-primary, #4176e6); border-radius: 12px; background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.06)); font-size: 12px; line-height: 18px; }
.rg-result { padding: 8px 10px; border: 0.5px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.28)); border-radius: 10px; background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.06)); color: var(--dsw-alias-label-primary, inherit); font-size: 12px; line-height: 18px; }
.rg-result--ok { border-color: var(--dsw-alias-state-success-primary, #3fa45b); }
.rg-result--error { border-color: var(--dsw-alias-state-error-primary, #d9534f); }
.rg-footer-card { gap: 12px; }
.rg-notice-card { display: grid; gap: 4px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.28)); border-radius: 10px; background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.06)); }
.rg-toast { position: fixed; right: 18px; bottom: 18px; z-index: 30; max-width: 420px; padding: 10px 14px; border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.28)); border-radius: 10px; background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2, #fff)); color: var(--dsw-alias-label-primary, inherit); font-size: 13px; line-height: 19px; }
.rg-toast--success { border-color: var(--dsw-alias-state-success-primary, #3fa45b); }
.rg-toast--error { border-color: var(--dsw-alias-state-error-primary, #d9534f); }
.rg-toast--info { border-color: var(--dsw-alias-state-business-primary, #4176e6); }
@media (max-width: 860px) {
  .rg-hero { flex-wrap: wrap; }
  .rg-row { grid-template-columns: minmax(0, 1fr); }
  .rg-row-label { grid-column: 1; grid-row: 1; }
  .rg-row-control { grid-column: 1; grid-row: 2; justify-content: flex-start; }
  .rg-row-message { grid-column: 1; grid-row: 3; width: auto; }
  .rg-control { width: 100%; justify-content: flex-start; }
  .rg-running { align-items: flex-start; flex-wrap: wrap; }
}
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

    /** Effective config with defaults, mirroring Host lib/config.mjs normalization. */
    function canonicalConfig(value) {
      const source = value !== null && typeof value === 'object' ? value : {}
      const enabled = typeof source.enabled === 'boolean' ? source.enabled : DEFAULT.enabled
      const showInSettings = typeof source.showInSettings === 'boolean' ? source.showInSettings : DEFAULT.showInSettings
      const maxAge = Number(source.maxAgeDays)
      const maxAgeDays = Number.isInteger(maxAge) && maxAge >= 1 && maxAge <= 365 ? maxAge : DEFAULT.maxAgeDays
      const autoVerify = source.autoVerify === 'on-stale' ? 'on-stale' : 'off'
      const rawPath = typeof source.runtimePath === 'string' ? source.runtimePath.trim() : ''
      const runtimePath = rawPath.length <= 2048 && !rawPath.includes('\u0000') ? rawPath : DEFAULT.runtimePath
      const history = Number(source.keepHistory)
      const keepHistory = Number.isInteger(history) && history >= 1 && history <= 500 ? history : DEFAULT.keepHistory
      return { enabled, showInSettings, maxAgeDays, autoVerify, runtimePath, keepHistory }
    }

    /** Editable draft shaped for form inputs (numbers as strings). */
    function toDraft(value) {
      const config = canonicalConfig(value)
      return {
        enabled: config.enabled,
        showInSettings: config.showInSettings,
        maxAgeDays: String(config.maxAgeDays),
        autoVerify: config.autoVerify,
        runtimePath: config.runtimePath,
        keepHistory: String(config.keepHistory),
      }
    }

    function draftToValues(draft) {
      const source = draft !== null && typeof draft === 'object' ? draft : {}
      const numberOrNaN = value => (value === '' || value === null || value === undefined ? Number.NaN : Number(value))
      return {
        enabled: source.enabled === true,
        showInSettings: source.showInSettings === true,
        maxAgeDays: numberOrNaN(source.maxAgeDays),
        autoVerify: typeof source.autoVerify === 'string' ? source.autoVerify : '',
        runtimePath: typeof source.runtimePath === 'string' ? source.runtimePath.trim() : '',
        keepHistory: numberOrNaN(source.keepHistory),
      }
    }

    /** Validate a draft; errors map field keys to stable reason codes. */
    function validateDraft(draft) {
      const source = draft !== null && typeof draft === 'object' ? draft : {}
      const values = draftToValues(source)
      const errors = {}
      if (typeof source.enabled !== 'boolean') errors.enabled = 'type'
      if (typeof source.showInSettings !== 'boolean') errors.showInSettings = 'type'
      const maxAgeDays = values.maxAgeDays
      if (!Number.isInteger(maxAgeDays) || maxAgeDays < 1 || maxAgeDays > 365) errors.maxAgeDays = 'range'
      if (values.autoVerify !== 'off' && values.autoVerify !== 'on-stale') errors.autoVerify = 'option'
      if (typeof source.runtimePath !== 'string') errors.runtimePath = 'type'
      else if (values.runtimePath.length > 2048 || values.runtimePath.includes('\u0000')) errors.runtimePath = 'range'
      const keepHistory = values.keepHistory
      if (!Number.isInteger(keepHistory) || keepHistory < 1 || keepHistory > 500) errors.keepHistory = 'range'
      return { ok: Object.keys(errors).length === 0, values, errors }
    }

    /** Atomic set operations that turn the live config into the draft. */
    function diffOps(draft, value) {
      const next = draftToValues(draft)
      const current = canonicalConfig(value)
      const ops = []
      for (const field of FIELDS) {
        const before = current[field.key]
        const after = next[field.key]
        if (Object.is(before, after)) continue
        ops.push({ op: 'set', path: [field.key], value: after })
      }
      return ops
    }

    function countChanges(draft, value) {
      if (draft === null || typeof draft !== 'object') return 0
      return diffOps(draft, value).length
    }

    /** Restore defaults by unsetting every field this page owns. */
    function unsetOps() {
      return FIELDS.map(field => ({ op: 'unset', path: [field.key] }))
    }

    function sameDraft(a, b) {
      if (a === null || a === undefined || b === null || b === undefined) return a === b
      return FIELDS.every(field => Object.is(a[field.key], b[field.key]))
    }

    /**
     * Keep user-edited fields across snapshot refreshes while adopting the new
     * snapshot for fields the user did not touch. A retry after a revision
     * conflict therefore cannot overwrite an external edit to another field.
     */
    function adoptDraft(edit, pristine) {
      if (pristine === null) return edit
      if (edit === null) return { draft: pristine, base: pristine }
      if (sameDraft(edit.draft, edit.base)) return { draft: pristine, base: pristine }
      const draft = { ...pristine }
      for (const field of FIELDS) {
        if (!Object.is(edit.draft[field.key], edit.base[field.key])) draft[field.key] = edit.draft[field.key]
      }
      return { draft, base: pristine }
    }

    function shouldReseedDraft(draft, value, force) {
      return force === true || diffOps(draft, value).length === 0
    }

    /** Submit one draft through the shared form at the snapshot revision. */
    async function saveDraft(form, draft, snapshotValue, revision) {
      const check = validateDraft(draft)
      if (!check.ok) return { kind: 'invalid', errors: check.errors, ops: [] }
      const ops = diffOps(draft, snapshotValue)
      if (ops.length === 0) return { kind: 'noChanges', ops }
      const accepted = await form.mutate(ops, revision)
      return { kind: accepted ? 'saved' : 'conflict', ops }
    }

    async function resetToDefaults(form) {
      const snapshot = form.getSnapshot()
      const accepted = await form.mutate(unsetOps(), snapshot.revision)
      return { kind: accepted ? 'saved' : 'conflict' }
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
      const text = value.startsWith('sha256:') ? value.slice(7) : value.includes('-') ? value.slice(value.indexOf('-') + 1) : value
      return text.length > 12 ? text.slice(0, 12) + '…' : text
    }

    function kindLabels(t, kinds) {
      if (!Array.isArray(kinds) || kinds.length === 0) return t('kindPlain')
      return kinds.map(kind => kind === 'bundle' ? t('kindBundle') : kind === 'client' ? t('kindClient') : t('kindPlain')).join(' + ')
    }

    function cliCommand(row) {
      const target = typeof row?.packageDir === 'string' && row.packageDir !== '' ? '"' + row.packageDir + '"' : '<plugin-dir>'
      return 'npx dsh-plugin-runtime-gate verify ' + target + ' --full --register'
    }

    function evidenceText(t, latest) {
      if (latest === null || typeof latest !== 'object') return t('noEvidence')
      return t('evidenceLine')
        .replace('{dsh}', String(latest.dshVersion ?? '?'))
        .replace('{platform}', String((latest.platform ?? '?') + '-' + (latest.arch ?? '?')))
        .replace('{level}', String(latest.highestLevel ?? 'L0'))
        .replace('{time}', formatTime(latest.startedAt))
    }

    function errorMessage(t, error) {
      if (!error) return ''
      if (error.invalidResponse) return t('apiUnavailable')
      if (error.payload && typeof error.payload.error === 'string') return t('loadFailed') + error.payload.error
      return t('loadFailed') + (error.message ? error.message : String(error))
    }

    function actionError(error) {
      if (error && error.payload && typeof error.payload.error === 'string') return error.payload.error
      return error && error.message ? error.message : String(error ?? '')
    }

    function fieldError(t, key, draft) {
      if (draft === null || draft === undefined) return null
      const check = validateDraft(draft)
      if (check.ok || check.errors[key] === undefined) return null
      if (key === 'maxAgeDays') {
        return t('invalidNumber').replace('{field}', t('fieldMaxAgeDays')).replace('{min}', '1').replace('{max}', '365')
      }
      if (key === 'keepHistory') {
        return t('invalidNumber').replace('{field}', t('fieldKeepHistory')).replace('{min}', '1').replace('{max}', '500')
      }
      if (key === 'runtimePath') {
        return t('invalidRuntimePath').replace('{field}', t('fieldRuntimePath')).replace('{max}', '2048')
      }
      return t('invalid')
    }

    /* ---- Fixed, viewport-clamped hint bubble (same pattern as sibling plugins) ---- */
    const TIP_GAP = 10
    const TIP_MARGIN = 8
    const TIP_SCROLL_HIDERS = new WeakMap()

    function tipPlacement(anchor, size, viewport) {
      const width = Math.min(size.width, Math.max(0, viewport.width - TIP_MARGIN * 2))
      const left = Math.min(
        Math.max(TIP_MARGIN, anchor.left + anchor.width / 2 - width / 2),
        Math.max(TIP_MARGIN, viewport.width - width - TIP_MARGIN),
      )
      const above = anchor.top - size.height - TIP_GAP >= TIP_MARGIN
      const top = above ? anchor.top - size.height - TIP_GAP : anchor.bottom + TIP_GAP
      const maxTop = Math.max(TIP_MARGIN, viewport.height - size.height - TIP_MARGIN)
      const arrow = Math.min(Math.max(anchor.left + anchor.width / 2 - left, 14), Math.max(14, width - 14))
      return {
        left: Math.round(left),
        top: Math.round(Math.min(Math.max(TIP_MARGIN, top), maxTop)),
        placement: above ? 'above' : 'below',
        arrow: Math.round(arrow),
      }
    }

    function infoRootOf(target) {
      if (target && typeof target.closest === 'function') {
        const root = target.closest('.rg-info')
        if (root !== null) return root
      }
      return target && target.parentElement ? target.parentElement : target
    }

    function showTip(info) {
      if (!info) return
      const tip = typeof info.querySelector === 'function' ? info.querySelector('.rg-tip') : null
      const view = info.ownerDocument ? info.ownerDocument.defaultView : undefined
      if (tip === null || !view) return
      tip.style.maxWidth = ''
      tip.style.left = '0px'
      tip.style.top = '0px'
      const viewport = { width: view.innerWidth, height: view.innerHeight }
      let size = { width: tip.offsetWidth, height: tip.offsetHeight }
      const limit = Math.max(0, viewport.width - TIP_MARGIN * 2)
      if (size.width > limit) {
        tip.style.maxWidth = limit + 'px'
        size = { width: tip.offsetWidth, height: tip.offsetHeight }
      }
      const box = tipPlacement(info.getBoundingClientRect(), size, viewport)
      tip.style.left = box.left + 'px'
      tip.style.top = box.top + 'px'
      tip.style.setProperty('--rg-tip-arrow', box.arrow + 'px')
      tip.dataset.placement = box.placement
      tip.dataset.open = 'true'
      const trigger = typeof info.querySelector === 'function' ? info.querySelector('.rg-info-button') : null
      if (trigger !== null && typeof trigger.setAttribute === 'function') trigger.setAttribute('aria-expanded', 'true')
      const onScroll = () => hideTip(info)
      TIP_SCROLL_HIDERS.set(info, onScroll)
      view.addEventListener('scroll', onScroll, true)
    }

    function hideTip(info) {
      if (!info) return
      const tip = typeof info.querySelector === 'function' ? info.querySelector('.rg-tip') : null
      if (tip !== null) {
        delete tip.dataset.open
        delete tip.dataset.placement
        tip.style.left = ''
        tip.style.top = ''
        tip.style.maxWidth = ''
        tip.style.removeProperty('--rg-tip-arrow')
      }
      const trigger = typeof info.querySelector === 'function' ? info.querySelector('.rg-info-button') : null
      if (trigger !== null && typeof trigger.setAttribute === 'function') trigger.setAttribute('aria-expanded', 'false')
      const onScroll = TIP_SCROLL_HIDERS.get(info)
      if (onScroll === undefined) return
      const view = info.ownerDocument ? info.ownerDocument.defaultView : undefined
      if (view) view.removeEventListener('scroll', onScroll, true)
      TIP_SCROLL_HIDERS.delete(info)
    }

    function fieldInfo(text, id, label) {
      if (typeof text !== 'string' || text.length === 0) return null
      const open = event => showTip(event.currentTarget)
      const close = event => hideTip(event.currentTarget)
      return h('span', {
        className: 'rg-info',
        onMouseEnter: open,
        onMouseLeave: close,
        onFocus: open,
        onBlur: close,
        onKeyDown: event => {
          if (event.key === 'Escape') { hideTip(event.currentTarget); try { event.target?.blur?.() } catch { /* best effort */ } }
        },
      },
        h('button', {
          type: 'button',
          className: 'rg-info-button',
          'aria-label': label,
          'aria-describedby': id,
          'aria-expanded': 'false',
        },
          h('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
            h('circle', { cx: 8, cy: 8, r: 6.4, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3 }),
            h('circle', { cx: 8, cy: 5.1, r: 0.95, fill: 'currentColor' }),
            h('path', { d: 'M8 7.3v3.9', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
          ),
        ),
        h('span', { className: 'rg-tip', id, role: 'tooltip' }, text),
      )
    }

    /** DSH General Settings-style select: button trigger + shared Menu primitive. */
    function SelectControl({ id, value, options, disabled, onChange, ariaInvalid, ariaDescribedby }) {
      const [open, setOpen] = useState(false)
      useEffect(() => { if (disabled) setOpen(false) }, [disabled])
      const selected = options.find(option => option.id === value) ?? options[0]
      return h(Menu, {
        open,
        onClose: () => setOpen(false),
        portal: true,
        align: 'end',
        selectedId: value,
        items: options,
        onSelect: next => { setOpen(false); if (next !== value) onChange(next) },
        anchor: h('button', {
          id,
          type: 'button',
          className: 'rg-select',
          disabled,
          'aria-haspopup': 'menu',
          'aria-expanded': open ? 'true' : 'false',
          'aria-invalid': ariaInvalid,
          'aria-describedby': ariaDescribedby,
          onClick: () => setOpen(current => !current),
        },
          h('span', { className: 'rg-select-label' }, selected ? selected.label : String(value ?? '')),
          h(IconChevronDownOutlineRegular, { size: 14, className: 'rg-select-chevron', 'aria-hidden': 'true' }),
        ),
      })
    }

    function renderConfigField(field, { t, draft, disabled, onChange, showError }) {
      const id = 'runtime-gate-' + field.key
      const textKeys = FIELD_TEXT[field.key]
      const label = t(textKeys[0])
      const hint = t(textKeys[1])
      const hintId = hint.length > 0 ? id + '-hint' : undefined
      const error = showError === true ? fieldError(t, field.key, draft) : null
      const errorId = error === null ? undefined : id + '-error'
      const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined
      let control
      if (field.kind === 'boolean') {
        control = h('input', {
          id, type: 'checkbox', className: 'rg-check', checked: draft[field.key] === true, disabled,
          'aria-invalid': error === null ? undefined : 'true',
          'aria-describedby': describedBy,
          onChange: event => onChange(event.target.checked),
        })
      } else if (field.kind === 'select') {
        control = h(SelectControl, {
          id,
          value: draft[field.key],
          options: field.options.map(option => ({ id: option, label: t(option === 'off' ? 'autoOff' : 'autoOnStale') })),
          disabled,
          ariaInvalid: error === null ? undefined : 'true',
          ariaDescribedby: describedBy,
          onChange: next => onChange(next),
        })
      } else if (field.kind === 'number') {
        control = h('input', {
          id, type: 'number', className: 'rg-input rg-input--number', min: field.min, max: field.max, step: 1,
          value: draft[field.key], disabled,
          'aria-invalid': error === null ? undefined : 'true',
          'aria-describedby': describedBy,
          onChange: event => onChange(event.target.value),
        })
      } else {
        control = h('input', {
          id, type: 'text', className: 'rg-input', value: draft[field.key] ?? '', maxLength: field.maxLength,
          disabled, spellCheck: false, autoComplete: 'off', placeholder: 'auto',
          'aria-invalid': error === null ? undefined : 'true',
          'aria-describedby': describedBy,
          onChange: event => onChange(event.target.value),
        })
      }
      const wide = field.wide === true
      const labelCell = h('div', { className: 'rg-row-label' },
        h('label', { className: 'rg-row-label-text', htmlFor: id }, label),
        fieldInfo(hint, hintId, label),
      )
      const controlCell = wide
        ? h('div', { className: 'rg-row-control' }, control)
        : h('div', { className: 'rg-row-control' }, h('div', { className: 'rg-control' }, control))
      const message = error === null ? null : h('div', { className: 'rg-row-message' }, h('p', { id: errorId, className: 'rg-error', role: 'alert' }, error))
      return h('div', { key: field.key, className: wide ? 'rg-row rg-row--wide' : 'rg-row' }, labelCell, controlCell, message)
    }

    function StatCard({ label, value, tone }) {
      return h('div', { className: 'rg-stat rg-stat--' + tone },
        h('span', { className: 'rg-stat-value' }, String(value)),
        h('span', { className: 'rg-stat-label' }, label),
      )
    }

    function PluginRow({ t, row, running, busy, onVerify, onCopy }) {
      const meta = statusMeta(row.status)
      const isRunning = running !== null && running !== undefined && running.name === row.name
      const anyRunning = running !== null && running !== undefined
      const verifyDisabled = busy || anyRunning || row.availableForVerify !== true
      const reasons = Array.isArray(row.reasons) && row.reasons.length > 0
        ? h('div', { className: 'rg-reasons' }, row.reasons.map(reason => reasonLabel(t, reason)).join(' · '))
        : null
      const evidence = h('div', { style: { display: 'grid', gap: '4px' } },
        h('span', { className: 'rg-row-label-text' }, evidenceText(t, row.latest)),
        row.latest
          ? h('span', { className: 'rg-hint rg-mono' }, shortHash(row.latest.filesSha256) + ' · ' + shortHash(row.latest.receiptDigest) + (row.latest.runnerVersion ? ' · v' + row.latest.runnerVersion : ''))
          : null,
        row.availableForVerify !== true ? h('div', { className: 'rg-reasons' }, t('notAvailable')) : null,
      )
      return h('tr', null,
        h('td', null,
          h('div', { className: 'rg-plugin-name' }, row.name),
          h('div', { className: 'rg-plugin-sub' },
            h('span', { className: 'rg-chip' }, 'v' + (row.version || '?')),
            h('span', { className: 'rg-chip' }, kindLabels(t, row.kinds)),
          ),
        ),
        h('td', null,
          h('span', { className: 'rg-status rg-status--' + meta.tone }, t(meta.key)),
          reasons,
          row.receiptCount > 0 ? h('div', { className: 'rg-hint' }, t('receiptCount').replace('{count}', String(row.receiptCount))) : null,
        ),
        h('td', null, evidence),
        h('td', { className: 'rg-table-actions' },
          h('button', {
            type: 'button', className: 'rg-button rg-button--primary', disabled: verifyDisabled,
            title: row.availableForVerify === true ? undefined : t('notAvailable'),
            onClick: () => onVerify(row),
          }, isRunning ? t('verifying') : t('verify')),
          h('button', { type: 'button', className: 'rg-button', onClick: () => onCopy(row) }, t('copyCommand')),
        ),
      )
    }

    function RuntimeGatePage(props) {
      const t = typeof props.t === 'function' ? props.t : key => key
      const form = props.form && typeof props.form.getSnapshot === 'function' ? props.form : undefined
      const reload = typeof props.reload === 'function' ? props.reload : undefined
      const [snapshot, setSnapshot] = useState(() => form !== undefined ? form.getSnapshot() : { status: 'loading' })
      const [edit, setEdit] = useState(null)
      const [showValidation, setShowValidation] = useState(false)
      const [configBusy, setConfigBusy] = useState(false)
      const [board, setBoard] = useState(null)
      const [boardError, setBoardError] = useState(null)
      const [boardBusy, setBoardBusy] = useState(false)
      const [actionBusy, setActionBusy] = useState(false)
      const [toast, setToast] = useState(null)

      useEffect(() => {
        if (form === undefined) { setSnapshot({ status: 'loading' }); return undefined }
        const sync = () => setSnapshot(form.getSnapshot())
        sync()
        return typeof form.subscribe === 'function' ? form.subscribe(sync) : undefined
      }, [form])

      const snapshotValue = snapshot && snapshot.status === 'ready' && snapshot.value !== null && typeof snapshot.value === 'object' ? snapshot.value : undefined
      const pristine = snapshotValue === undefined ? null : toDraft(snapshotValue)

      useEffect(() => {
        setEdit(previous => adoptDraft(previous, pristine))
      }, [snapshot && snapshot.revision, snapshot && snapshot.status])

      useEffect(() => {
        if (toast === null) return undefined
        const timer = setTimeout(() => setToast(null), 4600)
        return () => clearTimeout(timer)
      }, [toast])

      async function loadBoard(options) {
        const opts = options || {}
        if (!opts.silent) setBoardBusy(true)
        try {
          const payload = await request(API, { method: 'GET' })
          setBoard(payload)
          setBoardError(null)
          return true
        } catch (failure) {
          setBoardError(failure)
          return false
        } finally {
          if (!opts.silent) setBoardBusy(false)
        }
      }

      useEffect(() => { void loadBoard({}) }, [])
      const runningKey = board && board.running ? String(board.running.startedAt || board.running.name) : null
      useEffect(() => {
        if (!runningKey) return undefined
        const timer = setInterval(() => { void loadBoard({ silent: true }) }, 1500)
        return () => clearInterval(timer)
      }, [runningKey])

      if (props.view === 'summary') return t('summary')

      function notify(kind, text) { setToast({ kind, text }) }
      function focusField(key) {
        try {
          const element = globalThis.document?.getElementById?.('runtime-gate-' + key)
          element?.focus?.()
          element?.scrollIntoView?.({ block: 'nearest' })
        } catch { /* best effort */ }
      }

      function replaceDraft() {
        let fresh = snapshot
        try { if (form !== undefined) fresh = form.getSnapshot() } catch { /* keep last snapshot */ }
        setSnapshot(fresh)
        const value = fresh && fresh.status === 'ready' && fresh.value !== null && typeof fresh.value === 'object' ? fresh.value : undefined
        if (value === undefined) { setEdit(null); return }
        const next = toDraft(value)
        setEdit({ draft: next, base: next })
      }

      const writable = snapshot !== null && snapshot !== undefined && snapshot.writable !== false
      const loadingConfig = !snapshot || snapshot.status === 'loading'
      const configReady = !loadingConfig && snapshotValue !== undefined && form !== undefined
      const draft = edit === null ? pristine : edit.draft
      const check = draft !== null ? validateDraft(draft) : { ok: false, values: null, errors: {} }
      const changed = draft !== null && pristine !== null ? countChanges(draft, pristine) : 0
      const dirty = changed > 0

      function setField(key, value) {
        setEdit(previous => {
          const base = previous !== null ? previous : (pristine === null ? null : { draft: pristine, base: pristine })
          if (base === null) return previous
          return { draft: { ...base.draft, [key]: value }, base: base.base }
        })
        if (toast !== null) setToast(null)
      }

      async function save() {
        if (configBusy || !writable || !configReady || draft === null) return
        setShowValidation(true)
        if (!check.ok) {
          notify('error', t('invalid'))
          const firstKey = Object.keys(check.errors)[0]
          if (firstKey !== undefined) focusField(firstKey)
          return
        }
        if (changed === 0) { replaceDraft(); setShowValidation(false); notify('info', t('noChanges')); return }
        setConfigBusy(true)
        setToast(null)
        try {
          const result = await saveDraft(form, draft, snapshotValue, snapshot.revision)
          if (result.kind === 'noChanges') { replaceDraft(); setShowValidation(false); notify('info', t('noChanges')); return }
          if (result.kind === 'conflict') { notify('error', t('conflict')); return }
          if (result.kind === 'invalid') { setShowValidation(true); notify('error', t('invalid')); return }
          replaceDraft()
          setShowValidation(false)
          notify('success', t('saved'))
        } catch (failure) {
          notify('error', t('saveFailed') + (failure && failure.message ? ' ' + failure.message : ''))
        } finally {
          setConfigBusy(false)
        }
      }

      async function resetDefaults() {
        if (configBusy || !writable || !configReady) return
        if (typeof globalThis.confirm === 'function' && !globalThis.confirm(t('confirmReset'))) return
        setConfigBusy(true)
        setToast(null)
        try {
          const result = await resetToDefaults(form)
          if (result.kind === 'conflict') { notify('error', t('conflict')); return }
          replaceDraft()
          setShowValidation(false)
          notify('success', t('resetDone'))
        } catch (failure) {
          notify('error', t('saveFailed') + (failure && failure.message ? ' ' + failure.message : ''))
        } finally {
          setConfigBusy(false)
        }
      }

      function discard() {
        if (configBusy || !writable || !configReady) return
        replaceDraft()
        setShowValidation(false)
        notify('info', t('discarded'))
      }

      async function verify(row) {
        if (!row || row.availableForVerify !== true || actionBusy || (board && board.running)) return
        const question = t('confirmVerify').replace('{name}', row.name).replace('{version}', row.version || '?')
        if (typeof globalThis.confirm === 'function' && !globalThis.confirm(question)) return
        setActionBusy(true)
        try {
          await request(API, { method: 'POST', body: JSON.stringify({ action: 'verify', name: row.name }) })
          await loadBoard({ silent: true })
          notify('info', t('started').replace('{name}', row.name))
        } catch (failure) {
          notify('error', t('startFailed') + actionError(failure))
        } finally {
          setActionBusy(false)
        }
      }

      async function cancel() {
        if (actionBusy) return
        setActionBusy(true)
        try {
          await request(API, { method: 'POST', body: JSON.stringify({ action: 'cancel' }) })
          notify('info', t('cancelRequested'))
          await loadBoard({ silent: true })
        } catch (failure) {
          notify('error', t('startFailed') + actionError(failure))
        } finally {
          setActionBusy(false)
        }
      }

      async function copyCommand(row) {
        const command = cliCommand(row)
        try {
          if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('clipboard unavailable')
          await navigator.clipboard.writeText(command)
          notify('success', t('copied'))
        } catch {
          notify('error', t('copyFailed'))
        }
      }

      const showHeader = props.showHeader !== false
      const hero = h('header', { className: 'rg-hero' },
        h('div', null,
          h('h2', { className: 'rg-title' }, t('title')),
          h('p', { className: 'rg-subtitle' }, t('subtitle')),
        ),
        h('span', { className: 'rg-badge' }, t('badge')),
      )
      const toastNode = toast === null ? null : h('div', {
        className: 'rg-toast rg-toast--' + toast.kind,
        role: toast.kind === 'error' ? 'alert' : 'status',
        'aria-live': 'polite',
      }, toast.text)
      const page = children => h('div', {
        className: 'rg-page',
        'aria-busy': configBusy || boardBusy || actionBusy ? 'true' : undefined,
      }, h('style', null, CSS), showHeader ? hero : null, ...children, toastNode)

      const overviewTitle = h('div', { className: 'rg-card-title-wrap' },
        h('h3', { className: 'rg-card-heading' }, t('summaryTitle')),
        h('p', { className: 'rg-card-hint' }, t('summaryHint')),
      )
      const refreshButton = h('button', {
        type: 'button', className: 'rg-button', disabled: boardBusy,
        onClick: () => loadBoard({}),
      }, boardBusy ? t('loadingBoard') : t('refresh'))

      let boardCard
      if (boardError !== null && board === null) {
        boardCard = h('section', { key: 'overview', className: 'rg-card rg-card--wide' },
          h('div', { className: 'rg-card-head' }, overviewTitle, refreshButton),
          h('p', { className: 'rg-error', role: 'alert' }, errorMessage(t, boardError)),
          h('p', { className: 'rg-note' }, t('apiUnavailable')),
        )
      } else if (board === null) {
        boardCard = h('section', { key: 'overview', className: 'rg-card rg-card--wide' },
          h('div', { className: 'rg-card-head' }, overviewTitle),
          h('p', { className: 'rg-note' }, t('loadingBoard')),
        )
      } else {
        const summary = board.summary || {}
        boardCard = h('section', { key: 'overview', className: 'rg-card rg-card--wide' },
          h('div', { className: 'rg-card-head' }, overviewTitle, h('div', { className: 'rg-toolbar', style: { marginTop: 0 } }, refreshButton)),
          h('div', { className: 'rg-summary' },
            h(StatCard, { label: t('countVerified'), value: summary.verified || 0, tone: 'ok' }),
            h(StatCard, { label: t('countBootOnly'), value: summary.bootOnly || 0, tone: 'info' }),
            h(StatCard, { label: t('countStale'), value: summary.stale || 0, tone: 'warn' }),
            h(StatCard, { label: t('countAged'), value: summary.aged || 0, tone: 'warn' }),
            h(StatCard, { label: t('countFailed'), value: summary.failed || 0, tone: 'error' }),
            h(StatCard, { label: t('countInconclusive'), value: summary.inconclusive || 0, tone: 'warn' }),
            h(StatCard, { label: t('countUnverified'), value: summary.unverified || 0, tone: 'neutral' }),
          ),
          h('p', { className: 'rg-hint' },
            t('runtimeLine')
              .replace('{dsh}', String(board.currentDshVersion || t('runtimeUnknown')))
              .replace('{runner}', String(board.version || '?'))
              .replace('{reported}', String((board.registry && board.registry.receiptCount) || 0)),
          ),
          boardError === null ? null : h('p', { className: 'rg-error', role: 'alert' }, errorMessage(t, boardError)),
        )
      }

      const configTitle = h('div', { className: 'rg-card-title-wrap' },
        h('h3', { className: 'rg-card-heading' }, t('configTitle')),
        h('p', { className: 'rg-card-hint' }, t('configHint')),
      )
      let configBody
      if (loadingConfig) {
        configBody = h('p', { className: 'rg-note' }, t('loading'))
      } else if (snapshotValue === undefined) {
        configBody = h('div', { style: { display: 'grid', gap: '8px' } },
          h('p', { className: 'rg-note' }, snapshot && snapshot.error ? t('loadFailed') + String(snapshot.error) : t('unavailable')),
          reload === undefined ? null : h('div', { className: 'rg-toolbar' }, h('button', { type: 'button', className: 'rg-button', onClick: reload }, t('retry'))),
        )
      } else {
        configBody = h('div', { className: 'rg-fields' },
          FIELDS.map(field => renderConfigField(field, {
            t, draft, showError: showValidation, disabled: !writable || configBusy,
            onChange: value => setField(field.key, value),
          })),
        )
      }
      const configCard = h('section', { key: 'config', className: 'rg-card' },
        h('div', { className: 'rg-card-head' }, configTitle),
        !writable && !loadingConfig ? h('p', { className: 'rg-note' }, t('readOnly')) : null,
        configBody,
      )

      const footer = configReady && draft !== null ? h('section', { key: 'footer', className: 'rg-card rg-card--wide rg-footer-card' },
        h('div', { className: 'rg-toolbar' },
          h('button', {
            type: 'button', className: 'rg-button rg-button--primary',
            disabled: configBusy || !writable || !dirty,
            onClick: save,
          }, configBusy ? t('saving') : t('save')),
          h('button', {
            type: 'button', className: 'rg-button',
            disabled: configBusy || !writable || !dirty,
            onClick: discard,
          }, t('discard')),
          h('button', {
            type: 'button', className: 'rg-button',
            disabled: configBusy || !writable,
            onClick: resetDefaults,
          }, t('reset')),
          dirty ? h('span', { className: 'rg-pill' }, t('unsaved').replace('{count}', String(changed))) : null,
        ),
        h('p', { className: 'rg-note' }, t('footer')),
      ) : null

      let pluginsCard = null
      if (board !== null) {
        const running = board.running || null
        const lastRun = board.lastRun || null
        const plugins = Array.isArray(board.plugins) ? board.plugins : []
        const runningNode = running === null ? null : h('div', { className: 'rg-running', role: 'status' },
          h('div', null,
            h('strong', null, t('runningTitle').replace('{name}', running.name)),
            h('div', { className: 'rg-note' }, t('runningHint')),
          ),
          h('button', { type: 'button', className: 'rg-button rg-button--danger', disabled: actionBusy, onClick: cancel }, t('cancel')),
        )
        const lastRunNode = lastRun === null ? null : h('div', {
          className: 'rg-result rg-result--' + (lastRun.ok ? 'ok' : 'error'),
          role: 'status',
        }, lastRun.cancelled === true
          ? t('lastRunCancelled')
          : t(lastRun.ok ? 'lastRunOk' : 'lastRunFailed').replace('{message}', lastRun.message || ''))
        const table = plugins.length === 0
          ? h('p', { className: 'rg-note' }, t('noPlugins'))
          : h('div', { className: 'rg-table-wrap' },
              h('table', { className: 'rg-table' },
                h('thead', null, h('tr', null,
                  [t('colPlugin'), t('colStatus'), t('colEvidence'), t('colActions')].map(label => h('th', { key: label, scope: 'col' }, label)),
                )),
                h('tbody', null, plugins.map(row => h(PluginRow, {
                  key: row.name, t, row, running, busy: actionBusy,
                  onVerify: verify, onCopy: copyCommand,
                }))),
              ),
            )
        pluginsCard = h('section', { key: 'plugins', className: 'rg-card rg-card--wide' },
          h('div', { className: 'rg-card-head' },
            h('div', { className: 'rg-card-title-wrap' },
              h('h3', { className: 'rg-card-heading' }, t('pluginsTitle')),
              h('p', { className: 'rg-card-hint' }, t('pluginsHint')),
            ),
          ),
          runningNode,
          lastRunNode,
          table,
        )
      }

      const notesCard = h('section', { key: 'notes', className: 'rg-notice-card' },
        h('p', { className: 'rg-note rg-note--warn' }, t('unofficial')),
        h('p', { className: 'rg-note' }, t('footerNote')),
      )

      return page([boardCard, configCard, footer, pluginsCard, notesCard])
    }

    function SettingsSection(props) {
      return h(RuntimeGatePage, { ...props, showHeader: true })
    }

    function RowConfigPage(props) {
      if (props.view === 'summary') return h(RuntimeGatePage, { ...props, showHeader: false })
      if (props.view !== undefined && props.view !== 'page') return null
      return h(RuntimeGatePage, { ...props, showHeader: false })
    }

    /** Required client services: slots/locale + the DSH 0.3 shared config form. */
    const inject = ['slots', 'locale', 'configForms']

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'runtime-gate: settings dictionaries')
      const configForms = ctx.configForms
      if (!configForms || typeof configForms.get !== 'function' || typeof configForms.whileServed !== 'function') {
        // Without the settings provider there is no namespace to edit or page to show.
        return
      }
      const reload = () => {
        try {
          const described = configForms.describe?.()
          if (described && typeof described.ensure === 'function') void described.ensure()
        } catch { /* the form refresh remains best effort */ }
      }
      ctx.effect(() => configForms.whileServed([ROW_ID], () => {
        const form = configForms.get(ROW_ID)
        const offRow = ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          id: ROW_ID,
          key: `${PACKAGE_NAME}#${ROW_ID}`,
          order: 40,
          locale: NS,
          label: () => t('title'),
        }, props => h(RowConfigPage, { ...props, t, form, reload })))
        // The DSH Settings dialog entry is opt-in through `showInSettings`;
        // the Plugins page row remains the always-available entry.
        let disposeEntry = null
        let unsubscribe = () => {}
        const registration = () => {
          const offSection = ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: ROW_ID,
            order: 90,
            label: () => t('label'),
          }, props => h(SettingsSection, { ...props, t, form, reload })))
          const offIcon = ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
            name: 'settings.section.icon',
            id: ROW_ID,
          }, ({ size = 18, active = false } = {}) => h('span', {
            'aria-hidden': 'true',
            style: { display: 'inline-flex', width: size, height: size, opacity: active ? 1 : 0.72 },
            dangerouslySetInnerHTML: { __html: SECTION_ICON },
          })))
          return () => {
            if (typeof offSection === 'function') offSection()
            if (typeof offIcon === 'function') offIcon()
          }
        }
        const readVisible = () => {
          try {
            const snapshot = form.getSnapshot()
            if (snapshot?.status !== 'ready' || !snapshot.value || typeof snapshot.value !== 'object') {
              return false
            }
            return snapshot.value.showInSettings === undefined
              ? DEFAULT.showInSettings
              : snapshot.value.showInSettings === true
          } catch {
            return false
          }
        }
        const syncEntry = () => {
          const visible = readVisible()
          if (visible && disposeEntry === null) {
            disposeEntry = registration()
          } else if (!visible && disposeEntry !== null) {
            const dispose = disposeEntry
            disposeEntry = null
            dispose()
          }
        }
        if (typeof form.subscribe === 'function') unsubscribe = form.subscribe(syncEntry)
        syncEntry()
        return () => {
          if (typeof unsubscribe === 'function') unsubscribe()
          if (typeof offRow === 'function') offRow()
          if (disposeEntry !== null) {
            const dispose = disposeEntry
            disposeEntry = null
            dispose()
          }
        }
      }), 'runtime-gate: settings surfaces')
    }

    const moduleExports = { apply, inject, NS }
    moduleExports.__settings = {
      zh, en, NS, API, CLIENT_HEADER, ROW_ID, PACKAGE_NAME, DEFAULT, FIELDS, STATUS_META, REASON_META, SECTION_ICON, CSS,
      canonicalConfig, toDraft, draftToValues,
      validateDraft, diffOps, unsetOps, countChanges, sameDraft, adoptDraft, shouldReseedDraft, saveDraft, resetToDefaults,
      statusMeta, reasonLabel, formatTime, shortHash, kindLabels, cliCommand, evidenceText, errorMessage, actionError, fieldError,
      tipPlacement, SelectControl, renderConfigField, PluginRow, StatCard, RuntimeGatePage, SettingsSection, RowConfigPage,
    }
    return moduleExports
  },
})

