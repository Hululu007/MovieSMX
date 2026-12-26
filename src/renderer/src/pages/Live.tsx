import { useEffect, useMemo, useRef, useState } from 'react'
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import type { LiveChannel, LiveGroup, LiveSpeedItem } from '@shared/types'
import { Icon } from '@/components/Icon'
import { CatBarPortal } from '@/components/CatBarPortal'
import { toast, useStore } from '@/store'

/** 「公开直播源·IPv4（txt）·央视频道」→「央视频道」，分组名前那串源名对本机没意义 */
function groupLabel(name: string): string {
  const parts = name.split('·').filter(Boolean)
  // 「内置频道库·分类·News」这种三段只留后两段
  if (parts[0] === '内置频道库') return parts.slice(1).join(' · ') || name
  return parts.length ? (parts[parts.length - 1] as string) : name
}

/** 同一个频道名下的多条地址 */
interface ChannelEntry {
  name: string
  lines: LiveChannel[]
}

type Grade = 'fast' | 'ok' | 'slow' | 'dead'
type GradeFilter = 'all' | Grade

const GRADE_TEXT: Record<Grade, string> = {
  fast: '流畅',
  ok: '可用',
  slow: '偏慢',
  dead: '不通'
}

/** 频道排序：CCTV-1、2、3、4…按编号从小到大，5+ 紧跟 5，4K/8K 放最后；其它频道按中文名稳定排 */
function channelRank(name: string): [number, string] {
  const n = String(name || '').trim()
  let m = /^CCTV-?(\d+)\+/i.exec(n)
  if (m) return [10 + Number(m[1]) * 10 + 1, n]
  m = /^CCTV-?(\d+)\s*K/i.exec(n)
  if (m) return [180 + Number(m[1]), n]
  m = /^CCTV-?(\d+)(\D|$)/i.exec(n)
  if (m) return [10 + Number(m[1]) * 10, n]
  if (/^(CGTN|央视|第一剧场|怀旧剧场|风云|兵器|CCTV)/i.test(n)) return [260, n]
  return [300, n]
}

function cmpChannel(a: { name: string }, b: { name: string }): number {
  const ka = channelRank(a.name)
  const kb = channelRank(b.name)
  if (ka[0] !== kb[0]) return ka[0] - kb[0]
  return ka[1].localeCompare(kb[1], 'zh-CN', { numeric: true })
}

function gradeOf(ms: number | undefined): Grade | null {
  if (ms === undefined) return null
  if (ms < 0) return 'dead'
  if (ms < 800) return 'fast'
  if (ms < 2500) return 'ok'
  return 'slow'
}

