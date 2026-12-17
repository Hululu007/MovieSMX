/*
 * Anime4K v4.0.1 着色器说明（MIT）：
 *   源码来自 https://github.com/bloc97/Anime4K（tag v4.0.1），许可证见同目录 glsl/LICENSE-Anime4K.txt。
 *   这里把 mpv 的 //!HOOK 多 pass 着色器拆成可以在 WebGL2 里顺序执行的 pass，
 *   不改动卷积权重与计算逻辑；/! 开头的元数据在下面的 parseShader 里解析。
 */
import clampSrc from './glsl/Anime4K_Clamp_Highlights.glsl?raw'
import restoreSSrc from './glsl/Anime4K_Restore_CNN_S.glsl?raw'
import restoreMSrc from './glsl/Anime4K_Restore_CNN_M.glsl?raw'
import restoreVLSrc from './glsl/Anime4K_Restore_CNN_VL.glsl?raw'
import upscaleSSrc from './glsl/Anime4K_Upscale_CNN_x2_S.glsl?raw'
import upscaleMSrc from './glsl/Anime4K_Upscale_CNN_x2_M.glsl?raw'

export interface A4kPass {
  desc: string
  hook: string
  binds: string[]
  save: string
  width: string
  height: string
  when: string
  components: number
  body: string
}

export interface A4kBlock {
  passes: A4kPass[]
}

function parseSections(src: string): A4kPass[] {
  const out: A4kPass[] = []
  let cur: A4kPass | null = null
  let body: string[] = []

  const flush = (): void => {
    if (!cur) return
    cur.body = body.join('\n').trim()
    out.push(cur)
    cur = null
    body = []
  }

  for (const rawLine of src.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (line.startsWith('//!DESC')) {
      flush()
      cur = {
        desc: line.slice('//!DESC'.length).trim(),
        hook: 'MAIN',
        binds: [],
        save: '',
        width: '',
        height: '',
        when: '',
        components: 4,
        body: ''
      }
      continue
    }
    if (line.startsWith('//!')) {
      if (!cur) continue
      const meta = line.slice(3).trim()
      const sp = meta.search(/\s/)
      const key = sp < 0 ? meta : meta.slice(0, sp)
      const val = sp < 0 ? '' : meta.slice(sp + 1).trim()
      if (key === 'HOOK') cur.hook = val
      else if (key === 'BIND') cur.binds.push(val)
      else if (key === 'SAVE') cur.save = val
      else if (key === 'WIDTH') cur.width = val
      else if (key === 'HEIGHT') cur.height = val
      else if (key === 'WHEN') cur.when = val
      else if (key === 'COMPONENTS') cur.components = Number(val) || 4
      continue
    }
    if (cur) body.push(line)
  }
  flush()
  return out
}

const clampAll = parseSections(clampSrc)

/** Clamp_Highlights：前两个 pass 从原图统计高光上限，最后一个 pass 在所有增强之后钳制 */
export const CLAMP_STATS: A4kBlock = {
  passes: clampAll.filter((p) => p.hook !== 'PREKERNEL')
}
export const CLAMP_FINAL: A4kPass | null =
  clampAll.find((p) => p.hook === 'PREKERNEL') ?? null

export const RESTORE_S: A4kBlock = { passes: parseSections(restoreSSrc) }
export const RESTORE_M: A4kBlock = { passes: parseSections(restoreMSrc) }
export const RESTORE_VL: A4kBlock = { passes: parseSections(restoreVLSrc) }
export const UPSCALE_S: A4kBlock = { passes: parseSections(upscaleSSrc) }
export const UPSCALE_M: A4kBlock = { passes: parseSections(upscaleMSrc) }

/**
 * 一个 pass 用到的纹理绑定名：HOOKED 归一成 hook 对应的主纹理，
 * 另外保证着色器 body 里真的引用到的 MAIN/HOOKED 一定被列进来。
 */
