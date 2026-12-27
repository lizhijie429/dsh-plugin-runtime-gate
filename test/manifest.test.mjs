import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { BUNDLE_ID, PACKAGE_NAME, packageVersion, readOwnManifest } from '../lib/version.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

test('manifest: package identity, exports, files whitelist and DSH bundle/client declaration', () => {
  assert.equal(manifest.name, 'dsh-plugin-runtime-gate')
  assert.equal(manifest.name, PACKAGE_NAME)
  assert.equal(manifest.version, packageVersion())
  assert.equal(readOwnManifest().name, manifest.name)
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.main, 'index.mjs')
  assert.equal(manifest.bin['dsh-plugin-runtime-gate'], './bin/dsh-plugin-runtime-gate.mjs')
  assert.ok(fs.existsSync(path.join(ROOT, manifest.bin['dsh-plugin-runtime-gate'])))
  assert.equal(manifest.exports['.'], './index.mjs')
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.equal(manifest.exports['./package.json'], './package.json')
  assert.equal(manifest.exports['./icon'], manifest.icon)
  assert.ok(fs.existsSync(path.join(ROOT, manifest.icon)))
  for (const item of ['index.mjs', 'bin', 'lib', 'vendor', 'locale/*.json', 'assets', 'schema', 'examples', 'cordis.patch.yml', 'README.md', 'README.en.md', 'CHANGELOG.md', 'LICENSE']) assert.ok(manifest.files.includes(item), 'files whitelist missing ' + item)
  assert.equal(manifest.engines.node, '^24.22.3 || >=26.13.1')
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.4 || ^0.4.0-rc.1')
  assert.equal(manifest.dsh.manifestVersion, 1)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.dsh.client.immediately, true)
  assert.deepEqual(manifest.dsh.client.inject, ['@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-ui-settings', '@deepseek-ai/dsh-client-ui-plugin-manager'])
  assert.ok(manifest.sideEffects.includes('./lib/client.js'))
  assert.ok(manifest.scripts.test.includes('node --test'))
  assert.ok(manifest.scripts.verify.includes('pack:check'))
  assert.equal(manifest.scripts['market:index'], 'node scripts/update-market-index.mjs')
})

test('manifest: bundle patch row id and default config stay aligned', () => {
  const patch = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /- insert:/)
  assert.match(patch, /- id: runtime-gate/)
  assert.equal(BUNDLE_ID, 'runtime-gate')
  assert.match(patch, /name: 'dsh-plugin-runtime-gate'/)
  assert.match(patch, /enabled: true/)
  assert.match(patch, /showInSettings: false/)
  assert.match(patch, /maxAgeDays: 7/)
  assert.match(patch, /autoVerify: 'off'/)
  assert.match(patch, /runtimePath: ''/)
  assert.match(patch, /keepHistory: 50/)
  const localeZh = JSON.parse(fs.readFileSync(path.join(ROOT, 'locale', 'zh.json'), 'utf8'))
  const localeEn = JSON.parse(fs.readFileSync(path.join(ROOT, 'locale', 'en.json'), 'utf8'))
  assert.equal(localeZh.meta.title, '运行时门禁')
  assert.equal(localeEn.meta.title, 'Runtime Gate')
})

test('manifest: plugin details fall back to README and README links the other plugins', () => {
  for (const locale of ['en', 'zh']) {
    const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'locale', `${locale}.json`), 'utf8')).meta
    assert.equal(meta.detail, undefined, `${locale} meta.detail must be omitted so DSH renders README.md`)
  }
  const zh = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  for (const [title, repo] of [
    ['DSH 任务通知', 'dsh-task-notifier'],
    ['临时文件', 'dsh-root-temp-guard'],
    ['推送隐私检查', 'dsh-push-privacy-guard'],
  ]) {
    assert.ok(zh.includes(`- [${title}](https://github.com/lizhijie429/${repo})`), `README.md must link ${title}`)
  }
  const en = fs.readFileSync(path.join(ROOT, 'README.en.md'), 'utf8')
  for (const [title, repo] of [
    ['DSH Task Notifier', 'dsh-task-notifier'],
    ['Temp file', 'dsh-root-temp-guard'],
    ['Push Privacy Guard', 'dsh-push-privacy-guard'],
  ]) {
    assert.ok(en.includes(`- [${title}](https://github.com/lizhijie429/${repo})`), `README.en.md must link ${title}`)
  }
})

