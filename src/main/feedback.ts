import { app } from 'electron'
import { arch, platform, release } from 'node:os'
import type { FeedbackInput, FeedbackKind, FeedbackResult } from '@shared/types'

/**
 * 软件意见反馈：提交到 sunmanxu.cn 的自建接口，由网站服务端存到 feedback.json。
 * 只上传反馈内容、选填的联系方式和定位问题所需的环境信息，不碰任何账号数据。
 */

const ENDPOINT = process.env.SMX_FEEDBACK_URL || 'https://sunmanxu.cn/api/feedback'

function cleanText(raw: unknown, max: number): string {
  return String(raw ?? '')
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, max)
}

function platformLabel(): string {
  const p = platform()
  return `${p} ${release()}`.trim()
}

export async function submitFeedback(input: FeedbackInput): Promise<FeedbackResult> {
  const kind: FeedbackKind =
    input?.kind === 'bug' || input?.kind === 'feature' || input?.kind === 'other'
      ? input.kind
      : 'other'
  const content = cleanText(input?.content, 3000)
  if (content.length < 2) return { ok: false, error: '反馈内容太短，至少写两个字' }
  const contact = cleanText(input?.contact, 120)
  const body = {
    kind,
    content,
    contact,
    app: 'MovieSMX',
    version: app.getVersion(),
    platform: platformLabel(),
    arch: arch()
  }

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 15000)
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': `MovieSMX/${app.getVersion()}`
      },
      body: JSON.stringify(body),
      signal: ctrl.signal
    })
    let data: { ok?: boolean; id?: string; error?: string } | null = null
    try {
      data = (await res.json()) as { ok?: boolean; id?: string; error?: string }
    } catch {
      /* 非 JSON 响应按 HTTP 状态报错 */
    }
    if (res.ok && data?.ok) return { ok: true, id: data.id }
    return {
      ok: false,
      error: data?.error || (res.ok ? '反馈服务器没有返回确认' : `反馈服务器返回 ${res.status}`)
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (/abort/i.test(msg)) return { ok: false, error: '提交超时了，检查网络后再试' }
    return { ok: false, error: '连不上反馈服务器，检查网络后再试' }
  } finally {
    clearTimeout(timer)
  }
}