export function passBindKeys(p: A4kPass): string[] {
  const keys: string[] = []
  const add = (k: string): void => {
    if (!keys.includes(k)) keys.push(k)
  }
  for (const b of p.binds) {
    if (b === 'HOOKED') add(p.hook === 'MAIN' ? 'MAIN' : 'HOOKED')
    else add(b)
  }
  if (p.hook === 'MAIN' && /\bMAIN_(tex|texOff|pos|size|pt|w|h)\b/.test(p.body)) add('MAIN')
  if (p.hook === 'MAIN' && /\bHOOKED_(tex|texOff|pos|size|pt|w|h)\b/.test(p.body)) add('MAIN')
  if (p.hook !== 'MAIN' && /\bHOOKED_(tex|texOff|pos|size|pt|w|h)\b/.test(p.body)) add('HOOKED')
  return keys
}

/** mpv 的 WIDTH/HEIGHT 表达式是逆波兰式（例如 `conv2d_last_tf.w 2 *`） */
export function evalDimExpr(expr: string, dims: Record<string, { w: number; h: number }>): number {
  const resolve = (tok: string): number => {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\.([wh])$/.exec(tok)
    if (m) {
      const d = dims[m[1]]
      if (!d) throw new Error(`缺少尺寸绑定：${m[1]}`)
      return m[2] === 'w' ? d.w : d.h
    }
    const n = Number(tok)
    if (!Number.isFinite(n)) throw new Error(`无法解析尺寸表达式：${expr}`)
    return n
  }
  const toks = expr.trim().split(/\s+/).filter(Boolean)
  if (!toks.length) throw new Error('空的尺寸表达式')
  const stack: number[] = []
  for (const t of toks) {
    if (t === '*' || t === '/' || t === '+' || t === '-') {
      const b = stack.pop()
      const a = stack.pop()
      if (a === undefined || b === undefined) throw new Error(`尺寸表达式不完整：${expr}`)
      stack.push(t === '*' ? a * b : t === '/' ? a / b : t === '+' ? a + b : a - b)
    } else {
      stack.push(resolve(t))
    }
  }
  if (stack.length !== 1 || !Number.isFinite(stack[0])) throw new Error(`尺寸表达式无效：${expr}`)
  return stack[0]
}

/**
 * 把 mpv 风格的 pass 拼成 WebGL2（GLSL ES 3.00）片元着色器。
 * flipMain：输入的主纹理是未经翻转上传的视频帧（第一块 / 统计 pass），
 * 采样时把 Y 翻回来；中间所有 FBO 纹理都按标准 GL 坐标存储。
 */
export function buildPassShader(
  p: A4kPass,
  bindKeys: string[],
  opts: { flipMain: boolean }
): string {
  const samplers = bindKeys.map((k) => `uniform sampler2D a4k_tex_${k};`).join('\n')
  const macros: string[] = []
  for (const k of bindKeys) {
    const flipped = k === 'MAIN' && opts.flipMain
    macros.push(`#define ${k}_pos ${flipped ? 'vec2(A4K_POS.x, 1.0 - A4K_POS.y)' : 'A4K_POS'}`)
    macros.push(`#define ${k}_size (vec2(textureSize(a4k_tex_${k}, 0)))`)
    macros.push(`#define ${k}_pt (1.0 / ${k}_size)`)
    macros.push(`#define ${k}_w (float(textureSize(a4k_tex_${k}, 0).x))`)
    macros.push(`#define ${k}_h (float(textureSize(a4k_tex_${k}, 0).y))`)
    macros.push(`#define ${k}_tex(p) texture(a4k_tex_${k}, p)`)
    macros.push(`#define ${k}_texOff(off) texture(a4k_tex_${k}, ${k}_pos + ((off) * ${k}_pt))`)
    // HOOK MAIN 时，mpv 里 HOOKED 就是 MAIN；有些 pass 写 BIND HOOKED，body 里用 MAIN_* 或反过来。
    if (k === 'MAIN') {
      macros.push('#define HOOKED_pos MAIN_pos')
      macros.push('#define HOOKED_size MAIN_size')
      macros.push('#define HOOKED_pt MAIN_pt')
      macros.push('#define HOOKED_w MAIN_w')
      macros.push('#define HOOKED_h MAIN_h')
      macros.push('#define HOOKED_tex(p) MAIN_tex(p)')
      macros.push('#define HOOKED_texOff(off) MAIN_texOff(off)')
    }
  }
  return `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform vec2 u_outSize;
${samplers}
out vec4 a4k_out;
#define A4K_POS (gl_FragCoord.xy / u_outSize)
${macros.join('\n')}
${p.body}
void main() {
  a4k_out = hook();
}
`
}