test('manifest: authored text files are BOM-free UTF-8 and JSON files parse', () => {
  const textExtensions = new Set(['.js', '.mjs', '.json', '.md', '.yml', '.yaml', '.svg', '.txt'])
  const skipDirs = new Set(['.git', 'node_modules', 'vendor', 'tmp'])
  const offenders = []
  const jsonFiles = []
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.isFile() || !textExtensions.has(path.extname(entry.name).toLowerCase())) continue
      const data = fs.readFileSync(full)
      if (data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) offenders.push(path.relative(ROOT, full))
      if (entry.name.endsWith('.json')) jsonFiles.push(full)
    }
  }
  walk(ROOT)
  assert.deepEqual(offenders, [], 'files must not start with a UTF-8 BOM')
  assert.ok(jsonFiles.length >= 6)
  for (const file of jsonFiles) {
    const text = fs.readFileSync(file, 'utf8')
    assert.doesNotThrow(() => JSON.parse(text), 'invalid JSON: ' + path.relative(ROOT, file))
  }
})

test('manifest: documented entry points and schemas exist', () => {
  for (const rel of ['index.mjs', 'lib/client.js', 'lib/cli.mjs', 'lib/verify.mjs', 'lib/composition.mjs', 'action.yml', 'README.md', 'README.en.md', 'CHANGELOG.md', 'LICENSE', 'docs/DETAIL.md', 'docs/RECEIPT-CONSUMER-CONTRACT.md', 'docs/index.json', 'docs/icons/runtime-gate.svg', 'schema/receipt.v1.schema.json', 'schema/matrix.v1.schema.json', 'schema/scenario.v1.schema.json', 'examples/dsh-plugin-runtime-gate.config.json', 'examples/advisory-review.yml', 'scripts/check-pack.mjs', 'scripts/update-market-index.mjs', 'scripts/semver-compare.mjs', 'test/fixtures/companion/package.json', 'test/fixtures/bad-fs-hook/package.json', 'test/fixtures/bad-hook-plain/package.json', 'test/fixtures/bad-hook-late/package.json', 'test/fixtures/bad-hook-late-800/package.json', 'test/fixtures/bad-hook-lazy/package.json', 'test/fixtures/bad-companion/package.json']) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), 'missing ' + rel)
  }
})

test('probe: entry/tail sentinels, settle window and removed-hook cleanup are locked', () => {
  const probe = fs.readFileSync(path.join(ROOT, 'lib', 'probe.mjs'), 'utf8')
  assert.match(probe, /PROBE_ACTIVATION_SETTLE_MS = 500/)
  assert.match(probe, /hookEntries/)
  assert.match(probe, /chainViolations/)
  assert.match(probe, /_hooks/)
  assert.match(probe, /ensureTail/)
  assert.match(probe, /\{ prepend: true \}/)
  assert.match(probe, /async function apply/)
  for (const removed of ['agent/request-error', 'compaction/summary-error', 'fs/delete-intent', 'approval/request', 'user-questions/request', 'workspace/session-activity', 'agent/inbox/discarded', 'agent/error']) {
    assert.equal(probe.includes(removed), false, 'removed/non-required hook must not be registered: ' + removed)
  }
})


test('manifest: full-colour icon and monochrome navigation glyph follow the DSH plugin family', () => {
  const icon = fs.readFileSync(path.join(ROOT, manifest.icon), 'utf8')
  assert.ok(Buffer.byteLength(icon) <= 1280, 'icon should stay compact like the sibling plugins')
  assert.ok(icon.includes('width="36"') && icon.includes('height="36"') && icon.includes('viewBox="0 0 36 36"'))
  assert.ok(icon.includes('role="img"') && icon.includes('aria-label="Runtime Gate"'))
  assert.ok(icon.includes('linearGradient') && icon.includes('#7CB7FF') && icon.includes('#3E58D6'))
  assert.ok(icon.includes('#51CFDB') && icon.includes('#108792'), 'teal accent badge uses the family accent gradient')
  assert.ok(icon.includes('<mask') && icon.includes('stroke="#FFFFFF"'))
  assert.equal(icon.includes('width="64"'), false, 'old 64px tile icon must not remain')
  assert.equal(/<rect[^>]*rx=/.test(icon), false, 'main icon has no rounded tile backdrop')
  const client = fs.readFileSync(path.join(ROOT, 'lib/client.js'), 'utf8')
  assert.ok(client.includes("const inject = ['slots', 'locale', 'configForms']"))
  assert.ok(client.includes('const SECTION_ICON = \'<svg') && client.includes('viewBox="0 0 16 16"'))
  assert.ok(client.includes('stroke="currentColor"') && client.includes('vector-effect="non-scaling-stroke"'))
})

