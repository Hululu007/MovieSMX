import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { AiChatResult, AiConfig, AiToolCall, AiTurn, Vod, VodBundle } from '@shared/types'
import { Icon } from '@/components/Icon'
import { Poster } from '@/components/Poster'
import { cardMeta } from '@/lib/cardMeta'

/**
 * AI 找片：模型只负责「听懂人话 + 决定调哪个工具」，
 * 真正的搜索、取详情、起播、下载都在这里用现成能力跑。
 * key 留在主进程，页面只拿到「有没有配」。
 */

type Item =
  | { kind: 'user'; text: string; id: number }
  | { kind: 'bot'; text: string; id: number }
  | { kind: 'tool'; name: string; note: string; id: number }
  | { kind: 'cards'; bundles: VodBundle[]; id: number }
  | { kind: 'error'; text: string; id: number }

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'search_vod',
      description:
        '在 MovieSMX 的全部片源站点里按片名关键词搜片。用户用自然语言描述（类型/年份/地区/画质/气氛/「像某某那样的」）时，由你先提炼出 1–3 个最可能的片名或类型关键词分别调用；返回按清晰度排好序的结果。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '片名关键词，中文原名优先，别加「电影」「在线观看」这类词；也可以传类型词如「科幻」「悬疑」' }
        },
        required: ['keyword']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'vod_detail',
      description: '拿某一部的详情：有几条线路、每集叫什么、总共几集。用户问「有几集」「第几集」「有没有 4K 版」时用。',
      parameters: {
        type: 'object',
        properties: {
          site_id: { type: 'string', description: '站点 id，来自 search_vod 的结果' },
          vod_id: { type: 'string', description: '片 id，来自 search_vod 的结果' }
        },
        required: ['site_id', 'vod_id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'play_vod',
      description: '直接在播放器里开播。用户说「放一下」「看这个」「播第 3 集」时调用。',
      parameters: {
        type: 'object',
        properties: {
          site_id: { type: 'string' },
          vod_id: { type: 'string' },
          line: { type: 'number', description: '线路序号，从 1 开始，默认 1' },
          ep: { type: 'number', description: '第几集，从 1 开始，默认 1' }
        },
        required: ['site_id', 'vod_id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'download_vod',
      description: '把某一部加进下载队列。不传 episodes 就是整部（电影就一集），传了就只下那几集。',
      parameters: {
        type: 'object',
        properties: {
          site_id: { type: 'string' },
          vod_id: { type: 'string' },
          line: { type: 'number', description: '线路序号，从 1 开始，默认 1' },
          episodes: {
            type: 'array',
            items: { type: 'number' },
            description: '要下的集数（从 1 开始），比如 [1,2,3]；不传就整部'
          }
        },
        required: ['site_id', 'vod_id']
      }
    }
  }
]

const SYSTEM = `你是 MovieSMX 自带的找片助手，名字叫「小找」。用户说一句话，你就去片库里找、去播、去下。

规矩：
1. 找片一律先调 search_vod，不要凭记忆编片名和链接。搜不到就换个更短的关键词再搜一次，还搜不到就老实说没找到，并建议用户去「设置」看站点是否在线。
2. 画质默认按 4K / 2160p 优先，其次 1080P 高码、蓝光、REMUX；HDR、杜比视界是加分项。
3. 枪版、TS、TC、CAM、抢先版一律不要推给用户，哪怕它写着 4K。
4. 多站点都有同一部片时，挑清晰度最高的那个源；用户抱怨卡、放不出来时，换另一个源。
5. 用户说「放」「播」「看这个」就调 play_vod；说「下」「存下来」「下载」就调 download_vod。没说清楚是哪一部就问一句，别猜。
6. 回答要短，一两句话说清你做了什么、选的是哪个版本（比如「4K 高码、H265、某站点」），别罗列一堆 JSON。
7. 用户延续上一部片说话（「第 2 集」「换个源」）时，沿用上一次调用里的 site_id / vod_id，不要重新搜。
8. 自然语言找片：用户没报片名、只描述想看什么（「有没有励志的」「想看压抑一点的悬疑」「像流浪地球那样的太空片」「2023 年以后的高分剧」），先理解意图拆成类型 / 年份 / 地区 / 演员等线索，再挑 1–3 个候选片名或类型词调用 search_vod；拿回来的结果按类型、年份、简介、评分筛掉明显不符的，只把最贴近的推荐给用户，并在回答里简短说明为什么推荐。`

let seq = 0
const nextId = (): number => ++seq

/** 去播放器看片再回来，对话得还在——放模块级缓存，切页面不丢 */
const cache: {
  items: Item[]
  history: AiTurn[]
  last: { siteId: string; vodId: string; name: string } | null
  shown: string[]
} = { items: [], history: [], last: null, shown: [] }

function getShown(): Set<string> {
  return new Set(cache.shown)
}

function scoreOf(v: Vod): number {
  const t = `${v.name} ${v.remarks} ${v.typeName}`.toLowerCase()
  let s = 0
  if (/2160|4k|uhd/.test(t)) s += 6
  else if (/1080/.test(t)) s += 3
  if (/hdr|dolby|杜比/.test(t)) s += 2
  if (/remux|蓝光|bluray|高码|原盘/.test(t)) s += 3
  if (/h265|hevc/.test(t)) s += 1
  if (/60帧|60fps/.test(t)) s += 1
  if (/标清|sd|480|360/.test(t)) s -= 3
  return s
}

/** 枪版一律不推：名字或备注里带这些词的直接扔掉 */
const BAD = /(枪版|枪碟|ts版|tc版|hdts|hdtc|cam|抢先版|偷拍|影院版)/i

function cleanBundles(list: VodBundle[]): VodBundle[] {
  return list
    .map((b) => {
      const items = b.items.filter((v) => !BAD.test(`${v.name} ${v.remarks}`)).sort((x, y) => scoreOf(y) - scoreOf(x))
      return { ...b, items }
    })
    .filter((b) => b.items.length > 0)
    .sort((a, b) => scoreOf(b.items[0]) - scoreOf(a.items[0]))
}

function brief(list: VodBundle[]): string {
  // 给模型看的精简版，字段越少越省 token
  const out = list.slice(0, 8).map((b, i) => ({
    n: i + 1,
    title: b.name,
    year: b.year,
    remarks: b.remarks,
    sources: b.items.slice(0, 4).map((v, j) => ({
      k: j + 1,
      site_id: v.siteId,
      vod_id: v.vodId,
      site: v.siteName,
      remark: v.remarks
    }))
  }))
  return JSON.stringify(out)
}

export function AiChat(): JSX.Element {
  const nav = useNavigate()
  const location = useLocation()
  const [cfg, setCfg] = useState<AiConfig | null>(null)
  const [items, setItems] = useState<Item[]>(() => cache.items)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const historyRef = useRef<AiTurn[]>(cache.history)
  const lastRef = useRef<{ siteId: string; vodId: string; name: string } | null>(cache.last)
  /** 已经出过卡片的片子名，避免重复搜同一部时堆一片一模一样的卡 */
  const shownRef = useRef<Set<string>>(getShown())
  /** 本轮已经铺了几排卡片 */
  const gridsRef = useRef(0)

  useEffect(() => {
    cache.items = items
  }, [items])

  useEffect(() => {
    const load = (): void => {
      void window.api.ai.config().then(setCfg)
    }
    load()
    // 从设置页填完 Key 回来时窗口会重新聚焦，顺手刷新一下
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [])

  const scrollDown = useCallback(() => {
    window.setTimeout(() => {
      const el = listRef.current
      if (el) el.scrollTop = el.scrollHeight
    }, 30)
  }, [])

  useEffect(scrollDown, [items, scrollDown])

  const push = useCallback((it: Item) => {
    // 同步写缓存：模型可能刚推完一条就跳到播放页，靠 effect 落缓存会丢
    cache.items = [...cache.items, it]
    setItems(cache.items)
  }, [])

  /** 跑一个工具，返回给模型看的字符串结果 */
  const runTool = useCallback(
    async (call: AiToolCall): Promise<string> => {
      let args: Record<string, unknown> = {}
      try {
        args = JSON.parse(call.args || '{}') as Record<string, unknown>
      } catch {
        return '参数不是合法 JSON'
      }
      const s = (k: string): string => (typeof args[k] === 'string' ? (args[k] as string) : '')
      const n = (k: string, d: number): number => {
        const v = Number(args[k])
        return Number.isFinite(v) && v > 0 ? Math.round(v) : d
      }

      if (call.name === 'search_vod') {
        const kw = s('keyword').trim()
        if (!kw) return '关键词是空的'
        push({ kind: 'tool', name: '搜片', note: kw, id: nextId() })
        const raw = await window.api.search(kw)
        const list = cleanBundles(raw)
        if (!list.length) return `没搜到「${kw}」，建议换个更短的词再试`
        // 模型常常一部一部连着搜，同一个片子只给一次卡片；一句提问最多铺两排，剩下的靠文字列
        const fresh = list.filter((b) => !shownRef.current.has(b.name))
        const show = gridsRef.current < 2 ? fresh.slice(0, 6) : []
        if (show.length) {
          show.forEach((b) => shownRef.current.add(b.name))
          cache.shown = [...shownRef.current]
          gridsRef.current += 1
          push({ kind: 'cards', bundles: show, id: nextId() })
        }
        const first = list[0]?.items[0]
        if (first) lastRef.current = { siteId: first.siteId, vodId: first.vodId, name: list[0].name }
        return `共 ${list.length} 部，已按清晰度排序：${brief(list)}`
      }

      if (call.name === 'vod_detail') {
        const siteId = s('site_id')
        const vodId = s('vod_id')
        if (!siteId || !vodId) return '缺少 site_id / vod_id'
        push({ kind: 'tool', name: '看详情', note: '', id: nextId() })
        const d = await window.api.detail(siteId, vodId)
        if (!d) return '这个源取不到详情'
        const lines = d.lines.map((l, i) => ({
          line: i + 1,
          name: l.name,
          count: l.episodes.length,
          ep1: l.episodes[0]?.name ?? '',
          last: l.episodes[l.episodes.length - 1]?.name ?? ''
        }))
        return JSON.stringify({ title: d.name, year: d.year, remarks: d.remarks, lines })
      }

      if (call.name === 'play_vod') {
        const siteId = s('site_id')
        const vodId = s('vod_id')
        if (!siteId || !vodId) return '缺少 site_id / vod_id'
        const line = n('line', 1) - 1
        const ep = n('ep', 1) - 1
        push({ kind: 'tool', name: '开播', note: `第 ${ep + 1} 集`, id: nextId() })
        nav(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${line}/${ep}`)
        return '已经在播放器里打开了'
      }

      if (call.name === 'download_vod') {
        const siteId = s('site_id')
        const vodId = s('vod_id')
        if (!siteId || !vodId) return '缺少 site_id / vod_id'
        const lineIdx = n('line', 1) - 1
        const want = Array.isArray(args.episodes) ? (args.episodes as unknown[]).map((x) => Number(x) - 1) : null
        push({ kind: 'tool', name: '加下载', note: want ? `${want.length} 集` : '整部', id: nextId() })
        const payload = await window.api.play(siteId, vodId)
        const d = payload.detail
        const line = d?.lines[lineIdx] ?? d?.lines[0]
        if (!d || !line || !line.episodes.length) return '这个源取不到可下载的集数'
        const picked = (want && want.length ? line.episodes.filter((_, i) => want.includes(i)) : line.episodes).filter(
          (e) => e.url
        )
        if (!picked.length) return '挑中的集没有直链'
        let referer: string | undefined
        try {
          if (payload.siteApi) referer = `${new URL(payload.siteApi).origin}/`
        } catch {
          referer = undefined
        }
        const r = await window.api.dl.add({ title: d.name, year: d.year, referer, episodes: picked })
        return `已加进下载队列：${r.added} 集，在左边「下载」里看进度`
      }

      return `没有叫 ${call.name} 的工具`
    },
    [nav, push]
  )

  const send = useCallback(
    async (text: string) => {
      const msg = text.trim()
      if (!msg || busy) return
      if (!cfg?.hasKey) {
        // 页面可能是在填 Key 之前就挂载的，发送前再读一次配置
        const fresh = await window.api.ai.config()
        setCfg(fresh)
        if (!fresh.hasKey) {
          setNote('先去「设置 → AI 找片」填 API Key')
          return
        }
      }
      setNote('')
      setInput('')
      setBusy(true)
      push({ kind: 'user', text: msg, id: nextId() })

      if (!historyRef.current.length) historyRef.current = [{ role: 'system', content: SYSTEM }]
      historyRef.current.push({ role: 'user', content: msg })
      gridsRef.current = 0

      try {
        for (let round = 0; round < 6; round++) {
          const r: AiChatResult = await window.api.ai.chat({ messages: historyRef.current, tools: TOOLS })
          if (!r.ok) {
            push({ kind: 'error', text: r.error || '请求失败', id: nextId() })
            break
          }
          const calls = r.toolCalls ?? []
          historyRef.current.push({
            role: 'assistant',
            content: r.content || '',
            toolCalls: calls.length ? calls : undefined
          })
          if (!calls.length) {
            if (r.content) push({ kind: 'bot', text: r.content, id: nextId() })
            break
          }
          if (r.content) push({ kind: 'bot', text: r.content, id: nextId() })
          for (const c of calls) {
            let result = ''
            try {
              result = await runTool(c)
            } catch (err) {
              result = `工具出错：${(err as Error).message}`
            }
            historyRef.current.push({ role: 'tool', toolCallId: c.id, content: result })
          }
        }
      } catch (err) {
        push({ kind: 'error', text: (err as Error).message, id: nextId() })
      } finally {
        setBusy(false)
      }
    },
    [busy, cfg, push, runTool]
  )

  const autoKeyRef = useRef('')

  useEffect(() => {
    if (!cfg) return
    const q = new URLSearchParams(location.search).get('q')?.trim()
    if (!q || busy) return
    const sig = `${location.key}|${q}`
    if (autoKeyRef.current === sig) return
    autoKeyRef.current = sig
    // 顶栏「AI 搜索」带词进来：自动发一次，并把地址还原成 /ai，刷新或重进不会重复发
    void send(q)
    nav('/ai', { replace: true })
  }, [cfg, busy, location.search, location.key, nav, send])

  /** 结果卡片上的按钮：直接播 / 直接下，不走模型 */
  const playCard = useCallback(
    (v: Vod) => {
      nav(`/play/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}/0/0`)
    },
    [nav]
  )

  /** 点卡片主体进详情页；播放 / 下载按钮各自拦住冒泡 */
  const openCard = useCallback(
    (v: Vod) => {
      nav(`/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`, { state: v })
    },
    [nav]
  )

  const dlCard = useCallback(async (v: Vod) => {
    try {
      const payload = await window.api.play(v.siteId, v.vodId)
      const line = payload.detail?.lines[0]
      if (!line?.episodes.length) {
        setNote('这个源取不到直链')
        return
      }
      let referer: string | undefined
      try {
        if (payload.siteApi) referer = `${new URL(payload.siteApi).origin}/`
      } catch {
        referer = undefined
      }
      const r = await window.api.dl.add({
        title: payload.detail?.name ?? v.name,
        year: payload.detail?.year ?? v.year,
        referer,
        episodes: line.episodes.filter((e) => e.url)
      })
      setNote(`已加入下载 ${r.added} 集`)
      window.setTimeout(() => setNote(''), 3000)
    } catch (err) {
      setNote((err as Error).message)
    }
  }, [])

  const quick = useMemo(
    () => ['找个 4K 的科幻片', '最近有什么高分剧', '想看压抑一点的悬疑', '把沙丘下下来'],
    []
  )
  const activeProfile = cfg?.profiles?.find((p) => p.active)

  return (
    <div className="ai-page">
      <div className="ai-head">
        <div className="ai-head-left">
          <span className="ai-avatar">
            <Icon name="chat" size={16} />
          </span>
          <div>
            <h1 className="ai-title">AI 找片</h1>
            <p className="ai-sub">
              {cfg?.hasKey
                ? `走 ${activeProfile?.name ? `${activeProfile.name} · ` : ''}${cfg.model} · 说想看什么就去找、去播、去下`
                : '还没填 API Key，去「设置 → AI 找片」配一个'}
            </p>
          </div>
        </div>
        {items.length ? (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              historyRef.current = []
              lastRef.current = null
              cache.history = []
              cache.last = null
              cache.items = []
              cache.shown = []
              shownRef.current.clear()
              setItems([])
            }}
          >
            清空对话
          </button>
        ) : null}
      </div>

      <div className="ai-list" ref={listRef}>
        {!items.length ? (
          <div className="ai-empty">
            <p className="ai-empty-title">想看什么？说片名或者描述都行</p>
            <p className="ai-empty-sub">
              比如「找个 4K 的科幻片」「最近有什么高分剧」「想看压抑一点的悬疑」。默认按 4K 优先找，枪版自动跳过，找不到会告诉你，找到了就能一键播或者下到本地。
            </p>
            <div className="ai-quick">
              {quick.map((q) => (
                <button key={q} type="button" className="ai-chip" onClick={() => void send(q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {items.map((it) => {
          if (it.kind === 'user') {
            return (
              <div className="ai-row me" key={it.id}>
                <div className="ai-bubble me">{it.text}</div>
              </div>
            )
          }
          if (it.kind === 'bot') {
            return (
              <div className="ai-row" key={it.id}>
                <span className="ai-avatar sm">
                  <Icon name="chat" size={13} />
                </span>
                <div className="ai-bubble">{it.text}</div>
              </div>
            )
          }
          if (it.kind === 'tool') {
            return (
              <div className="ai-row" key={it.id}>
                <span className="ai-avatar sm">
                  <Icon name="chat" size={13} />
                </span>
                <div className="ai-tool">
                  {it.name}
                  {it.note ? ` · ${it.note}` : ''}
                </div>
              </div>
            )
          }
          if (it.kind === 'error') {
            return (
              <div className="ai-row" key={it.id}>
                <div className="ai-bubble err">{it.text}</div>
              </div>
            )
          }
          return (
            <div className="ai-cards" key={it.id}>
              {it.bundles.map((b) => {
                const v = b.items[0]
                return (
                  <div
                    className="ai-card"
                    key={`${v.siteId}-${v.vodId}`}
                    role="button"
                    tabIndex={0}
                    title="查看详情"
                    onClick={() => openCard(v)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        openCard(v)
                      }
                    }}
                  >
                    <div className="ai-card-poster">
                      <Poster src={b.pic} name={b.name} year={b.year} siteId={v.siteId} vodId={v.vodId} />
                    </div>
                    <div className="ai-card-body">
                      <div className="ai-card-name" title={b.name}>
                        {b.name}
                      </div>
                      <div className="ai-card-sub">
                        {cardMeta(v.remarks || b.remarks, b.year || v.year, v.siteName, v.area, v.typeName)}
                      </div>
                      <div className="ai-card-src">
                        {b.items.length > 1 ? `${b.items.length} 个源` : v.siteName}
                      </div>
                      <div className="ai-card-act">
                        <button
                          type="button"
                          className="ai-mini primary"
                          onClick={(e) => {
                            e.stopPropagation()
                            playCard(v)
                          }}
                        >
                          <Icon name="play" size={11} /> 播放
                        </button>
                        <button
                          type="button"
                          className="ai-mini"
                          onClick={(e) => {
                            e.stopPropagation()
                            void dlCard(v)
                          }}
                        >
                          <Icon name="download" size={11} /> 下载
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )
        })}

        {busy ? (
          <div className="ai-row">
            <span className="ai-avatar sm">
              <Icon name="chat" size={13} />
            </span>
            <div className="ai-thinking">
              <i />
              <i />
              <i />
            </div>
          </div>
        ) : null}
      </div>

      {note ? <div className="ai-note">{note}</div> : null}

      <div className="ai-composer">
        <input
          className="ai-input"
          placeholder={cfg?.hasKey ? '说片名或想看什么，比如「想看压抑一点的悬疑」' : '先填 API Key 才能用'}
          value={input}
          disabled={busy}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) void send(input)
          }}
        />
        <button
          type="button"
          className="ai-send"
          disabled={busy || !input.trim()}
          onClick={() => void send(input)}
          title="发送"
        >
          <Icon name="right" size={17} />
        </button>
      </div>
    </div>
  )
}