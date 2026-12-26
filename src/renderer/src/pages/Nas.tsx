import { useCallback, useEffect, useRef, useState } from 'react'
import Artplayer from 'artplayer'
import type { NasEntry, NasKind, NasSource, NasSourceInput } from '@shared/types'
import { Icon } from '@/components/Icon'
import { CatBarPortal } from '@/components/CatBarPortal'
import { LibraryModeDialogs, useLibraryModeControl } from '@/components/LibraryModeControl'

const KINDS: { v: NasKind; label: string }[] = [
  { v: 'openlist', label: 'OpenList / AList（登录网盘）' },
  { v: 'smb', label: 'SMB / 共享文件夹' },
  { v: 'webdav', label: 'WebDAV' },
  { v: 'emby', label: 'Emby' },
  { v: 'jellyfin', label: 'Jellyfin' },
  { v: 'plex', label: 'Plex' }
]

const KIND_LABEL: Record<NasKind, string> = {
  smb: 'SMB',
  webdav: 'WebDAV',
  openlist: 'OpenList',
  emby: 'Emby',
  jellyfin: 'Jellyfin',
  plex: 'Plex'
}

function formError(e: unknown, fallback: string): string {
  const raw = (e as Error)?.message || ''
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '') || fallback
}

function splitHostInput(raw: string): { host: string; share?: string } {
  const v = (raw ?? '').trim().replace(/^smb:\/\//i, '').replace(/^[\\/]+/, '')
  const m = /^([^\\/]+)[\\/](.+)$/.exec(v)
  if (m) {
    const share = m[2]!.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    return { host: m[1]!.trim(), share: share || undefined }
  }
  return { host: v }
}

function sizeText(n?: number): string {
  if (!n) return ''
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`
  return `${Math.max(1, Math.round(n / 1024))} KB`
}

interface FormState {
  id?: string
  kind: NasKind
  name: string
  host: string
  share: string
  path: string
  url: string
  username: string
  password: string
  hasSecret?: boolean
}

const EMPTY_FORM: FormState = {
  kind: 'webdav',
  name: '',
  host: '',
  share: '',
  path: '',
  url: '',
  username: '',
  password: ''
}

export function Nas(): JSX.Element {
  const libraryMode = useLibraryModeControl()
  const [sources, setSources] = useState<NasSource[]>([])
  const [current, setCurrent] = useState<string>('')
  const [stack, setStack] = useState<{ id: string; title: string }[]>([])
  const [entries, setEntries] = useState<NasEntry[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const browseSeq = useRef(0)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [formBusy, setFormBusy] = useState<'' | 'test' | 'save'>('')
  const [formNote, setFormNote] = useState('')
  const [shares, setShares] = useState<{ name: string; comment?: string }[]>([])
  const [sharesBusy, setSharesBusy] = useState(false)
  const [sharesNote, setSharesNote] = useState('')
  const [hostState, setHostState] = useState<
    | { status: 'idle' }
    | { status: 'checking'; host: string }
    | { status: 'ok'; host: string; count: number }
    | { status: 'fail'; host: string; error: string }
  >({ status: 'idle' })
  const checkSeq = useRef(0)
  const [playing, setPlaying] = useState<{ url: string; name: string } | null>(null)

  const loadSources = useCallback(async () => {
    try {
      const list = await window.api.nas.list()
      setSources(list)
      return list
    } catch {
      return []
    }
  }, [])

  useEffect(() => {
    void loadSources()
  }, [loadSources])

  const browse = useCallback(async (sourceId: string, folderId: string) => {
    const seq = ++browseSeq.current
    setBusy(true)
    setErr('')
    try {
      const r = await window.api.nas.browse(sourceId, folderId)
      if (seq !== browseSeq.current) return r
      if (r.ok) {
        setEntries(r.entries)
        setCurrent(sourceId)
      } else {
        setEntries([])
        setErr(r.error ?? '读取失败')
      }
      void loadSources()
      return r
    } catch (e) {
      // NAS 慢或断开时别让页面一直转圈，也不要把旧请求的结果写回来
      if (seq === browseSeq.current) {
        setEntries([])
        setErr((e as Error)?.message || '读取失败')
      }
      return { ok: false, entries: [], error: (e as Error)?.message || '读取失败' }
    } finally {
      if (seq === browseSeq.current) setBusy(false)
    }
  }, [loadSources])

  async function openSource(s: NasSource): Promise<void> {
    setCurrent(s.id)
    setStack([])
    await browse(s.id, '')
  }

  async function openFolder(e: NasEntry): Promise<void> {
    setStack((prev) => [...prev, { id: e.id, title: e.name }])
    await browse(current, e.id)
  }

  async function goUp(): Promise<void> {
    if (!stack.length) return
    const prev = stack[stack.length - 1]
    const next = stack.slice(0, -1)
    setStack(next)
    await browse(current, next.length ? next[next.length - 1]!.id : '')
    void prev
  }

  function startAdd(): void {
    checkSeq.current++
    setForm({ ...EMPTY_FORM })
    setFormNote('')
    setShares([])
    setSharesNote('')
    setHostState({ status: 'idle' })
    setSharesBusy(false)
    setFormOpen(true)
  }

  function startEdit(s: NasSource): void {
    checkSeq.current++
    setForm({
      id: s.id,
      kind: s.kind,
      name: s.name,
      host: s.host ?? '',
      share: s.share ?? '',
      path: s.path ?? '',
      url: s.url ?? '',
      username: s.username ?? '',
      password: '',
      hasSecret: s.hasSecret
    })
    setFormNote('')
    setShares([])
    setSharesNote('')
    setHostState({ status: 'idle' })
    setSharesBusy(false)
    setFormOpen(true)
  }

  function patchForm(patch: Partial<FormState>): void {
    setForm((prev) => ({ ...prev, ...patch }))
  }

  const applyHostCheck = useCallback(async (host: string, seq: number): Promise<void> => {
    setSharesBusy(true)
    try {
      const r = await window.api.nas.shares(host)
      if (seq !== checkSeq.current) return
      if (r.ok && r.shares.length) {
        setHostState({ status: 'ok', host, count: r.shares.length })
        setShares(r.shares)
        setSharesNote(`已连接，发现 ${r.shares.length} 个共享文件夹，点一个填入；也可手填`)
        if (r.shares.length === 1) {
          const one = r.shares[0]!.name
          setForm((prev) => (prev.share.trim() ? prev : { ...prev, share: one }))
        }
      } else {
        setHostState({ status: 'fail', host, error: r.error || '无法连接该主机' })
        setShares([])
        setSharesNote('')
      }
    } catch (e) {
      if (seq !== checkSeq.current) return
      setHostState({ status: 'fail', host, error: formError(e, '无法连接该主机') })
      setShares([])
      setSharesNote('')
    } finally {
      if (seq === checkSeq.current) setSharesBusy(false)
    }
  }, [])

  // 输入主机时自动防抖检测：能连上就显示绿色对勾，并自动带出共享文件夹
  useEffect(() => {
    if (!formOpen || form.kind !== 'smb') {
      setHostState({ status: 'idle' })
      return
    }
    const seq = ++checkSeq.current
    const parsed = splitHostInput(form.host)
    const host = parsed.host.trim()
    if (!host || /[\s\\/]/.test(host)) {
      setHostState({ status: 'idle' })
      setSharesBusy(false)
      return
    }
    setHostState({ status: 'checking', host })
    const timer = window.setTimeout(() => {
      void applyHostCheck(host, seq)
    }, 600)
    return () => window.clearTimeout(timer)
  }, [formOpen, form.kind, form.host, applyHostCheck])

  function loadShares(): void {
    const parsed = splitHostInput(form.host)
    if (parsed.share && !form.share.trim()) patchForm({ host: parsed.host, share: parsed.share })
    const host = parsed.host.trim()
    if (!host) {
      setShares([])
      setSharesNote('先填主机地址，例如 192.168.31.92')
      return
    }
    const seq = ++checkSeq.current
    setHostState({ status: 'checking', host })
    void applyHostCheck(host, seq)
  }

  function handleHostChange(raw: string): void {
    patchForm({ host: raw })
    if (shares.length) setShares([])
    if (sharesNote) setSharesNote('')
  }

  function handleHostBlur(): void {
    if (form.kind !== 'smb') return
    const parsed = splitHostInput(form.host)
    if (parsed.share && !form.share.trim()) patchForm({ host: parsed.host, share: parsed.share })
  }

  function missingRequired(): string[] {
    const list: string[] = []
    if (form.kind === 'smb') {
      if (!splitHostInput(form.host).host.trim()) list.push('主机')
      if (!form.share.trim()) list.push('共享文件夹')
    } else if (!form.url.trim()) {
      list.push('服务地址')
    }
    if (form.kind === 'openlist' && !form.username.trim()) list.push('OpenList 用户名')
    if (
      (form.kind === 'plex' || form.kind === 'emby' || form.kind === 'jellyfin' || form.kind === 'openlist') &&
      !form.hasSecret &&
      !form.password.trim()
    ) {
      list.push(form.kind === 'plex' ? 'Plex Token' : form.kind === 'openlist' ? 'OpenList 密码' : '密码 / API Key')
    }
    return list
  }

  function toInput(): NasSourceInput {
    const base: NasSourceInput = {
      id: form.id,
      kind: form.kind,
      name: form.name,
      host: form.host,
      share: form.share,
      path: form.path,
      url: form.url,
      username: form.username
    }
    if (form.password.trim()) {
      if (form.kind === 'plex') base.token = form.password.trim()
      else base.password = form.password.trim()
    }
    return base
  }

  async function testAndSave(): Promise<void> {
    const miss = missingRequired()
    if (miss.length) {
      setFormNote(`请先填写必填项：${miss.join('、')}`)
      return
    }
    setFormBusy('test')
    setFormNote('')
    try {
      const beforeIds = new Set(sources.map((s) => s.id))
      const r = await window.api.nas.test(toInput())
      if (r.ok) {
        setFormNote('连接成功，已保存')
        const list = await loadSources()
        const target = list.find((s) => !beforeIds.has(s.id)) ?? list.find((s) => s.id === form.id)
        setFormOpen(false)
        // 首次添加或编辑后直接打开，不用再点一次左侧列表
        if (target) void openSource(target)
      } else {
        setFormNote(r.error ?? '连接失败')
      }
    } catch (e) {
      setFormNote(formError(e, '连接失败'))
    } finally {
      setFormBusy('')
    }
  }

  async function saveOnly(): Promise<void> {
    const miss = missingRequired()
    if (miss.length) {
      setFormNote(`请先填写必填项：${miss.join('、')}`)
      return
    }
    setFormBusy('save')
    setFormNote('')
    try {
      const s = await window.api.nas.save(toInput())
      await loadSources()
      setFormOpen(false)
      void openSource(s)
    } catch (e) {
      setFormNote(formError(e, '保存失败'))
    } finally {
      setFormBusy('')
    }
  }

  const source = sources.find((s) => s.id === current)
  const title = stack.length ? stack[stack.length - 1]!.title : source?.name ?? ''
  const smbHost = splitHostInput(form.host).host.trim()
  const hostStatus =
    hostState.status === 'idle'
      ? 'idle'
      : hostState.host === smbHost
        ? hostState.status
        : smbHost
          ? 'checking'
          : 'idle'
  const hostError = hostState.status === 'fail' && hostState.host === smbHost ? hostState.error : ''
  const hostInvalid = form.kind === 'smb' && (!smbHost || hostStatus === 'fail')
  const shareInvalid = form.kind === 'smb' && !form.share.trim()
  const urlInvalid = form.kind !== 'smb' && !form.url.trim()
  const usernameInvalid = form.kind === 'openlist' && !form.username.trim()
  const secretNeeded =
    (form.kind === 'plex' || form.kind === 'emby' || form.kind === 'jellyfin' || form.kind === 'openlist') && !form.hasSecret
  const secretInvalid = secretNeeded && !form.password.trim()

  return (
    <div className="page page-cat nas-page">
      <CatBarPortal>
        <div>
          <h1 className="page-title">NAS 片库</h1>
          <p className="page-sub">接入 SMB / WebDAV / Emby / Jellyfin / Plex；也可以用 OpenList 登录阿里云盘、百度网盘、115、夸克等网盘后直接播</p>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className={`btn${libraryMode.on ? ' nas-mode-on' : ''}`}
            title={
              libraryMode.on
                ? '退出空壳模式，恢复在线找片'
                : '开启空壳模式：首页只显示本地视频和 NAS 片库'
            }
            onClick={() => {
              if (libraryMode.on) void libraryMode.exitLibraryMode()
              else libraryMode.setStage(1)
            }}
          >
            <Icon name={libraryMode.on ? 'home' : 'layers'} size={14} />{' '}
            {libraryMode.on ? '退出空壳模式' : '空壳模式'}
          </button>
          <button type="button" className="btn btn-primary" onClick={startAdd}>
            <Icon name="plus" size={14} /> 添加连接
          </button>
        </div>
      </CatBarPortal>

      <div className={`nas-layout${sources.length ? '' : ' is-empty'}`}>
        {sources.length ? (
          <aside className="nas-side">
            {sources.map((s) => (
              <button
                type="button"
                key={s.id}
                className={`nas-source${s.id === current ? ' active' : ''}`}
                onClick={() => {
                  if (formOpen) startEdit(s)
                  else void openSource(s)
                }}
              >
                <span className={`nas-dot${s.connected ? ' on' : ''}`} />
                <span className="nas-source-main">
                  <span className="nas-source-name">{s.name}</span>
                  <span className="nas-source-sub">
                    {KIND_LABEL[s.kind]} · {s.host ? `${s.host}\\${s.share ?? ''}` : s.url}
                  </span>
                </span>
                <span
                  className="nas-source-edit"
                  role="button"
                  tabIndex={0}
                  title="编辑"
                  onClick={(e) => {
                    e.stopPropagation()
                    startEdit(s)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.stopPropagation()
                      startEdit(s)
                    }
                  }}
                >
                  <Icon name="edit" size={13} />
                </span>
                <span
                  className="nas-source-edit danger"
                  role="button"
                  tabIndex={0}
                  title="删除连接"
                  onClick={(e) => {
                    e.stopPropagation()
                    if (window.confirm(`删除 NAS 连接「${s.name}」？`)) {
                      void window.api.nas.remove(s.id).then((list) => {
                        setSources(list)
                        if (current === s.id) {
                          setCurrent('')
                          setEntries([])
                          setStack([])
                        }
                      })
                    }
                  }}
                >
                  <Icon name="trash" size={13} />
                </span>
              </button>
            ))}
          </aside>
        ) : null}

        <section className="nas-main">
          {formOpen ? (
            <div className="panel nas-form">
              <div className="section-head">
                <h3 className="section-title">{form.id ? '编辑连接' : '添加片库 / 网盘连接'}</h3>
                <button type="button" className="btn btn-sm" onClick={() => {
                  checkSeq.current++
                  setHostState({ status: 'idle' })
                  setSharesBusy(false)
                  setFormOpen(false)
                }}>
                  <Icon name="close" size={13} /> 取消
                </button>
              </div>
              <div className="form-row">
                <label className="field">
                  <span className="field-label">类型</span>
                  <select
                    value={form.kind}
                    onChange={(e) => {
                      checkSeq.current++
                      patchForm({ kind: e.target.value as NasKind })
                      setShares([])
                      setSharesNote('')
                      setSharesBusy(false)
                      setHostState({ status: 'idle' })
                    }}
                  >
                    {KINDS.map((k) => (
                      <option key={k.v} value={k.v}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field grow">
                  <span className="field-label">显示名称（可选）</span>
                  <input autoComplete="off" spellCheck={false} value={form.name} placeholder="例如 家里 NAS" onChange={(e) => patchForm({ name: e.target.value })} />
                </label>
              </div>

              {form.kind === 'smb' ? (
                <>
                  <div className="form-row nas-smb-row">
                    <label className={`field field-required${hostInvalid ? ' is-invalid' : ''}`}>
                      <span className="field-label">
                        主机 <span className="req-tag">必填</span>
                      </span>
                      <div className="nas-host-row">
                        <input
                          autoComplete="off"
                          spellCheck={false}
                          value={form.host}
                          placeholder="192.168.31.92 或 nas.local"
                          onChange={(e) => handleHostChange(e.target.value)}
                          onBlur={handleHostBlur}
                        />
                        <span
                          className={`nas-host-state ${hostStatus}`}
                          title={
                            hostStatus === 'ok'
                              ? '可访问'
                              : hostStatus === 'fail'
                                ? hostError || '无法连接'
                                : hostStatus === 'checking'
                                  ? '正在检测连接…'
                                  : ''
                          }
                        >
                          {hostStatus === 'checking' ? (
                            <span className="spin" />
                          ) : hostStatus === 'ok' ? (
                            <Icon name="check-circle" size={17} />
                          ) : hostStatus === 'fail' ? (
                            <Icon name="alert" size={16} />
                          ) : null}
                        </span>
                      </div>
                      {hostStatus === 'ok' ? (
                        <span className="field-hint is-ok">当前主机可访问</span>
                      ) : hostStatus === 'fail' ? (
                        <span className="field-hint is-error">{hostError || '无法连接该主机'}</span>
                      ) : hostStatus === 'checking' ? (
                        <span className="field-hint">正在检测连接…</span>
                      ) : null}
                    </label>
                    <div className={`field nas-share-field field-required${shareInvalid ? ' is-invalid' : ''}`}>
                      <span className="field-label">
                        共享文件夹 <span className="req-tag">必填</span>
                      </span>
                      <div className="nas-share-row">
                        <input
                          autoComplete="off"
                          spellCheck={false}
                          value={form.share}
                          placeholder="自动读取，或手填共享名"
                          onChange={(e) => patchForm({ share: e.target.value })}
                        />
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={sharesBusy || formBusy !== ''}
                          onClick={() => loadShares()}
                        >
                          {sharesBusy ? <span className="spin" /> : <Icon name="folder" size={13} />} 读取共享
                        </button>
                      </div>
                      {shares.length ? (
                        <div className="nas-share-picks">
                          {shares.map((s) => (
                            <button
                              type="button"
                              key={s.name}
                              title={s.comment || s.name}
                              className={`nas-share-pick${form.share === s.name ? ' on' : ''}`}
                              onClick={() => patchForm({ share: s.name })}
                            >
                              {s.name}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {sharesNote ? <span className="field-hint">{sharesNote}</span> : null}
                    </div>
                    <label className="field grow">
                      <span className="field-label">子目录（可选）</span>
                      <input autoComplete="off" spellCheck={false} value={form.path} placeholder="电影/4K" onChange={(e) => patchForm({ path: e.target.value })} />
                    </label>
                  </div>
                </>
              ) : (
                <div className="form-row">
                  <label className={`field grow field-required${urlInvalid ? ' is-invalid' : ''}`}>
                    <span className="field-label">
                      服务地址 <span className="req-tag">必填</span>
                    </span>
                    <input
                      autoComplete="off"
                      spellCheck={false}
                      value={form.url}
                      placeholder={
                        form.kind === 'webdav'
                          ? 'http://192.168.1.10:5005'
                          : form.kind === 'openlist'
                            ? 'http://127.0.0.1:5244'
                            : form.kind === 'plex'
                              ? 'http://192.168.1.10:32400'
                              : 'http://192.168.1.10:8096'
                      }
                      onChange={(e) => patchForm({ url: e.target.value })}
                    />
                    {form.kind === 'openlist' ? (
                      <span className="field-hint">填 OpenList / AList 后台首页地址即可，不用带 /dav</span>
                    ) : null}
                  </label>
                </div>
              )}

              {form.kind === 'openlist' ? (
                <div className="nas-openlist-tip">
                  先在 OpenList 后台的「存储」里登录并挂载阿里云盘、百度网盘、115、夸克等网盘，这里填 OpenList 后台的账号密码；
                  并到「用户 → 权限」打开「WebDAV 读取」。如果个别网盘点播放没画面，把该存储的「WebDAV 策略」改成「本机代理」即可。
                  {form.url.trim() ? (
                    <>
                      {' '}
                      <button type="button" className="link-btn" onClick={() => void window.api.openExternal(form.url.trim())}>
                        打开 OpenList 后台
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}

              <div className="form-row">
                {form.kind !== 'plex' ? (
                  <label className={`field${usernameInvalid ? ' is-invalid field-required' : ''}`}>
                    <span className="field-label">
                      {form.kind === 'openlist'
                        ? 'OpenList 用户名'
                        : form.kind === 'emby' || form.kind === 'jellyfin'
                          ? '用户名（用 API Key 可留空）'
                          : '用户名'}
                      {form.kind === 'openlist' ? <span className="req-tag">必填</span> : null}
                    </span>
                    <input
                      autoComplete="off"
                      spellCheck={false}
                      value={form.username}
                      placeholder={form.kind === 'openlist' ? 'admin' : '可选'}
                      onChange={(e) => patchForm({ username: e.target.value })}
                    />
                  </label>
                ) : null}
                <label className={`field grow${secretInvalid ? ' is-invalid field-required' : ''}`}>
                  <span className="field-label">
                    {form.kind === 'plex'
                      ? 'Plex Token'
                      : form.kind === 'openlist'
                        ? 'OpenList 密码'
                        : form.kind === 'emby' || form.kind === 'jellyfin'
                          ? '密码 / API Key'
                          : '密码'}
                    {secretNeeded ? <span className="req-tag">必填</span> : null}
                  </span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    value={form.password}
                    placeholder={
                      form.hasSecret
                        ? '留空沿用已保存的密码 / Token'
                        : form.kind === 'openlist'
                          ? '输入 OpenList 后台密码'
                          : '输入密码或 Token'
                    }
                    onChange={(e) => patchForm({ password: e.target.value })}
                  />
                </label>
              </div>

              {formNote ? <div className="bk-note selectable">{formNote}</div> : null}
              <div className="nas-form-actions">
                <button type="button" className="btn" disabled={formBusy !== ''} onClick={() => void testAndSave()}>
                  {formBusy === 'test' ? <span className="spin" /> : <Icon name="check-circle" size={13} />} 测试并保存
                </button>
                <button type="button" className="btn btn-primary" disabled={formBusy !== ''} onClick={() => void saveOnly()}>
                  {formBusy === 'save' ? <span className="spin" /> : <Icon name="check" size={13} />} 直接保存
                </button>
              </div>
            </div>
          ) : null}

          {current ? (
            <>
              <div className="nas-bar">
                <button type="button" className="btn btn-sm" disabled={!stack.length || busy} onClick={() => void goUp()}>
                  <Icon name="chevron-left" size={13} /> 上一级
                </button>
                <span className="nas-crumb" title={title}>
                  {title}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void browse(current, stack.length ? stack[stack.length - 1]!.id : '')}
                >
                  {busy ? <span className="spin" /> : <Icon name="refresh" size={13} />} 刷新
                </button>
              </div>
              {err ? <div className="nas-err">{err}</div> : null}
              {busy && !entries.length ? (
                <div className="empty">
                  <span className="spin" />
                  <p>正在读取目录…</p>
                </div>
              ) : entries.length ? (
                <div className="nas-entries">
                  {entries.map((e) => (
                    <button
                      type="button"
                      key={`${e.type}-${e.id}`}
                      className={`nas-entry${e.type === 'folder' ? ' folder' : ' video'}`}
                      onClick={() => {
                        if (e.type === 'folder') void openFolder(e)
                        else if (e.url) setPlaying({ url: e.url, name: e.name })
                      }}
                    >
                      <span className="nas-entry-ic">
                        <Icon name={e.type === 'folder' ? 'folder' : 'play-circle'} size={20} />
                      </span>
                      <span className="nas-entry-main">
                        <span className="nas-entry-name" title={e.name}>
                          {e.name}
                        </span>
                        <span className="nas-entry-sub">
                          {e.type === 'folder' ? '文件夹' : sizeText(e.size)}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : !busy ? (
                <div className="empty">
                  <Icon name="folder" size={24} />
                  <p>{err ? '这个目录没读出来' : '这个目录里没有能播的视频或子文件夹'}</p>
                </div>
              ) : null}
            </>
          ) : !formOpen ? (
            <div className="empty nas-welcome">
              <Icon name="layers" size={28} />
              <p>{sources.length ? '先在左边选一个 NAS / 网盘连接，或者点右上角添加新的连接。' : '还没有片库连接，点右上角「添加连接」把 NAS 或网盘接进来。'}</p>
            </div>
          ) : null}
        </section>
      </div>

      {playing ? <NasPlayer url={playing.url} name={playing.name} onClose={() => setPlaying(null)} /> : null}
      <LibraryModeDialogs
        stage={libraryMode.stage}
        busy={libraryMode.busy}
        onCancel={() => libraryMode.setStage(0)}
        onBack={() => libraryMode.setStage(1)}
        onNext={() => libraryMode.setStage(2)}
        onConfirm={() => void libraryMode.enterLibraryMode()}
      />
    </div>
  )
}

export function NasPlayer({ url, name, onClose }: { url: string; name: string; onClose: () => void }): JSX.Element {
  const stageRef = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState('')

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    setTip('')
    Artplayer.CONTEXTMENU = false
    const art = new Artplayer({
      container: el,
      url,
      autoplay: true,
      volume: 0.8,
      pip: false,
      fullscreen: true,
      fullscreenWeb: false,
      setting: true,
      hotkey: true,
      playbackRate: true,
      miniProgressBar: true,
      theme: '#3b82f6',
      lang: 'zh-CN',
      type: 'auto'
    })
    art.on('error', () => setTip('这个视频播放失败：可能是编码不支持或 NAS 连接已断开'))
    return () => {
      try {
        art.destroy(false)
      } catch {
        /* ignore */
      }
    }
  }, [url])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="nas-player-overlay">
      <div className="nas-player-top">
        <button type="button" className="btn btn-sm" onClick={onClose}>
          <Icon name="chevron-left" size={13} /> 返回片库
        </button>
        <span className="nas-player-title" title={name}>
          {name}
        </span>
      </div>
      <div className="nas-player-stage" ref={stageRef} />
      {tip ? <div className="nas-player-tip">{tip}</div> : null}
    </div>
  )
}