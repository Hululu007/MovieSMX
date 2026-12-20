/**
 * 当前帧 AI 超分（Real-CUGAN / Real-ESRGAN）。
 *
 * 为什么按需下载而不是随安装包附带：
 *   Real-CUGAN 与 Real-ESRGAN 的 ncnn-vulkan 包各约 45MB，两款都带进安装包会让所有用户
 *   白下 90MB；和 FFmpeg 一样改成「第一次用到才下载」，装到 userData/ai-upscale/<工具名>。
 *
 * 两个引擎的分工：
 *   - Real-CUGAN：动画/番剧特化，2 倍放大 + 2 级降噪，线条干净；默认用 models-se 模型。
 *   - Real-ESRGAN：通用照片/真人模型 realesrgan-x4plus，2 倍输出，细节最丰富但速度慢。
 *
 * 为什么只做「当前帧」而不是实时逐帧：
 *   两款模型在 1080p 上每帧要 10~60 秒，远达不到 24fps 的实时播放要求；
 *   所以这里在暂停时截当前帧做超分，输出 PNG 供预览/保存，实时流畅播放交给 FSR 1 / Anime4K。
 *
 * 依赖：Windows 10/11 自带 tar.exe 解压 zip；GPU 需要支持 Vulkan（近几年的核显/独显都可以）。
 */

import { app, nativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  cpSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import type { AiUpscaleModel, AiUpscaleProgress, AiUpscaleResult } from '@shared/types'
import { fetchWithFallback } from './updater'
import { mediaUrlOf } from './local'

const runFile = promisify(execFile)

interface ToolDef {
  /** userData 下的子目录名 */
  dir: string
  /** 压缩包里的 exe 文件名 */
  exe: string
  /** 官方 GitHub Release 压缩包地址 */
  zipUrl: string
  /** 下载后显示的约莫大小 */
  sizeText: string
  /** 安装完成后必须存在的文件（相对目标目录） */
  required: string[]
  /** 只保留这些模型文件，其余删掉省磁盘 */
  keepFiles: (rel: string) => boolean
}

const TOOLS: Record<AiUpscaleModel, ToolDef> = {
  realcugan: {
    dir: 'realcugan',
    exe: 'realcugan-ncnn-vulkan.exe',
    // nihui 维护的 ncnn 移植版，MIT 协议
    zipUrl:
      'https://github.com/nihui/realcugan-ncnn-vulkan/releases/download/20220728/realcugan-ncnn-vulkan-20220728-windows.zip',
    sizeText: '约 44MB',
    required: ['models-se/up2x-denoise2x.param', 'models-se/up2x-denoise2x.bin'],
    keepFiles: (rel) => {
      const r = rel.replace(/\\/g, '/')
      // 只保留 2 倍 + 2 级降噪这一个模型（界面固定用 -s 2 -n 2）
      if (r.startsWith('models-se/')) return r.startsWith('models-se/up2x-denoise2x.')
      return !r.startsWith('models-')
    }
  },
  realesrgan: {
    dir: 'realesrgan',
    exe: 'realesrgan-ncnn-vulkan.exe',
    // xinntao 官方 ncnn-vulkan 包，BSD-3-Clause 协议
    zipUrl:
      'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-windows.zip',
    sizeText: '约 45MB',
    required: ['models/realesrgan-x4plus.param', 'models/realesrgan-x4plus.bin'],
    keepFiles: (rel) => {
      const r = rel.replace(/\\/g, '/')
      // 只保留通用 Real-ESRGAN x4plus 模型，示例图片和视频删掉
      if (r.startsWith('models/')) return r.startsWith('models/realesrgan-x4plus.')
      return !/\.(jpe?g|png|webp|mp4)$/i.test(r)
    }
  }
}

const NAME: Record<AiUpscaleModel, string> = {
  realcugan: 'Real-CUGAN',
  realesrgan: 'Real-ESRGAN'
}

/** 工具根目录：userData/ai-upscale */
export function aiUpscaleRoot(): string {
  return path.join(app.getPath('userData'), 'ai-upscale')
}

function toolDir(model: AiUpscaleModel): string {
  return path.join(aiUpscaleRoot(), TOOLS[model].dir)
}

function toolExe(model: AiUpscaleModel): string {
  return path.join(toolDir(model), TOOLS[model].exe)
}

/** 输出目录：userData/ai-upscale/outputs */
export function aiUpscaleOutDir(): string {
  return path.join(aiUpscaleRoot(), 'outputs')
}

export function aiUpscaleStatus(): Record<AiUpscaleModel, boolean> {
  return {
    realcugan: toolReady('realcugan'),
    realesrgan: toolReady('realesrgan')
  }
}

function toolReady(model: AiUpscaleModel): boolean {
  const def = TOOLS[model]
  if (!existsSync(toolExe(model))) return false
  return def.required.every((rel) => existsSync(path.join(toolDir(model), rel)))
}

function findExeDir(dir: string, exeName: string, depth = 0): string {
  if (depth > 4) return ''
  let items: string[] = []
  try {
    items = readdirSync(dir)
  } catch {
    return ''
  }
  for (const it of items) {
    const p = path.join(dir, it)
    let isDir = false
    try {
      isDir = statSync(p).isDirectory()
    } catch {
      continue
    }
    if (!isDir && it.toLowerCase() === exeName.toLowerCase()) return dir
    if (isDir) {
      const hit = findExeDir(p, exeName, depth + 1)
      if (hit) return hit
    }
  }
  return ''
}

/** 下载时支持中途取消：底层 fetch 未必及时抛 AbortError，读取流这里也监听一次 abort */
function readWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal
): Promise<{ done: boolean; value?: Uint8Array }> {
  if (signal.aborted) {
    void reader.cancel().catch(() => {})
    return Promise.reject(new Error('已取消'))
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const onAbort = (): void => {
      if (settled) return
      settled = true
      void reader.cancel().catch(() => {})
      reject(new Error('已取消'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    reader.read().then(
      (r) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(r)
      },
      (e) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(e)
      }
    )
  })
}

