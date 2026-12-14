import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/Icon'
import { QrCode } from '@/components/QrCode'
import type { ApkBundle, ApkInfo } from '@shared/types'
import {
  addSub,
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
  item,
  onClose
}: {
  label: string
  item: ApkInfo
  onClose: () => void
}): JSX.Element {
  const [via, setVia] = useState<'mirror' | 'direct'>('mirror')
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  const direct = item.assetUrl ?? ''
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
            扫码下载 · {label} <span className="muted">{item.tag}</span>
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

/** 一行安卓包：查到了给下载 + 复制直链 + 扫码，没查到就说明为什么 */
function ApkRow({ label, item, all }: { label: string; item?: ApkInfo; all: ApkBundle | null }): JSX.Element {
  const [copied, setCopied] = useState(false)
  const [qr, setQr] = useState(false)
  const timer = useRef(0)

  useEffect(() => {
    return () => window.clearTimeout(timer.current)
  }, [])

  async function copy(): Promise<void> {
    if (!item?.assetUrl) return
    const ok = await window.api.copyText(item.assetUrl)
    if (!ok) return
    setCopied(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <div className="kv apk-row">
      <div className="kv-key">
        <span className="apk-row-name">{label}</span>
      </div>
      <div className="kv-value">
        {item?.ok ? (
          <>
            <span className="mono apk-tag">{item.tag}</span>
            <span className="muted apk-size">{fmtMb(item.size)}</span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => item.assetUrl && void window.api.openExternal(item.assetUrl)}
            >
              <Icon name="download" size={13} /> 下载 APK
            </button>
            <button
              type="button"
              className="btn btn-sm apk-copy"
              title={item.assetUrl ?? ''}
              onClick={() => void copy()}
            >
              {copied ? '已复制' : '复制直链'}
            </button>
            <button
              type="button"
              className="btn btn-sm apk-qr"
              title="手机扫码直接下载"
              onClick={() => setQr(true)}
            >
              <Icon name="qr" size={13} /> 扫码
            </button>
          </>
        ) : (
          <>
            <span className="muted">{all ? item?.error ?? '没有可下载的包' : '查询中…'}</span>
            {item?.pageUrl ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => item.pageUrl && void window.api.openExternal(item.pageUrl)}
              >
                去仓库
              </button>
            ) : null}
          </>
        )}
      </div>
      {qr && item?.ok ? <QrDialog label={label} item={item} onClose={() => setQr(false)} /> : null}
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

  /* 安卓端两个仓库的最新 APK，进页面就查，不写死版本号 */
  const [apk, setApk] = useState<ApkBundle | null>(null)
  useEffect(() => {
    let alive = true
    window.api.update
      .android()
      .then((b) => {
        if (alive) setApk(b)
      })
      .catch(() => {
        if (alive) setApk(null)
      })
    return () => {
      alive = false
    }
  }, [])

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
            <div className="kv-key">快捷键</div>
            <div className="kv-value muted">
              空格 播放/暂停 · ← → 快退/快进 · ↑ ↓ 音量 · F 全屏 · Esc 返回 · / 搜索
            </div>
          </div>
        </div>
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
          <h3 className="section-title">安卓端</h3>
          <span className="section-more muted">手机装竖屏版，平板装横屏版，两套界面分开做</span>
        </div>
        <div className="panel">
          <ApkRow label="安卓手机端" item={apk?.phone} all={apk} />
          <ApkRow label="安卓平板端" item={apk?.pad} all={apk} />
          <div className="kv">
            <div className="kv-key">安装方法</div>
            <div className="kv-value muted">
              本机点「下载 APK」用浏览器打开下载直链；要给手机装就点「扫码」，手机相机扫一下直接下，走镜像线路不用翻墙。安卓会提示「未知来源」，允许一次就行。
            </div>
          </div>
        </div>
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

