#!/usr/bin/env node
/**
 * Regenerate the plugin market index (format 1) served by GitHub Pages.
 *
 * The index installs from npm, so **publish first, then regenerate**:
 *
 *   npm publish
 *   npm run market:index
 *   git add docs && git commit -m "chore: refresh market index"
 *
 * Publishing before the index is safe; the reverse is not. This script therefore
 * refuses to advertise a `package.json` version the registry does not serve,
 * unless `MARKET_INDEX_ALLOW_UNPUBLISHED=1` is set.
 */

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareVersions } from './semver-compare.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const DOCS = join(ROOT, 'docs')
const REPO_URL = 'https://github.com/lizhijie429/dsh-plugin-runtime-gate'
const INDEX_URL = 'https://lizhijie429.github.io/dsh-plugin-runtime-gate/index.json'
const REGISTRY = 'https://registry.npmjs.org'

/** Category and label ids declared by this index (see `metadata` below). */
const CATEGORY = 'dev'
const LABELS = ['verification', 'compatibility', 'ci', 'settings']

const warnings = []
const warn = message => {
  warnings.push(message)
  console.warn(`warning: ${message}`)
}

/** GET JSON with a timeout; throws on a non-2xx response or unparsable body. */
async function fetchJson(url, { timeoutMs = 15000, headers = {} } = {}) {
  const response = await fetch(url, {
    // The registry sits behind a CDN that can keep serving the previous
    // packument for several minutes after a publish, so never take a cached one.
    cache: 'no-store',
    headers: { 'cache-control': 'no-cache', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${url}`)
  return response.json()
}

const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const enginesDsh = manifest.engines?.dsh
if (typeof enginesDsh !== 'string' || enginesDsh.trim() === '') {
  throw new Error('package.json must declare engines.dsh')
}
if (manifest.dsh?.bundle?.patch === undefined) {
  throw new Error('package.json must declare dsh.bundle.patch for market installation')
}

// Published versions come from the registry: only non-deprecated versions that
// declare the bundle are installable, and each carries its own DSH range. The
// timestamp parameter busts the CDN entry a fresh publish would otherwise hide.
const packument = await fetchJson(`${REGISTRY}/${manifest.name.replace('/', '%2f')}?ts=${Date.now()}`)
const published = Object.entries(packument.versions ?? {})
  .filter(([, value]) => value?.dsh?.bundle?.patch !== undefined && value.deprecated === undefined)
  .map(([version, value]) => {
    const seconds = Math.floor(Date.parse(packument.time?.[version] ?? '') / 1000)
    return {
      version,
      publishTimestamp: Number.isFinite(seconds) ? seconds : 0,
      source: { type: 'npm' },
      engines: { dsh: typeof value.engines?.dsh === 'string' ? value.engines.dsh : enginesDsh },
    }
  })
  .sort((left, right) => compareVersions(left.version, right.version))

if (published.length === 0) {
  throw new Error(`${manifest.name} has no published, non-deprecated version that declares dsh.bundle`)
}
if (!published.some(entry => entry.version === manifest.version) && process.env.MARKET_INDEX_ALLOW_UNPUBLISHED !== '1') {
  throw new Error(
    `package.json version ${manifest.version} is not published on npm; publish it first ` +
      `(or set MARKET_INDEX_ALLOW_UNPUBLISHED=1 to advertise it anyway)`,
  )
}

// Best-effort metrics for the recommended sort keys.
const sortValues = {}
try {
  const downloads = await fetchJson(`https://api.npmjs.org/downloads/point/last-week/${manifest.name.replace('/', '%2f')}`)
  if (Number.isFinite(downloads?.downloads)) sortValues.npm_weekly_downloads = downloads.downloads
  else warn('npm weekly downloads unavailable; omitting npm_weekly_downloads')
} catch (error) {
  warn(`npm weekly downloads unavailable (${error?.message ?? error}); omitting npm_weekly_downloads`)
}
try {
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN
  const repo = await fetchJson(`https://api.github.com/repos/${REPO_URL.replace('https://github.com/', '')}`, {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  })
  if (Number.isFinite(repo?.stargazers_count)) sortValues.github_stars = repo.stargazers_count
  else warn('GitHub stars unavailable; omitting github_stars')
} catch (error) {
  warn(`GitHub stars unavailable (${error?.message ?? error}); omitting github_stars`)
}

const index = {
  format: 1,
  title: {
    en: 'DSH Runtime Gate',
    zh: '运行时门禁',
  },
  description: {
    en: 'Community plugin index for dsh-plugin-runtime-gate. Every listed version is published on npm.',
    zh: 'dsh-plugin-runtime-gate 的社区插件索引；列出的每个版本都已发布到 npm。',
  },
  metadata: {
    categories: {
      [CATEGORY]: { title: { en: 'Development', zh: '开发工具' } },
    },
    labels: {
      verification: { title: { en: 'Verification', zh: '验证' } },
      compatibility: { title: { en: 'Compatibility', zh: '兼容性' } },
      ci: { title: { en: 'CI', zh: '持续集成' } },
      settings: { title: { en: 'Settings UI', zh: '设置界面' } },
    },
    sortKeys: {
      github_stars: { title: { en: 'GitHub stars', zh: 'GitHub 星标' }, order: 'desc' },
      npm_weekly_downloads: { title: { en: 'npm weekly downloads', zh: 'npm 周下载量' }, order: 'desc' },
    },
  },
  plugins: [
    {
      name: manifest.name,
      title: {
        en: 'Runtime Gate',
        zh: '运行时门禁',
      },
      description: {
        en: 'Verifies DSH plugins in an isolated headless profile with a loopback mock LLM: observes agent, tool and filesystem hooks plus lifecycle events, runs L4 scenarios, checks clean uninstall at L5, emits hash-bound receipts and a compatibility matrix, and provides a graphical settings board.',
        zh: '在隔离的 headless profile 中用回环 Mock LLM 验证 DSH 插件：观测 agent、工具与文件系统 Hook 及生命周期事件，支持 L4 场景、L5 卸载检查、哈希绑定收据与兼容性矩阵，并提供图形化设置状态板。',
      },
      icon: 'icons/runtime-gate.svg',
      author: 'lizhijie429',
      homepage: `${REPO_URL}#readme`,
      repository: { url: REPO_URL },
      metadata: {
        keywords: manifest.keywords ?? [],
        category: CATEGORY,
        labels: [...LABELS],
        ...(Object.keys(sortValues).length > 0 ? { sortKeys: sortValues } : {}),
      },
      versions: published,
    },
  ],
}

mkdirSync(join(DOCS, 'icons'), { recursive: true })
copyFileSync(join(ROOT, 'assets', 'icon.svg'), join(DOCS, 'icons', 'runtime-gate.svg'))
writeFileSync(join(DOCS, 'index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
writeFileSync(join(DOCS, '.nojekyll'), '', 'utf8')

console.log(`wrote docs/index.json (${manifest.name} @ ${published.map(entry => entry.version).join(', ')})`)
if (Object.keys(sortValues).length > 0) {
  console.log(`sort values: ${Object.entries(sortValues).map(([key, value]) => `${key}=${value}`).join(' ')}`)
}
if (warnings.length > 0) console.log(`${warnings.length} warning(s); the index still works with the missing values omitted`)
console.log(`serve it over https and subscribe to ${INDEX_URL}`)
