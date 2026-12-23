#!/usr/bin/env node
/**
 * 发布前自检：公共发布构建产物里不能出现本机工程版的内嵌源地址。
 * 从 .internal-sources.json 读取需要拦截的地址（该文件被 .gitignore 忽略）。
 */
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const leaks = []

function readInternalUrls() {
  const file = path.join(root, '.internal-sources.json')
  if (!fs.existsSync(file)) return []
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    const out = []
    for (const value of Object.values(data)) {
      if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
        out.push(value, new URL(value).hostname)
      }
    }
    return [...new Set(out)]
  } catch (err) {
    console.warn(`[release-check] 无法解析 .internal-sources.json：${err.message}`)
    return []
  }
}

function walk(dir, files = []) {
  if (!fs.existsSync(dir)) return files
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, files)
    else if (/\.(?:js|cjs|mjs|json|html|css)$/i.test(entry.name)) files.push(full)
  }
  return files
}

const needles = [...readInternalUrls(), '__INTERNAL_CATPAW_URL__']
const targets = [path.join(root, 'out'), path.join(root, 'release', 'win-unpacked', 'resources')]

for (const target of targets) {
  for (const file of walk(target)) {
    if (file.includes(`${path.sep}node_modules${path.sep}`)) continue
    const text = fs.readFileSync(file, 'utf8')
    for (const needle of needles) {
      if (needle && text.includes(needle)) {
        leaks.push(`${path.relative(root, file)} -> ${needle}`)
      }
    }
  }
}

if (leaks.length) {
  console.error('[release-check] 发布产物中发现工程版内嵌源：')
  for (const line of leaks) console.error(`  - ${line}`)
  process.exit(1)
}
console.log('[release-check] 通过：发布产物不含工程版内嵌源')