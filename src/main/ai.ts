import { net, safeStorage } from 'electron'
import type { AiChatResult, AiConfig, AiConfigPatch, AiProfile, AiToolCall, AiTurn } from '@shared/types'
import { JsonFile } from './store'

/**
 * AI 找片的主进程侧：只管两件事
 * 1) 把用户的 key 加密存好，界面永远拿不到明文
 * 2) 代发 OpenAI 兼容请求（走 Electron 的 net，能吃到系统代理）
 * 真正的工具执行在渲染层做，那边才有站点搜索、下载队列这些现成能力。
 *
 * 51 BYOK 多模型：支持保存多套服务商配置（DeepSeek / OpenAI / 硅基流动 / OpenRouter / 本地 Ollama 等
 * 只要是 OpenAI 兼容接口都行），随时切换当前使用哪一套。
 */

interface AiProfileStore {
  id: string
  name: string
  baseUrl: string
  model: string
  /** enc:xxx = safeStorage 加密；raw:xxx = 系统没有加密能力时的兜底 */
  key: string
}

interface AiStore {
  activeId?: string
  profiles?: AiProfileStore[]
  /** 旧版单配置字段：读取时自动迁移进 profiles */
  baseUrl?: string
  model?: string
  key?: string
}

const DEFAULT_BASE = 'https://api.deepseek.com'
/** 实测这个 Key 的 /models 返回 deepseek-flash / deepseek-v4-pro，拿不到 chat 系列 */
const DEFAULT_MODEL = 'deepseek-flash'

const store = new JsonFile<AiStore>('ai.json', { baseUrl: DEFAULT_BASE, model: DEFAULT_MODEL, key: '' })

function pid(): string {
  return `ai${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
}

function ensureProfiles(): { activeId: string; profiles: AiProfileStore[] } {
  const s = store.get()
  let profiles = Array.isArray(s.profiles) ? s.profiles.filter((p) => p && p.id) : []
  if (!profiles.length) {
    profiles = [
      {
        id: 'default',
        name: '默认',
        baseUrl: s.baseUrl || DEFAULT_BASE,
        model: s.model || DEFAULT_MODEL,
        key: s.key || ''
      }
    ]
    store.update((cur) => ({ ...cur, profiles, activeId: 'default' }))
  }
  let activeId = s.activeId && profiles.some((p) => p.id === s.activeId) ? s.activeId : profiles[0]!.id
  return { activeId, profiles }
}

function activeProfile(): AiProfileStore {
  const { activeId, profiles } = ensureProfiles()
  return profiles.find((p) => p.id === activeId) ?? profiles[0]!
}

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

function profileOut(p: AiProfileStore, activeId: string): AiProfile {
  const plain = decKey(p.key)
  return {
    id: p.id,
    name: p.name || '未命名服务',
    baseUrl: p.baseUrl || DEFAULT_BASE,
    model: p.model || DEFAULT_MODEL,
    hasKey: !!plain,
    keyHint: hint(plain),
    active: p.id === activeId
  }
}

export function getAiConfig(): AiConfig {
  const { activeId, profiles } = ensureProfiles()
  const cur = profiles.find((p) => p.id === activeId) ?? profiles[0]!
  const plain = decKey(cur.key)
  return {
    baseUrl: cur.baseUrl || DEFAULT_BASE,
    model: cur.model || DEFAULT_MODEL,
    hasKey: !!plain,
    keyHint: hint(plain),
    activeId: cur.id,
    profiles: profiles.map((p) => profileOut(p, cur.id))
  }
}

export function setAiConfig(patch: AiConfigPatch): AiConfig {
  const base = ensureProfiles()
  store.update(() => {
    const { activeId, profiles } = base
    let list = [...profiles].map((p) => ({ ...p }))
    let active = activeId
    if (patch.activeId && list.some((p) => p.id === patch.activeId)) {
      active = patch.activeId
    }
    if (patch.add) {
      const id = patch.id?.trim() || pid()
      list.push({
        id,
        name: (patch.name || '').trim() || '新服务',
        baseUrl: normalizeBase(patch.baseUrl || DEFAULT_BASE),
        model: (patch.model || '').trim() || DEFAULT_MODEL,
        key: patch.apiKey ? encKey(patch.apiKey.trim()) : ''
      })
      if (!patch.activeId) active = id
    } else if (patch.remove && patch.id) {
      if (list.length > 1) {
        list = list.filter((p) => p.id !== patch.id)
        if (active === patch.id) active = list[0]!.id
      }
    } else {
      const target = patch.id ? list.find((p) => p.id === patch.id) : list.find((p) => p.id === active)
      if (target) {
        list = list.map((p) => {
          if (p.id !== target.id) return p
          const next: AiProfileStore = { ...p }
          if (typeof patch.name === 'string') next.name = patch.name.trim() || next.name
          if (typeof patch.baseUrl === 'string') next.baseUrl = normalizeBase(patch.baseUrl)
          if (typeof patch.model === 'string' && patch.model.trim()) next.model = patch.model.trim()
          // 传空字符串表示清掉 key；传 undefined 表示不动
          if (typeof patch.apiKey === 'string') {
            const k = patch.apiKey.trim()
            next.key = k ? encKey(k) : ''
          }
          return next
        })
      }
    }
    const curActive = list.find((p) => p.id === active) ?? list[0]!
    // 顺带把旧版单配置字段同步成当前激活项，降级回旧版也能继续用
    return {
      activeId: curActive.id,
      profiles: list,
      baseUrl: curActive.baseUrl,
      model: curActive.model,
      key: curActive.key
    }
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
  const s = activeProfile()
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
  const s = activeProfile()
  const key = decKey(s.key)
  if (!key) return { ok: false, error: '还没填 API Key，去「设置 → AI 找片」填一个' }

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