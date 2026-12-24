import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router-dom'
import { Icon } from '@/components/Icon'
import { QrCode } from '@/components/QrCode'
import { AiPanel } from '@/components/AiPanel'
import { healthLabel } from '@shared/health'
import type {
  BangumiSyncPriority,
  BangumiSyncState,
  CacheUsage,
  P2POffer,
  P2PPeer,
  ReleaseItem,
  ReleaseList,
  ReleaseRepo,
  SourceHealthReport
} from '@shared/types'
import {
  addSub,
  checkFollows,
  loadFollows,
  loadLibrary,
  loadSubs,
  removeSub,
  syncAll,
  syncSub,
  toggleSub,
  toggleSubHidden,
  toast,
  updateSettings,
  useStore
} from '@/store'

function fmtMb(n?: number): string {
  return n ? `${(n / 1048576).toFixed(1)} MB` : ''
}

function fmtBytes(n?: number): string {
  if (!n) return '0 KB'
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  return `${(n / 1048576).toFixed(1)} MB`
}

/** 手机直连 GitHub 的 release 域名常常打不开，镜像线路国内能直接下 */
function mirrorOf(url: string): string {
  return `https://gh-proxy.com/${url}`
}

/** 扫码窗：左侧二维码，右侧切线路 + 复制地址 */
function QrDialog({
  label,
  tag,
  assetUrl,
  onClose
}: {
  label: string
  tag: string
  assetUrl: string
  onClose: () => void
}): JSX.Element {
  const [via, setVia] = useState<'mirror' | 'direct'>('mirror')
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  const direct = assetUrl
  const url = via === 'mirror' ? mirrorOf(direct) : direct
  const fileName = direct.split('/').pop() ?? ''

  useEffect(() => {
    return () => window.clearTimeout(timer.current)
  }, [])

  async function copy(): Promise<void> {
    const ok = await window.api.copyText(url)
    if (!ok) return
    setCopied(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), 1600)
  }

  return createPortal(
    <div className="qr-mask" onClick={onClose}>
      <div className="qr-panel" onClick={(e) => e.stopPropagation()}>
        <header className="qr-head">
          <h3>
            扫码下载 · {label} <span className="muted">{tag}</span>
          </h3>
          <button type="button" className="upd-x" aria-label="关闭" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>

        <div className="qr-body">
          <div className="qr-box">
            <QrCode text={url} size={200} />
          </div>
          <div className="qr-side">
            <div className="seg seg-sm" role="group" aria-label="扫码线路">
              <button
                type="button"
                className={via === 'mirror' ? 'on' : ''}
                onClick={() => setVia('mirror')}
              >
                镜像（推荐）
              </button>
              <button
                type="button"
                className={via === 'direct' ? 'on' : ''}
                onClick={() => setVia('direct')}
              >
                GitHub 直连
              </button>
            </div>
            <p className="qr-tip">
              手机相机或微信扫这个码，浏览器下完直接安装。镜像线路国内手机不用翻墙，直连常打不开。
            </p>
            <p className="qr-url" title={url}>
              <span className="qr-url-tag">{via === 'mirror' ? '镜像' : '直连'}</span>
              {via === 'mirror' ? 'gh-proxy.com' : 'github.com'} / {fileName}
            </p>
            <button type="button" className="btn btn-sm qr-copy" onClick={() => void copy()}>
              {copied ? '已复制' : '复制这个地址'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}

/** 「v1.0.9」→「2026-12-13」 */
function fmtDay(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 更新简介太长，收起时只留第一句摘要（「本版改动」这类小标题不掺进摘要里） */
function briefOf(notes: string): string {
  const lines = notes.split('\n').map((l) => l.trim()).filter(Boolean)
  const heading = (s: string): boolean => s.replace(/^·\s*/, '').length <= 14 && !/[。，：]/.test(s)
  const pick = lines.find((l) => !heading(l)) ?? lines[0] ?? ''
  const one = pick.replace(/^·\s*/, '')
  return one.length > 88 ? `${one.slice(0, 88).trimEnd()}…` : one
}

/**
 * 一个平台的全部版本：一行一版，下载 / 复制链接 / 扫码。
 *
 * 默认只展示最新版，其余收进「展开其余 N 个版本」。
 * 链接复制的是镜像地址：国内电脑和手机多半打不开 github.com，
 * 走 gh-proxy 直接就能下。
 */
function ReleaseGroup({
  label,
  data,
  withQr
}: {
  label: string
  data: ReleaseList | null
  withQr: boolean
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [qrAt, setQrAt] = useState<string | null>(null)
  const [copiedAt, setCopiedAt] = useState('')
  const [notesAt, setNotesAt] = useState('')
  const timer = useRef(0)

  useEffect(() => {
    return () => window.clearTimeout(timer.current)
  }, [])

  const items = data?.items ?? []
  /* 默认只摆最新一版，其余收在「展开其余 N 个版本」里 */
  const head = items.slice(0, 1)
  const rest = items.slice(1)

  async function copy(tag: string, url: string): Promise<void> {
    const ok = await window.api.copyText(mirrorOf(url))
    if (!ok) return
    setCopiedAt(tag)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopiedAt(''), 1600)
  }

  function rows(list: ReleaseItem[], markFirst: boolean): JSX.Element[] {
    return list.map((it, i) => (
      <div className="rel-item" key={it.tag}>
        <div className="kv rel-row">
          <div className="kv-key">
            <span className="mono rel-tag">{it.tag}</span>
            {markFirst && i === 0 ? <span className="rel-new">最新</span> : null}
          </div>
          <div className="kv-value">
            {typeof it.downloads === 'number' ? (
              <span
                className="muted rel-dl"
                title="GitHub Release 附件的累计下载次数，只能看版本分布，不等于独立用户数"
              >
                下载 {it.downloads} 次
              </span>
            ) : null}
            <span className="muted rel-size">{fmtMb(it.size)}</span>
            <span className="muted rel-date">{fmtDay(it.publishedAt)}</span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => void window.api.openExternal(mirrorOf(it.assetUrl))}
            >
              <Icon name="download" size={13} /> 下载
            </button>
            <button
              type="button"
              className="btn btn-sm rel-copy"
              title={mirrorOf(it.assetUrl)}
              onClick={() => void copy(it.tag, it.assetUrl)}
            >
              {copiedAt === it.tag ? '已复制' : '复制链接'}
            </button>
            {withQr ? (
              <button
                type="button"
                className="btn btn-sm rel-qr"
                title="手机扫码直接下载"
                onClick={() => setQrAt(it.tag)}
              >
                <Icon name="qr" size={13} /> 扫码
              </button>
            ) : null}
          </div>
        </div>
        {it.notes ? (
          <p
            className={'rel-notes' + (notesAt === it.tag ? ' is-open' : '')}
            title={notesAt === it.tag ? '点一下收起' : '点一下看完整更新说明'}
            onClick={() => setNotesAt(notesAt === it.tag ? '' : it.tag)}
          >
            {notesAt === it.tag ? it.notes : briefOf(it.notes)}
          </p>
        ) : null}
      </div>
    ))
  }

  const qrItem = items.find((it) => it.tag === qrAt)

  return (
    <div className="rel-group">
      <div className="rel-head">
        <span className="rel-name">{label}</span>
        {items.length ? <span className="muted">{items.length} 个版本</span> : null}
        {items.length && rest.length ? (
          <button
            type="button"
            className="rel-more rel-more-inline"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? '收起' : `展开其余 ${rest.length} 个版本`}
          </button>
        ) : null}
      </div>
      {items.length ? (
        <>
          {rows(head, true)}
          {open ? rows(rest, false) : null}
        </>
      ) : (
        <div className="kv rel-row">
          <div className="kv-key muted">{data ? '查询失败' : '查询中…'}</div>
          <div className="kv-value muted">
            {data ? data.error || '没有可下载的版本' : '正在向 GitHub 要版本列表'}
            {data?.pageUrl ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void window.api.openExternal(data.pageUrl)}
              >
                去仓库
              </button>
            ) : null}
          </div>
        </div>
      )}
      {qrItem ? (
        <QrDialog
          label={label}
          tag={qrItem.tag}
          assetUrl={qrItem.assetUrl}
          onClose={() => setQrAt(null)}
        />
      ) : null}
    </div>
  )
}

