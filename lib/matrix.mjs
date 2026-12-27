/** Compatibility matrix helpers: aggregate receipts and write artifacts. */
import fs from 'node:fs'
import path from 'node:path'
import { buildMatrix, matrixToMarkdown } from './receipt.mjs'
import { writeFileAtomic } from './registry.mjs'

export function safePathPart(value) {
  return String(value ?? 'unknown').replace(/[^A-Za-z0-9._@+-]/g, '_')
}

export function writeReceiptFiles(outDir, receipt) {
  const dir = path.resolve(outDir)
  fs.mkdirSync(dir, { recursive: true })
  const receiptPath = path.join(dir, 'receipt.json')
  const summaryPath = path.join(dir, 'summary.md')
  writeFileAtomic(receiptPath, JSON.stringify(receipt, null, 2) + '\n')
  writeFileAtomic(summaryPath, renderReceiptMarkdown(receipt))
  return { receiptPath, summaryPath }
}

export function writeMatrixFiles(outDir, receipts, { generatedAt, warnings } = {}) {
  const dir = path.resolve(outDir)
  fs.mkdirSync(dir, { recursive: true })
  const matrix = buildMatrix(receipts, { generatedAt, warnings })
  const matrixPath = path.join(dir, 'matrix.json')
  const markdownPath = path.join(dir, 'matrix.md')
  writeFileAtomic(matrixPath, JSON.stringify(matrix, null, 2) + '\n')
  writeFileAtomic(markdownPath, matrixToMarkdown(matrix))
  return { matrix, matrixPath, markdownPath }
}

export function writeCellReceipts(outDir, receipts) {
  const written = []
  for (const receipt of receipts) {
    const dir = path.join(path.resolve(outDir), 'receipts', safePathPart(receipt.subject.name + '@' + receipt.subject.version), safePathPart(receipt.runtime.dshVersion), safePathPart(receipt.runtime.platform + '-' + receipt.runtime.arch))
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'receipt.json')
    writeFileAtomic(file, JSON.stringify(receipt, null, 2) + '\n')
    written.push(file)
  }
  return written
}

import { renderReceiptMarkdown } from './report.mjs'
