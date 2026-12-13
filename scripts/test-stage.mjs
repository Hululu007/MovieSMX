/**
 * 画面几何的用例。跑法：npm run test:layout
 *
 * TS 不预编译，直接用 vite 自带的 esbuild 在内存里转一遍再 import，
 * 这样跟 renderer 里跑的完全是同一份源码，不需要额外装测试框架。
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import { writeFile } from 'node:fs/promises'
import { transform } from 'esbuild'

const root = path.dirname(fileURLToPath(import.meta.url))
const srcPath = path.resolve(root, '..', 'src', 'renderer', 'src', 'lib', 'stageLayout.ts')

async function loadModule() {
  const ts = await readFile(srcPath, 'utf8')
  const js = await transform(ts, { loader: 'ts', format: 'esm', target: 'es2020' })
  const tmp = path.join(os.tmpdir(), `stageLayout.${process.pid}.mjs`)
  await writeFile(tmp, js.code, 'utf8')
  return import(pathToFileURL(tmp).href)
}

const cases = []
const test = (name, fn) => cases.push({ name, fn })

let mod

test('不下移：视频吃满可用区，不留弹幕带', () => {
  const r = mod.computeStage({ w: 1152, h: 670, vw: 1920, vh: 816, shift: false })
  eq(r, { sync: true, videoH: 670, videoY: 0, band: null })
})

test('不下移 + 容器高为 0：高度回到「不写死」', () => {
  const r = mod.computeStage({ w: 0, h: 0, vw: 1920, vh: 816, shift: false })
  eq(r, { sync: true, videoH: 0, videoY: 0, band: null })
})

test('下移 · 1152×670 · 2.35:1：上下黑边整条让给弹幕', () => {
  // nat = round(816 × min(0.6, 0.821)) = 490，free = 180，want = 121 → band = 180
  const r = mod.computeStage({ w: 1152, h: 670, vw: 1920, vh: 816, shift: true })
  eq(r, { sync: true, videoH: 490, videoY: 180, band: 180 })
})

test('下移 · 700×760 方窗：黑边特别宽也照收', () => {
  // nat = round(816 × 0.3646) = 298，free = 462，want = 137 → band = 462
  const r = mod.computeStage({ w: 700, h: 760, vw: 1920, vh: 816, shift: true })
  eq(r, { sync: true, videoH: 298, videoY: 462, band: 462 })
})

test('下移 · 矮窗 1152×200：黑边不够就按 32% 硬挤', () => {
  // nat = 200，free = 0，want = 96 → band = min(96, round(64)) = 64
  const r = mod.computeStage({ w: 1152, h: 200, vw: 1920, vh: 816, shift: true })
  eq(r, { sync: true, videoH: 136, videoY: 64, band: 64 })
})

test('下移 · 元数据没到：这一帧什么都别改', () => {
  const r = mod.computeStage({ w: 1152, h: 670, vw: 0, vh: 0, shift: true })
  eq(r, { sync: false, videoH: 0, videoY: 0, band: null })
})

test('视频高 + 弹幕带恒等于可用区（不裁画面、不留缝）', () => {
  const sizes = [
    [1152, 670, 1920, 816],
    [700, 760, 1920, 816],
    [1152, 200, 1920, 816],
    [520, 400, 1280, 720],
    [1920, 1000, 3840, 2160]
  ]
  for (const [w, h, vw, vh] of sizes) {
    const r = mod.computeStage({ w, h, vw, vh, shift: true })
    assert(r.band !== null, 'band 不该为空')
    if (r.videoH + r.band !== h) {
      throw new Error(`尺寸对不上 ${w}x${h}: ${r.videoH}+${r.band} != ${h}`)
    }
  }
})

test('dock 加高：只跟黑条高度走，关掉立刻归零', () => {
  assert(mod.dockPad(true, 69) === 69, 'dock 开应加高 69')
  assert(mod.dockPad(false, 69) === 0, 'dock 关不该加高')
  assert(mod.dockPad(true, 0) === 0, '高度还没量到就别加')
})

function eq(actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`\n  期望 ${e}\n  实际 ${a}`)
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

mod = await loadModule()

let failed = 0
for (const c of cases) {
  try {
    c.fn()
    console.log(`  PASS  ${c.name}`)
  } catch (err) {
    failed++
    console.log(`  FAIL  ${c.name}`)
    console.log(String(err.message || err).replace(/^/gm, '        '))
  }
}
console.log(`\n${cases.length - failed}/${cases.length} passed`)
process.exit(failed ? 1 : 0)
