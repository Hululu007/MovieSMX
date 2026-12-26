import type Artplayer from 'artplayer'
import type { UpscaleTier } from '@shared/types'
import {
  CLAMP_FINAL,
  CLAMP_STATS,
  RESTORE_S,
  RESTORE_VL,
  UPSCALE_M,
  UPSCALE_S,
  buildPassShader,
  evalDimExpr,
  passBindKeys,
  type A4kBlock,
  type A4kPass
} from './shaders'
import { FSR1_EASU_FRAG, FSR1_RCAS_FRAG } from './fsr1'

interface Tex {
  tex: WebGLTexture
  w: number
  h: number
}

interface CompiledPass {
  meta: A4kPass
  program: WebGLProgram
  bindKeys: string[]
  uOutSize: WebGLUniformLocation | null
  samplers: Map<string, WebGLUniformLocation | null>
}

interface CompiledBlock {
  passes: CompiledPass[]
  /** 每个中间纹理最后一次被后续 pass 引用的下标；到这儿就能回收到池子里 */
  lastUse: Map<string, number>
}

interface FsrProgram {
  program: WebGLProgram
  uTex: WebGLUniformLocation | null
  uInSize: WebGLUniformLocation | null
  uOutSize: WebGLUniformLocation | null
}

/** FSR 1 的两步管线：EASU 放大到目标分辨率，再用 RCAS 做自适应锐化 */
interface FsrPipeline {
  easu: FsrProgram
  rcas: FsrProgram
}

interface CompiledPipeline {
  tier: Exclude<UpscaleTier, 'off'>
  stats: CompiledBlock | null
  /** Anime4K Restore 模型链：按照顺序串行执行，再到 Upscale 模型 */
  restores: CompiledBlock[]
  upscale: CompiledBlock | null
  clampFinal: CompiledPass | null
  blit: { program: WebGLProgram; sampler: WebGLUniformLocation | null }
  /** FSR 1 实时档走这条独立管线，不走 Anime4K 多 pass */
  fsr?: FsrPipeline
}

export interface SetTierHooks {
  onError?: (message: string) => void
  onProgress?: () => void
}

const VERT = `#version 300 es
in vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`

const BLIT_FRAG = `#version 300 es
precision highp float;
uniform sampler2D a4k_tex_MAIN;
uniform vec2 u_outSize;
out vec4 a4k_out;
void main() {
  vec2 uv = gl_FragCoord.xy / u_outSize;
  a4k_out = texture(a4k_tex_MAIN, uv);
}
`

const MAX_UPSCALE_SIDE = 4096

function nextTick(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0))
}

/**
 * 播放页 4K 超分渲染器：
 * 在 Artplayer 的视频上方盖一张 WebGL2 canvas，逐帧把视频纹理送进 Anime4K 多 pass 着色器，
 * 原视频元素仍负责解码、声音、进度与 Artplayer 的交互，切换档位不动播放进度。
 */
export class Anime4kEngine {
  private readonly video: HTMLVideoElement
  private readonly playerEl: HTMLElement | null
  private canvas: HTMLCanvasElement | null = null
  private gl: WebGL2RenderingContext | null = null
  private vao: WebGLVertexArrayObject | null = null
  private fbo: WebGLFramebuffer | null = null
  private sourceTex: (Tex & { raw: true }) | null = null
  private pools = new Map<string, Tex[]>()
  private pipelines = new Map<UpscaleTier, CompiledPipeline>()
  private pipeline: CompiledPipeline | null = null
  private tier: UpscaleTier = 'off'
  private compileSeq = 0
  private hooks: SetTierHooks = {}
  private dead = false
  private failed = false
  private vfcId = 0
  private rafId = 0
  private lastFallbackTime = -1
  private ro: ResizeObserver | null = null
  private mo: MutationObserver | null = null
  private rafRelayout = 0
  private listeners: Array<[EventTarget, string, EventListener]> = []
  private contextLostHandler: ((e: Event) => void) | null = null
  private frameCb: VideoFrameRequestCallback | null = null

  constructor(art: Artplayer) {
    this.video = art.video as HTMLVideoElement
    const tpl = (art as unknown as { template?: { $player?: HTMLElement | null } }).template
    this.playerEl = tpl?.$player ?? null
  }