/** 下载单个 zip：优先官方 GitHub（自动走直连/本机代理兜底），失败再试 GitHub 加速镜像 */
async function downloadZip(
  model: AiUpscaleModel,
  dest: string,
  onPct: (percent: number) => void,
  signal: AbortSignal
): Promise<void> {
  const url = TOOLS[model].zipUrl
  const routes = [
    async (s: AbortSignal) =>
      fetchWithFallback(url, { headers: { 'User-Agent': 'MovieSMX' }, signal: s }),
    async (s: AbortSignal) =>
      fetchWithFallback(`https://gh-proxy.com/${url}`, { headers: { 'User-Agent': 'MovieSMX' }, signal: s }),
    async (s: AbortSignal) =>
      fetchWithFallback(`https://ghproxy.net/${url}`, { headers: { 'User-Agent': 'MovieSMX' }, signal: s })
  ]
  let lastErr = ''
  for (const route of routes) {
    if (signal.aborted) throw new Error('已取消')
    let ws: ReturnType<typeof createWriteStream> | null = null
    try {
      const res = await route(signal)
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const total = Number(res.headers.get('content-length') ?? 0)
      ws = createWriteStream(dest)
      let got = 0
      try {
        const reader = res.body.getReader()
        for (;;) {
          const { done, value } = await readWithAbort(reader, signal)
          if (done) break
          if (value) {
            got += value.byteLength
            if (!ws.write(Buffer.from(value))) {
              await new Promise<void>((r) => ws?.once('drain', () => r()))
            }
            if (total > 0) onPct(Math.min(99, Math.round((got / total) * 100)))
          }
        }
      } finally {
        const stream = ws
        await new Promise<void>((resolve) => stream.end(() => resolve()))
      }
      if (signal.aborted) throw new Error('已取消')
      if (got < 1024 * 1024) throw new Error('下载的文件不完整')
      onPct(100)
      return
    } catch (e) {
      if (signal.aborted) {
        try {
          ws?.destroy()
        } catch {
          /* ignore */
        }
        try {
          rmSync(dest, { force: true })
        } catch {
          /* ignore */
        }
        throw new Error('已取消')
      }
      lastErr = String((e as Error).message ?? e)
      try {
        rmSync(dest, { force: true })
      } catch {
        /* ignore */
      }
    }
  }
  throw new Error(`下载 ${NAME[model]} 失败：${lastErr || '网络不通'}`)
}

const installing = new Map<AiUpscaleModel, Promise<string>>()