export function Live(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const [groups, setGroups] = useState<LiveGroup[]>([])
  const [active, setActive] = useState(0)
  const [query, setQuery] = useState('')
  const [playing, setPlaying] = useState<{ name: string; lines: LiveChannel[]; idx: number } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  /** 测速结果：url → ms（-1 不通）。先用设置里上次的，测完覆盖 */
  const [speed, setSpeed] = useState<Record<string, number>>(() => ({ ...(settings.liveSpeed ?? {}) }))
  const [testing, setTesting] = useState(false)
  const [gradeFilter, setGradeFilter] = useState<GradeFilter>('all')
  const [importOpen, setImportOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [pasteName, setPasteName] = useState('')
  const [importBusy, setImportBusy] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const playerRef = useRef<HTMLDivElement>(null)
  const groupListRef = useRef<HTMLDivElement>(null)
  const [isFs, setIsFs] = useState(false)

  // 直播播放窗口的全屏状态：全屏后按钮变成「退出全屏」
  useEffect(() => {
    const onFs = (): void => setIsFs(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  async function toggleFullscreen(): Promise<void> {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await playerRef.current?.requestFullscreen()
    } catch {
      toast('当前窗口不支持全屏')
    }
  }

  useEffect(() => {
    let alive = true
    setLoading(true)
    window.api
      .live()
      .then((g) => {
        if (alive) setGroups(g)
      })
      .catch((err: Error) => {
        if (alive) setError(err.message)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const group = groups[active]

  /** 47 频道多线路：同名频道合在一起，不再只留第一条 */
  const channels = useMemo<ChannelEntry[]>(() => {
    const list = group?.channels ?? []
    const q = query.trim().toLowerCase()
    const map = new Map<string, ChannelEntry>()
    for (const c of list) {
      if (q && !c.name.toLowerCase().includes(q)) continue
      const hit = map.get(c.name)
      if (hit) {
        if (!hit.lines.some((l) => l.url === c.url)) hit.lines.push(c)
      } else {
        map.set(c.name, { name: c.name, lines: [c] })
      }
    }
    return [...map.values()].sort(cmpChannel)
  }, [group, query])

  const filtered = useMemo(() => {
    const out = channels.filter((ch) => {
      if (gradeFilter === 'all') return true
      return ch.lines.some((l) => gradeOf(speed[l.url]) === gradeFilter)
    })
    // 固定按 CCTV-1、2、3… 的频道顺序排，测速结果只做标记不把顺序打乱
    return [...out].sort(cmpChannel)
  }, [channels, gradeFilter, speed])

  // 起直播播放器
  const playUrl = playing ? playing.lines[playing.idx]?.url : ''
  useEffect(() => {
    if (!playing || !playUrl || !stageRef.current) return
    const stage = stageRef.current
    let art: Artplayer | null = null
    const isHls = /\.m3u8(\?|$)/i.test(playUrl) || /\.m3u8/i.test(playUrl)
    art = new Artplayer({
      container: stage,
      url: playUrl,
      ...(isHls
        ? {
            type: 'm3u8' as const,
            customType: {
              m3u8: (video: HTMLVideoElement, url: string, instance: Artplayer): void => {
                if (!Hls.isSupported()) {
                  video.src = url
                  return
                }
                const hls = new Hls({ maxBufferLength: 20, manifestLoadingMaxRetry: 3 })
                hls.loadSource(url)
                hls.attachMedia(video)
                instance.on('destroy', () => hls.destroy())
              }
            }
          }
        : {}),
      autoplay: true,
      fullscreen: true,
      fullscreenWeb: true,
      setting: true,
      hotkey: true,
      playbackRate: false,
      theme: '#3b82f6',
      lang: 'zh-CN'
    })
    return () => {
      try {
        art?.destroy()
      } catch {
        /* ignore */
      }
    }
  }, [playing, playUrl])

  /** 点频道：多线路自动挑快的那条（测过速就按速排，没测就第一条） */
  function openChannel(ch: ChannelEntry, forceIdx?: number): void {
    let idx = forceIdx ?? 0
    if (forceIdx === undefined && ch.lines.length > 1) {
      let bestMs = Infinity
      ch.lines.forEach((l, i) => {
        const ms = speed[l.url]
        if (ms !== undefined && ms >= 0 && ms < bestMs) {
          bestMs = ms
          idx = i
        }
      })
    }
    setPlaying({ name: ch.name, lines: ch.lines, idx })
  }

  const urlsHere = useMemo(() => {
    const set = new Set<string>()
    for (const ch of channels) for (const l of ch.lines) set.add(l.url)
    return [...set]
  }, [channels])

  async function runSpeed(): Promise<void> {
    if (!urlsHere.length || testing) return
    setTesting(true)
    try {
      const res: LiveSpeedItem[] = await window.api.liveSpeed(urlsHere)
      setSpeed((prev) => {
        const next = { ...prev }
        for (const it of res) next[it.url] = it.ms
        return next
      })
      const alive = res.filter((r) => r.ms >= 0).length
      toast(`测速完成：${res.length} 条线路，${alive} 条能通`)
    } catch (err) {
      toast(`测速失败：${(err as Error).message}`)
    } finally {
      setTesting(false)
    }
  }

  async function reload(): Promise<void> {
    setLoading(true)
    try {
      const g = await window.api.live(true)
      setGroups(g)
      // 内置频道库在最前面，下标可能变：回到当前名字对应的分组
      const nameNow = groups[active]?.name
      if (nameNow) {
        const i = g.findIndex((x) => x.name === nameNow)
        if (i >= 0) setActive(i)
      }
    } finally {
      setLoading(false)
    }
  }

  async function pickImport(): Promise<void> {
    setImportBusy(true)
    try {
      const r = await window.api.liveImport()
      if (r.ok) {
        toast(`已导入 ${r.added} 个直播源：${r.groups} 个分组 / ${r.channels} 个频道`)
        await reload()
      } else if (r.errors?.length) {
        toast(r.errors[0] ?? '导入失败')
      }
    } finally {
      setImportBusy(false)
    }
  }

  async function submitPaste(): Promise<void> {
    const text = pasteText.trim()
    if (!text) {
      toast('先粘贴 M3U / TXT / JSON 内容或一个直播源地址')
      return
    }
    setImportBusy(true)
    try {
      const r = await window.api.liveImportText(text, pasteName.trim() || undefined)
      toast(`已导入：${r.groups} 个分组 / ${r.channels} 个频道`)
      setPasteText('')
      setPasteName('')
      setImportOpen(false)
      await reload()
    } catch (err) {
      toast(`导入失败：${(err as Error).message}`)
    } finally {
      setImportBusy(false)
    }
  }

  const total = useMemo(() => groups.reduce((n, g) => n + g.channels.length, 0), [groups])
  const groupCount = useMemo(() => new Set(groups.map((g) => g.name)).size, [groups])

  const playingLine = playing ? playing.lines[playing.idx] : undefined

  return (
    <div className="page page-cat live-page">
      <CatBarPortal className="live-cat-bar">
        <div className="live-cat-title">
          <h1 className="page-title">电视直播</h1>
          <p className="page-sub">
            {loading
              ? '正在拉取直播源…'
              : `${groupCount} 个分组 · ${total} 个频道 · 点频道名直接开播`}
          </p>
        </div>
        <div className="live-head-btns">
          <button type="button" className="btn btn-sm" disabled={importBusy} onClick={() => void pickImport()}>
            <Icon name="file" size={14} /> 导入源
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setImportOpen((v) => !v)
              setError('')
            }}
          >
            <Icon name="edit" size={14} /> 粘贴导入
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void reload()}>
            <Icon name="refresh" size={14} /> 重新拉取
          </button>
        </div>
      </CatBarPortal>

      {error ? <div className="notice error">直播源读取失败：{error}</div> : null}

      {importOpen ? (
        <div className="panel live-import">
          <div className="live-import-head">
            <b>粘贴导入直播源</b>
            <span className="muted fs-12">
              支持 M3U（#EXTM3U）、TXT（频道名,地址 / #genre# 分组）、JSON（groups / channels / lives），或填一个直播源地址
            </span>
          </div>
          <input
            className="input"
            placeholder="来源名称（可留空，默认「本地直播源」）"
            value={pasteName}
            onChange={(e) => setPasteName(e.target.value)}
          />
          <textarea
            className="input live-import-text"
            placeholder={'把 M3U / TXT / JSON 内容粘进来，或只填一个 http(s) 直播源地址'}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            spellCheck={false}
          />
          <div className="live-import-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={importBusy}
              onClick={() => void submitPaste()}
            >
              {importBusy ? '导入中…' : '导入'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setImportOpen(false)}>
              取消
            </button>
          </div>
        </div>
      ) : null}

      {playing ? (
        <div className="live-player" ref={playerRef}>
          <div className="live-stage" ref={stageRef} />
          <div className="live-bar">
            <span className="live-dot" />
            <strong>{playing.name}</strong>
            <span className="muted fs-12">
              {groupLabel(groups[active]?.name ?? '')}
              {playing.lines.length > 1 ? ` · 线路 ${playing.idx + 1}/${playing.lines.length}` : ''}
            </span>
            {playing.lines.length > 1 ? (
              <span className="live-lines">
                {playing.lines.map((l, i) => {
                  const ms = speed[l.url]
                  const g = gradeOf(ms)
                  return (
                    <button
                      key={`${l.url}-${i}`}
                      type="button"
                      className={`live-line-btn${i === playing.idx ? ' active' : ''}${g ? ` g-${g}` : ''}`}
                      title={`线路 ${i + 1}${ms !== undefined ? ` · ${ms >= 0 ? `${ms} ms` : '不通'}` : ''}\n${l.url}`}
                      onClick={() => setPlaying((p) => (p ? { ...p, idx: i } : p))}
                    >
                      {i + 1}
                      {ms !== undefined ? (ms >= 0 ? ` · ${ms}ms` : ' · ✕') : ''}
                    </button>
                  )
                })}
              </span>
            ) : null}
            <button
              type="button"
              className="btn btn-sm live-fs-btn"
              onClick={() => void toggleFullscreen()}
            >
              <Icon name={isFs ? 'collapse' : 'expand'} size={14} /> {isFs ? '退出全屏' : '全屏'}
            </button>
            {playingLine ? (
              <button
                type="button"
                className="btn btn-sm live-copy"
                title={playingLine.url}
                onClick={() => {
                  void window.api.copyText(playingLine.url)
                  toast('已复制线路地址')
                }}
              >
                复制地址
              </button>
            ) : null}
            <button type="button" className="btn btn-sm" onClick={() => setPlaying(null)}>
              关闭
            </button>
          </div>
        </div>
      ) : null}

      <div className="live-layout">
        <aside className="live-groups" ref={groupListRef}>
          <div className="live-search">
            <Icon name="search" size={14} />
            <input
              value={query}
              placeholder="搜频道"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {groups.map((g, i) => (
            <button
              type="button"
              key={`${g.name}-${i}`}
              className={`live-group${i === active ? ' active' : ''}${
                g.name.startsWith('内置频道库') ? ' builtin' : ''
              }`}
              title={g.name}
              onClick={() => {
                setActive(i)
                setQuery('')
                setGradeFilter('all')
              }}
            >
              <span>{groupLabel(g.name)}</span>
              <span className="live-count">{g.channels.length}</span>
            </button>
          ))}
        </aside>

        <div className="live-main">
          {/* 47 测速归类 */}
          <div className="live-toolbar">
            <button
              type="button"
              className="btn btn-sm"
              disabled={testing || !urlsHere.length}
              onClick={() => void runSpeed()}
            >
              <Icon name="clock" size={14} /> {testing ? '测速中…' : '测速归类'}
            </button>
            <div className="seg seg-sm live-grade-seg" role="group" aria-label="按测速结果筛选">
              {(
                [
                  { v: 'all', label: '全部' },
                  { v: 'fast', label: '流畅' },
                  { v: 'ok', label: '可用' },
                  { v: 'slow', label: '偏慢' },
                  { v: 'dead', label: '不通' }
                ] as { v: GradeFilter; label: string }[]
              ).map((o) => (
                <button
                  key={o.v}
                  type="button"
                  className={gradeFilter === o.v ? 'on' : ''}
                  onClick={() => setGradeFilter(o.v)}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className="muted fs-12">
              {testing
                ? `正在测这一组的 ${urlsHere.length} 条线路…`
                : `本组 ${channels.length} 个频道 / ${urlsHere.length} 条线路`}
            </span>
          </div>

          <div className="live-channels">
            {filtered.map((ch) => {
              const seen = ch.lines.map((l) => gradeOf(speed[l.url])).filter(Boolean) as Grade[]
              const bestGrade: Grade | null = seen.includes('fast')
                ? 'fast'
                : seen.includes('ok')
                  ? 'ok'
                  : seen.includes('slow')
                    ? 'slow'
                    : seen.includes('dead')
                      ? 'dead'
                      : null
              const msList = ch.lines.map((l) => speed[l.url]).filter((x): x is number => x !== undefined && x >= 0)
              const bestMs = msList.length ? Math.min(...msList) : undefined
              const isPlaying = playing?.lines.some((l) => ch.lines.some((x) => x.url === l.url)) ?? false
              return (
                <button
                  type="button"
                  key={ch.name}
                  className={`live-channel${isPlaying ? ' active' : ''}`}
                  title={`${ch.lines[0]?.url ?? ''}${ch.lines.length > 1 ? `\n共 ${ch.lines.length} 条线路` : ''}`}
                  onClick={() => openChannel(ch)}
                >
                  <span className="live-ch-name">{ch.name}</span>
                  {ch.lines.length > 1 ? <span className="live-ch-lines">×{ch.lines.length}</span> : null}
                  {bestGrade ? (
                    <span
                      className={`live-grade g-${bestGrade}`}
                      title={bestGrade === 'dead' ? '测速：不通' : `测速：${GRADE_TEXT[bestGrade]}${bestMs !== undefined ? ` · ${bestMs}ms` : ''}`}
                    >
                      {bestGrade === 'dead' ? '✕' : bestMs !== undefined ? `${bestMs}ms` : GRADE_TEXT[bestGrade]}
                    </span>
                  ) : null}
                </button>
              )
            })}
            {!filtered.length && !loading ? (
              <p className="muted">
                {channels.length ? '这个筛选下没有频道，换个分类或点「全部」。' : '这个分组里没有频道。'}
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}