  get supported(): boolean {
    return Boolean(this.video && this.playerEl)
  }

  /** 切档：off 立即收起；其余档位在后台编译（质量档 pass 很多），完成后热替换 */
  async setTier(tier: UpscaleTier, hooks: SetTierHooks = {}): Promise<void> {
    if (this.dead) return
    this.hooks = hooks
    if (tier === 'off') {
      // 让还在编译的那一档作废，别等它编完又把画面顶回来
      this.compileSeq += 1
      this.tier = 'off'
      this.stopFrames()
      this.detachObservers()
      if (this.canvas) this.canvas.style.display = 'none'
      this.failed = false
      return
    }
    if (!this.supported) throw new Error('播放器还没准备好，稍后再试')
    this.ensureGL()
    const seq = ++this.compileSeq
    let pipeline = this.pipelines.get(tier)
    if (!pipeline) {
      pipeline = await this.compilePipeline(tier, (step) => {
        if (seq !== this.compileSeq || this.dead) return
        hooks.onProgress?.()
        void step
      })
      if (this.dead || seq !== this.compileSeq) return
      this.pipelines.set(tier, pipeline)
    }
    if (this.dead || seq !== this.compileSeq) return
    this.failed = false
    this.tier = tier
    this.pipeline = pipeline
    if (this.canvas) this.canvas.style.display = ''
    this.attachObservers()
    this.layout()
    this.renderOnce()
    this.scheduleFrame()
  }

  destroy(): void {
    if (this.dead) return
    this.dead = true
    this.tier = 'off'
    this.stopFrames()
    this.detachObservers()
    this.clearPools()
    try {
      const gl = this.gl
      if (gl) {
        if (this.sourceTex) gl.deleteTexture(this.sourceTex.tex)
        if (this.fbo) gl.deleteFramebuffer(this.fbo)
        if (this.vao) gl.deleteVertexArray(this.vao)
        for (const p of this.pipelines.values()) {
          for (const b of [p.stats, ...p.restores, p.upscale]) {
            if (!b) continue
            for (const pass of b.passes) gl.deleteProgram(pass.program)
          }
          if (p.clampFinal) gl.deleteProgram(p.clampFinal.program)
          if (p.fsr) this.deleteFsrPrograms(gl, p.fsr)
          gl.deleteProgram(p.blit.program)
        }
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      }
    } catch {
      /* 上下文已经丢了，不用再清 */
    }
    this.pipelines.clear()
    this.canvas?.remove()
    this.canvas = null
    this.gl = null
  }