/** 确保工具已安装；第一次调用会下载+解压+裁剪模型，返回 exe 路径 */
export async function ensureAiTool(
  model: AiUpscaleModel,
  onProgress: (p: AiUpscaleProgress) => void,
  signal: AbortSignal
): Promise<string> {
  if (toolReady(model)) return toolExe(model)
  const pending = installing.get(model)
  if (pending) return pending

  const job = (async (): Promise<string> => {
    const def = TOOLS[model]
    const work = path.join(app.getPath('temp'), `smx-ai-upscale-${model}-${Date.now()}`)
    const zip = path.join(work, 'tool.zip')
    const out = path.join(work, 'x')
    try {
      if (signal.aborted) throw new Error('已取消')
      mkdirSync(work, { recursive: true })
      mkdirSync(out, { recursive: true })
      onProgress({
        model,
        stage: 'downloading',
        percent: 0,
        text: `首次使用，正在下载 ${NAME[model]} 模型（${def.sizeText}）…`
      })
      await downloadZip(
        model,
        zip,
        (percent) => {
          onProgress({
            model,
            stage: 'downloading',
            percent,
            text: `首次使用，正在下载 ${NAME[model]} 模型（${def.sizeText}）…`
          })
        },
        signal
      )
      if (signal.aborted) throw new Error('已取消')
      onProgress({ model, stage: 'extracting', percent: -1, text: `正在解压 ${NAME[model]}…` })
      await runFile('tar.exe', ['-xf', zip, '-C', out], { timeout: 180000, signal })
      if (signal.aborted) throw new Error('已取消')

      const exeDir = findExeDir(out, def.exe)
      if (!exeDir) throw new Error(`${NAME[model]} 包里没有找到 ${def.exe}`)

      // 先解到临时目录裁剪，最后整体挪到目标目录，避免半成品留在正式目录里
      const staged = path.join(work, 'staged')
      cpSync(exeDir, staged, { recursive: true })
      pruneTool(model, staged)
      if (!existsSync(path.join(staged, def.exe))) throw new Error(`${NAME[model]} 解压不完整`)

      const target = toolDir(model)
      rmSync(target, { recursive: true, force: true })
      mkdirSync(path.dirname(target), { recursive: true })
      cpSync(staged, target, { recursive: true })
      if (!toolReady(model)) throw new Error(`${NAME[model]} 模型文件缺失`)
      return toolExe(model)
    } finally {
      try {
        rmSync(work, { recursive: true, force: true })
      } catch {
        /* 临时目录删不掉不碍事 */
      }
    }
  })()

  installing.set(model, job)
  try {
    return await job
  } finally {
    installing.delete(model)
  }
}

/** 删掉用不到的模型/示例文件，安装体积从约 150MB 降到 5~35MB */
function pruneTool(model: AiUpscaleModel, root: string): void {
  const keep = TOOLS[model].keepFiles
  const walk = (dir: string, relBase: string): void => {
    let items: string[] = []
    try {
      items = readdirSync(dir)
    } catch {
      return
    }
    for (const it of items) {
      const full = path.join(dir, it)
      const rel = relBase ? `${relBase}/${it}` : it
      let isDir = false
      try {
        isDir = statSync(full).isDirectory()
      } catch {
        continue
      }
      if (isDir) {
        walk(full, rel)
        // 子目录空了就顺手删掉（models-pro 这类整个目录用不到）
        try {
          if (readdirSync(full).length === 0) rmSync(full, { recursive: true, force: true })
        } catch {
          /* ignore */
        }
      } else if (!keep(rel)) {
        try {
          rmSync(full, { force: true })
        } catch {
          /* ignore */
        }
      }
    }
  }
  walk(root, '')
}

/** 读 PNG 头里的宽高（IHDR 固定在第 16~24 字节） */
function pngSize(file: string): { width: number; height: number } {
  try {
    const buf = readFileSync(file).subarray(0, 24)
    if (buf.length === 24 && buf.toString('ascii', 1, 4) === 'PNG') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
  } catch {
    /* 读不到就返回 0 */
  }
  return { width: 0, height: 0 }
}

let running = false
let activeController: AbortController | null = null
let activeStage: AiUpscaleProgress['stage'] | '' = ''

/** 取消当前正在下载/解压/推理的 AI 超分任务；没有任务时返回 false */
export function cancelAiUpscale(): boolean {
  if (!activeController) return false
  activeController.abort()
  return true
}

/** 正在运行的任务阶段，给重复点击时的人话提示用 */
function runningText(): string {
  if (activeStage === 'downloading') return 'AI 模型正在下载中，请稍候或取消后再试'
  if (activeStage === 'extracting') return 'AI 模型正在解压中，请稍候或取消后再试'
  if (activeStage === 'processing') return 'AI 超分正在处理当前帧，请稍候或取消后再试'
  return '已有 AI 超分任务在运行，请稍候当前任务完成'
}

/**
 * 对一张当前帧做 AI 超分。
 * @param model 使用的模型
 * @param dataUrl 渲染层从视频截下来的 PNG data URL
 */
