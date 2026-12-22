import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Artplayer from 'artplayer'
import type { LocalFolder, LocalVideo, UpscaleTier } from '@shared/types'
import { Icon } from '@/components/Icon'
import { PlayerBar } from '@/components/PlayerBar'
import { fmtTime } from '@/lib/format'
import { useAnime4kUpscale } from '@/lib/anime4k/useUpscale'
import { useAiUpscale } from '@/lib/anime4k/useAiUpscale'
import { AiUpscaleOverlay } from '@/components/AiUpscaleOverlay'
import { updateSettings, useStore } from '@/store'

/** 最近播过的本地文件：只在渲染层存，跟着软件走、不上云 */
interface Recent {
  path: string
  name: string
  at: number
  pos: number
  dur: number
}

const RECENT_KEY = 'smx.localRecent'
const VOL_KEY = 'smx.volume'
const posKey = (p: string): string => `smx.localPos.${p}`

function readRecent(): Recent[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as Recent[]
    return Array.isArray(v) ? v.filter((r) => r && typeof r.path === 'string') : []
  } catch {
    return []
  }
}

function writeRecent(list: Recent[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 40)))
  } catch {
    /* 存不下就算了，不影响播放 */
  }
}

function readPos(p: string): { pos: number; dur: number } {
  try {
    const v = JSON.parse(localStorage.getItem(posKey(p)) ?? 'null') as { pos: number; dur: number } | null
    return v && Number.isFinite(v.pos) ? v : { pos: 0, dur: 0 }
  } catch {
    return { pos: 0, dur: 0 }
  }
}

