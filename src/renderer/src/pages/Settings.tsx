import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/Icon'
import { QrCode } from '@/components/QrCode'
import { THEMES } from '@/lib/themes'
import type { ReleaseItem, ReleaseList, ReleaseRepo } from '@shared/types'
import {
  addSub,
  loadLibrary,
  loadSubs,
  removeSub,
  syncAll,
  syncSub,
  toggleSub,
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
      </div>
      {items.length ? (
        <>
          {rows(head, true)}
          {open ? rows(rest, false) : null}
          {rest.length ? (
            <button type="button" className="rel-more" onClick={() => setOpen((v) => !v)}>
              {open ? '收起' : `展开其余 ${rest.length} 个版本`}
            </button>
          ) : null}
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

export function Settings(): JSX.Element {
  const subs = useStore((s) => s.subs)
  const info = useStore((s) => s.info)
  const settings = useStore((s) => s.settings)
  const syncing = useStore((s) => s.syncing)
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState('')
  const [bkBusy, setBkBusy] = useState<'' | 'export' | 'import'>('')
  const [bkNote, setBkNote] = useState('')
  const [cookieDraft, setCookieDraft] = useState(settings.doubanCookie ?? '')
  const [loginBusy, setLoginBusy] = useState(false)
  const [loginNote, setLoginNote] = useState('')
  const hasCookie = Boolean((settings.doubanCookie ?? '').trim())

  /* 全部版本：电脑端 + 安卓手机 + 安卓平板，进页面就查，不写死版本号 */
  const [rel, setRel] = useState<Record<ReleaseRepo, ReleaseList | null>>({
    pc: null,
    phone: null,
    pad: null
  })
  const [relBusy, setRelBusy] = useState(false)

  const loadReleases = useCallback(async (force = false): Promise<void> => {
    setRelBusy(true)
    await Promise.all(
      (['pc', 'phone', 'pad'] as ReleaseRepo[]).map(async (k) => {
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
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">设置</h1>
          <p className="page-sub">
            {siteCount} 个站点 · {liveCount} 个直播源
          </p>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">添加订阅</h3>
          <span className="section-more muted">支持 TVBox 标准 JSON，或本机上的 .json 路径</span>
        </div>
        <div className="panel">
          <div className="form-row">
            <label className="field">
              <span className="field-label">名称（可选）</span>
              <input
                value={name}
                placeholder="留空用文件名"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field grow">
              <span className="field-label">订阅地址 / 本地路径</span>
              <input
                value={url}
                placeholder="https://…/tvbox.json 或 E:\config\api.json"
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

      <section className="section">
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
                    {sub.live.length ? <span className="tag">{sub.live.length} 直播</span> : null}
                    {sub.error ? <span className="tag tag-error">有错误</span> : null}
                  </div>
                  <div className="sub-url" title={sub.url || '（从旧版导入）'}>
                    {sub.url || '从旧版数据导入'}
                  </div>
                </div>
                <div className="sub-actions">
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

      <section className="section">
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

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">弹幕源</h3>
          <span className="section-more muted">最多 8 个地址，按优先顺序自动切换</span>
        </div>
        <DanmakuPanel />
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">外观与氛围</h3>
          <span className="section-more muted">主题色、背景氛围光、面板质感，全站立即生效</span>
        </div>
        <LookPanel />
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">首页</h3>
          <span className="section-more muted">模块开关、每行几列、顶部副标题</span>
        </div>
        <HomePanel />
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">云同步</h3>
          <span className="section-more muted">进度、收藏、订阅、弹幕映射放进网盘目录，多台机器共用</span>
        </div>
        <SyncPanel />
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">托盘</h3>
          <span className="section-more muted">关窗口时留在托盘，托盘菜单里也能控制播放</span>
        </div>
        <TrayPanel />
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">评分</h3>
          <span className="section-more muted">豆瓣对未登录访问一律 403，登录一次就能抓到分</span>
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
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">全部版本</h3>
          <span className="section-more muted">
            电脑端、安卓各版本都在这儿，复制链接直接能下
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
        <div className="panel">
          <ReleaseGroup label="电脑端 · Windows" data={rel.pc} withQr={false} />
          <ReleaseGroup label="安卓手机端" data={rel.phone} withQr />
          <ReleaseGroup label="安卓平板端" data={rel.pad} withQr />
          <div className="kv">
            <div className="kv-key">怎么装</div>
            <div className="kv-value muted">
              电脑端点「下载」拿安装包；手机/平板点「扫码」，相机扫一下直接下。
              「复制链接」给的是镜像地址，国内不翻墙也能打开；安卓会提示「未知来源」，允许一次就行。
            </div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">AI 搜剧</h3>
          <span className="section-more muted">用你自己的大模型接口，说一句片名就去找、去播、去下</span>
        </div>
        <AiPanel />
      </section>

      <section className="section">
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

      <section className="section">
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
              自研播放器，只做搜片、播片、续播、直播、收藏与历史。片源由你自己的订阅提供，程序本身不内置任何影视内容。
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}

/** AI 搜剧的配置面板：key 存主进程，这里只管填和测 */
function AiPanel(): JSX.Element {
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com')
  const [model, setModel] = useState('deepseek-chat')
  const [apiKey, setApiKey] = useState('')
  const [hasKey, setHasKey] = useState(false)
  const [keyHint, setKeyHint] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const [models, setModels] = useState<string[]>([])

  const load = useCallback(async () => {
    const c = await window.api.ai.config()
    setBaseUrl(c.baseUrl)
    setModel(c.model)
    setHasKey(c.hasKey)
    setKeyHint(c.keyHint ?? '')
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function save(withKey: boolean): Promise<void> {
    setBusy('save')
    setNote('')
    try {
      const c = await window.api.ai.setConfig({
        baseUrl,
        model,
        apiKey: withKey ? apiKey : undefined
      })
      setBaseUrl(c.baseUrl)
      setModel(c.model)
      setHasKey(c.hasKey)
      setKeyHint(c.keyHint ?? '')
      setApiKey('')
      setNote(withKey ? '已保存，Key 加密存在本机' : '已保存')
    } catch (err) {
      setNote((err as Error).message)
    } finally {
      setBusy('')
    }
  }

  async function pull(): Promise<void> {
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
            disabled={busy !== '' || !hasKey}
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
            placeholder={hasKey ? `已保存 ${keyHint}（要换就直接覆盖）` : 'sk-...'}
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
            disabled={busy !== ''}
            title="用现在的配置发一句话试试能不能通"
            onClick={() => void test()}
          >
            {busy === 'test' ? <span className="spin" /> : <Icon name="chat" size={13} />} 测试
          </button>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">找片偏好</div>
        <div className="kv-value muted">
          默认 4K / 2160p 优先，其次 1080P 高码、蓝光、REMUX；HDR、杜比算加分。枪版、TS、TC、CAM、抢先版一律不推。
        </div>
      </div>
      {note ? <div className="bk-note selectable">{note}</div> : null}
      <div className="kv">
        <div className="kv-key">说明</div>
        <div className="kv-value muted">
          Key 只在主进程里加密保存（系统密钥环），不会写进日志也不会传给页面。搜片、开播、下载都在本机完成，
          发给模型的只有你打的那句话和片名列表。
        </div>
      </div>
    </div>
  )
}


/* ------------------------------------------------ 外观与氛围 / 首页 / 云同步 / 托盘 */

function LookPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const accent = settings.accent || '#3b82f6'
  return (
    <div className="panel">
      <div className="kv kv-col">
        <div className="kv-key">氛围主题</div>
        <div className="kv-value">
          <div className="theme-row">
            {THEMES.map((t) => (
              <button
                key={t.v}
                type="button"
                title={t.name}
                aria-label={`氛围主题 ${t.name}`}
                className={`theme-dot${accent.toLowerCase() === t.v.toLowerCase() ? ' on' : ''}`}
                style={{ background: `linear-gradient(135deg, ${t.bg} 0 48%, ${t.v} 48% 100%)` }}
                onClick={() => updateSettings({ accent: t.v })}
              >
                <span>{t.name}</span>
              </button>
            ))}
          </div>
          <span className="muted kv-hint">
            按钮、选中态、进度条换色，整个界面的底色和氛围光也跟着换；多出「深灰」（整体提亮的灰底）和「纯黑」（纯黑底、不带氛围光）。播放画面不受影响。
          </span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">背景氛围光</div>
        <div className="kv-value">
          <div className="seg seg-sm" role="group" aria-label="背景氛围光">
            {[
              { v: 0, label: '关' },
              { v: 1, label: '轻' },
              { v: 2, label: '强' }
            ].map((o) => (
              <button
                key={o.v}
                type="button"
                className={(settings.ambient ?? 1) === o.v ? 'on' : ''}
                onClick={() => updateSettings({ ambient: o.v })}
              >
                {o.label}
              </button>
            ))}
          </div>
          <span className="muted kv-hint">侧栏和内容区背后的一层主题色柔光，关掉就是纯黑背景。</span>
        </div>
      </div>
      <div className="kv">
        <div className="kv-key">面板毛玻璃</div>
        <div className="kv-value">
          <button
            type="button"
            role="switch"
            aria-checked={settings.glass !== false}
            aria-label="面板毛玻璃"
            title={settings.glass !== false ? '毛玻璃：开' : '毛玻璃：关'}
            className={`switch${settings.glass !== false ? ' on' : ''}`}
            onClick={() => updateSettings({ glass: settings.glass === false })}
          >
            <span />
          </button>
          <span className="muted kv-hint">卡片、弹窗、菜单用半透明磨砂底；关掉是实心深灰。</span>
        </div>
      </div>
    </div>
  )
}

function HomePanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const [sub, setSub] = useState(settings.homeSub ?? '')
  useEffect(() => {
    setSub(settings.homeSub ?? '')
  }, [settings.homeSub])

  return (
    <div className="panel">
      <div className="kv kv-col">
        <div className="kv-key">首页副标题</div>
        <div className="kv-value">
          <div className="cookie-row">
            <input
              className="input"
              type="text"
              maxLength={40}
              placeholder="留空就不显示"
              value={sub}
              onChange={(e) => setSub(e.target.value)}
              onBlur={() => updateSettings({ homeSub: sub.trim() })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') updateSettings({ homeSub: sub.trim() })
              }}
            />
            <button type="button" className="btn btn-sm" onClick={() => updateSettings({ homeSub: sub.trim() })}>
              保存
            </button>
          </div>
          <span className="muted kv-hint">显示在分类栏上面那行小字，最多 40 个字。</span>
        </div>
      </div>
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