export async function runAiUpscale(
  model: AiUpscaleModel,
  dataUrl: string,
  onProgress: (p: AiUpscaleProgress) => void
): Promise<AiUpscaleResult> {
  if (!TOOLS[model]) return { ok: false, error: '未知的 AI 超分模型' }
  if (running) return { ok: false, error: runningText() }
  const m = /^data:image\/png;base64,(.+)$/s.exec(dataUrl || '')
  if (!m) return { ok: false, error: '没有拿到当前画面' }

  running = true
  const ctl = new AbortController()
  activeController = ctl
  activeStage = 'downloading'
  const emit = (p: AiUpscaleProgress): void => {
    activeStage = p.stage
    if (!ctl.signal.aborted) onProgress(p)
  }
  const work = path.join(app.getPath('temp'), `smx-ai-frame-${Date.now()}`)
  let outFile = ''
  try {
    const exe = await ensureAiTool(model, emit, ctl.signal)
    if (ctl.signal.aborted) throw new Error('已取消')
    mkdirSync(work, { recursive: true })
    const input = path.join(work, 'input.png')
    const outputDir = aiUpscaleOutDir()
    mkdirSync(outputDir, { recursive: true })
    const stamp = new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\..+$/, '')
      .replace('T', '-')
    outFile = path.join(outputDir, `${model}-${stamp}.png`)
    writeFileSync(input, Buffer.from(m[1], 'base64'))

    emit({
      model,
      stage: 'processing',
      percent: -1,
      text: `${NAME[model]} 正在超分当前帧，可能需要几十秒，请稍候…`
    })

    const started = Date.now()
    const cwd = toolDir(model)
    try {
      if (model === 'realcugan') {
        // -s 2 两倍放大，-n 2 两级降噪，-m models-se 使用保留的标准模型目录
        await runFile(
          exe,
          ['-i', input, '-o', outFile, '-s', '2', '-n', '2', '-m', 'models-se', '-f', 'png'],
          { cwd, timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, signal: ctl.signal }
        )
      } else {
        // realesrgan-x4plus 是固定 4 倍模型，必须传 -s 4 才正确。
        // 注意：这个 2022 版 ncnn 工具如果用 -s 2 / -s 3，会把输出切成几块随机拼错
        // （官方 issue #37），所以这里先让它原生放大 4 倍，再用 Chromium 自带的高质量缩放降回 2 倍。
        const raw4x = path.join(work, 'realesrgan-4x.png')
        await runFile(
          exe,
          ['-i', input, '-o', raw4x, '-s', '4', '-n', 'realesrgan-x4plus', '-m', 'models', '-f', 'png'],
          { cwd, timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, signal: ctl.signal }
        )
        if (ctl.signal.aborted) throw new Error('已取消')
        const src = pngSize(input)
        if (!src.width || !src.height) throw new Error('读取输入画面尺寸失败')
        const im = nativeImage.createFromPath(raw4x)
        if (im.isEmpty()) throw new Error('读取 Real-ESRGAN 输出图片失败')
        // 目标固定为 2 倍：1080p → 3840×2160，与 Real-CUGAN 输出尺寸一致
        const out = im.resize({ width: src.width * 2, height: src.height * 2, quality: 'best' })
        writeFileSync(outFile, out.toPNG())
      }
    } catch (e) {
      if (ctl.signal.aborted) throw new Error('已取消')
      const err = e as { stderr?: string; stdout?: string; message?: string; killed?: boolean }
      const detail = `${err.stderr ?? ''}\n${err.stdout ?? ''}`.trim().split(/\r?\n/).slice(-3).join(' ')
      if (err.killed) throw new Error(`${NAME[model]} 处理超时，画面尺寸过大或显卡较慢，可换小窗画面再试`)
      throw new Error(`${NAME[model]} 处理失败${detail ? `：${detail}` : ''}`)
    }

    if (ctl.signal.aborted) throw new Error('已取消')
    if (!existsSync(outFile) || statSync(outFile).size < 16) {
      throw new Error(`${NAME[model]} 没有生成输出图片`)
    }
    const ms = Date.now() - started
    const { width, height } = pngSize(outFile)
    emit({ model, stage: 'done', percent: 100, text: 'AI 超分完成' })
    return { ok: true, path: outFile, url: mediaUrlOf(outFile), width, height, ms }
  } catch (e) {
    if (ctl.signal.aborted) {
      if (outFile) {
        try {
          rmSync(outFile, { force: true })
        } catch {
          /* ignore */
        }
      }
      return { ok: false, canceled: true, error: '已取消' }
    }
    const error = String((e as Error).message ?? e)
    emit({ model, stage: 'error', text: error })
    return { ok: false, error }
  } finally {
    if (activeController === ctl) {
      activeController = null
      activeStage = ''
      running = false
    }
    try {
      rmSync(work, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}