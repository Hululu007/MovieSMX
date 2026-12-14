import { net, safeStorage } from 'electron'
import type { AiChatResult, AiConfig, AiToolCall, AiTurn } from '@shared/types'
import { JsonFile } from './store'

/**
 * AI 搜剧的主进程侧：只管两件事
 * 1) 把用户的 key 加密存好，界面永远拿不到明文
 * 2) 代发 OpenAI 兼容请求（走 Electron 的 net，能吃到系统代理）
 * 真正的工具执行在渲染层做，那边才有站点搜索、下载队列这些现成能力。
 */

interface AiStore {
  baseUrl: string
  model: string
  /** enc:xxx = safeStorage 加密；raw:xxx = 系统没有加密能力时的兜底 */
  key: string
}

const DEFAULT_BASE = 'https://api.deepseek.com'
/** 实测这个 Key 的 /models 返回 deepseek-flash / deepseek-v4-pro，拿不到 chat 系列 */
const DEFAULT_MODEL = 'deepseek-flash'

const store = new JsonFile<AiStore>('ai.json', { baseUrl: DEFAULT_BASE, model: DEFAULT_MODEL, key: '' })

function encKey(plain: string): string {
  if (!plain) return ''
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return 'enc:' + safeStorage.encryptString(plain).toString('base64')
    }
  } catch {
    /* 密钥环不可用就走兜底 */
  }
  return 'raw:' + Buffer.from(plain, 'utf8').toString('base64')
}

function decKey(raw: string): string {
  if (!raw) return ''
  try {
    if (raw.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(raw.slice(4), 'base64'))
    if (raw.startsWith('raw:')) return Buffer.from(raw.slice(4), 'base64').toString('utf8')
  } catch {
    return ''
  }
  return ''
}

/** 用户可能填 https://api.deepseek.com 也可能填 .../v1，统一补成 base 之后直接拼 /chat/completions */
function normalizeBase(input: string): string {
  let url = (input || DEFAULT_BASE).trim().replace(/\s+/g, '')
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url
  url = url.replace(/\/+$/, '')
  // 用户把完整端点粘进来的情况，往回退到 base
  url = url.replace(/\/chat\/completions$/i, '')
  if (!/\/v\d+$/i.test(url)) url += '/v1'
  return url
}

function hint(plain: string): string {
  if (!plain) return ''
  return plain.length <= 8 ? '****' : `${plain.slice(0, 4)}…${plain.slice(-4)}`
}

export function getAiConfig(): AiConfig {
  const s = store.get()
  const plain = decKey(s.key)
  return {
    baseUrl: s.baseUrl || DEFAULT_BASE,
    model: s.model || DEFAULT_MODEL,
    hasKey: !!plain,
    keyHint: hint(plain)
  }
}

export function setAiConfig(patch: { baseUrl?: string; model?: string; apiKey?: string }): AiConfig {
  store.update((cur) => {
    const next: AiStore = { ...cur }
    if (typeof patch.baseUrl === 'string') next.baseUrl = normalizeBase(patch.baseUrl)
    if (typeof patch.model === 'string' && patch.model.trim()) next.model = patch.model.trim()
    // 传空字符串表示清掉 key；传 undefined 表示不动
    if (typeof patch.apiKey === 'string') {
      const k = patch.apiKey.trim()
      next.key = k ? encKey(k) : ''
    }
    return next
  })
  return getAiConfig()
}

async function postJson(
  url: string,
  body: unknown,
  key: string,
  timeoutMs: number
): Promise<{ ok: boolean; data?: unknown; error?: string; status?: number }> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await net.fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${key}`
      },
      body: JSON.stringify(body),
      signal: ac.signal
    })
    const text = await res.text()
    if (!res.ok) {
      let msg = text.slice(0, 300)
      try {
        const j = JSON.parse(text) as { error?: { message?: string } }
        if (j.error?.message) msg = j.error.message
      } catch {
        /* 保持原文 */
      }
      return { ok: false, error: `HTTP ${res.status}：${msg}`, status: res.status }
    }
    try {
      return { ok: true, data: JSON.parse(text) as unknown, status: res.status }
    } catch {
      return { ok: false, error: '接口返回的不是 JSON', status: res.status }
    }
  } catch (err) {
    const e = err as Error
    const msg = e.name === 'AbortError' ? '请求超时' : e.message || '请求失败'
    return { ok: false, error: msg }
  } finally {
    clearTimeout(timer)
  }
}

export async function aiModels(): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const s = store.get()
  const key = decKey(s.key)
  if (!key) return { ok: false, models: [], error: '还没填 API Key' }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 20000)
  try {
    const res = await net.fetch(`${normalizeBase(s.baseUrl)}/models`, {
      headers: { authorization: `Bearer ${key}` },
      signal: ac.signal
    })
    const text = await res.text()
    if (!res.ok) return { ok: false, models: [], error: `HTTP ${res.status}：${text.slice(0, 200)}` }
    const j = JSON.parse(text) as { data?: { id?: string }[] }
    const models = (j.data ?? []).map((m) => m.id ?? '').filter(Boolean).sort()
    return { ok: true, models }
  } catch (err) {
    const e = err as Error
    return { ok: false, models: [], error: e.name === 'AbortError' ? '请求超时' : e.message }
  } finally {
    clearTimeout(timer)
  }
}

/** 把模型返回的 tool_calls 规整成我们自己好用的结构 */
function readToolCalls(raw: unknown): AiToolCall[] {
  if (!Array.isArray(raw)) return []
  return raw.map((c, i) => {
    const call = c as { id?: string; function?: { name?: string; arguments?: string } }
    return {
      id: call.id || `call_${i}`,
      name: call.function?.name || '',
      args: call.function?.arguments || '{}'
    }
  }).filter((c) => c.name)
}

/**
 * 内部消息格式 → OpenAI 兼容线上格式。
 * 官方的字段名是 tool_calls / tool_call_id，我们自己用的是驼峰，必须在这里翻译，
 * 否则 DeepSeek 会直接 422（missing field `tool_call_id`）。
 */
function toWire(messages: AiTurn[]): unknown[] {
  return messages.map((m) => {
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content || '',
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: c.args || '{}' }
        }))
      }
    }
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId || '', content: m.content }
    }
    return { role: m.role, content: m.content }
  })
}

export async function aiChat(payload: {
  messages: AiTurn[]
  tools?: unknown[]
}): Promise<AiChatResult> {
  const s = store.get()
  const key = decKey(s.key)
  if (!key) return { ok: false, error: '还没填 API Key，去「设置 → AI 搜剧」填一个' }

  const body: Record<string, unknown> = {
    model: s.model || DEFAULT_MODEL,
    messages: toWire(payload.messages),
    temperature: 0.3,
    max_tokens: 1200
  }
  if (payload.tools?.length) {
    body.tools = payload.tools
    body.tool_choice = 'auto'
  }

  const r = await postJson(`${normalizeBase(s.baseUrl)}/chat/completions`, body, key, 120000)
  if (!r.ok) return { ok: false, error: r.error }

  const data = r.data as {
    choices?: { message?: { content?: string | null; tool_calls?: unknown } }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number }
  }
  const msg = data.choices?.[0]?.message
  if (!msg) return { ok: false, error: '模型没有返回内容' }
  return {
    ok: true,
    content: typeof msg.content === 'string' ? msg.content : '',
    toolCalls: readToolCalls(msg.tool_calls),
    usage: {
      prompt: data.usage?.prompt_tokens ?? 0,
      completion: data.usage?.completion_tokens ?? 0
    }
  }
}