/** 数据源健康检查：采集站 / 弹幕节点 / 豆瓣 / TMDB / AI 一键探活 */
function HealthPanel(): JSX.Element {
  const [report, setReport] = useState<SourceHealthReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const run = useCallback(async (): Promise<void> => {
    setBusy(true)
    setErr('')
    try {
      const r = await window.api.healthCheck()
      setReport(r)
    } catch (e) {
      setErr((e as Error).message || '检查失败')
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void run()
  }, [run])

  const coolUntil = report?.douban.until
    ? new Date(report.douban.until).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : ''

  return (
    <div className="panel">
      <div className="kv">
        <div className="kv-key">
          检查结果
          {report ? <span className="muted health-at"> · {new Date(report.at).toLocaleTimeString('zh-CN')}</span> : null}
        </div>
        <div className="kv-value">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run()}>
            <Icon name="refresh" size={13} /> {busy ? '检查中…' : '重新检查'}
          </button>
          {err ? <span className="dl-row-err"> {err}</span> : null}
        </div>
      </div>

      <div className="kv">
        <div className="kv-key">采集站点</div>
        <div className="kv-value health-list">
          {!report && busy ? <span className="muted">正在探测…</span> : null}
          {report && report.sites.length === 0 ? <span className="muted">没有启用的采集站</span> : null}
          {report?.sites.map((s) => {
            const stat = report.stats?.[s.id]
            const sample = stat ? stat.ok + stat.fail : 0
            const rate = sample > 0 ? Math.round(((stat?.ok ?? 0) / sample) * 100) : null
            const playText = stat && sample > 0 ? healthLabel(stat).replace(/^成功率/, '播放') : ''
            const probeAt = new Date(report.at).toLocaleString('zh-CN', { hour12: false })
            return (
              <span
                key={s.id}
                className={`health-chip${s.ok ? ' is-ok' : ' is-bad'}`}
                title={`${s.name} · 最近测活 ${probeAt} · ${s.ok ? `接口正常 ${s.ms} ms` : `接口失败：${s.error || '无响应'}`}${playText ? ` · ${playText}` : ' · 暂无播放样本'}`}
              >
                <i className="health-dot" />
                {s.name}
                <em>{s.ok ? `${s.ms}ms` : s.error || '失败'}</em>
                {rate !== null ? (
                  <em className={`health-chip-stat${rate < 50 ? ' is-low' : ''}`}>播放 {playText.replace(/^播放 /, '')}</em>
                ) : (
                  <em className="health-chip-stat">暂无播放样本</em>
                )}
              </span>
            )
          })}
        </div>
      </div>

      <div className="kv">
        <div className="kv-key">弹幕节点</div>
        <div className="kv-value health-list">
          {report && report.danmaku.length === 0 ? <span className="muted">没有配置弹幕源</span> : null}
          {report?.danmaku.map((d) => (
            <span key={d.base} className={`health-chip${d.ok ? ' is-ok' : ' is-bad'}`} title={d.error || `响应 ${d.ms} ms`}>
              <i className="health-dot" />
              {d.base.replace(/^https?:\/\//, '')}
              <em>{d.ok ? `${d.ms}ms` : d.error || '失败'}</em>
            </span>
          ))}
        </div>
      </div>

      <div className="kv">
        <div className="kv-key">评分与剧照</div>
        <div className="kv-value health-list">
          <span className={`health-chip${report?.douban.hasCookie ? ' is-ok' : ''}`}>
            <i className="health-dot" />
            豆瓣登录 {report ? (report.douban.hasCookie ? '已登录' : '未登录（部分资料会缺）') : '—'}
          </span>
          <span className={`health-chip${report?.douban.cooling ? ' is-bad' : ' is-ok'}`}>
            <i className="health-dot" />
            {report?.douban.cooling ? `豆瓣风控冷却中，约 ${coolUntil} 恢复` : '豆瓣接口正常'}
            {report?.douban.strikes ? <em>累计 {report.douban.strikes} 次</em> : null}
          </span>
          <span className={`health-chip${report?.tmdb ? ' is-ok' : ''}`}>
            <i className="health-dot" />
            TMDB {report?.tmdb ? '已填 Key' : '未填（可选）'}
          </span>
          <span className={`health-chip${report?.ai ? ' is-ok' : ''}`}>
            <i className="health-dot" />
            AI 找片 {report?.ai ? '已配置' : '未配置'}
          </span>
        </div>
      </div>

      {report ? (
        <div className="kv">
          <div className="kv-key">封面缓存</div>
          <div className="kv-value muted">
            {report.covers.files} 张 · {fmtBytes(report.covers.bytes)}
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** 维护：封面缓存清理 + 本地崩溃日志导出 */
function MaintenancePanel(): JSX.Element {
  const [usage, setUsage] = useState<CacheUsage | null>(null)
  const [crash, setCrash] = useState<{ text: string; bytes: number; path: string } | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')

  const loadUsage = useCallback(async (): Promise<void> => {
    try {
      setUsage(await window.api.cacheUsage())
    } catch {
      setUsage(null)
    }
  }, [])

  const loadCrash = useCallback(async (): Promise<void> => {
    try {
      const r = await window.api.crashRead()
      setCrash({ text: r.text, bytes: r.bytes, path: r.path })
    } catch {
      setCrash(null)
    }
  }, [])

  useEffect(() => {
    void loadUsage()
    void loadCrash()
  }, [loadUsage, loadCrash])

  const clearAll = async (): Promise<void> => {
    const ok = window.confirm(
      '确定一键清空缓存吗？\n\n会清空：封面与横图缓存、网页运行缓存、AI 超分模型（下次使用会重新下载）。\n不会动：收藏、订阅、播放历史、设置、下载的视频、AI 超分生成的图片。'
    )
    if (!ok) return
    setBusy('all')
    setNote('')
    try {
      const r = await window.api.cacheClearAll()
      setUsage(r.after)
      const left = r.after.totalBytes
      setNote(
        `已清空缓存，释放 ${fmtBytes(r.freedBytes)}` +
          (left > 512 * 1024 ? `；仍有 ${fmtBytes(left)} 正被运行中的程序占用，重启软件后会自动释放。` : '。')
      )
    } catch (e) {
      setNote(`清空失败：${(e as Error).message}`)
    } finally {
      setBusy('')
    }
  }

  const exportCrash = async (): Promise<void> => {
    setBusy('export')
    setNote('')
    try {
      const r = await window.api.crashExport()
      if (r.canceled) return
      setNote(r.ok ? `崩溃日志已导出到：${r.path ?? ''}` : `导出失败：${r.error ?? ''}`)
    } catch (e) {
      setNote(`导出失败：${(e as Error).message}`)
    } finally {
      setBusy('')
    }
  }

  const clearCrash = async (): Promise<void> => {
    if (!window.confirm('确定清空本地崩溃日志吗？')) return
    await window.api.crashClear()
    await loadCrash()
    setNote('崩溃日志已清空')
  }

  const tail = crash?.text ? crash.text.slice(-900) : ''

  return (
    <div className="panel">
      <div className="kv cache-total-row">
        <div className="kv-key">缓存占用空间</div>
        <div className="kv-value">
          <span className="cache-total-bytes">{usage ? fmtBytes(usage.totalBytes) : '计算中…'}</span>
          <button type="button" className="btn btn-sm btn-accent" disabled={busy === 'all' || !usage} onClick={() => void clearAll()}>
            {busy === 'all' ? '清空中…' : '一键清空缓存'}
          </button>
          <button type="button" className="btn btn-sm" disabled={busy === 'all'} onClick={() => void loadUsage()}>
            刷新
          </button>
        </div>
      </div>
      <div className="cache-breakdown">
        <span>
          封面与横图：<b>{usage ? `${usage.cover.files} 张 · ${fmtBytes(usage.cover.bytes)}` : '…'}</b>
        </span>
        <span>
          网页运行缓存：<b>{usage ? fmtBytes(usage.web.bytes) : '…'}</b>
        </span>
        <span>
          AI 超分模型：<b>{usage ? fmtBytes(usage.aiModels.bytes) : '…'}</b>
        </span>
      </div>
      <p className="muted cache-hint">
        清空缓存不影响收藏、订阅、播放历史、设置、下载的视频和 AI 超分生成的图片；AI 超分模型清空后，下次使用会自动重新下载。
      </p>
      <div className="kv">
        <div className="kv-key">崩溃日志</div>
        <div className="kv-value">
          <span className="muted">
            {crash?.bytes ? `${(crash.bytes / 1024).toFixed(1)} KB · 只存在本机` : '暂无记录（只存本机，不会自动上传）'}
          </span>
          <button type="button" className="btn btn-sm" disabled={busy === 'export'} onClick={() => void exportCrash()}>
            {busy === 'export' ? '导出中…' : '导出日志'}
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void loadCrash()}>
            刷新
          </button>
          <button type="button" className="btn btn-sm" disabled={!crash?.bytes} onClick={() => void clearCrash()}>
            清空
          </button>
        </div>
      </div>
      {tail ? <pre className="crash-preview">{tail}</pre> : null}
      {note ? <p className="muted upd-tip">{note}</p> : null}
    </div>
  )
}

type SettingsGroupId = 'mode' | 'source' | 'play' | 'sync' | 'extend' | 'data'

const SETTINGS_GROUPS: { id: SettingsGroupId; label: string; sub: string; icon: string }[] = [
  { id: 'mode', label: '模式', sub: '在线找片 · 自有片库', icon: 'home' },
  { id: 'source', label: '片源与数据', sub: '订阅 · 弹幕 · 评分 · 健康', icon: 'layers' },
  { id: 'play', label: '播放与界面', sub: '播放 · 首页 · 托盘', icon: 'play' },
  { id: 'sync', label: '同步与追剧', sub: '追剧 · Bangumi · 云同步', icon: 'repeat' },
  { id: 'extend', label: '扩展功能', sub: 'AI · 隐私 · 互传', icon: 'sparkle' },
  { id: 'data', label: '数据与关于', sub: '缓存 · 备份 · 版本', icon: 'settings' }
]

const SETTINGS_SECTIONS: {
  id: string
  group: SettingsGroupId
  title: string
  desc: string
  keywords: string
}[] = [
  {
    id: 'library-mode',
    group: 'mode',
    title: '自有片库模式',
    desc: '隐藏在线找片与推荐入口，首页只显示本地视频和 NAS 片库',
    keywords: '自有片库 模式 空白 纯片库 本地视频 nas webdav emby jellyfin plex 在线找片 退出'
  },
  {
    id: 'add-sub',
    group: 'source',
    title: '添加订阅',
    desc: '支持 TVBox 整包/多仓 JSON、苹果CMS 单接口、M3U 点播、猫源 .js.md5、JS 脚本，或本机路径',
    keywords: 'tvbox 多仓 m3u 猫源 catpaw js 订阅 片源 添加 地址 路径 json'
  },
  {
    id: 'subs',
    group: 'source',
    title: '我的订阅',
    desc: '管理已添加的订阅源，可同步、隐藏到隐私空间或删除',
    keywords: '订阅 同步 列表 隐藏 隐私 删除 站点 全部同步 刷新'
  },
  {
    id: 'play',
    group: 'play',
    title: '播放',
    desc: '自动下一集、缓冲、倍速、预检、海报角标与快捷键',
    keywords: '播放 自动下一集 系统媒体控制 缓冲 档位 长按倍速 预检 片源 规格角标 快捷键 音量 全屏'
  },
  {
    id: 'danmaku',
    group: 'source',
    title: '弹幕源',
    desc: '最多 8 个地址，按优先顺序自动切换，可仅使用弹弹play',
    keywords: '弹幕 弹幕源 地址 切换 弹幕库 弹弹play dandan'
  },
  {
    id: 'home',
    group: 'play',
    title: '首页',
    desc: '模块开关、每行几列',
    keywords: '首页 模块 开关 列数 布局'
  },
  {
    id: 'follow',
    group: 'sync',
    title: '追剧提醒',
    desc: '软件运行期间定时检查新集，系统通知 + 侧栏红点',
    keywords: '追剧 提醒 新集 通知 侧栏 红点'
  },
  {
    id: 'follow-sync',
    group: 'sync',
    title: '追剧同步',
    desc: '手机、平板、PC 填同一个同步码，追剧列表和已看集数自动对齐',
    keywords: '追剧 同步 同步码 内测 手机 平板 pc'
  },
  {
    id: 'bangumi-sync',
    group: 'sync',
    title: 'Bangumi 同步',
    desc: '绑定 Access Token，把在看/想看/看过/搁置/抛弃和 Bangumi 账号双向同步',
    keywords: 'bangumi 追番 同步 番剧 动画 access token 授权码 在看 想看 看过 搁置 抛弃'
  },
  {
    id: 'cloud-sync',
    group: 'sync',
    title: '云同步',
    desc: '进度、收藏、订阅、弹幕映射放进网盘目录，多台机器共用',
    keywords: '云同步 网盘 百度 同步盘 进度 收藏 订阅 弹幕映射'
  },
  {
    id: 'tray',
    group: 'play',
    title: '托盘',
    desc: '关窗口时留在托盘，托盘菜单里也能控制播放',
    keywords: '托盘 最小化 关闭 窗口 后台 播放控制'
  },
  {
    id: 'rating',
    group: 'source',
    title: '评分与剧照',
    desc: '豆瓣登录抓评分；TMDB Key 可选，用来补横版剧照',
    keywords: '评分 剧照 豆瓣 登录 cookie tmdb key 横版 海报'
  },
  {
    id: 'health',
    group: 'source',
    title: '数据源健康',
    desc: '采集站、弹幕节点、豆瓣、TMDB 和 AI 一键探活，叠加历史播放命中率与首帧',
    keywords: '健康 探活 数据源 采集站 豆瓣 tmdb ai 冷却 节点'
  },
  {
    id: 'releases',
    group: 'data',
    title: '全部版本',
    desc: '电脑端、安卓各版本都在这儿，复制链接直接能下',
    keywords: '版本 下载 更新 安卓 手机 平板 pc github release 二维码'
  },
  {
    id: 'ai',
    group: 'extend',
    title: 'AI 找片',
    desc: 'BYOK 多模型：保存多套服务商，说一句想找什么就去找、去播、去下',
    keywords: 'ai 找片 模型 api deepseek 服务商 byok'
  },
  {
    id: 'privacy',
    group: 'extend',
    title: '隐私空间',
    desc: '独立片库 + 隐藏订阅，密码保护',
    keywords: '隐私 空间 密码 隐藏 订阅 独立片库'
  },
  {
    id: 'p2p',
    group: 'extend',
    title: '局域网互传',
    desc: '同一 Wi-Fi 下两台电脑直接传片，接收码 5 分钟内有效',
    keywords: '局域网 互传 p2p 接收码 wifi 传片'
  },
  {
    id: 'maintenance',
    group: 'data',
    title: '缓存与诊断',
    desc: '各类缓存占用统计与一键清空；崩溃日志只存本机，可一键导出',
    keywords: '缓存 清理 清空 占用 诊断 崩溃 日志 导出'
  },
  {
    id: 'backup',
    group: 'data',
    title: '备份',
    desc: '订阅、收藏、历史、设置、CMS 预设打成一个文件',
    keywords: '备份 导出 导入 恢复 迁移'
  },
  {
    id: 'about',
    group: 'data',
    title: '关于',
    desc: '版本、项目主页、数据目录与说明',
    keywords: '关于 版本 项目 主页 github 数据目录 说明'
  }
]

function LibraryModePanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const navigate = useNavigate()
  const [stage, setStage] = useState<0 | 1 | 2>(0)
  const [busy, setBusy] = useState(false)
  const on = settings.libraryMode === true

  async function enterLibraryMode(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      await updateSettings({ libraryMode: true })
      setStage(0)
      toast('已开启自有片库模式')
      navigate('/')
    } finally {
      setBusy(false)
    }
  }

  async function exitLibraryMode(): Promise<void> {
    await updateSettings({ libraryMode: false })
    toast('已退出自有片库模式，恢复在线找片')
    navigate('/')
  }

  return (
    <div className="panel">
      <div className="kv">
        <div className="kv-key">自有片库模式（仅自有片库）</div>
        <div className="kv-value ai-cfg-row">
          <span className="tag">{on ? '已开启' : '未开启'}</span>
          {on ? (
            <button type="button" className="btn btn-sm" onClick={() => void exitLibraryMode()}>
              <Icon name="home" size={13} /> 退出自有片库模式
            </button>
          ) : (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setStage(1)}>
              <Icon name="layers" size={13} /> 开启自有片库模式
            </button>
          )}
          <span className="muted kv-hint">隐藏在线找片与推荐入口，首页只显示本地视频和 NAS 片库</span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">当前状态</div>
        <div className="kv-value muted">
          {on
            ? '首页已切换为「我的片库」，侧栏只保留本地视频、NAS 片库、继续观看、隐私空间和设置。退出后立即恢复在线首页。'
            : '当前使用在线找片首页。开启后会切到「我的片库」，订阅、收藏、观看历史和设置都会原样保留，不会删除任何数据。'}
        </div>
      </div>

      {stage
        ? createPortal(
            <div
              className="confirm-mask"
              role="dialog"
              aria-modal="true"
              aria-label={stage === 1 ? '开启自有片库模式' : '确认开启自有片库模式'}
              onClick={() => {
                if (!busy) setStage(0)
              }}
            >
              <div className="confirm-box libmode-confirm-box" onClick={(e) => e.stopPropagation()}>
                <div className="confirm-icon">
                  <Icon name={stage === 1 ? 'layers' : 'alert'} size={18} />
                </div>
                <div className="confirm-copy">
                  <h3 className="confirm-title">{stage === 1 ? '开启自有片库模式？' : '再确认一次'}</h3>
                  {stage === 1 ? (
                    <>
                      <p className="confirm-sub">开启后，首页和侧栏会切换为自有片库界面：</p>
                      <ul className="libmode-list">
                        <li>首页换成「我的片库」，只显示本地视频和 NAS 片库</li>
                        <li>侧栏隐藏在线找片、电视直播、豆瓣、Bangumi 等入口</li>
                        <li>不会删除订阅、收藏、观看历史和其他设置，随时可以退出</li>
                      </ul>
                    </>
                  ) : (
                    <p className="confirm-sub">
                      确认后界面会立即切换到「我的片库」。之后可以在「设置 → 模式」点「退出自有片库模式」，恢复原来的在线首页。
                    </p>
                  )}
                </div>
                <div className="confirm-actions">
                  {stage === 2 ? (
                    <button type="button" className="btn" disabled={busy} onClick={() => setStage(1)}>
                      返回
                    </button>
                  ) : (
                    <button type="button" className="btn" disabled={busy} onClick={() => setStage(0)}>
                      取消
                    </button>
                  )}
                  {stage === 1 ? (
                    <button type="button" className="btn btn-primary" onClick={() => setStage(2)}>
                      下一步
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => void enterLibraryMode()}
                    >
                      {busy ? '正在开启…' : '确认开启'}
                    </button>
                  )}
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  )
}

export function Settings(): JSX.Element {
  const subs = useStore((s) => s.subs)
  const info = useStore((s) => s.info)
  const settings = useStore((s) => s.settings)
  const syncing = useStore((s) => s.syncing)
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState('')
  const [settingsGroup, setSettingsGroup] = useState<SettingsGroupId>(() => {
    try {
      const saved = localStorage.getItem('moviesmx.settingsGroup')
      return SETTINGS_GROUPS.some((g) => g.id === saved) ? (saved as SettingsGroupId) : 'source'
    } catch {
      return 'source'
    }
  })
  const [settingsQuery, setSettingsQuery] = useState('')
  const normalizedQuery = settingsQuery.trim().toLowerCase()
  const matchedSections = normalizedQuery
    ? SETTINGS_SECTIONS.filter((s) =>
        `${s.title} ${s.desc} ${s.keywords}`.toLowerCase().includes(normalizedQuery)
      )
    : []
  const sectionVisible = (id: string): boolean => {
    if (normalizedQuery) return matchedSections.some((s) => s.id === id)
    return SETTINGS_SECTIONS.find((s) => s.id === id)?.group === settingsGroup
  }
  const secClass = (id: string): string => `section settings-section${sectionVisible(id) ? ' is-visible' : ''}`
  const selectSettingsGroup = (id: SettingsGroupId): void => {
    setSettingsGroup(id)
    setSettingsQuery('')
    try {
      localStorage.setItem('moviesmx.settingsGroup', id)
    } catch {
      /* ignore */
    }
  }
  const [bkBusy, setBkBusy] = useState<'' | 'export' | 'import'>('')
  const [bkNote, setBkNote] = useState('')
  const [cookieDraft, setCookieDraft] = useState(settings.doubanCookie ?? '')
  const [tmdbDraft, setTmdbDraft] = useState(settings.tmdbApiKey ?? '')
  const [tmdbNote, setTmdbNote] = useState('')
  const [loginBusy, setLoginBusy] = useState(false)
  const [loginNote, setLoginNote] = useState('')
  const hasCookie = Boolean((settings.doubanCookie ?? '').trim())

  /* 全部版本：电脑端 + 安卓融合端，进页面就查，不写死版本号 */
  const [rel, setRel] = useState<Record<ReleaseRepo, ReleaseList | null>>({
    pc: null,
    phone: null
  })
  const [relBusy, setRelBusy] = useState(false)
  const [relOpen, setRelOpen] = useState(false)

  const loadReleases = useCallback(async (force = false): Promise<void> => {
    setRelBusy(true)
    await Promise.all(
      (['pc', 'phone'] as ReleaseRepo[]).map(async (k) => {
        try {
          const list = await window.api.update.releases(k, force)
          setRel((prev) => ({ ...prev, [k]: list }))
        } catch (err) {
          // 出错也要落个结果，别一直显示「查询中」
          setRel((prev) => ({
            ...prev,
            [k]: {
              ok: false,
              repo: '',
              pageUrl: '',
              items: [],
              error: (err as Error).message || '查询失败'
            }
          }))
        }
      })
    )
    setRelBusy(false)
  }, [])

  useEffect(() => {
    void loadReleases(false)
  }, [loadReleases])

  const siteCount = subs.reduce((n, s) => n + s.sites.length, 0)
  const liveCount = subs.reduce((n, s) => n + s.live.length, 0)

  /** 一键登录：弹豆瓣登录窗口，登录成功后主进程会把 Cookie 存好 */
  async function loginDouban(): Promise<void> {
    setLoginBusy(true)
    setLoginNote('')
    try {
      const r = await window.api.doubanLogin()
      if (r.ok) {
        setLoginNote('登录成功，Cookie 已保存。评分会在后台慢慢补上，回首页等一会儿就能看到豆瓣分。')
        // 让设置里的 cookie 显示跟上，同时清掉冷却
        await updateSettings({ doubanCookie: r.cookie ?? '' })
        setCookieDraft(r.cookie ?? '')
      } else {
        setLoginNote(r.error || '没有登录成功，可以再试一次')
      }
    } catch (err) {
      setLoginNote(`出错了：${(err as Error).message}`)
    } finally {
      setLoginBusy(false)
    }
  }

  async function saveCookie(): Promise<void> {
    setBusy('cookie')
    try {
      await updateSettings({ doubanCookie: cookieDraft.trim() })
    } finally {
      setBusy('')
    }
  }

  async function saveTmdbKey(): Promise<void> {
    setBusy('tmdb')
    try {
      const key = tmdbDraft.trim()
      await updateSettings({ tmdbApiKey: key })
      setTmdbDraft(key)
      setTmdbNote(key ? '已保存，豆瓣和采集站都没有横图时会用 TMDB 兜底' : '已清空，不再使用 TMDB')
    } finally {
      setBusy('')
    }
  }

  /** 导出：把订阅/收藏/历史/设置打成一个 .json，存哪自己选 */
  async function doExport(): Promise<void> {
    setBkBusy('export')
    setBkNote('')
    try {
      const r = await window.api.backup.export()
      if (r.canceled) setBkNote('已取消，没有导出')
      else if (r.ok) setBkNote(`已导出 ${r.files ?? 0} 个文件 · ${fmtBytes(r.bytes)} → ${r.path ?? ''}`)
      else setBkNote(`导出失败：${r.error ?? '未知原因'}`)
    } catch (err) {
      setBkNote(`导出出错了：${(err as Error).message}`)
    } finally {
      setBkBusy('')
    }
  }

  /** 导入：还原完会问要不要立刻重启，订阅、历史这些得重启才读得到 */
  async function doImport(): Promise<void> {
    if (!window.confirm('导入会覆盖当前的订阅、收藏、历史和设置，先导出一份再导入更稳。继续吗？')) return
    setBkBusy('import')
    setBkNote('')
    try {
      const r = await window.api.backup.import()
      if (r.canceled) setBkNote('已取消，没有导入')
      else if (r.ok) setBkNote(`已还原 ${r.files ?? 0} 个文件，正在重启…`)
      else setBkNote(`导入失败：${r.error ?? '未知原因'}`)
    } catch (err) {
      setBkNote(`导入出错了：${(err as Error).message}`)
    } finally {
      setBkBusy('')
    }
  }

  async function submit(): Promise<void> {
    const value = url.trim()
    if (!value) return
    setBusy('add')
    try {
      await addSub(value, name.trim() || undefined)
      setUrl('')
      setName('')
    } catch (err) {
      window.alert(`添加失败：${(err as Error).message}`)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="page settings-page">
      <div className="page-head settings-head">
        <div>
          <h1 className="page-title">设置</h1>
          <p className="page-sub">
            {siteCount} 个站点 · {liveCount} 个直播源 · {SETTINGS_SECTIONS.length} 项设置
          </p>
        </div>
        <div className="settings-search-box">
          <span className="settings-search-ic">
            <Icon name="search" size={15} />
          </span>
          <input
            value={settingsQuery}
            placeholder="搜索设置项，如：缓存 / 弹幕 / TMDB / 同步"
            aria-label="搜索设置项"
            onChange={(e) => setSettingsQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setSettingsQuery('')
            }}
          />
          {settingsQuery ? (
            <button
              type="button"
              className="settings-search-clear"
              aria-label="清空搜索"
              title="清空搜索"
              onClick={() => setSettingsQuery('')}
            >
              <Icon name="close" size={12} />
            </button>
          ) : null}
        </div>
      </div>

      <div className="settings-layout">
        <aside className="settings-nav" aria-label="设置分类">
          {SETTINGS_GROUPS.map((g) => {
            const count = SETTINGS_SECTIONS.filter((s) => s.group === g.id).length
            const active = !normalizedQuery && settingsGroup === g.id
            return (
              <button
                key={g.id}
                type="button"
                className={`settings-nav-item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => selectSettingsGroup(g.id)}
              >
                <span className="settings-nav-ic">
                  <Icon name={g.icon} size={16} />
                </span>
                <span className="settings-nav-main">
                  <span className="settings-nav-label">{g.label}</span>
                  <span className="settings-nav-sub">{g.sub}</span>
                </span>
                <span className="settings-nav-count">{count}</span>
              </button>
            )
          })}
          <div className="settings-nav-tip">按分类浏览，或直接搜索关键词</div>
        </aside>

        <div className="settings-content">
          {normalizedQuery ? (
            <div className="settings-result-head">
              <span>
                搜索「{settingsQuery.trim()}」
                <b>{matchedSections.length ? ` · 找到 ${matchedSections.length} 项` : ''}</b>
              </span>
              <button type="button" className="btn btn-sm" onClick={() => setSettingsQuery('')}>
                返回分类
              </button>
            </div>
          ) : null}

          {normalizedQuery && matchedSections.length === 0 ? (
            <div className="empty settings-empty">
              <Icon name="search" size={24} />
              <p>没有找到相关设置，换个关键词试试。</p>
            </div>
          ) : null}

          <section className={secClass('library-mode')}>
            <div className="section-head">
              <h3 className="section-title">自有片库模式</h3>
              <span className="section-more muted">隐藏在线找片与推荐入口，首页只显示本地视频和 NAS 片库</span>
            </div>
            <LibraryModePanel />
          </section>

          <section className={secClass('add-sub')}>
            <div className="section-head">
              <h3 className="section-title">添加订阅</h3>
          <span className="section-more muted">支持 TVBox 整包/多仓 JSON、苹果CMS 单接口、M3U 点播、猫源 .js.md5、JS 脚本或本机路径</span>
        </div>
        <div className="panel">
          <div className="form-row">
            <label className="field">
              <span className="field-label">名称（可选）</span>
              <input
                value={name}
                placeholder="留空用文件名或域名"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field grow">
              <span className="field-label">订阅地址 / 本地路径</span>
              <input
                value={url}
                placeholder="https://…/tvbox.json、…/index.js.md5、…/playlist.m3u 或 E:\config\api.json"
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit()
                }}
              />
            </label>
            <button type="button" className="btn btn-primary" disabled={busy === 'add'} onClick={() => void submit()}>
              {busy === 'add' ? <span className="spin" /> : <Icon name="plus" size={14} />} 添加
            </button>
          </div>
        </div>
      </section>

      <section className={secClass('subs')}>
        <div className="section-head">
          <h3 className="section-title">我的订阅</h3>
          <div className="head-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={syncing || !subs.length}
              title="把所有启用的订阅重新拉一遍"
              onClick={() => void syncAll()}
            >
              {syncing ? <span className="spin" /> : <Icon name="refresh" size={13} />} 全部同步
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void loadSubs()}>
              <Icon name="layers" size={13} /> 刷新列表
            </button>
          </div>
        </div>

        {subs.length ? (
          <div className="sub-list">
            {subs.map((sub) => (
              <div className={`sub-item${sub.enabled ? '' : ' off'}`} key={sub.id}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={sub.enabled}
                  aria-label={`${sub.name} 订阅开关`}
                  className={`switch${sub.enabled ? ' on' : ''}`}
                  title={sub.enabled ? '停用这个订阅' : '启用这个订阅'}
                  onClick={() => void toggleSub(sub.id, !sub.enabled)}
                >
                  <span />
                </button>
                <div className="sub-main">
                  <div className="sub-name">
                    {sub.name}
                    <span className="tag">{sub.sites.length} 站点</span>
                    {sub.sourceType === 'catpaw' ? <span className="tag">猫源</span> : null}
                    {sub.sourceType === 'm3u' ? <span className="tag">M3U</span> : null}
                    {sub.sourceType === 'js' ? <span className="tag">JS</span> : null}
                    {sub.sourceType === 'catpaw' && sub.sites.length === 0 ? <span className="tag">待配置</span> : null}
                    {sub.live.length ? <span className="tag">{sub.live.length} 直播</span> : null}
                    {sub.hidden ? <span className="tag">隐私隐藏</span> : null}
                    {sub.error ? <span className="tag tag-error">有错误</span> : null}
                  </div>
                  <div className="sub-url" title={sub.url || '（从旧版导入）'}>
                    {sub.url || '从旧版数据导入'}
                  </div>
                </div>
                <div className="sub-actions">
                  {sub.sourceType === 'catpaw' ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="在浏览器打开猫源配置页，添加或管理猫源里的片源，保存后点「同步」即可"
                      onClick={() => {
                        setBusy(sub.id)
                        void window.api.subs
                          .openCatPaw(sub.id)
                          .catch((e: unknown) => window.alert(`打开猫源配置页失败：${String((e as Error)?.message || e)}`))
                          .finally(() => setBusy(''))
                      }}
                    >
                      <Icon name="globe" size={13} /> 配置
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={`btn btn-sm${sub.hidden ? ' btn-primary' : ''}`}
                    title={sub.hidden ? '取消隐藏：恢复正常搜索和首页显示' : '隐藏到隐私空间：平时不参与搜索和首页'}
                    onClick={() => void toggleSubHidden(sub.id, !sub.hidden)}
                  >
                    <Icon name="lock" size={13} /> {sub.hidden ? '取消隐藏' : '隐藏'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!sub.url || syncing || busy === sub.id}
                    onClick={() => {
                      setBusy(sub.id)
                      void syncSub(sub.id).finally(() => setBusy(''))
                    }}
                  >
                    <Icon name="refresh" size={13} /> 同步
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => {
                      if (window.confirm(`删除订阅「${sub.name}」？站点会一起移除。`)) {
                        void removeSub(sub.id)
                      }
                    }}
                  >
                    <Icon name="trash" size={13} /> 删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty">
            <Icon name="folder" size={24} />
            <p>还没有订阅。粘贴一个 TVBox 配置地址就能开始。</p>
          </div>
        )}
      </section>

      <section className={secClass('play')}>
        <div className="section-head">
          <h3 className="section-title">播放</h3>
        </div>
        <div className="panel">
          <div className="kv">
            <div className="kv-key">自动下一集</div>
            <div className="kv-value">
              <button
                type="button"
                role="switch"
                aria-checked={settings.autoNext}
                aria-label="自动下一集"
                title={settings.autoNext ? '自动下一集：开' : '自动下一集：关'}
                className={`switch${settings.autoNext ? ' on' : ''}`}
                onClick={() => updateSettings({ autoNext: !settings.autoNext })}
              >
                <span />
              </button>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">系统媒体控制</div>
            <div className="kv-value">
              <button
                type="button"
                role="switch"
                aria-checked={settings.mediaSession === true}
                aria-label="系统媒体控制"
                title={settings.mediaSession ? '接管系统媒体控制：开' : '接管系统媒体控制：关'}
                className={`switch${settings.mediaSession ? ' on' : ''}`}
                onClick={() => updateSettings({ mediaSession: settings.mediaSession !== true })}
              >
                <span />
              </button>
              <span className="muted kv-hint">
                开了之后片名、封面、进度会出现在 Windows 音量弹层和锁屏控件里，
                键盘/耳机上的播放暂停键也能直接用。默认关，只在自己机器上想要才开。
              </span>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">缓冲档位</div>
            <div className="kv-value">
              <div className="seg seg-sm" role="group" aria-label="HLS 缓冲">
                {[
                  { v: 30, label: '标准 30 秒' },
                  { v: 60, label: '大 60 秒' },
                  { v: 120, label: '超大 120 秒' }
                ].map((o) => (
                  <button
                    key={o.v}
                    type="button"
                    className={(settings.bufSec ?? 30) === o.v ? 'on' : ''}
                    onClick={() => updateSettings({ bufSec: o.v })}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <span className="muted kv-hint">
                分片流（m3u8）往前预取多少秒。跑 4K 高码率老卡的话调大；网络差调大也更容易被拖慢。
              </span>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">长按倍速</div>
            <div className="kv-value">
              <div className="seg seg-sm" role="group" aria-label="长按倍速">
                {[2, 3, 4, 5].map((r) => (
                  <button
                    key={r}
                    type="button"
                    className={(settings.holdRate ?? 2) === r ? 'on' : ''}
                    onClick={() => updateSettings({ holdRate: r })}
                  >
                    {r}×
                  </button>
                ))}
              </div>
              <span className="muted kv-hint">
                在画面上按住鼠标左键约半秒就按这个倍速放，按着时左右移动鼠标可线性调速（0.1×～5×，往右更快、往左更慢），松手回原速。底部会显示当前倍速。
              </span>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">起播前预检片源</div>
            <div className="kv-value">
              <button
                type="button"
                role="switch"
                aria-checked={settings.preverify === true}
                aria-label="起播前预检片源"
                title={settings.preverify ? '预检片源：开' : '预检片源：关'}
                className={`switch${settings.preverify ? ' on' : ''}`}
                onClick={() => updateSettings({ preverify: settings.preverify !== true })}
              >
                <span />
              </button>
              <span className="muted kv-hint">
                开了之后先探一下地址通不通再起播，死链直接换下一个源；关着就是直接起播，最快。默认关。
              </span>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">海报规格角标</div>
            <div className="kv-value">
              <button
                type="button"
                role="switch"
                aria-checked={settings.specBadges !== false}
                aria-label="海报规格角标"
                title={settings.specBadges !== false ? '规格角标：开' : '规格角标：关'}
                className={`switch${settings.specBadges !== false ? ' on' : ''}`}
                onClick={() => updateSettings({ specBadges: settings.specBadges === false })}
              >
                <span />
              </button>
              <span className="muted kv-hint">
                海报角上标 4K / HDR / 杜比视界 / 蓝光 这些规格，按片名和备注认，认不出就不标。
              </span>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">快捷键</div>
            <div className="kv-value muted">
              空格 播放/暂停 · ← → 快退/快进 · ↑ ↓ 音量 · F 全屏 · Esc 返回 · / 搜索
            </div>
          </div>
        </div>
      </section>

      <section className={secClass('danmaku')}>
        <div className="section-head">
          <h3 className="section-title">弹幕源</h3>
          <span className="section-more muted">最多 8 个地址，按优先顺序自动切换</span>
        </div>
        <DanmakuPanel />
      </section>

      <section className={secClass('home')}>
        <div className="section-head">
          <h3 className="section-title">首页</h3>
          <span className="section-more muted">模块开关、每行几列</span>
        </div>
        <HomePanel />
      </section>

      <section className={secClass('follow')}>
        <div className="section-head">
          <h3 className="section-title">追剧提醒</h3>
          <span className="section-more muted">软件运行期间定时检查新集，系统通知 + 侧栏红点</span>
        </div>
        <FollowPanel />
      </section>

      <section className={secClass('follow-sync')}>
        <div className="section-head">
          <h3 className="section-title">追剧同步</h3>
          <span className="section-more muted">手机、平板、PC 填同一个同步码，追剧列表和已看集数自动对齐</span>
        </div>
        <FollowSyncPanel />
      </section>

      <section className={secClass('bangumi-sync')}>
        <div className="section-head">
          <h3 className="section-title">Bangumi 同步</h3>
          <span className="section-more muted">绑定 Access Token，追番状态和 Bangumi 账号双向合并</span>
        </div>
        <BangumiSyncPanel />
      </section>

      <section className={secClass('cloud-sync')}>
        <div className="section-head">
          <h3 className="section-title">云同步</h3>
          <span className="section-more muted">进度、收藏、订阅、弹幕映射放进网盘目录，多台机器共用</span>
        </div>
        <SyncPanel />
      </section>

      <section className={secClass('tray')}>
        <div className="section-head">
          <h3 className="section-title">托盘</h3>
          <span className="section-more muted">关窗口时留在托盘，托盘菜单里也能控制播放</span>
        </div>
        <TrayPanel />
      </section>

      <section className={secClass('rating')}>
        <div className="section-head">
          <h3 className="section-title">评分与剧照</h3>
          <span className="section-more muted">豆瓣登录抓评分；TMDB Key 可选，用来补横版剧照</span>
        </div>

        <div className="panel">
          {/* 一键登录：最省事的路径，点一下在里面登，登完自动关 */}
          <div className="db-login">
            <div className="db-login-text">
              <div className="db-login-title">
                {hasCookie ? '已登录豆瓣' : '一键登录豆瓣'}
                {hasCookie ? (
                  <span className="db-dot" title="Cookie 已保存" />
                ) : null}
              </div>
              <div className="db-login-sub">
                {hasCookie
                  ? '评分会自动补上；登录态过期了就再点一次右边的按钮'
                  : '点下面的按钮会弹出豆瓣登录页，扫码或输账号密码都行，登录成功窗口自动关掉，Cookie 自动存好 —— 不用你复制任何东西'}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={loginBusy}
              onClick={() => void loginDouban()}
            >
              {loginBusy ? (
                <>
                  <span className="spin" /> 等待登录…
                </>
              ) : hasCookie ? (
                '重新登录'
              ) : (
                '登录豆瓣'
              )}
            </button>
          </div>
          {loginNote ? <div className="db-login-note">{loginNote}</div> : null}

          <details className="db-manual">
            <summary>不想登录？也可以手动粘贴 Cookie</summary>
            <div className="kv kv-col">
              <div className="kv-value">
                <div className="cookie-row">
                  <input
                    className="input"
                    type="password"
                    placeholder="浏览器登录豆瓣后复制整条 Cookie 粘贴进来"
                    value={cookieDraft}
                    onChange={(e) => setCookieDraft(e.target.value)}
                  />
                  <button type="button" className="btn btn-sm" onClick={() => void saveCookie()}>
                    保存
                  </button>
                </div>
                <div className="muted cookie-note">
                  留空即为不登录。带 Cookie 的请求只发往 douban.com，只存本地，不落日志、不上传。
                </div>
              </div>
            </div>
          </details>

          <div className="kv kv-col" style={{ marginTop: 14 }}>
            <div className="kv-value">
              <div className="cookie-row">
                <input
                  className="input"
                  type="password"
                  placeholder="TMDB API Key（可选，用于横版剧照兜底）"
                  value={tmdbDraft}
                  onChange={(e) => setTmdbDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy === 'tmdb'}
                  onClick={() => void saveTmdbKey()}
                >
                  {busy === 'tmdb' ? '保存中…' : '保存'}
                </button>
              </div>
              <div className="muted cookie-note">
                {tmdbNote ||
                  '只在豆瓣和采集站都没有横版剧照时兜底；国内直连可能不稳定，开启系统代理时效果更好。留空不使用。'}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className={secClass('health')}>
        <div className="section-head">
          <h3 className="section-title">数据源健康</h3>
          <span className="section-more muted">
            采集站、弹幕节点、豆瓣、TMDB 和 AI 一键探活，叠加历史播放命中率与首帧
          </span>
        </div>
        <HealthPanel />
      </section>

      <section className={secClass('releases')}>
        <div className="section-head">
          <h3 className="section-title">全部版本</h3>
          <span className="section-more muted">
            电脑端、安卓融合端都在这儿，平板与手机通用，复制链接直接能下
          </span>
          <button
            type="button"
            className="btn btn-sm rel-refresh"
            disabled={relBusy}
            onClick={() => void loadReleases(true)}
          >
            <Icon name="refresh" size={13} /> {relBusy ? '查询中…' : '刷新'}
          </button>
        </div>
        <div className="panel rel-panel">
          <button
            type="button"
            className={'rel-fold-head' + (relOpen ? ' is-open' : '')}
            aria-expanded={relOpen}
            onClick={() => setRelOpen((v) => !v)}
          >
            <span className="rel-fold-title">
              <Icon name="download" size={14} /> 最新安装包
            </span>
            <span className="rel-fold-tags">
              <span className="rel-latest-pill">
                Windows
                <span className="mono">
                  {rel.pc?.items?.[0]?.tag ?? (rel.pc ? '—' : '查询中…')}
                </span>
              </span>
              <span className="rel-latest-pill">
                安卓融合端
                <span className="mono">
                  {rel.phone?.items?.[0]?.tag ?? (rel.phone ? '—' : '查询中…')}
                </span>
              </span>
            </span>
            <span className="rel-fold-toggle">
              {relOpen ? '收起' : '展开全部版本'}
              <Icon name="chevron-down" size={14} />
            </span>
          </button>
          {relOpen ? (
            <div className="rel-fold-body">
              <ReleaseGroup label="电脑端 · Windows" data={rel.pc} withQr={false} />
              <ReleaseGroup label="安卓融合端 · 兼容平板与手机" data={rel.phone} withQr />
              <div className="kv">
                <div className="kv-key">怎么装</div>
                <div className="kv-value muted">
                  电脑端点「下载」拿安装包；安卓融合端平板、手机都能装，点「扫码」，相机扫一下直接下。
                  「复制链接」给的是镜像地址，国内不翻墙也能打开；安卓会提示「未知来源」，允许一次就行。
                </div>
              </div>
              <div className="kv">
                <div className="kv-key">下载次数</div>
                <div className="kv-value muted">
                  「下载 N 次」来自 GitHub Releases 附件的累计计数，只能大致看出各版本的使用分布；
                  通过镜像、网盘转发或离线安装的不会计入，所以不等于独立用户数。
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <section className={secClass('ai')}>
        <div className="section-head">
          <h3 className="section-title">AI 找片</h3>
          <span className="section-more muted">BYOK 多模型：保存多套服务商，说一句想找什么就去找、去播、去下</span>
        </div>
        <AiPanel />
      </section>

      <section className={secClass('privacy')}>
        <div className="section-head">
          <h3 className="section-title">隐私空间</h3>
          <span className="section-more muted">独立片库 + 隐藏订阅，密码保护</span>
        </div>
        <div className="panel">
          <div className="kv">
            <div className="kv-key">隐私空间</div>
            <div className="kv-value ai-cfg-row">
              <Link className="btn btn-sm" to="/privacy">
                <Icon name="lock" size={13} /> 进入隐私空间
              </Link>
              <span className="muted kv-hint">
                在「我的订阅」里点「隐藏」就能把订阅收进隐私空间；平时不参与搜索和首页，解锁后只在这里找片。
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className={secClass('p2p')}>
        <div className="section-head">
          <h3 className="section-title">局域网互传</h3>
          <span className="section-more muted">同一 Wi-Fi 下两台电脑直接传片，接收码 5 分钟内有效</span>
        </div>
        <P2PPanel />
      </section>

      <section className={secClass('maintenance')}>
        <div className="section-head">
          <h3 className="section-title">缓存与诊断</h3>
          <span className="section-more muted">各类缓存占用统计与一键清空；崩溃日志只存本机，可一键导出</span>
        </div>
        <MaintenancePanel />
      </section>

      <section className={secClass('backup')}>
        <div className="section-head">
          <h3 className="section-title">备份</h3>
          <span className="section-more muted">订阅、收藏、历史、设置、CMS 预设打成一个文件</span>
        </div>
        <div className="panel">
          <div className="kv">
            <div className="kv-key">导出 / 导入</div>
            <div className="kv-value bk-row">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={bkBusy !== ''}
                title="把当前数据打成一个 .json 备份，自己选存哪"
                onClick={() => void doExport()}
              >
                {bkBusy === 'export' ? <span className="spin" /> : <Icon name="download" size={13} />} 导出备份
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={bkBusy !== ''}
                title="从备份包还原，会覆盖现在的数据"
                onClick={() => void doImport()}
              >
                {bkBusy === 'import' ? <span className="spin" /> : <Icon name="folder" size={13} />} 导入备份
              </button>
              <span className="muted kv-hint">
                换机器、重装系统前先导一份；一个几十 KB 的 .json，订阅、收藏、续播进度、设置都在里面。
                封面缓存和浏览器缓存不带（那些重进首页会自己长回来）。导入成功后程序会自动重启一次。
              </span>
            </div>
          </div>
          {bkNote ? <div className="bk-note selectable">{bkNote}</div> : null}
        </div>
      </section>

      <section className={secClass('about')}>
        <div className="section-head">
          <h3 className="section-title">关于</h3>
        </div>
        <div className="panel">
          <div className="kv">
            <div className="kv-key">版本</div>
            <div className="kv-value mono">v{info?.version ?? '0.1.0'}</div>
          </div>
          <div className="kv">
            <div className="kv-key">项目主页</div>
            <div className="kv-value">
              <button
                type="button"
                className="link-btn"
                title="在浏览器里打开 GitHub 仓库"
                onClick={() => void window.api.openExternal('https://github.com/sunmanxu/MovieSMX')}
              >
                github.com/sunmanxu/MovieSMX
              </button>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">数据目录</div>
            <div className="kv-value mono selectable">{info?.userData ?? ''}</div>
          </div>
          <div className="kv">
            <div className="kv-key">说明</div>
            <div className="kv-value muted">
              MovieSMX 是一款由 AI 从头到尾搓出来的播放器，界面风格借鉴了各类 App，仅作学习参考，与相关 App 官方无关。目前软件体量还很小，内置播放源仅阶段性提供，后续会不定期清理或移除；需要时可在设置中自行导入订阅。软件本身不存储任何影视内容。
            </div>
          </div>
        </div>
      </section>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------ 外观与氛围 / 首页 / 云同步 / 托盘 */
/* ------------------------------------------------ 首页 / 云同步 / 托盘 */

function P2PPanel(): JSX.Element {
  const [offer, setOffer] = useState<P2POffer | null>(null)
  const [status, setStatus] = useState<{ active: boolean; code?: string; expiresAt?: number; files?: { id: string; name: string; size: number }[] }>({ active: false })
  const [now, setNow] = useState(Date.now())
  const [code, setCode] = useState('')
  const [peer, setPeer] = useState<P2PPeer | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')

  const refresh = useCallback(async () => {
    try {
      const s = await window.api.p2p.status()
      setStatus(s)
      if (s.active) setOffer({ ok: true, code: s.code, expiresAt: s.expiresAt, files: s.files })
      else setOffer(null)
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void refresh()
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [refresh])

  const remain = status.expiresAt ? Math.max(0, Math.floor((status.expiresAt - now) / 1000)) : 0
  const mmss = `${String(Math.floor(remain / 60)).padStart(2, '0')}:${String(remain % 60).padStart(2, '0')}`

  // 倒计时归零后主进程里的接收码也过期了：立刻刷新状态，回到「生成接收码」按钮
  useEffect(() => {
    if (status.active && status.expiresAt && now >= status.expiresAt) void refresh()
  }, [now, status.active, status.expiresAt, refresh])

  async function makeOffer(): Promise<void> {
    setBusy('offer')
    setNote('')
    try {
      const r = await window.api.p2p.offer()
      if (!r.ok) setNote(r.error ?? '开启失败')
      else setOffer(r)
      await refresh()
    } finally {
      setBusy('')
    }
  }

  async function findPeer(): Promise<void> {
    if (!/^\d{6}$/.test(code.trim())) {
      setNote('接收码是 6 位数字')
      return
    }
    setBusy('find')
    setNote('')
    setPeer(null)
    try {
      const r = await window.api.p2p.resolve(code.trim())
      if (!r.ok) setNote(r.error ?? '没找到对方')
      else {
        setPeer(r)
        setPicked((r.files ?? []).map((f) => f.id))
      }
    } finally {
      setBusy('')
    }
  }

  async function receive(): Promise<void> {
    if (!peer) return
    setBusy('receive')
    setNote('')
    try {
      const r = await window.api.p2p.receive(code.trim(), picked)
      if (!r.ok) setNote(r.error ?? '接收失败')
      else setNote(`接收完成：${(r.saved ?? []).length} 个文件，已存到下载目录的「局域网接收」文件夹`)
      setPeer(null)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="panel p2p-panel">
      <div className="kv">
        <div className="kv-key">发送（本机）</div>
        <div className="kv-value p2p-row">
          {status.active && status.code ? (
            <>
              <span className="p2p-code" title="把这 6 位数字告诉另一台电脑">
                {status.code}
              </span>
              <span className="muted kv-hint">
                5 分钟内有效 · 剩余 {mmss} · 共享本机已下载的 {status.files?.length ?? 0} 个视频
              </span>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-sm btn-primary" disabled={busy !== ''} onClick={() => void makeOffer()}>
                {busy === 'offer' ? <span className="spin" /> : <Icon name="broadcast" size={13} />} 生成接收码
              </button>
              <span className="muted kv-hint">只共享下载目录里已完成的视频；接收码 5 分钟后自动失效。</span>
            </>
          )}
        </div>
      </div>
      {status.files?.length ? (
        <div className="kv">
          <div className="kv-key">正在共享</div>
          <div className="kv-value muted p2p-files">
            {status.files.map((f) => (
              <span key={f.id} className="tag">
                {f.name} · {fmtMb(f.size)}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      <div className="kv">
        <div className="kv-key">接收（另一台电脑）</div>
        <div className="kv-value p2p-row">
          <input
            className="ai-cfg-input p2p-input"
            value={code}
            inputMode="numeric"
            maxLength={6}
            placeholder="输入对方的 6 位接收码"
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void findPeer()
            }}
          />
          <button type="button" className="btn btn-sm" disabled={busy !== '' || code.length !== 6} onClick={() => void findPeer()}>
            {busy === 'find' ? <span className="spin" /> : <Icon name="search" size={13} />} 查找
          </button>
        </div>
      </div>
      {peer?.ok ? (
        <div className="kv">
          <div className="kv-key">对方共享</div>
          <div className="kv-value p2p-peer">
            <div className="muted fs-12">来自 {peer.name} · {(peer.files ?? []).length} 个文件</div>
            {(peer.files ?? []).map((f) => (
              <label key={f.id} className="p2p-file">
                <input
                  type="checkbox"
                  checked={picked.includes(f.id)}
                  onChange={(e) => {
                    setPicked((prev) => (e.target.checked ? [...prev, f.id] : prev.filter((x) => x !== f.id)))
                  }}
                />
                <span>{f.name}</span>
                <span className="muted fs-12">{fmtMb(f.size)}</span>
              </label>
            ))}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy !== '' || !picked.length}
              onClick={() => void receive()}
            >
              {busy === 'receive' ? <span className="spin" /> : <Icon name="download" size={13} />} 接收选中（{picked.length}）
            </button>
          </div>
        </div>
      ) : null}
      {note ? <div className="bk-note selectable">{note}</div> : null}
      {offer && !status.active ? <div className="bk-note selectable">{offer.error ?? ''}</div> : null}
      <div className="kv">
        <div className="kv-key">说明</div>
        <div className="kv-value muted">
          两台电脑都打开 MovieSMX、连同一个路由器/Wi-Fi 就能传；文件直接走局域网，不经外网。接收的文件保存在下载目录的「局域网接收」里。
        </div>
      </div>
    </div>
  )
}

function HomePanel(): JSX.Element {
  const settings = useStore((s) => s.settings)

  return (
    <div className="panel">
      <div className="kv">
        <div className="kv-key">每行卡片数</div>
        <div className="kv-value">
          <div className="seg seg-sm" role="group" aria-label="每行卡片数">
            {[0, 4, 5, 6, 7, 8].map((n) => (
              <button
                key={n}
                type="button"
                className={(settings.homeCols ?? 0) === n ? 'on' : ''}
                onClick={() => updateSettings({ homeCols: n })}
              >
                {n === 0 ? '自适应' : `${n} 列`}
              </button>
            ))}
          </div>
          <span className="muted kv-hint">窗口宽的时候固定列数，海报会更大；自适应是跟着窗口宽窄走。</span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">精选口碑好片页签</div>
        <div className="kv-value">
          <button
            type="button"
            role="switch"
            aria-checked={settings.modPicks !== false}
            aria-label="精选口碑好片页签"
            className={`switch${settings.modPicks !== false ? ' on' : ''}`}
            onClick={() => updateSettings({ modPicks: settings.modPicks === false })}
          >
            <span />
          </button>
          <span className="muted kv-hint">分类栏最前面那个「精选口碑好片」整页；关掉就从电影开始。</span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">漫威 / DC 页签</div>
        <div className="kv-value">
          <button
            type="button"
            role="switch"
            aria-checked={settings.modIp !== false}
            aria-label="漫威DC页签"
            className={`switch${settings.modIp !== false ? ' on' : ''}`}
            onClick={() => updateSettings({ modIp: settings.modIp === false })}
          >
            <span />
          </button>
          <span className="muted kv-hint">不看这两个系列就关掉，分类栏能短一截。</span>
        </div>
      </div>
    </div>
  )
}

function fmtAt(ts?: number): string {
  if (!ts) return '还没同步过'
  const d = new Date(ts)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function FollowPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const follows = useStore((s) => s.follows)
  const checking = useStore((s) => s.followChecking)
  const [note, setNote] = useState('')
  const enabled = settings.followNotify !== false
  const updateCount = follows.filter((f) => Number(f.latestEpisodes) > Number(f.baselineEpisodes)).length
  const lastCheck = follows.reduce((max, f) => Math.max(max, f.checkedAt || 0), 0)

  async function runCheck(): Promise<void> {
    setNote('')
    if (!follows.length) {
      setNote('还没追剧，先在详情页点「追剧」')
      return
    }
    const r = await checkFollows()
    if (!r) return
    if (r.errors > 0) {
      setNote(`检查完成：${r.updated} 部有更新，${r.errors} 部片源异常`)
    } else {
      setNote(r.updated > 0 ? `检查完成：${r.updated} 部有更新` : '检查完成：全部已追平')
    }
  }

  async function testNotify(): Promise<void> {
    setNote('')
    try {
      const ok = await window.api.follow.testNotify()
      setNote(ok ? '已发送测试通知；如果没看到，请检查 Windows 系统通知设置' : '当前系统不支持桌面通知')
    } catch {
      setNote('发送测试通知失败')
    }
  }

  return (
    <div className="panel">
      <div className="kv">
        <div className="kv-key">追剧提醒</div>
        <div className="kv-value">
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="追剧提醒"
            className={`switch${enabled ? ' on' : ''}`}
            onClick={() => updateSettings({ followNotify: !enabled })}
          >
            <span />
          </button>
          <span className="muted kv-hint">关掉后不再自动检查、也不弹系统通知；追剧页仍可手动点「检查更新」。</span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">检查间隔</div>
        <div className="kv-value">
          <div className="seg seg-sm" role="group" aria-label="追剧检查间隔">
            {[15, 30, 60].map((m) => (
              <button
                key={m}
                type="button"
                className={(settings.followMins ?? 30) === m ? 'on' : ''}
                disabled={!enabled}
                onClick={() => updateSettings({ followMins: m })}
              >
                {m} 分钟
              </button>
            ))}
          </div>
          <span className="muted kv-hint">
            软件打开、回到前台时各检查一次；开着期间按这个间隔检查。关闭软件后不会后台常驻检查。
          </span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">当前状态</div>
        <div className="kv-value">
          <span className="muted selectable">
            已追 {follows.length} 部{updateCount > 0 ? ` · ${updateCount} 部有更新` : ''} · 上次检查：
            {lastCheck ? fmtAt(lastCheck) : '还没检查'}
          </span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">通知测试</div>
        <div className="kv-value">
          <div className="cookie-row">
            <button type="button" className="btn btn-sm btn-primary" disabled={checking} onClick={() => void runCheck()}>
              {checking ? <span className="spin" /> : <Icon name="refresh" size={13} />} 立即检查更新
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void testNotify()}>
              <Icon name="info" size={13} /> 发送测试通知
            </button>
          </div>
          <span className="muted kv-hint">
            片源暂时挂了只标记「片源异常」，不会误报更新；同一集只提醒一次，看到最新一集后自动清除更新标记。
          </span>
        </div>
      </div>
      {note ? <div className="bk-note selectable">{note}</div> : null}
    </div>
  )
}

function FollowSyncPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const [url, setUrl] = useState(settings.followSyncUrl ?? '')
  const [code, setCode] = useState(settings.followSyncCode ?? '')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [stat, setStat] = useState<{ configured: boolean; enabled: boolean; at: number; error?: string } | null>(null)
  const enabled = settings.followSyncOn !== false

  useEffect(() => {
    setUrl(settings.followSyncUrl ?? '')
    setCode(settings.followSyncCode ?? '')
  }, [settings.followSyncUrl, settings.followSyncCode])

  const refresh = useCallback(async () => {
    try {
      setStat(await window.api.follow.syncStatus())
    } catch {
      setStat(null)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh, settings.followSyncAt])

  async function save(patch: { url?: string; code?: string; on?: boolean }): Promise<void> {
    await window.api.follow.syncSet(patch)
    const next: Record<string, unknown> = {}
    if (patch.url !== undefined) next.followSyncUrl = patch.url.trim()
    if (patch.code !== undefined) next.followSyncCode = patch.code.trim()
    if (patch.on !== undefined) next.followSyncOn = patch.on
    updateSettings(next)
    await refresh()
  }

  async function runSync(): Promise<void> {
    setBusy(true)
    setNote('')
    try {
      await save({ url: url.trim(), code: code.trim() })
      const r = await window.api.follow.syncNow()
      if (!r.ok) {
        setNote(r.error ?? '同步失败')
      } else {
        await loadFollows()
        setNote(`同步完成 · 本机共 ${r.total ?? r.pushed ?? 0} 部追剧`)
      }
      await refresh()
    } catch (e) {
      setNote(`同步失败：${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  const statusText = stat?.error
    ? stat.error
    : stat?.configured
      ? stat.enabled
        ? `自动同步已开启 · 上次同步：${fmtAt(stat.at || (settings.followSyncAt ?? 0))}`
        : `自动同步已关闭 · 上次同步：${fmtAt(stat.at || (settings.followSyncAt ?? 0))}`
      : '正在内测中 · 填好地址和同步码后，手机、平板、PC 填同一组即可共用追剧列表'

  return (
    <div className="panel">
      <div className="kv">
        <div className="kv-key">同步服务地址</div>
        <div className="kv-value">
          <input
            className="input"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="正在内测中"
            spellCheck={false}
          />
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">同步码</div>
        <div className="kv-value">
          <input
            className="input"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="正在内测中"
            spellCheck={false}
          />
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">自动同步</div>
        <div className="kv-value">
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="追剧自动同步"
            className={`switch${enabled ? ' on' : ''}`}
            onClick={() => void save({ on: !enabled })}
          >
            <span />
          </button>
          <span className="muted kv-hint">
            开机、回到软件、追剧列表有改动时自动同步，平时每 5 分钟看一次；也可以随时点「立即同步」。
          </span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">追剧同步</div>
        <div className="kv-value">
          <div className="cookie-row">
            <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void runSync()}>
              {busy ? <span className="spin" /> : <Icon name="refresh" size={13} />} 立即同步
            </button>
          </div>
          <span className={`muted kv-hint${stat?.error ? ' sync-error' : ''}`}>{statusText}</span>
          <span className="muted kv-hint">
            只同步追剧列表、已看集数、暂停状态和删除记录；收藏、下载、播放历史不受影响。手机、平板、PC 填同一个同步码就是同一份追剧清单。
          </span>
        </div>
      </div>
      {note ? <div className="bk-note selectable">{note}</div> : null}
    </div>
  )
}

const BGM_PRIORITIES: { value: BangumiSyncPriority; label: string; desc: string }[] = [
  { value: 0, label: '本地优先', desc: '两边状态冲突时，以本机状态更新 Bangumi' },
  { value: 1, label: 'Bangumi 优先', desc: '两边状态冲突时，用 Bangumi 状态更新本机' },
  { value: 2, label: '最新优先', desc: '比较两边更新时间，新的覆盖旧的' }
]

function BangumiSyncPanel(): JSX.Element {
  const [state, setState] = useState<BangumiSyncState | null>(null)
  const [tokenDraft, setTokenDraft] = useState('')
  const [showToken, setShowToken] = useState(false)
  const [busy, setBusy] = useState<'' | 'verify' | 'enable' | 'priority' | 'sync' | 'logout'>('')
  const [note, setNote] = useState('')

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setState(await window.api.bangumi.status())
    } catch {
      /* 读取失败保留旧状态 */
    }
  }, [])

  useEffect(() => {
    void refresh()
    const off = window.api.bangumi.onEvent((event) => setState(event.state))
    return off
  }, [refresh])

  const connected = Boolean(state?.connected)
  const syncing = Boolean(state?.syncing)
  const progress = state?.progress
  const progressPct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.current / progress.total) * 100))
      : 0

  async function verifyToken(): Promise<void> {
    const token = tokenDraft.trim()
    if (!token) {
      setNote('先把 Bangumi 个人令牌粘贴到输入框里')
      return
    }
    setBusy('verify')
    setNote('')
    try {
      const r = await window.api.bangumi.saveToken(token)
      if (r.state) setState(r.state)
      if (r.ok) {
        setTokenDraft('')
        setNote(`验证成功，已连接 @${r.username ?? r.state?.username ?? ''}`)
      } else {
        setNote(r.error || 'Token 验证失败，请检查后重试')
      }
    } catch (err) {
      setNote(`验证失败：${(err as Error).message}`)
    } finally {
      setBusy('')
    }
  }

  async function toggleEnabled(): Promise<void> {
    if (!connected || !state) return
    setBusy('enable')
    setNote('')
    try {
      const r = await window.api.bangumi.setEnabled(!state.enabled)
      if (r.state) setState(r.state)
      if (!r.ok) setNote(r.error || '设置自动同步失败')
      else setNote(r.state?.enabled ? '已开启自动同步追番' : '已关闭自动同步追番，本地追番记录会保留')
    } catch (err) {
      setNote(`设置失败：${(err as Error).message}`)
    } finally {
      setBusy('')
    }
  }

  async function changePriority(value: BangumiSyncPriority): Promise<void> {
    if (!state || state.priority === value) return
    setBusy('priority')
    try {
      setState(await window.api.bangumi.setPriority(value))
      setNote(`同步偏好已切到「${BGM_PRIORITIES.find((p) => p.value === value)?.label}」`)
    } catch (err) {
      setNote(`保存失败：${(err as Error).message}`)
    } finally {
      setBusy('')
    }
  }

  async function runSync(): Promise<void> {
    if (!connected || syncing) return
    setBusy('sync')
    setNote('')
    try {
      const r = await window.api.bangumi.syncNow()
      if (r.state) setState(r.state)
      if (!r.ok) {
        setNote(r.error || '同步失败')
      } else {
        const up = r.uploaded ?? 0
        const down = r.downloaded ?? 0
        setNote(
          up || down
            ? `同步完成 · 上传 ${up} 条，补全本地 ${down} 条`
            : '同步完成 · 本地与 Bangumi 状态已一致'
        )
      }
    } catch (err) {
      setNote(`同步失败：${(err as Error).message}`)
    } finally {
      setBusy('')
    }
  }

  async function logout(): Promise<void> {
    if (!window.confirm('退出后会清空保存的 Bangumi Token 并关闭自动同步，本地追番记录会保留。继续吗？')) {
      return
    }
    setBusy('logout')
    setNote('')
    try {
      const r = await window.api.bangumi.logout()
      if (r.state) setState(r.state)
      setNote('已退出 Bangumi 账号，本地追番记录保留')
    } catch (err) {
      setNote(`退出失败：${(err as Error).message}`)
    } finally {
      setBusy('')
    }
  }

  const statusText =
    syncing && progress
      ? `${progress.message}${progress.total > 0 ? `（${progress.current}/${progress.total}）` : ''}`
      : state?.lastError
        ? state.lastError
        : connected
          ? `上次同步：${state?.lastSyncAt ? fmtAt(state.lastSyncAt) : '还没同步过'}`
          : '未连接 Bangumi 账号'

  return (
    <div className="panel">
      <div className="db-login">
        <div className="db-login-text">
          <div className="db-login-title">
            {connected ? '已连接 Bangumi' : '连接 Bangumi 账号'}
            {connected ? <span className="db-dot" title="Token 已验证保存" /> : null}
          </div>
          <div className="db-login-sub">
            {connected
              ? `当前账号 @${state?.username || ''}；换账号或 Token 失效时在下面重新验证即可`
              : '在授权码页面登录 Bangumi 并创建个人令牌，粘贴到下面点「验证并保存」；Token 只保存在本机'}
          </div>
        </div>
        {connected ? (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy === 'logout'}
            onClick={() => void logout()}
          >
            {busy === 'logout' ? <span className="spin" /> : null} 退出账号
          </button>
        ) : null}
      </div>

      <div className="kv kv-col" style={{ marginTop: 14 }}>
        <div className="kv-key">Access Token</div>
        <div className="kv-value">
          <div className="cookie-row">
            <input
              className="input"
              type={showToken ? 'text' : 'password'}
              placeholder={connected ? '已保存 Token，如需更换请粘贴新的' : '粘贴 Bangumi 个人令牌'}
              value={tokenDraft}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setTokenDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void verifyToken()
              }}
            />
            <button type="button" className="btn btn-sm" onClick={() => setShowToken((v) => !v)}>
              {showToken ? '隐藏' : '显示'}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy === 'verify' || !tokenDraft.trim()}
              onClick={() => void verifyToken()}
            >
              {busy === 'verify' ? <span className="spin" /> : null} 验证并保存
            </button>
          </div>
          <div className="cookie-row bgm-token-links">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void window.api.openExternal('https://next.bgm.tv/demo/access-token')}
            >
              获取授权码
            </button>
            <span className="muted cookie-note">
              打开 next.bgm.tv/demo/access-token，登录后在页面里创建个人令牌并复制回来
            </span>
          </div>
        </div>
      </div>

      <div className="kv">
        <div className="kv-key">自动同步追番</div>
        <div className="kv-value">
          <button
            type="button"
            role="switch"
            aria-checked={state?.enabled === true}
            aria-label="自动同步追番"
            className={`switch${state?.enabled ? ' on' : ''}`}
            disabled={!connected || busy === 'enable'}
            title={connected ? '修改追番状态时同步到 Bangumi' : '先连接 Bangumi 账号再开启'}
            onClick={() => void toggleEnabled()}
          >
            <span />
          </button>
          <span className="muted kv-hint">
            默认关闭；开启后，右键标记或追番页修改状态时会立刻写回 Bangumi。
          </span>
        </div>
      </div>

      <div className="kv">
        <div className="kv-key">同步偏好</div>
        <div className="kv-value bgm-priority">
          <div className="seg seg-sm" role="group" aria-label="Bangumi 同步冲突策略">
            {BGM_PRIORITIES.map((p) => (
              <button
                type="button"
                key={p.value}
                className={state?.priority === p.value ? 'on' : ''}
                disabled={busy === 'priority'}
                onClick={() => void changePriority(p.value)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <span className="muted kv-hint">
            {BGM_PRIORITIES.find((p) => p.value === (state?.priority ?? 0))?.desc}；只处理两边都有但状态不同的条目。
          </span>
        </div>
      </div>

      <div className="kv">
        <div className="kv-key">追番同步</div>
        <div className="kv-value">
          <div className="cookie-row">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!connected || syncing || busy === 'sync'}
              onClick={() => void runSync()}
            >
              {syncing || busy === 'sync' ? <span className="spin" /> : <Icon name="refresh" size={13} />}{' '}
              立即同步追番
            </button>
            <span className="muted kv-hint">{statusText}</span>
          </div>
          {syncing && progress && progress.total > 0 ? (
            <span className="bgm-sync-bar-track" aria-hidden>
              <i style={{ width: `${progressPct}%` }} />
            </span>
          ) : null}
          <span className="muted kv-hint">
            双向合并 Bangumi 动画收藏的五种状态（在看 / 想看 / 看过 / 搁置 / 抛弃），不会改评分、评论和单集进度。
          </span>
        </div>
      </div>

      {note ? <div className="bk-note selectable">{note}</div> : null}
    </div>
  )
}

function SyncPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [stat, setStat] = useState<{ dir?: string; files?: string[]; at?: number; error?: string }>({})

  const refresh = useCallback(async () => {
    try {
      const s = await window.api.sync.status()
      setStat(s)
    } catch {
      /* 读不到就空着 */
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function run(): Promise<void> {
    setBusy(true)
    setNote('')
    try {
      const r = await window.api.sync.now()
      if (!r.ok) {
        setNote(r.error ?? '同步失败')
      } else {
        await loadLibrary()
        setNote(`同步完成 · 并入 ${r.pulled ?? 0} 条 · 本机共 ${r.pushed ?? 0} 条`)
      }
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  async function pick(): Promise<void> {
    const r = await window.api.sync.pickDir()
    if (r.ok && r.dir) {
      updateSettings({ syncDir: r.dir })
      setNote(`同步目录已改为 ${r.dir}`)
      await refresh()
    }
  }

  return (
    <div className="panel">
      <div className="kv">
        <div className="kv-key">同步目录</div>
        <div className="kv-value">
          <div className="cookie-row">
            <input className="input" readOnly value={settings.syncDir ?? ''} placeholder="还没选目录" />
            <button type="button" className="btn btn-sm" onClick={() => void pick()}>
              选择
            </button>
            <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run()}>
              {busy ? <span className="spin" /> : <Icon name="refresh" size={13} />} 立刻同步
            </button>
          </div>
          <span className="muted kv-hint">
            指到网盘里的一个文件夹就行（百度同步盘 / OneDrive / 坚果云都一样），里面会生成
            library.json（进度 + 收藏）、subs.json（订阅）、danmaku-pick.json（弹幕映射）。多台机器指同一个目录就自动对齐。
          </span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">自动同步</div>
        <div className="kv-value">
          <button
            type="button"
            role="switch"
            aria-checked={settings.syncOn === true}
            aria-label="自动同步"
            className={`switch${settings.syncOn === true ? ' on' : ''}`}
            onClick={() => updateSettings({ syncOn: settings.syncOn !== true })}
          >
            <span />
          </button>
          <span className="muted kv-hint">开机跑一次，之后按下面的间隔自动合并；关着也能随时点「立刻同步」。</span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">同步间隔</div>
        <div className="kv-value">
          <div className="seg seg-sm" role="group" aria-label="同步间隔">
            {[5, 10, 30].map((m) => (
              <button
                key={m}
                type="button"
                className={(settings.syncMins ?? 10) === m ? 'on' : ''}
                onClick={() => updateSettings({ syncMins: m })}
              >
                {m} 分钟
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">状态</div>
        <div className="kv-value muted selectable">
          {stat.error ? stat.error : `上次同步：${fmtAt(settings.syncAt ?? stat.at)}`}
          {stat.files?.length ? ` · 云目录里已有 ${stat.files.length} 个文件` : ''}
        </div>
      </div>
      {note ? <div className="bk-note selectable">{note}</div> : null}
      <div className="kv">
        <div className="kv-key">说明</div>
        <div className="kv-value muted">
          双向合并，不会互相覆盖：同一集取进度更新的那份，删掉的会记墓碑防止被旧数据复活；
          订阅按接口地址去重，本机的开关状态优先。
        </div>
      </div>
    </div>
  )
}

function TrayPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const [close, setClose] = useState<'ask' | 'tray' | 'quit'>('ask')

  useEffect(() => {
    void window.api.tray.closeGet().then(setClose)
  }, [])

  async function setAction(a: 'ask' | 'tray' | 'quit'): Promise<void> {
    setClose(await window.api.tray.closeSet(a))
  }

  return (
    <div className="panel">
      <div className="kv">
        <div className="kv-key">点关闭时</div>
        <div className="kv-value">
          <div className="seg seg-sm" role="group" aria-label="点关闭时">
            {[
              { v: 'ask' as const, label: '每次问我' },
              { v: 'tray' as const, label: '缩到托盘' },
              { v: 'quit' as const, label: '直接退出' }
            ].map((o) => (
              <button
                key={o.v}
                type="button"
                className={close === o.v ? 'on' : ''}
                onClick={() => void setAction(o.v)}
              >
                {o.label}
              </button>
            ))}
          </div>
          <span className="muted kv-hint">托盘里也有同一个开关，两边改的是同一个设置。</span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">最小化也收到托盘</div>
        <div className="kv-value">
          <button
            type="button"
            role="switch"
            aria-checked={settings.trayMin === true}
            aria-label="最小化到托盘"
            className={`switch${settings.trayMin === true ? ' on' : ''}`}
            onClick={() => updateSettings({ trayMin: settings.trayMin !== true })}
          >
            <span />
          </button>
          <span className="muted kv-hint">点最小化就藏到托盘，任务栏不留按钮；下东西的时候适合开着。</span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">托盘菜单</div>
        <div className="kv-value muted">
          托盘图标右键：显示窗口、播放/暂停、上一集/下一集、点关闭时的行为、退出。正在播放时鼠标悬停能看到片名。
        </div>
      </div>
    </div>
  )
}

const DANMAKU_MAX = 8
const DANMAKU_DEFAULT = 'http://127.0.0.1:9321'

/** 多弹幕源：最多 8 个地址，按顺序优先，第一个连不上自动换下一个 */
function DanmakuPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const bases = settings.danmakuBases?.length ? settings.danmakuBases : [DANMAKU_DEFAULT]
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState('')

  function save(list: string[]): void {
    const clean: string[] = []
    for (const raw of list) {
      const v = raw.trim().replace(/\/+$/, '')
      if (!/^https?:\/\//i.test(v)) continue
      if (clean.includes(v)) continue
      clean.push(v)
    }
    updateSettings({ danmakuBases: clean.slice(0, DANMAKU_MAX) })
  }

  function add(): void {
    const v = draft.trim().replace(/\/+$/, '')
    if (!v) return
    if (!/^https?:\/\//i.test(v)) {
      setNote('地址要以 http:// 或 https:// 开头')
      return
    }
    if (bases.length >= DANMAKU_MAX) {
      setNote(`最多 ${DANMAKU_MAX} 个弹幕源，先删掉一个再加`)
      return
    }
    if (bases.includes(v)) {
      setNote('这个地址已经在列表里了')
      return
    }
    setNote('')
    setDraft('')
    save([...bases, v])
  }

  function move(i: number, dir: -1 | 1): void {
    const j = i + dir
    if (j < 0 || j >= bases.length) return
    const next = [...bases]
    const [item] = next.splice(i, 1)
    next.splice(j, 0, item as string)
    save(next)
  }

  return (
    <div className="panel">
      <div className="kv">
        <div className="kv-key">仅使用弹弹play</div>
        <div className="kv-value">
          <button
            type="button"
            role="switch"
            aria-checked={settings.danmakuOnlyDandan === true}
            aria-label="仅使用弹弹play"
            title={settings.danmakuOnlyDandan ? '仅使用弹弹play：开' : '仅使用弹弹play：关'}
            className={`switch${settings.danmakuOnlyDandan ? ' on' : ''}`}
            onClick={() => updateSettings({ danmakuOnlyDandan: settings.danmakuOnlyDandan !== true })}
          >
            <span />
          </button>
          <span className="muted kv-hint">
            开启后不用下面的本地多平台聚合，直接走弹弹play匹配片名和分集；关掉就恢复原来的多源方式。设置会一直保存。
          </span>
        </div>
      </div>
      <div className="kv kv-col">
        <div className="kv-key">
          弹幕源列表 <span className="muted fs-12">{bases.length} / {DANMAKU_MAX}</span>
        </div>
        <div className="kv-value">
          <div className="dm-base-list">
            {bases.map((b, i) => (
              <div className="dm-base-row" key={b}>
                <span className="dm-base-no">{i + 1}</span>
                <input
                  className="input"
                  value={b}
                  onChange={(e) => {
                    const next = [...bases]
                    next[i] = e.target.value
                    updateSettings({ danmakuBases: next })
                  }}
                  onBlur={() => save(bases)}
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  title="上移（优先用上面的）"
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  title="下移"
                  disabled={i === bases.length - 1}
                  onClick={() => move(i, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  title="删掉这个弹幕源"
                  onClick={() => save(bases.filter((_, k) => k !== i))}
                >
                  删除
                </button>
              </div>
            ))}
          </div>
          <div className="dm-base-add">
            <input
              className="input"
              placeholder="http://127.0.0.1:9321（兼容 DanDanPlay v2 接口的弹幕服务）"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') add()
              }}
              spellCheck={false}
            />
            <button type="button" className="btn btn-sm btn-primary" onClick={add}>
              添加
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setNote('')
                save([DANMAKU_DEFAULT])
              }}
            >
              恢复默认
            </button>
          </div>
          {note ? <span className="muted fs-12 kv-hint">{note}</span> : null}
          <span className="muted kv-hint">
            按上面的顺序依次尝试，连不上就自动换下一个，上次成功的那个下次排最前。默认本机 127.0.0.1:9321；自建的 DanDanPlay 兼容服务把地址加进来就行。
          </span>
        </div>
      </div>
    </div>
  )
}