function sizeText(n: number): string {
  if (!n) return ''
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`
  return `${Math.max(1, Math.round(n / 1024))} KB`
}

/**
 * 本地视频：没有 ?p= 时是「本地视频」列表（最近播放 + 打开文件），
 * 带 ?p=文件路径 时直接进播放器，右边是同一个文件夹里的播放列表。
 * 拖拽入口在 DropZone，拖进来也落到这个页面。
 */
export function Local(): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const settings = useStore((s) => s.settings)
  const paramPath = useMemo(() => {
    const raw = new URLSearchParams(location.search).get('p') ?? ''
    return raw
  }, [location.search])

  const [folder, setFolder] = useState<LocalFolder | null>(null)
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [rail, setRail] = useState(true)
  const [recent, setRecent] = useState<Recent[]>(() => readRecent())
  /* 播放列表右键菜单 / 就地改名 / 一次性提示 */
  const [menu, setMenu] = useState<{ x: number; y: number; i: number } | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [rename, setRename] = useState<{ i: number; value: string } | null>(null)
  const [tip, setTip] = useState('')
  const tipTimer = useRef(0)
  /* 回车提交后输入框会卸载并触发 blur，别让 blur 再提交一次 */
  const renamingRef = useRef(false)

  const stageRef = useRef<HTMLDivElement>(null)
  const artRef = useRef<Artplayer | null>(null)
  /* 底栏（自研的那条）要拿到 art 实例才能读进度、拖进度、切倍速、全屏，所以留一份到 state */
  const [art, setArt] = useState<Artplayer | null>(null)
  const [started, setStarted] = useState(false)
  const lastSave = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)

  const files = folder?.files ?? []
  const current = files[index] ?? null

  /* 打开一个路径（也用于切换播放列表里的某一集） */
  const open = useCallback(
    async (p: string): Promise<void> => {
      if (!p) return
      setBusy(true)
      setErr('')
      try {
        const f = await window.api.local.folder(p)
        setFolder(f)
        setIndex(f.ok ? f.index : 0)
        if (!f.ok) setErr(f.error ?? '打不开这个视频')
      } catch (e) {
        setErr((e as Error).message || '打不开这个视频')
      } finally {
        setBusy(false)
      }
    },
    []
  )

  useEffect(() => {
    if (!paramPath) {
      setFolder(null)
      setStarted(false)
      return
    }
    void open(paramPath)
  }, [paramPath, open])

  useEffect(() => {
    if (!paramPath) document.title = '本地视频 · MovieSMX'
    else if (current) document.title = `${current.name} · MovieSMX`
    return () => {
      document.title = 'MovieSMX'
    }
  }, [paramPath, current])

  /* 主进程把「双击进来的文件」推过来时，直接换页面 */
  useEffect(() => {
    return window.api.local.onOpen((p) => {
      if (p) navigate(`/local?p=${encodeURIComponent(p)}`)
    })
  }, [navigate])

  /* 在线播放页靠 body.mx-idle 收顶栏；本地页不参与这套计时，
     但从那边退出来时可能带着这个 class，顶栏会一直是隐身且点不动的状态。
     进本地页先把它摘掉。 */
  useEffect(() => {
    document.body.classList.remove('mx-idle')
  }, [paramPath])

  /* 跟在线播放页一样：静置 2.8 秒上下栏一起淡掉，动一下鼠标回来。
     指针压在能点的东西上就不收，否则点完按钮一松手栏就没了。 */
  useEffect(() => {
    if (!paramPath) return
    let timer = 0
    let lastX = -1
    let lastY = -1
    const IDLE = 2800
    const overUi = (): boolean => {
      if (lastX < 0) return false
      const el = document.elementFromPoint(lastX, lastY)
      return Boolean(
        el?.closest('.pb-btn, .pb-prog, .player-bar, .local-top, .local-rail, .win-bar, .rate-menu, .upscale-menu, .ai-up-overlay')
      )
    }
    const hide = (): void => {
      /* 倍速菜单挂在底栏里，底栏一收菜单就跟着废，开着就别收 */
      if (document.querySelector('.player-bar.is-menu-open')) {
        timer = window.setTimeout(hide, 800)
        return
      }
      if (overUi()) {
        timer = window.setTimeout(hide, 800)
        return
      }
      document.body.classList.add('mx-idle')
    }
    const wake = (e?: MouseEvent): void => {
      if (e && e.clientX >= 0) {
        lastX = e.clientX
        lastY = e.clientY
      }
      document.body.classList.remove('mx-idle')
      window.clearTimeout(timer)
      timer = window.setTimeout(hide, IDLE)
    }
    const leave = (): void => {
      lastX = -1
      lastY = -1
      wake()
    }
    wake()
    const onMove = (e: Event): void => wake(e as MouseEvent)
    const onAny = (): void => wake()
    window.addEventListener('mousemove', onMove)
    window.addEventListener('pointerdown', onAny)
    window.addEventListener('wheel', onAny, { passive: true })
    window.addEventListener('keydown', onAny)
    document.addEventListener('mouseleave', leave)
    document.addEventListener('play', onAny, true)
    document.addEventListener('pause', onAny, true)
    return () => {
      window.clearTimeout(timer)
      document.body.classList.remove('mx-idle')
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('pointerdown', onAny)
      window.removeEventListener('wheel', onAny)
      window.removeEventListener('keydown', onAny)
      document.removeEventListener('mouseleave', leave)
      document.removeEventListener('play', onAny, true)
      document.removeEventListener('pause', onAny, true)
    }
  }, [paramPath])

  /* 挂播放器：换文件就整套重建，比改 url 稳（Artplayer 换源会留着上一条的错误状态） */
  useEffect(() => {
    const el = stageRef.current
    if (!paramPath || !current || !el) return
    setStarted(false)
    Artplayer.CONTEXTMENU = false
    const art = new Artplayer({
      container: el,
      url: current.url,
      autoplay: true,
      volume: Number(localStorage.getItem(VOL_KEY) ?? 0.8) || 0.8,
      pip: false,
      fullscreen: true,
      fullscreenWeb: false,
      moreVideoAttr: { crossOrigin: 'anonymous' },
      setting: false,
      hotkey: true,
      playbackRate: true,
      miniProgressBar: true,
      theme: '#3b82f6',
      lang: 'zh-CN'
    })
    artRef.current = art
    setArt(art)

    /* 上次看到哪：离结尾不到 10 秒就当看完了，从头开始 */
    const saved = readPos(current.path)
    let probeTimer = 0
    art.on('video:loadedmetadata', () => {
      const dur = Number(art.video.duration) || 0
      if (saved.pos > 5 && (!dur || saved.pos < dur - 10)) art.currentTime = saved.pos
      /* 有些老片子是 MPEG-4 Part 2 / HEVC 这种 Chromium 解不了的编码：
         元数据读得到、进度条也会走，但就是没画面。等 2 秒还没有视频尺寸就说明白。
         短集数自动切下一集时旧播放器会被销毁，定时器必须清掉，否则会误报下一集解不开。 */
      window.clearTimeout(probeTimer)
      probeTimer = window.setTimeout(() => {
        if (artRef.current !== art) return
        if (art.video.videoWidth === 0 && !art.video.error) {
          setErr('这个文件只出来声音、画面解不开：多半是 MPEG-4（DivX）/ H.265 这类老编码，转成 H.264 的 mp4 再放。')
        }
      }, 2000)
    })
    art.on('video:playing', () => setStarted(true))
    art.on('video:canplay', () => setStarted(true))
    art.on('video:error', () => setErr('这个文件打不开：格式不受支持，或者文件损坏'))
    art.on('volumeChange', () => {
      try {
        localStorage.setItem(VOL_KEY, String(art.volume ?? 0.8))
      } catch {
        /* ignore */
      }
    })
    const remember = (force = false): void => {
      const { currentTime, duration } = art.video
      if (!Number.isFinite(currentTime) || currentTime < 1) return
      const now = Date.now()
      if (!force && now - lastSave.current < 5000) return
      lastSave.current = now
      const dur = Number.isFinite(duration) ? Math.floor(duration) : 0
      try {
        localStorage.setItem(posKey(current.path), JSON.stringify({ pos: Math.floor(currentTime), dur }))
      } catch {
        /* ignore */
      }
      const next: Recent = {
        path: current.path,
        name: current.name,
        at: now,
        pos: Math.floor(currentTime),
        dur
      }
      setRecent((prev) => {
        const list = [next, ...prev.filter((r) => r.path !== next.path)].slice(0, 40)
        writeRecent(list)
        return list
      })
    }
    art.on('video:timeupdate', () => remember())
    art.on('video:pause', () => remember(true))
    art.on('video:ended', () => {
      remember(true)
      if (index < files.length - 1) {
        // 播完自动下一个，本地连续看剧就是这个体验
        const nextFile = files[index + 1]
        navigate(`/local?p=${encodeURIComponent(nextFile.path)}`)
      }
    })

    return () => {
      window.clearTimeout(probeTimer)
      art.destroy(false)
      artRef.current = null
      setArt(null)
    }
    // 只认当前文件：路由参数变化后等扫描结果把 current 换掉再重建，
    // 否则切下一集时会先用旧文件重建一遍播放器，造成闪一下/重复起播
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.path])

  /* 播放列表把当前项滚进视野 */
  useEffect(() => {
    const box = listRef.current
    const hit = box?.querySelector<HTMLElement>('.lp-item.on')
    if (box && hit) hit.scrollIntoView({ block: 'nearest' })
  }, [index, files.length])

  const pick = (p: string): void => {
    navigate(`/local?p=${encodeURIComponent(p)}`)
  }

  const flash = useCallback((msg: string): void => {
    setTip(msg)
    window.clearTimeout(tipTimer.current)
    tipTimer.current = window.setTimeout(() => setTip(''), 3200)
  }, [])

  /* 本地视频同样支持 4K 超分（和在线播放共用一套引擎与档位设置） */
  const { busy: upscaleBusy, error: upscaleError } = useAnime4kUpscale(
    art,
    (settings.upscale ?? 'off') as UpscaleTier,
    flash
  )

  /* 本地视频同样支持当前帧 AI 超分 */
  const aiUpscale = useAiUpscale(art, flash)

  /* 本地视频也套用画面缩放/比例设置，和在线播放页保持同一套几何变量 */
  useEffect(() => {
    const a = art
    if (!a) return
    const box = (a as unknown as { template?: { $player?: HTMLElement | null } }).template?.$player ?? null
    const v = a.video as HTMLVideoElement | undefined
    if (!box || !v) return
    const apply = (): void => {
      const zoom = settings.videoZoom ?? 'default'
      const areaW = box.clientWidth
      const areaH = box.clientHeight
      const vw = v.videoWidth
      const vh = v.videoHeight
      let left = 0
      let top = 0
      let w = areaW
      let h = areaH
      let fit: 'contain' | 'fill' | 'cover' = 'contain'
      if (zoom === 'fill') fit = 'fill'
      else if (zoom === 'crop') fit = 'cover'
      else if (zoom === '16:9' || zoom === '4:3') {
        const r = zoom === '16:9' ? 16 / 9 : 4 / 3
        if (areaW > 0 && areaH > 0) {
          if (areaW / areaH > r) {
            h = areaH
            w = areaH * r
            left = (areaW - w) / 2
          } else {
            w = areaW
            h = areaW / r
            top = (areaH - h) / 2
          }
        }
        fit = 'fill'
      } else if (zoom === 'original' && vw > 0 && vh > 0) {
        w = vw
        h = vh
        left = (areaW - w) / 2
        top = (areaH - h) / 2
        fit = 'fill'
      }
      box.classList.add('mx-geom')
      box.style.setProperty('--mx-video-top', `${top}px`)
      box.style.setProperty('--mx-video-left', `${left}px`)
      box.style.setProperty('--mx-video-w', `${w}px`)
      box.style.setProperty('--mx-video-h', `${h}px`)
      box.style.setProperty('--mx-video-fit', fit)
    }
    apply()
    a.on('resize', apply)
    a.on('fullscreen', apply)
    a.on('webFullscreen', apply)
    v.addEventListener('loadedmetadata', apply)
    return () => {
      a.off('resize', apply)
      a.off('fullscreen', apply)
      a.off('webFullscreen', apply)
      v.removeEventListener('loadedmetadata', apply)
    }
  }, [art, settings.videoZoom])

  /* 每集看到哪（0~1）：直接用本地存的进度，切集时能看出哪几集看过 */
  const progressOf = (p: string): number => {
    const v = readPos(p)
    if (!v.dur || v.dur <= 0) return 0
    return Math.min(1, Math.max(0, v.pos / v.dur))
  }

  /* 改名：只改磁盘上的文件名，顺手把播放列表和「最近播放」跟着换过去 */
  const doRename = async (f: LocalVideo, raw: string): Promise<void> => {
    if (renamingRef.current) return
    const name = raw.trim()
    setRename(null)
    if (!name || name === f.name) return
    renamingRef.current = true
    try {
      await applyRename(f, name)
    } finally {
      renamingRef.current = false
    }
  }

  const applyRename = async (f: LocalVideo, name: string): Promise<void> => {
    const r = await window.api.local.rename(f.path, name)
    if (!r.ok || !r.path || !r.folder) {
      flash(r.error ?? '改不了名')
      return
    }
    const dest = r.path
    /* 进度是按完整路径存的，改完名得把它挪到新键上，否则这一集的「看到哪」就丢了 */
    try {
      const old = localStorage.getItem(posKey(f.path))
      if (old) {
        localStorage.setItem(posKey(dest), old)
        localStorage.removeItem(posKey(f.path))
      }
    } catch {
      /* 存不了就算了 */
    }
    const newName = dest.split(/[\\/]/).pop() ?? name
    setRecent((prev) => {
      const next = prev.map((x) => (x.path === f.path ? { ...x, path: dest, name: newName } : x))
      writeRecent(next)
      return next
    })
    setFolder(r.folder)
    /* 正在播的就是这个文件：换到新地址接着放（进度 5 秒一存，接上差不了几秒） */
    if (f.path.toLowerCase() === (current?.path ?? '').toLowerCase()) {
      setIndex(r.folder.index)
      navigate(`/local?p=${encodeURIComponent(dest)}`, { replace: true })
    } else {
      /* 改的是播放列表里的别的集：保持当前这一集继续播，别顺手跳过去 */
      const keep = current ? r.folder.files.findIndex((x) => x.path.toLowerCase() === current.path.toLowerCase()) : -1
      setIndex(keep >= 0 ? keep : 0)
    }
    flash('已改名')
  }

  /* 右键菜单：点别处或按 Esc 收掉 */
  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenu(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menu])

  /* 播放列表收起来时，挂在上面的菜单和输入框一起收掉，别留在画面上 */
  useEffect(() => {
    if (rail) return
    setMenu(null)
    setRename(null)
  }, [rail])

  /* 真弹出来量一次高度，超出窗口就贴回去（菜单高度随内容变，靠常量估不准） */
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const pad = 8
    const r = el.getBoundingClientRect()
    let dx = 0
    let dy = 0
    if (r.bottom > window.innerHeight - pad) dy = window.innerHeight - pad - r.bottom
    if (r.right > window.innerWidth - pad) dx = window.innerWidth - pad - r.right
    if (r.top + dy < pad) dy = pad - r.top
    if (r.left + dx < pad) dx = pad - r.left
    if (dx || dy) {
      el.style.left = `${r.left + dx}px`
      el.style.top = `${r.top + dy}px`
    }
  }, [menu])

  const openDialog = async (): Promise<void> => {
    const f = await window.api.local.open()
    if (!f) return
    if (!f.ok || !f.current) {
      setErr(f.error ?? '这个文件打不开')
      return
    }
    pick(f.current.path)
  }

  const dropRecent = (p: string): void => {
    const list = recent.filter((r) => r.path !== p)
    setRecent(list)
    writeRecent(list)
    try {
      localStorage.removeItem(posKey(p))
    } catch {
      /* ignore */
    }
  }

  /* ------------------------------- 列表页 ------------------------------- */
  if (!paramPath) {
    return (
      <div className="page">
        <div className="cat-bar">
          <h2 className="page-title">本地视频</h2>
          <div className="cat-tools">
            {recent.length ? <span className="cat-count">{recent.length} 个</span> : null}
            <button type="button" className="btn btn-sm" onClick={() => void openDialog()}>
              <Icon name="folder" size={14} /> 打开文件
            </button>
          </div>
        </div>

        <div className="local-hint">
          把视频或整个文件夹拖进窗口就能播；文件夹里的片子会自动排成播放列表，看到哪下次接着看。
        </div>

        {recent.length ? (
          <div className="local-list">
            {recent.map((r) => {
              const pct = r.dur > 0 ? Math.min(100, Math.round((r.pos / r.dur) * 100)) : 0
              return (
                <div className="local-row" key={r.path}>
                  <button type="button" className="local-main" onClick={() => pick(r.path)}>
                    <span className="local-ic">
                      <Icon name="play" size={14} />
                    </span>
                    <span className="local-meta">
                      <span className="local-name" title={r.path}>
                        {r.name}
                      </span>
                      <span className="local-sub">
                        {r.dur ? `${fmtTime(r.pos)} / ${fmtTime(r.dur)}` : '看到 ' + fmtTime(r.pos)}
                        {pct ? ` · ${pct}%` : ''}
                      </span>
                    </span>
                  </button>
                  <div className="local-tools">
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="在文件夹中显示"
                      onClick={() => void window.api.local.reveal(r.path)}
                    >
                      定位
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="从列表里去掉（不删文件）"
                      onClick={() => dropRecent(r.path)}
                    >
                      <Icon name="close" size={13} />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="empty-tip">
            还没有播过本地视频。点右上角「打开文件」，或者直接把视频拖进窗口。
          </div>
        )}
      </div>
    )
  }

  /* ------------------------------- 播放页 ------------------------------- */
  return (
    <div className={`local-page${rail ? ' with-rail' : ''}`}>
      <div className="local-stage" ref={stageRef} />
      <div className="local-top">
        <button
          type="button"
          className="lb-btn"
          title="返回本地视频列表"
          onClick={() => navigate('/local')}
        >
          <Icon name="left" size={18} />
        </button>
        <div className="local-title">
          <div className="local-title-main">{current?.name ?? (busy ? '正在打开…' : '本地视频')}</div>
          <div className="local-title-sub">
            {folder?.dir ?? ''}
            {current ? ` · ${sizeText(current.size)}` : ''}
            {files.length > 1 ? ` · 第 ${index + 1}/${files.length} 个` : ''}
          </div>
        </div>
        <div className="local-actions">
          <button type="button" className="lb-btn" title="打开别的视频" onClick={() => void openDialog()}>
            <Icon name="folder" size={17} />
          </button>
          <button
            type="button"
            className="lb-btn"
            title="在文件夹中显示"
            onClick={() => current && void window.api.local.reveal(current.path)}
          >
            <Icon name="layers" size={17} />
          </button>
          <button
            type="button"
            className={`lb-btn${rail ? ' on' : ''}`}
            title="播放列表"
            onClick={() => setRail((v) => !v)}
          >
            <Icon name="list" size={17} />
          </button>
        </div>
      </div>

      {!started && !err ? (
        <div className="local-loading">
          <div className="local-loading-card">{busy ? '正在打开…' : '正在加载本地文件…'}</div>
        </div>
      ) : null}
      {err ? (
        <div className="local-loading">
          <div className="local-loading-card err">
            <div>{err}</div>
            <div className="local-err-tip">mp4 / mov / webm 最稳；mkv、avi、rmvb 这类要看内部编码，放不了就换个文件。</div>
          </div>
        </div>
      ) : null}

      {/* 底栏跟在线播放页是同一条（components/PlayerBar），本地没有弹幕/下载，
          那些按钮不传回调就不画 */}
      <PlayerBar
        art={art}
        dock={false}
        shift={false}
        dmOn={false}
        dmText=""
        prev={index > 0 ? index - 1 : -1}
        next={index < files.length - 1 ? index + 1 : -1}
        epOpen={rail}
        onPrev={() => {
          const f = files[index - 1]
          if (f) pick(f.path)
        }}
        onNext={() => {
          const f = files[index + 1]
          if (f) pick(f.path)
        }}
        onOpenEp={() => setRail((v) => !v)}
        upscale={(settings.upscale ?? 'off') as UpscaleTier}
        upscaleBusy={upscaleBusy}
        upscaleError={upscaleError}
        onUpscale={(tier) => updateSettings({ upscale: tier })}
        onAiUpscale={(model) => void aiUpscale.run(model)}
        aiUpscaleBusy={aiUpscale.busy}
        zoom={settings.videoZoom ?? 'default'}
        onZoom={(mode) => updateSettings({ videoZoom: mode })}
        decodeMode={settings.decodeMode ?? 'hard'}
        onDecodeMode={(mode) => updateSettings({ decodeMode: mode })}
        titleKey={current?.name ?? ''}
      />

      {rail && files.length ? (
        <aside className="local-rail">
          <div className="local-rail-head">
            <span>播放列表</span>
            <div className="local-rail-tools">
              <span className="local-rail-count">{files.length}</span>
              <button
                type="button"
                className="lb-mini"
                title="在文件夹中显示"
                onClick={() => current && void window.api.local.reveal(current.path)}
              >
                <Icon name="folder" size={14} />
              </button>
            </div>
          </div>
          <div className="local-rail-list" ref={listRef}>
            {files.map((f, i) => {
              const pct = progressOf(f.path)
              return (
                <div
                  key={f.path}
                  className={`lp-item${i === index ? ' on' : ''}${rename?.i === i ? ' editing' : ''}`}
                  title={f.path}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (rename?.i === i) return
                    pick(f.path)
                  }}
                  onKeyDown={(e) => {
                    if (rename?.i === i) return
                    if (e.key === 'Enter' || e.key === ' ') pick(f.path)
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    /* 贴着鼠标右下弹出；右边/下边放不下就翻到左/上方，别盖住刚点的那一条 */
                    const MW = 196
                    const MH = 216
                    let x = e.clientX + 2
                    let y = e.clientY + 2
                    if (x + MW > window.innerWidth - 8) x = Math.max(8, e.clientX - MW - 6)
                    if (y + MH > window.innerHeight - 8) y = Math.max(8, e.clientY - MH - 6)
                    /* 播放列表在右边贴边，菜单统一放到列表左边的画面上，不遮住列表 */
                    const railEl = (e.currentTarget as HTMLElement).closest('.local-rail')
                    if (railEl) {
                      const rr = railEl.getBoundingClientRect()
                      x = Math.max(8, rr.left - MW - 8)
                    }
                    setMenu({ x, y, i })
                  }}
                >
                  <span className="lp-idx">{String(i + 1).padStart(2, '0')}</span>
                  <span className="lp-main">
                    {rename?.i === i ? (
                      <input
                        className="lp-edit"
                        value={rename.value}
                        autoFocus
                        spellCheck={false}
                        onChange={(e) => setRename({ i, value: e.target.value })}
                        onClick={(e) => e.stopPropagation()}
                        onMouseDown={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          e.stopPropagation()
                          if (e.key === 'Enter') void doRename(f, rename.value)
                          if (e.key === 'Escape') setRename(null)
                        }}
                        onBlur={() => void doRename(f, rename.value)}
                      />
                    ) : (
                      <>
                        <span className="lp-name">{f.name}</span>
                        <span className="lp-meta">
                          {pct > 0 ? <em className="lp-pct">看到 {Math.round(pct * 100)}%</em> : null}
                          <em className="lp-size">{sizeText(f.size)}</em>
                        </span>
                        {pct > 0 ? (
                          <span className="lp-bar">
                            <i style={{ width: `${Math.min(100, pct * 100)}%` }} />
                          </span>
                        ) : null}
                      </>
                    )}
                  </span>
                </div>
              )
            })}
          </div>
        </aside>
      ) : null}

      {/* 播放列表的右键菜单：改名 / 定位 / 复制，都在这一条里 */}
      {menu && files[menu.i] ? (
        <>
          <div
            className="lm-mask"
            onMouseDown={() => setMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault()
              setMenu(null)
            }}
          />
          <div
            ref={menuRef}
            className="lm-menu"
            style={{ left: menu.x, top: menu.y }}
            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="lm-title">{files[menu.i].name}</div>
            <button type="button" className="lm-item" onClick={() => { pick(files[menu.i].path); setMenu(null) }}>
              <Icon name="play" size={14} /> 播放这一集
            </button>
            <button
              type="button"
              className="lm-item"
              onClick={() => {
                setRename({ i: menu.i, value: files[menu.i].name })
                setMenu(null)
              }}
            >
              <Icon name="edit" size={14} /> 重命名…
            </button>
            <div className="lm-sep" />
            <button
              type="button"
              className="lm-item"
              onClick={() => {
                void window.api.local.reveal(files[menu.i].path)
                setMenu(null)
              }}
            >
              <Icon name="folder" size={14} /> 在文件夹中显示
            </button>
            <button
              type="button"
              className="lm-item"
              onClick={() => {
                void navigator.clipboard.writeText(files[menu.i].name)
                setMenu(null)
                flash('文件名已复制')
              }}
            >
              <Icon name="copy" size={14} /> 复制文件名
            </button>
            <button
              type="button"
              className="lm-item"
              onClick={() => {
                void navigator.clipboard.writeText(files[menu.i].path)
                setMenu(null)
                flash('完整路径已复制')
              }}
            >
              <Icon name="copy" size={14} /> 复制完整路径
            </button>
          </div>
        </>
      ) : null}

      {tip ? <div className="local-toast">{tip}</div> : null}

      <AiUpscaleOverlay state={aiUpscale.state} onClose={aiUpscale.close} />
    </div>
  )
}