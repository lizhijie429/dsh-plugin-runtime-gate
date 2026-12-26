/** Human-readable Markdown summary for one receipt. */

function yesNo(value) {
  if (value === true) return 'yes'
  if (value === false) return 'no'
  return 'unknown'
}

function safeCell(value, max = 220) {
  const text = String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

export function renderReceiptMarkdown(receipt) {
  const lines = [
    '# DSH Runtime Gate receipt: ' + receipt.subject.name + '@' + receipt.subject.version,
    '',
    '- Verdict: **' + receipt.verdict + '** (highest observed level ' + receipt.highestLevel + ')',
    '- DSH runtime: `' + receipt.runtime.dshVersion + '` on ' + receipt.runtime.platform + '-' + receipt.runtime.arch + (receipt.runtime.nodeVersion ? ' (Node ' + receipt.runtime.nodeVersion + ')' : ''),
    '- Runner: `' + receipt.runner.name + '@' + receipt.runner.version + '` profile `' + receipt.runner.profile + '`',
    ...(receipt.environment ? [
      '- Environment: host services `' + receipt.environment.hostServices + '`; pnpm policy `' + receipt.environment.pnpm.policySource + '`' + (receipt.environment.pnpm.strictDepBuilds === null ? '' : ', strictDepBuilds `' + receipt.environment.pnpm.strictDepBuilds + '`') + (Object.keys(receipt.environment.pnpm.allowBuilds).length > 0 ? ', allowBuilds ' + Object.entries(receipt.environment.pnpm.allowBuilds).map(([name, allowed]) => '`' + name + '=' + allowed + '`').join(', ') : '') + '; install timeout ' + receipt.environment.install.timeoutMs + ' ms' + (receipt.environment.install.offline ? ', offline' : receipt.environment.install.preferOffline ? ', prefer-offline' : '') + '; store `' + receipt.environment.install.storeMode + '`',
    ] : []),
    '- Verified at: ' + receipt.startedAt + ' (' + receipt.durationMs + ' ms)',
    '- Declared DSH range: ' + (receipt.declared.range === null ? 'none' : '`' + receipt.declared.range + '`') + ' → admitted: ' + yesNo(receipt.declared.admitted) + (receipt.declared.source ? ' (' + receipt.declared.source + ')' : '') + (receipt.declared.exempted === true ? '; temporary exact-version exemption used' : ''),
    ...(receipt.subject.upgradeFrom ? ['- Upgrade from: `' + receipt.subject.upgradeFrom.name + '@' + receipt.subject.upgradeFrom.version + '` (files `' + receipt.subject.upgradeFrom.filesSha256 + '`)'] : []),
    ...(receipt.subject.sourceGit ? ['- Source Git: `' + receipt.subject.sourceGit.commit + '`' + (receipt.subject.sourceGit.dirty === true ? ' (dirty working tree)' : '')] : []),
    '- Artifact: ' + receipt.subject.fileCount + ' files; files `' + (receipt.subject.filesSha256 ?? 'n/a') + '`; tarball `' + (receipt.subject.tarballSha512 ?? 'n/a') + '`',
    '- Receipt digest: `' + receipt.receiptDigest + '`',
    '',
    '> Observed runtime evidence for the exact tuple above. Not an official endorsement, not a security audit, and not a sandbox.',
    '',
    '## Checks',
    '',
    '| Check | Level | Status | Code / message |',
    '|---|---|---|---|',
  ]
  for (const item of receipt.checks) {
    const detail = [item.code, item.message].filter(Boolean).join(': ')
    lines.push('| ' + [safeCell(item.id, 120), item.level, item.status, safeCell(detail)].join(' | ') + ' |')
  }
  lines.push('', '## Observations', '')
  const obs = receipt.observations
  lines.push('- Hook events seen: ' + (obs.hookEventsSeen.length > 0 ? obs.hookEventsSeen.map(name => '`' + name + '`').join(', ') : 'none'))
  lines.push('- Probe tool calls: ' + obs.probeToolCount + '; tool result error: ' + (obs.toolResultIsError ? 'yes' : 'no'))
  lines.push('- Workspace changes allowed/observed: ' + (obs.workspaceChanges.length === 0 ? 'none' : obs.workspaceChanges.map(change => change.kind + ' `' + change.path + '`').join(', ')))
  lines.push('- Mock main requests: ' + obs.mockMainRequests + '; auxiliary requests: ' + obs.mockAuxiliaryRequests)
  if (Array.isArray(obs.companions) && obs.companions.length > 0) {
    lines.push('- Companions: ' + obs.companions.map(item => '`' + item.name + '@' + item.version + '` (active entries: ' + item.activeEntries + ')').join(', '))
  }
  if (obs.composition) {
    lines.push('- Composition: duplicate insert ids: ' + obs.composition.duplicateInsertIds.length + '; cross-plugin overrides: ' + obs.composition.crossPluginOverrides.length + '; external overrides: ' + obs.composition.externalOverrides.length)
  }
  if (obs.scenarios.length > 0) {
    lines.push('', '## Declared scenarios', '', '| Scenario | Status | Tool calls | Workspace changes |', '|---|---|---|---|')
    for (const scenario of obs.scenarios) {
      lines.push('| ' + [safeCell(scenario.name, 120), scenario.status, scenario.toolCalls, scenario.workspaceChanges].join(' | ') + ' |')
    }
  }
  if (receipt.warnings.length > 0) {
    lines.push('', '## Warnings', '')
    for (const warning of receipt.warnings) lines.push('- ' + safeCell(warning, 400))
  }
  return lines.join('\n') + '\n'
}

