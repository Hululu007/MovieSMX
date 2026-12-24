import { useCallback, useEffect, useState } from 'react'
import type { AiConfig } from '@shared/types'
import { Icon } from '@/components/Icon'

const PRESETS: { name: string; baseUrl: string; model: string }[] = [
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  { name: 'OpenAI', baseUrl: 'https://api.openai.com', model: 'gpt-4o-mini' },
  { name: '硅基流动', baseUrl: 'https://api.siliconflow.cn', model: 'Qwen/Qwen2.5-7B-Instruct' },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', model: 'openai/gpt-4o-mini' },
  { name: '本地 Ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b' }
]

/** E51 BYOK 多模型：保存多套 OpenAI 兼容服务商，随时切换当前用哪一套 */
export function AiPanel(): JSX.Element {
  const [cfg, setCfg] = useState<AiConfig | null>(null)
  const [adding, setAdding] = useState(false)
  const [editId, setEditId] = useState('')
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com')
  const [model, setModel] = useState('deepseek-chat')
  const [apiKey, setApiKey] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const [models, setModels] = useState<string[]>([])

  const fill = useCallback((c: AiConfig, id?: string) => {
    setCfg(c)
    const p = c.profiles?.find((x) => x.id === id) ?? c.profiles?.find((x) => x.id === c.activeId)
    if (p) {
      setEditId(p.id)
      setName(p.name)
      setBaseUrl(p.baseUrl)
      setModel(p.model)
    } else {
      setEditId('')
      setName('')
      setBaseUrl(c.baseUrl)
      setModel(c.model)
    }
    setApiKey('')
    setModels([])
  }, [])

  const load = useCallback(async () => {
    const c = await window.api.ai.config()
    fill(c)
  }, [fill])

  useEffect(() => {
    void load()
  }, [load])

  const active = cfg?.profiles?.find((p) => p.active)
  const editing = adding ? null : cfg?.profiles?.find((p) => p.id === editId) ?? active

  async function activate(id: string): Promise<void> {
    setBusy('switch')
    setNote('')
    try {
      const c = await window.api.ai.setConfig({ activeId: id })
      window.dispatchEvent(new Event('moviesmx:ai-config'))
      setAdding(false)
      fill(c, id)
      setNote(`已切换到「${c.profiles?.find((p) => p.id === id)?.name ?? id}」`)
    } catch (e) {
      setNote((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  function startAdd(): void {
    setAdding(true)
    setEditId('')
    setName('')
    setBaseUrl('https://api.deepseek.com')
    setModel('deepseek-chat')
    setApiKey('')
    setModels([])
    setNote('')
  }

  async function save(withKey = true): Promise<void> {
    setBusy('save')
    setNote('')
    try {
      const patch = {
        ...(adding ? { add: true } : editId ? { id: editId } : {}),
        name,
        baseUrl,
        model,
        apiKey: withKey && apiKey.trim() ? apiKey.trim() : undefined
      }
      const c = await window.api.ai.setConfig(patch)
      window.dispatchEvent(new Event('moviesmx:ai-config'))
      setAdding(false)
      fill(c, c.activeId)
      setNote(apiKey.trim() ? '已保存，Key 加密存在本机' : '已保存')
    } catch (err) {
      setNote((err as Error).message || '保存失败')
    } finally {
      setBusy('')
    }
  }

  async function removeProfile(): Promise<void> {
    if (!editing || !cfg?.profiles || cfg.profiles.length <= 1) return
    if (!window.confirm(`删除模型配置「${editing.name}」？`)) return
    setBusy('remove')
    try {
      const c = await window.api.ai.setConfig({ remove: true, id: editing.id })
      window.dispatchEvent(new Event('moviesmx:ai-config'))
      setAdding(false)
      fill(c)
      setNote('已删除')
    } finally {
      setBusy('')
    }
  }

  async function pull(): Promise<void> {
    if (adding || editId !== active?.id) {
      setNote('先保存并切换到这套配置，再拉取模型列表')
      return
    }
    setBusy('models')
    setNote('')
    try {
      const r = await window.api.ai.models()
      if (!r.ok) {
        setNote(r.error || '拉不到模型列表')
        return
      }
      setModels(r.models)
      setNote(r.models.length ? `拉到 ${r.models.length} 个模型，点一下就能换上` : '这个接口没给模型列表')
    } finally {
      setBusy('')
    }
  }

  async function test(): Promise<void> {
    if (adding || editId !== active?.id) {
      setNote('先保存并切换到这套配置，再测试连接')
      return
    }
    setBusy('test')
    setNote('')
    try {
      const r = await window.api.ai.chat({
        messages: [
          { role: 'system', content: '只回一个字：好' },
          { role: 'user', content: '在吗' }
        ]
      })
      setNote(r.ok ? `通了，模型回：${(r.content || '').slice(0, 20)}` : `不通：${r.error}`)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="panel">
      <div className="kv">
        <div className="kv-key">服务商配置</div>
        <div className="kv-value ai-profiles">
          {(cfg?.profiles ?? []).map((p) => (
            <div key={p.id} className={`ai-profile${p.active && !adding ? ' active' : ''}`}>
              <button
                type="button"
                className="ai-profile-main"
                disabled={busy !== ''}
                title={p.active ? '当前使用' : '切换为当前使用'}
                onClick={() => void activate(p.id)}
              >
                <span className="ai-profile-name">{p.name}</span>
                <span className="ai-profile-sub">
                  {p.model} · {p.hasKey ? p.keyHint || '已存 Key' : '未填 Key'}
                </span>
              </button>
              {p.active ? <span className="tag">当前</span> : null}
            </div>
          ))}
          <button type="button" className="btn btn-sm" onClick={startAdd}>
            <Icon name="plus" size={13} /> 新增服务
          </button>
        </div>
      </div>

      {adding ? (
        <div className="kv">
          <div className="kv-key">快速填充</div>
          <div className="kv-value ai-model-chips">
            {PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                className="ai-chip sm"
                onClick={() => {
                  setName(p.name)
                  setBaseUrl(p.baseUrl)
                  setModel(p.model)
                }}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="kv">
        <div className="kv-key">显示名称</div>
        <div className="kv-value ai-cfg-row">
          <input
            className="ai-cfg-input"
            value={name}
            spellCheck={false}
            placeholder="例如 DeepSeek / 硅基流动 / 家里 Ollama"
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">接口地址</div>
        <div className="kv-value ai-cfg-row">
          <input
            className="ai-cfg-input"
            value={baseUrl}
            spellCheck={false}
            placeholder="https://api.deepseek.com"
            onChange={(e) => setBaseUrl(e.target.value)}
          />
          <span className="muted kv-hint">填到域名就行，会自动补 /v1；中转站也能填</span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">模型</div>
        <div className="kv-value ai-cfg-row">
          <input
            className="ai-cfg-input"
            value={model}
            spellCheck={false}
            placeholder="deepseek-chat"
            onChange={(e) => setModel(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy !== '' || adding || !editId || editId !== active?.id}
            title="按当前地址和 Key 问一次有哪些模型"
            onClick={() => void pull()}
          >
            {busy === 'models' ? <span className="spin" /> : <Icon name="refresh" size={13} />} 拉取列表
          </button>
        </div>
      </div>
      {models.length ? (
        <div className="kv">
          <div className="kv-key">可选模型</div>
          <div className="kv-value ai-model-chips">
            {models.slice(0, 40).map((m) => (
              <button
                key={m}
                type="button"
                className={`ai-chip sm${m === model ? ' on' : ''}`}
                onClick={() => setModel(m)}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="kv">
        <div className="kv-key">API Key</div>
        <div className="kv-value ai-cfg-row">
          <input
            className="ai-cfg-input"
            type="password"
            value={apiKey}
            spellCheck={false}
            placeholder={editing?.hasKey ? `已保存 ${editing.keyHint ?? '****'}（要换就直接覆盖）` : 'sk-...（本地 Ollama 可留空）'}
            onChange={(e) => setApiKey(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy !== ''}
            onClick={() => void save(true)}
          >
            {busy === 'save' ? <span className="spin" /> : <Icon name="check" size={13} />} 保存
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy !== '' || adding || editId !== active?.id}
            title="用当前激活的配置发一句话试试能不能通"
            onClick={() => void test()}
          >
            {busy === 'test' ? <span className="spin" /> : <Icon name="chat" size={13} />} 测试
          </button>
          {!adding && cfg && (cfg.profiles?.length ?? 0) > 1 ? (
            <button type="button" className="btn btn-sm btn-danger" disabled={busy !== ''} onClick={() => void removeProfile()}>
              <Icon name="trash" size={13} /> 删除
            </button>
          ) : null}
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">找片偏好</div>
        <div className="kv-value muted">
          用自然语言说想看什么就行，例如「找个 4K 的科幻片」「最近有什么高分剧」「把沙丘下下来」。默认 4K / 2160p 优先，
          其次 1080P 高码、蓝光、REMUX；HDR、杜比算加分。枪版、TS、TC、CAM、抢先版一律不推。
        </div>
      </div>
      {note ? <div className="bk-note selectable">{note}</div> : null}
      <div className="kv">
        <div className="kv-key">说明</div>
        <div className="kv-value muted">
          每套配置的 Key 都只在主进程里加密保存（系统密钥环），不会写进日志也不会传给页面。搜片、开播、下载都在本机完成，
          发给模型的只有你打的那句话和片名列表。
        </div>
      </div>
    </div>
  )
}