  private ensureGL(): void {
    if (this.gl) return
    const host = this.playerEl
    if (!host) throw new Error('播放器还没准备好，稍后再试')
    const canvas = document.createElement('canvas')
    canvas.className = 'mx-a4k-canvas'
    canvas.setAttribute('aria-hidden', 'true')
    host.appendChild(canvas)
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    })
    if (!gl) {
      canvas.remove()
      throw new Error('当前显卡不支持画质增强，请关闭该功能')
    }
    // 卷积中间结果里有负数，必须用能存负值的半浮点纹理；RGBA8 会把负值钳成 0，画面会坏
    const floatExt =
      gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')
    if (!floatExt) {
      canvas.remove()
      gl.getExtension('WEBGL_lose_context')?.loseContext()
      throw new Error('当前显卡不支持画质增强所需的渲染格式')
    }
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.BLEND)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.SCISSOR_TEST)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)

    const vao = gl.createVertexArray()
    gl.bindVertexArray(vao)
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)

    const fbo = gl.createFramebuffer()
    if (!fbo) {
      canvas.remove()
      throw new Error('显卡渲染初始化失败，请关闭画质增强')
    }

    const sourceTex = this.createTexture(gl, 2, 2)
    const onLost = (e: Event): void => {
      e.preventDefault()
      this.fail('显卡渲染异常，已切回原画面')
    }
    canvas.addEventListener('webglcontextlost', onLost)
    this.contextLostHandler = onLost

    this.canvas = canvas
    this.gl = gl
    this.vao = vao
    this.fbo = fbo
    this.sourceTex = { tex: sourceTex, w: 2, h: 2, raw: true }
  }

  private createTexture(gl: WebGL2RenderingContext, w: number, h: number): WebGLTexture {
    const tex = gl.createTexture()
    if (!tex) throw new Error('显卡无法创建纹理')
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 0)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null)
    return tex
  }

  private compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
    const sh = gl.createShader(type)
    if (!sh) throw new Error('显卡无法创建着色器')
    gl.shaderSource(sh, src)
    gl.compileShader(sh)
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) ?? '未知着色器错误'
      gl.deleteShader(sh)
      throw new Error(log.trim())
    }
    return sh
  }

  private linkProgram(gl: WebGL2RenderingContext, fragSrc: string): WebGLProgram {
    const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERT)
    let fs: WebGLShader
    try {
      fs = this.compileShader(gl, gl.FRAGMENT_SHADER, fragSrc)
    } catch (e) {
      gl.deleteShader(vs)
      throw e
    }
    const prog = gl.createProgram()
    if (!prog) {
      gl.deleteShader(vs)
      gl.deleteShader(fs)
      throw new Error('显卡无法创建着色器程序')
    }
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.bindAttribLocation(prog, 0, 'a_pos')
    gl.linkProgram(prog)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) ?? '未知链接错误'
      gl.deleteProgram(prog)
      throw new Error(log.trim())
    }
    return prog
  }

  private compilePass(gl: WebGL2RenderingContext, meta: A4kPass, flipMain: boolean): CompiledPass {
    const bindKeys = passBindKeys(meta)
    const frag = buildPassShader(meta, bindKeys, { flipMain })
    const program = this.linkProgram(gl, frag)
    const samplers = new Map<string, WebGLUniformLocation | null>()
    for (const k of bindKeys) samplers.set(k, gl.getUniformLocation(program, `a4k_tex_${k}`))
    return {
      meta,
      program,
      bindKeys,
      uOutSize: gl.getUniformLocation(program, 'u_outSize'),
      samplers
    }
  }

  private async compileBlock(
    gl: WebGL2RenderingContext,
    block: A4kBlock,
    flipMain: boolean,
    shouldStop: () => boolean
  ): Promise<CompiledBlock> {
    const passes: CompiledPass[] = []
    const lastUse = new Map<string, number>()
    for (let i = 0; i < block.passes.length; i++) {
      if (shouldStop()) throw new Error('已取消')
      const meta = block.passes[i]
      passes.push(this.compilePass(gl, meta, flipMain))
      for (const k of passBindKeys(meta)) {
        if (k !== 'MAIN' && k !== 'HOOKED') lastUse.set(k, i)
      }
      if (i > 0 && i % 8 === 0) await nextTick()
    }
    return { passes, lastUse }
  }

  private async compilePipeline(
    tier: Exclude<UpscaleTier, 'off'>,
    _onProgress: (step?: Promise<void>) => void
  ): Promise<CompiledPipeline> {
    const gl = this.gl
    if (!gl) throw new Error('WebGL2 尚未初始化')
    const seq = this.compileSeq
    const shouldStop = (): boolean => this.dead || seq !== this.compileSeq
    let stats: CompiledBlock | null = null
    try {
      // FSR 1 只需编译两个着色器（EASU + RCAS），和 Anime4K 的几十个 pass 完全独立
      if (tier === 'fsr') {
        const easu = this.compileFsrProgram(gl, FSR1_EASU_FRAG)
        const rcas = this.compileFsrProgram(gl, FSR1_RCAS_FRAG)
        const blitProg = this.linkProgram(gl, BLIT_FRAG)
        return {
          tier,
          stats: null,
          restores: [],
          upscale: null,
          clampFinal: null,
          blit: { program: blitProg, sampler: gl.getUniformLocation(blitProg, 'a4k_tex_MAIN') },
          fsr: { easu, rcas }
        }
      }
      stats = await this.compileBlock(gl, CLAMP_STATS, true, shouldStop)
      const restores: CompiledBlock[] = []
      let upscale: CompiledBlock | null = null
      if (tier === 'performance') {
        // 试验链路：只跑轻量 Restore_CNN_S 修复，不做 2× CNN 放大，
        // 输出由 canvas 双线性拉到窗口尺寸
        restores.push(await this.compileBlock(gl, RESTORE_S, true, shouldStop))
      } else if (tier === 'balanced') {
        restores.push(await this.compileBlock(gl, RESTORE_VL, true, shouldStop))
        upscale = await this.compileBlock(gl, UPSCALE_S, false, shouldStop)
      } else {
        restores.push(await this.compileBlock(gl, RESTORE_VL, true, shouldStop))
        upscale = await this.compileBlock(gl, UPSCALE_M, false, shouldStop)
      }
      let clampFinal: CompiledPass | null = null
      if (CLAMP_FINAL) clampFinal = this.compilePass(gl, CLAMP_FINAL, false)
      const blitProg = this.linkProgram(gl, BLIT_FRAG)
      return {
        tier,
        stats,
        restores,
        upscale,
        clampFinal,
        blit: { program: blitProg, sampler: gl.getUniformLocation(blitProg, 'a4k_tex_MAIN') }
      }
    } catch (e) {
      // 清掉这轮已经编译出来的程序，别漏显存
      const msg = e instanceof Error ? e.message : String(e)
      if (msg === '已取消') throw e
      console.error('[anime4k] 编译失败:', msg)
      throw new Error('当前显卡或驱动不支持这个档位，请换低一档或关闭')
    }
  }

  /** 链接一个 FSR 1 着色器并缓存常用 uniform 位置 */
  private compileFsrProgram(gl: WebGL2RenderingContext, fragSrc: string): FsrProgram {
    const program = this.linkProgram(gl, fragSrc)
    return {
      program,
      uTex: gl.getUniformLocation(program, 'u_tex'),
      uInSize: gl.getUniformLocation(program, 'u_inSize'),
      uOutSize: gl.getUniformLocation(program, 'u_outSize')
    }
  }

  /** 释放 FSR 管线时用（destroy 里统一清掉 pipeline.fsr） */
  private deleteFsrPrograms(gl: WebGL2RenderingContext, fsr: FsrPipeline): void {
    gl.deleteProgram(fsr.easu.program)
    gl.deleteProgram(fsr.rcas.program)
  }

  private scheduleLayout(): void {
    if (this.dead || this.tier === 'off' || this.failed) return
    if (this.rafRelayout) return
    this.rafRelayout = window.requestAnimationFrame(() => {
      this.rafRelayout = 0
      if (this.dead || this.tier === 'off' || this.failed) return
      this.layout()
      this.renderOnce()
    })
  }

  private attachObservers(): void {
    if (!this.video || !this.playerEl || this.ro) return
    const onFrameEvent = (): void => {
      this.scheduleLayout()
    }
    const events = ['loadedmetadata', 'loadeddata', 'canplay', 'seeked', 'resize', 'emptied']
    for (const ev of events) {
      const fn = (): void => onFrameEvent()
      this.video.addEventListener(ev, fn)
      this.listeners.push([this.video, ev, fn])
    }
    const onPlay = (): void => {
      this.scheduleFrame()
    }
    this.video.addEventListener('play', onPlay)
    this.listeners.push([this.video, 'play', onPlay])
    const onTimeUpdate = (): void => {
      // 个别片源在暂停/起播瞬间 rVFC 不回调，用 timeupdate 兜一下当前帧
      if (this.video.paused) this.renderOnce()
    }
    this.video.addEventListener('timeupdate', onTimeUpdate)
    this.listeners.push([this.video, 'timeupdate', onTimeUpdate])

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        this.scheduleLayout()
      })
      this.ro.observe(this.playerEl)
      this.ro.observe(this.video)
    }
    /*
     * 画面下移 / 进出全屏时，video 的尺寸可能不变、只是位置变了
     * （例如 16:9 全屏里给顶部弹幕让出一条带，video 高度刚好不变），
     * ResizeObserver 不会响；单靠它会让 canvas 停在旧位置，和真正画面错开成重影。
     * 所以再盯住 playerEl / video 的 class 与 style（--mx-band、.mx-shift 都走这里），
     * 以及浏览器全屏状态变化，统一等下一帧按最终几何重新贴一次。
     */
    if (typeof MutationObserver !== 'undefined') {
      this.mo = new MutationObserver(() => this.scheduleLayout())
      this.mo.observe(this.playerEl, { attributes: true, attributeFilter: ['class', 'style'] })
      this.mo.observe(this.video, { attributes: true, attributeFilter: ['class', 'style'] })
    }
    const onFs = (): void => {
      this.scheduleLayout()
      window.setTimeout(() => this.scheduleLayout(), 80)
    }
    for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) {
      document.addEventListener(ev, onFs)
      this.listeners.push([document, ev, onFs])
    }
  }

  private detachObservers(): void {
    for (const [target, ev, fn] of this.listeners) target.removeEventListener(ev, fn)
    this.listeners = []
    this.ro?.disconnect()
    this.ro = null
    this.mo?.disconnect()
    this.mo = null
    if (this.rafRelayout) {
      window.cancelAnimationFrame(this.rafRelayout)
      this.rafRelayout = 0
    }
    if (this.canvas && this.contextLostHandler) {
      this.canvas.removeEventListener('webglcontextlost', this.contextLostHandler)
    }
    this.contextLostHandler = null
  }

  private stopFrames(): void {
    const v = this.video as HTMLVideoElement & {
      cancelVideoFrameCallback?: (id: number) => void
    }
    if (this.vfcId && typeof v.cancelVideoFrameCallback === 'function') {
      try {
        v.cancelVideoFrameCallback(this.vfcId)
      } catch {
        /* ignore */
      }
    }
    this.vfcId = 0
    if (this.rafId) window.cancelAnimationFrame(this.rafId)
    this.rafId = 0
  }

  private scheduleFrame(): void {
    if (this.dead || this.tier === 'off' || this.failed) return
    const v = this.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: VideoFrameRequestCallback) => number
    }
    if (this.vfcId) return
    if (typeof v.requestVideoFrameCallback === 'function') {
      this.frameCb = () => {
        this.vfcId = 0
        if (this.dead || this.tier === 'off' || this.failed) return
        this.renderOnce()
        if (v.paused) return
        this.scheduleFrame()
      }
      this.vfcId = v.requestVideoFrameCallback(this.frameCb)
      return
    }
    // 没有 rVFC 的环境：逐帧检查 currentTime，画面没动就不重跑着色器
    const tick = (): void => {
      this.rafId = 0
      if (this.dead || this.tier === 'off' || this.failed) return
      if (this.video.paused) return
      if (this.video.currentTime !== this.lastFallbackTime) {
        this.lastFallbackTime = this.video.currentTime
        this.renderOnce()
      }
      this.rafId = window.requestAnimationFrame(tick)
    }
    this.rafId = window.requestAnimationFrame(tick)
  }

  private layout(): void {
    const canvas = this.canvas
    const host = this.playerEl
    const v = this.video
    if (!canvas || !host || !v) return
    if (this.tier === 'off' || this.failed) {
      canvas.style.display = 'none'
      return
    }
    const vw = v.videoWidth
    const vh = v.videoHeight
    const vr = v.getBoundingClientRect()
    const hr = host.getBoundingClientRect()
    if (!vw || !vh || vr.width < 2 || vr.height < 2 || hr.width < 2 || hr.height < 2) {
      canvas.style.display = 'none'
      return
    }
    /*
     * FSR 画布必须跟 <video> 当前实际的 object-fit 对齐：
     * - fill（拉伸铺满）：画布直接铺满整个 video 盒子，超分画面才会真正拉伸；
     * - cover（裁剪铺满）：画布按源比例放大到盖住盒子，再用 clip-path 裁回 video 区域；
     * - 其余（保持比例）：按 contain 盖住真正有画面的那块。
     * 之前一律按 contain 算，于是选拉伸后 <video> 已经变宽，FSR 画布还停在原始比例，
     * 看起来就像原画面外面另补了一圈小画面。
     */
    let fit = 'contain'
    try {
      fit = window.getComputedStyle(v).objectFit || 'contain'
    } catch {
      /* 读取失败按 contain 兜底 */
    }
    let cw: number
    let ch: number
    let left: number
    let top: number
    let clipPath = ''
    if (fit === 'fill') {
      cw = vr.width
      ch = vr.height
      left = vr.left - hr.left
      top = vr.top - hr.top
    } else {
      const scale =
        fit === 'cover'
          ? Math.max(vr.width / vw, vr.height / vh)
          : Math.min(vr.width / vw, vr.height / vh)
      cw = vw * scale
      ch = vh * scale
      left = vr.left - hr.left + (vr.width - cw) / 2
      top = vr.top - hr.top + (vr.height - ch) / 2
      if (fit === 'cover') {
        const vLeft = vr.left - hr.left
        const vTop = vr.top - hr.top
        const insetTop = Math.max(0, vTop - top)
        const insetLeft = Math.max(0, vLeft - left)
        const insetRight = Math.max(0, left + cw - (vLeft + vr.width))
        const insetBottom = Math.max(0, top + ch - (vTop + vr.height))
        clipPath = `inset(${insetTop}px ${insetRight}px ${insetBottom}px ${insetLeft}px)`
      }
    }
    canvas.style.display = ''
    canvas.style.left = `${left}px`
    canvas.style.top = `${top}px`
    canvas.style.width = `${cw}px`
    canvas.style.height = `${ch}px`
    canvas.style.clipPath = clipPath
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const pw = Math.max(2, Math.round(cw * dpr))
    const ph = Math.max(2, Math.round(ch * dpr))
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw
      canvas.height = ph
    }
  }

  private acquire(w: number, h: number): Tex {
    const gl = this.gl
    if (!gl) throw new Error('WebGL2 尚未初始化')
    const key = `${w}x${h}`
    const list = this.pools.get(key)
    const reuse = list?.pop()
    if (reuse) return reuse
    const tex = this.createTexture(gl, w, h)
    return { tex, w, h }
  }

  private release(t: Tex | null | undefined): void {
    if (!t || !this.gl) return
    if (this.sourceTex && t.tex === this.sourceTex.tex) return
    const key = `${t.w}x${t.h}`
    const list = this.pools.get(key) ?? []
    list.push(t)
    this.pools.set(key, list)
  }

  private clearPools(): void {
    const gl = this.gl
    if (!gl) {
      this.pools.clear()
      return
    }
    for (const list of this.pools.values()) for (const t of list) gl.deleteTexture(t.tex)
    this.pools.clear()
  }

  private drawPass(
    pass: CompiledPass,
    inputs: Map<string, Tex>,
    outW: number,
    outH: number,
    target: Tex | null
  ): void {
    const gl = this.gl
    const canvas = this.canvas
    if (!gl || !canvas) return
    for (const k of pass.bindKeys) {
      if (!inputs.has(k)) throw new Error(`缺少着色器输入纹理：${k}`)
    }
    gl.useProgram(pass.program)
    gl.bindVertexArray(this.vao)
    if (target) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.tex, 0)
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    }
    gl.viewport(0, 0, outW, outH)
    if (pass.uOutSize) gl.uniform2f(pass.uOutSize, outW, outH)
    let unit = 0
    for (const k of pass.bindKeys) {
      const t = inputs.get(k)!
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, t.tex)
      const loc = pass.samplers.get(k)
      if (loc) gl.uniform1i(loc, unit)
      unit += 1
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  private runBlock(block: CompiledBlock, input: Tex): Tex {
    const named = new Map<string, Tex>()
    let lastOut: Tex | null = null
    for (let i = 0; i < block.passes.length; i++) {
      const pass = block.passes[i]
      const meta = pass.meta
      const inputs = new Map<string, Tex>()
      const dims: Record<string, { w: number; h: number }> = {
        MAIN: { w: input.w, h: input.h }
      }
      for (const [k, t] of named) dims[k] = { w: t.w, h: t.h }
      for (const k of pass.bindKeys) {
        if (k === 'MAIN') {
          inputs.set(k, input)
        } else if (k === 'HOOKED') {
          // 这里只处理 hook === MAIN 的 pass；HOOKED 已在 passBindKeys 里归一成 MAIN
          inputs.set(k, input)
        } else {
          const t = named.get(k)
          if (!t) throw new Error(`缺少着色器输入纹理：${k}`)
          inputs.set(k, t)
        }
      }
      const owRaw = meta.width ? evalDimExpr(meta.width, dims) : input.w
      const ohRaw = meta.height ? evalDimExpr(meta.height, dims) : input.h
      const maxSide = this.maxTextureSide()
      const ow = Math.max(1, Math.min(maxSide, Math.round(owRaw)))
      const oh = Math.max(1, Math.min(maxSide, Math.round(ohRaw)))
      const out = this.acquire(ow, oh)
      this.drawPass(pass, inputs, ow, oh, out)

      if (meta.save === 'MAIN') {
        lastOut = out
      } else {
        const old = named.get(meta.save)
        named.set(meta.save, out)
        if (old && old !== out) this.release(old)
      }
      lastOut = out

      // 回收这一 pass 之后不再会被用到的中间纹理
      for (const [k, t] of [...named.entries()]) {
        const lu = block.lastUse.get(k)
        if (lu !== undefined && lu <= i && t !== lastOut) {
          named.delete(k)
          this.release(t)
        }
      }
    }
    // 块结束时，除了作为返回值的那张，其余中间纹理全部回池
    for (const [k, t] of named) {
      if (t !== lastOut) {
        named.delete(k)
        this.release(t)
      }
    }
    if (!lastOut) throw new Error('着色器没有输出纹理')
    return lastOut
  }

  private maxTextureSide(): number {
    const gl = this.gl
    if (!gl) return MAX_UPSCALE_SIDE
    return Math.max(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number)
  }

  private uploadSource(): Tex | null {
    const gl = this.gl
    const v = this.video
    if (!gl || !this.sourceTex) return null
    const sw = v.videoWidth
    const sh = v.videoHeight
    if (!sw || !sh || v.readyState < 2) return null
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex.tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, v)
    this.sourceTex.w = sw
    this.sourceTex.h = sh
    return this.sourceTex
  }

  private renderOnce(): void {
    if (this.dead || this.failed || this.tier === 'off' || !this.pipeline) return
    const gl = this.gl
    const canvas = this.canvas
    if (!gl || !canvas || !canvas.width || !canvas.height) return
    if (canvas.style.display === 'none') this.layout()
    if (canvas.style.display === 'none') return

    let source: Tex | null = null
    try {
      source = this.uploadSource()
    } catch (e) {
      const name = (e as DOMException)?.name
      if (name === 'SecurityError') {
        this.fail('这个片源无法进行画质增强，已保持原画面（可换片源再试）')
      } else {
        this.fail(`读取当前画面失败，已保持原画面：${(e as Error)?.message ?? e}`)
      }
      return
    }
    if (!source) return

    const p = this.pipeline
    const srcW = source.w
    const srcH = source.h

    try {
      // FSR 1：源帧 → EASU 放大 → RCAS 锐化 → blit 到 canvas
      if (p.fsr) {
        this.renderFsr(p.fsr, p.blit, source, srcW, srcH)
        return
      }
      let statsTex: Tex | null = null
      if (p.stats) statsTex = this.runBlock(p.stats, source)

      let main: Tex = source
      let upscaleOk = true
      if (p.upscale) {
        const cap = Math.min(MAX_UPSCALE_SIDE, this.maxTextureSide())
        upscaleOk = srcW * 2 <= cap && srcH * 2 <= cap
      }
      // 先按档位依次跑 Restore CNN（修复/锐化），再跑 Upscale CNN
      const blocks: Array<CompiledBlock | null> = [...p.restores, p.upscale]
      for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i]
        if (!block) continue
        // 最后一个块是 Upscale 时，源尺寸 ×2 超过上限就跳过，避免爆显存
        if (i === blocks.length - 1 && p.upscale && !upscaleOk) continue
        const next = this.runBlock(block, main)
        if (main !== source) this.release(main)
        main = next
      }

      // 最后一步直接画到 canvas
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, canvas.width, canvas.height)
      if (p.clampFinal && statsTex) {
        this.drawPass(
          p.clampFinal,
          new Map<string, Tex>([
            ['HOOKED', main],
            ['STATSMAX', statsTex]
          ]),
          canvas.width,
          canvas.height,
          null
        )
      } else {
        gl.useProgram(p.blit.program)
        gl.bindVertexArray(this.vao)
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, main.tex)
        if (p.blit.sampler) gl.uniform1i(p.blit.sampler, 0)
        const u = gl.getUniformLocation(p.blit.program, 'u_outSize')
        if (u) gl.uniform2f(u, canvas.width, canvas.height)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      if (main !== source) this.release(main)
      if (statsTex && statsTex !== source) this.release(statsTex)
    } catch (e) {
      this.fail(`画面增强处理失败，已保持原画面：${(e as Error)?.message ?? e}`)
    }
  }

  /**
   * FSR 1 渲染一帧：
   *   1) 计算目标分辨率：至少保持源尺寸，窗口放大时跟着窗口走，但不超过 4096 和显卡纹理上限；
   *   2) EASU 把源帧自适应放大到目标分辨率，写入半浮点中间纹理；
   *   3) RCAS 在目标分辨率上做对比度自适应锐化，写入第二张中间纹理；
   *   4) 用公共 blit 着色器把结果贴到 canvas。
   * 两张中间纹理都从对象池借还，分辨率变化时也能复用。
   */
  private renderFsr(
    fsr: FsrPipeline,
    blit: CompiledPipeline['blit'],
    source: Tex,
    srcW: number,
    srcH: number
  ): void {
    const gl = this.gl
    const canvas = this.canvas
    if (!gl || !canvas) return

    const cap = Math.min(MAX_UPSCALE_SIDE, this.maxTextureSide())
    // 窗口比源视频大才放大，窗口小的时候保持源分辨率（避免不必要的下采样闪烁）
    let scale = Math.max(1, canvas.width / srcW, canvas.height / srcH)
    let tw = Math.round(srcW * scale)
    let th = Math.round(srcH * scale)
    if (tw > cap) {
      scale = cap / srcW
      tw = cap
      th = Math.max(2, Math.round(srcH * scale))
    }
    if (th > cap) {
      scale = cap / srcH
      th = cap
      tw = Math.max(2, Math.round(srcW * scale))
    }
    tw = Math.max(2, tw)
    th = Math.max(2, th)

    const easuTex = this.acquire(tw, th)
    const rcasTex = this.acquire(tw, th)
    try {
      gl.bindVertexArray(this.vao)

      // 第一步：EASU —— 源帧放大到 tw×th
      gl.useProgram(fsr.easu.program)
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, easuTex.tex, 0)
      gl.viewport(0, 0, tw, th)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, source.tex)
      if (fsr.easu.uTex) gl.uniform1i(fsr.easu.uTex, 0)
      if (fsr.easu.uInSize) gl.uniform2f(fsr.easu.uInSize, srcW, srcH)
      if (fsr.easu.uOutSize) gl.uniform2f(fsr.easu.uOutSize, tw, th)
      gl.drawArrays(gl.TRIANGLES, 0, 3)

      // 第二步：RCAS —— 对 EASU 的输出做自适应锐化（不改变分辨率）
      gl.useProgram(fsr.rcas.program)
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rcasTex.tex, 0)
      gl.viewport(0, 0, tw, th)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, easuTex.tex)
      if (fsr.rcas.uTex) gl.uniform1i(fsr.rcas.uTex, 0)
      if (fsr.rcas.uOutSize) gl.uniform2f(fsr.rcas.uOutSize, tw, th)
      gl.drawArrays(gl.TRIANGLES, 0, 3)

      // 第三步：贴到 canvas（窗口宽度不是整数倍时由 GPU 双线性缩放一下）
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.useProgram(blit.program)
      gl.bindVertexArray(this.vao)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, rcasTex.tex)
      if (blit.sampler) gl.uniform1i(blit.sampler, 0)
      const u = gl.getUniformLocation(blit.program, 'u_outSize')
      if (u) gl.uniform2f(u, canvas.width, canvas.height)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    } finally {
      this.release(easuTex)
      this.release(rcasTex)
    }
  }

  private fail(message: string): void {
    if (this.failed) return
    this.failed = true
    this.stopFrames()
    this.detachObservers()
    if (this.canvas) this.canvas.style.display = 'none'
    console.error('[anime4k]', message)
    this.hooks.onError?.(message)
  }
}