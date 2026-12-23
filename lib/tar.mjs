/** Minimal deterministic ustar + gzip helpers (zero dependencies). */
import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'

const BLOCK = 512

function octal(value, width) {
  return value.toString(8).padStart(width - 1, '0') + '\0'
}

function headerFor(entryPath, data, mode = 0o644, mtime = 0) {
  const clean = entryPath.replace(/\\/g, '/').replace(/^\/+/, '')
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data ?? '')
  const header = Buffer.alloc(BLOCK, 0)
  let name = clean
  let prefix = ''
  if (Buffer.byteLength(clean) > 100) {
    const cut = clean.lastIndexOf('/', clean.length - 1)
    if (cut <= 0) throw new Error('tar entry path too long: ' + clean)
    prefix = clean.slice(0, cut)
    name = clean.slice(cut + 1)
    if (Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) throw new Error('tar entry path too long: ' + clean)
  }
  header.write(name, 0, 100, 'utf8')
  header.write(octal(mode, 8), 100, 8, 'ascii')
  header.write(octal(0, 8), 108, 8, 'ascii')
  header.write(octal(0, 8), 116, 8, 'ascii')
  header.write(octal(bytes.length, 12), 124, 12, 'ascii')
  header.write(octal(mtime, 12), 136, 12, 'ascii')
  header.fill(0x20, 148, 156)
  header.write('0', 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  header.write(prefix, 345, 155, 'utf8')
  let sum = 0
  for (let i = 0; i < BLOCK; i++) sum += header[i]
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return { header, bytes }
}

/**
 * Create a deterministic .tar.gz from { path, data } entries.
 * @param {Array<{path:string,data:Buffer|string}>} entries
 * @returns {Buffer}
 */
export function createTarGz(entries) {
  const parts = []
  for (const entry of entries) {
    if (typeof entry?.path !== 'string' || entry.path === '') throw new Error('tar entry path is required')
    const { header, bytes } = headerFor(entry.path, entry.data)
    parts.push(header, bytes)
    const pad = (BLOCK - (bytes.length % BLOCK)) % BLOCK
    if (pad > 0) parts.push(Buffer.alloc(pad, 0))
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0))
  return gzipSync(Buffer.concat(parts), { level: 9 })
}

function readOctal(buffer, start, length) {
  const raw = buffer.subarray(start, start + length).toString('ascii').replace(/\0.*$/, '').trim()
  return raw === '' ? 0 : Number.parseInt(raw, 8)
}

function parsePax(data) {
  const out = {}
  let offset = 0
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space === -1) break
    const length = Number.parseInt(data.subarray(offset, space).toString('ascii'), 10)
    if (!Number.isFinite(length) || length <= 0) break
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8')
    const eq = record.indexOf('=')
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1)
    offset += length
  }
  return out
}

/**
 * Read a .tar.gz into regular file entries.
 * @param {Buffer} buffer
 * @returns {Array<{path:string,size:number,data:Buffer}>}
 */
export function readTarGz(buffer) {
  const tar = gunzipSync(buffer)
  const entries = []
  let offset = 0
  let nextName
  let pax = {}
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK)
    if (header.every(byte => byte === 0)) break
    const nameField = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const prefixField = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    const name = pax.path ?? nextName ?? (prefixField ? prefixField + '/' + nameField : nameField)
    const size = pax.size !== undefined ? Number(pax.size) : readOctal(header, 124, 12)
    const type = String.fromCharCode(header[156])
    const dataStart = offset + BLOCK
    const dataEnd = dataStart + size
    if (dataEnd > tar.length) throw new Error('truncated tar entry: ' + name)
    const data = tar.subarray(dataStart, dataEnd)
    if (type === 'x') {
      pax = parsePax(data)
    } else if (type === 'L') {
      nextName = data.toString('utf8').replace(/\0+$/, '')
    } else if (type === '0' || type === '\0') {
      entries.push({ path: name, size, data: Buffer.from(data) })
      nextName = undefined
      pax = {}
    } else {
      nextName = undefined
      pax = {}
    }
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK
  }
  return entries
}

export function stripPackagePrefix(entryPath) {
  return entryPath.replace(/^package\//, '')
}

/** Deterministic digest over file paths and contents (independent of tar metadata/order). */
export function filesDigest(entries) {
  const files = entries.map(entry => {
    const relative = stripPackagePrefix(String(entry.path).replace(/\\/g, '/').replace(/^\.\//, ''))
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '')
    return { relative, data }
  }).filter(entry => entry.relative !== '').sort((a, b) => a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0)
  const hash = createHash('sha256')
  for (const file of files) {
    hash.update(file.relative)
    hash.update('\0')
    hash.update(String(file.data.length))
    hash.update('\0')
    hash.update(createHash('sha256').update(file.data).digest('hex'))
    hash.update('\n')
  }
  return 'sha256:' + hash.digest('hex')
}

export function tarballIntegrity(buffer) {
  return 'sha512-' + createHash('sha512').update(buffer).digest('base64')
}

export function readPackageJsonFromTarGz(buffer) {
  const entries = readTarGz(buffer)
  const found = entries.find(entry => stripPackagePrefix(entry.path) === 'package.json')
  if (found === undefined) throw new Error('tarball does not contain package.json')
  let text = found.data.toString('utf8')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return JSON.parse(text)
}