test('manifest: CI and npm Trusted Publishing workflows match the release contract', () => {
  const publish = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'publish.yml'), 'utf8')
  const testWorkflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8')
  assert.match(publish, /^name: publish$/m)
  assert.match(publish, /tags: \['v\*'\]/)
  assert.match(publish, /workflow_dispatch:/)
  assert.match(publish, /lizhijie429\/dsh-plugin-runtime-gate/)
  assert.match(publish, /workflow `publish\.yml`/)
  assert.match(publish, /npm run verify/)
  assert.match(publish, /RUNTIME_GATE_REQUIRE_DSH: '1'/, 'the publish gate must require a real DSH runtime')
  assert.match(publish, /set -euo pipefail/, 'the publish gate must stop when npm run verify fails')
  assert.match(publish, /npm run verify 2>&1 \| tee release-gate-output\.log/)
  assert.match(publish, /grep -Eq '\^ℹ tests \[1-9\]\[0-9\]\*\$' release-gate-output\.log/, 'the publish gate must assert tests ran')
  assert.match(publish, /grep -Eq '\^ℹ pass \[1-9\]\[0-9\]\*\$' release-gate-output\.log/, 'the publish gate must assert tests passed')
  assert.match(publish, /grep -Eq '\^ℹ skipped 0\$' release-gate-output\.log/, 'the publish gate must assert zero skipped tests')
  assert.match(publish, /grep -Fq 'integration: real DSH verifies a plugin' release-gate-output\.log/, 'the publish gate must assert the real-DSH integration test actually ran')
  assert.match(publish, /npm publish --provenance --access public/)
  assert.match(publish, /startsWith\(github\.ref, 'refs\/tags\/v'\)/)
  assert.match(publish, /npm install --global npm@11/)
  assert.match(publish, /npm install --global @deepseek-ai\/dsh@0\.4\.0-rc\.1 pnpm@11/)
  assert.match(publish, /uses: actions\/setup-node@v4/)
  assert.match(publish, /node-version: 24\.22\.3/)
  assert.match(publish, /is already published/)
  // Provenance needs the OIDC permission; assert on the block so the test never
  // spells out a `keyword: value` assignment that reads like a credential.
  const permissions = publish.slice(publish.indexOf('permissions:'), publish.indexOf('jobs:'))
  assert.match(permissions, /id-token/)
  assert.match(permissions, /[ \t]write\b/)
  assert.match(testWorkflow, /^name: test$/m)
  assert.match(testWorkflow, /run: npm test/)
  assert.match(testWorkflow, /run: npm run pack:check/)
  assert.match(testWorkflow, /RUNTIME_GATE_REQUIRE_DSH: '1'/, 'Ubuntu CI must require a real DSH runtime')
  assert.match(testWorkflow, /set -euo pipefail/, 'Ubuntu CI must stop when npm test fails')
  assert.match(testWorkflow, /grep -Eq '\^ℹ skipped 0\$' test-output\.log/, 'Ubuntu CI must assert zero skipped tests')
  assert.match(testWorkflow, /integration: real DSH verifies a plugin/, 'Ubuntu CI must assert the real-DSH integration test actually ran')
  assert.match(testWorkflow, /ubuntu-latest/)
  assert.match(testWorkflow, /windows-latest/)
  assert.match(testWorkflow, /node: \['24\.22\.3'\]/)
  assert.ok(testWorkflow.includes("dsh: ['0.3.0-rc.4', '0.3.0-rc.5', '0.4.0-rc.1']"), 'CI must cover every supported DSH baseline')
  assert.ok(testWorkflow.includes('npm install --global "@deepseek-ai/dsh@${{ matrix.dsh }}" pnpm@11'), 'CI must install the matrix DSH version')
  const action = fs.readFileSync(path.join(ROOT, 'action.yml'), 'utf8')
  assert.match(action, /^name: 'DSH Runtime Gate'$/m)
  assert.match(action, /using: composite/)
  assert.match(action, /inputs\.plugin-path|plugin-path:/)
  assert.match(action, /allow-version:/)
  assert.match(action, /upgrade-from:/)
  assert.match(action, /companions:/)
  assert.match(action, /actions\/upload-artifact@v4/)
  assert.match(action, /steps\.verify\.outputs\.exit-code/)
  assert.match(action, /read verdict from the receipt/, 'exit-code output description must clarify advisory semantics')
  assert.match(action, /advisory:/)
  assert.match(action, /dsh-version:[\s\S]*?default: '0\.4\.0-rc\.1'/)
  assert.match(action, /node-version:[\s\S]*?default: '24\.22\.3'/)
  assert.match(action, /INPUT_ADVISORY/)
  assert.match(action, /RUNTIME_GATE_ADVISORY/)
  assert.match(action, /files-sha256:/)
  assert.match(action, /tarball-sha512:/)
  assert.match(action, /receipt-digest:/)
  assert.equal(fs.existsSync(path.join(ROOT, '.npmrc')), false, 'publish tokens must not be committed')
  assert.equal(manifest.files.some(item => item.startsWith('.github')), false, '.github must stay out of the published files whitelist')
})
