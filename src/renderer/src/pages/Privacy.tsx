import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import type { FavoriteItem, HistoryItem, VodBundle } from '@shared/types'
import { Icon } from '@/components/Icon'
import { CatBarPortal } from '@/components/CatBarPortal'
import { Poster } from '@/components/Poster'
import { useDoubanMark } from '@/components/DoubanMarkMenu'
import { relativeTime } from '@/lib/format'
import { cardMeta } from '@/lib/cardMeta'

export function Privacy(): JSX.Element {
  const { openMenu } = useDoubanMark()
  const [hasPin, setHasPin] = useState<boolean | null>(null)
  const [unlocked, setUnlocked] = useState(false)
  const [hiddenSubs, setHiddenSubs] = useState(0)
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [favs, setFavs] = useState<FavoriteItem[]>([])
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [wd, setWd] = useState('')
  const [searching, setSearching] = useState(false)
  const [results, setResults] = useState<VodBundle[]>([])
  const [searched, setSearched] = useState(false)

  const refreshStatus = useCallback(async () => {
    try {
      const s = await window.api.privacy.status()
      setHasPin(s.hasPin)
      setUnlocked(s.unlocked)
      setHiddenSubs(s.hiddenSubs)
    } catch {
      setHasPin(false)
    }
  }, [])

  const loadData = useCallback(async () => {
    try {
      const [f, h] = await Promise.all([window.api.privacy.favs(), window.api.privacy.history()])
      setFavs(f)
      setHistory(h)
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus])

  useEffect(() => {
    if (unlocked) void loadData()
    else {
      setFavs([])
      setHistory([])
      setResults([])
    }
  }, [unlocked, loadData])

  async function createPin(): Promise<void> {
    if (!/^\d{4,8}$/.test(pin)) {
      setNote('密码需要是 4–8 位数字')
      return
    }
    if (pin !== pin2) {
      setNote('两次输入的密码不一致')
      return
    }
    setBusy(true)
    setNote('')
    try {
      const r = await window.api.privacy.setPin(pin)
      if (!r.ok) setNote(r.error ?? '设置失败')
      else {
        setPin('')
        setPin2('')
        await refreshStatus()
      }
    } finally {
      setBusy(false)
    }
  }

  async function doUnlock(): Promise<void> {
    if (!/^\d{4,8}$/.test(pin)) {
      setNote('输入 4–8 位数字密码')
      return
    }
    setBusy(true)
    setNote('')
    try {
      const r = await window.api.privacy.unlock(pin)
      if (!r.ok) setNote(r.error ?? '解锁失败')
      else {
        setPin('')
        await refreshStatus()
      }
    } finally {
      setBusy(false)
    }
  }

  async function lock(): Promise<void> {
    await window.api.privacy.lock()
    setPin('')
    setNote('')
    setWd('')
    setResults([])
    setSearched(false)
    await refreshStatus()
  }

  async function doSearch(): Promise<void> {
    const q = wd.trim()
    if (!q) return
    setSearching(true)
    setSearched(true)
    setNote('')
    try {
      const list = await window.api.privacy.search(q)
      setResults(list)
    } catch (e) {
      setNote((e as Error).message || '搜索失败')
      setResults([])
    } finally {
      setSearching(false)
    }
  }

  async function collect(
    name: string,
    pic: string,
    remarks: string,
    siteId: string,
    siteName: string,
    vodId: string,
    year?: string,
    area?: string,
    typeName?: string
  ): Promise<void> {
    await window.api.privacy.addFav({
      siteId,
      siteName,
      vodId,
      name,
      pic,
      remarks,
      year: year || '',
      area: area || '',
      typeName: typeName || ''
    } as FavoriteItem)
    await loadData()
  }

  async function drop(siteId: string, vodId: string): Promise<void> {
    await window.api.privacy.removeFav(siteId, vodId)
    await loadData()
  }

  if (hasPin === null) {
    return (
      <div className="page">
        <div className="empty">
          <span className="spin" />
          <p>正在读取隐私空间…</p>
        </div>
      </div>
    )
  }

  return (
    <div className="page page-cat privacy-page">
      <CatBarPortal>
        <div>
          <h1 className="page-title">隐私空间</h1>
          <p className="page-sub">
            {unlocked
              ? `独立片库 ${favs.length} 部收藏 · ${history.length} 条记录${hiddenSubs ? ` · ${hiddenSubs} 个隐藏订阅` : ''}`
              : hasPin
                ? '输入密码进入，独立片库与隐藏订阅只在这里可见'
                : '先设一个 4–8 位数字密码'}
          </p>
        </div>
        {unlocked ? (
          <div className="head-actions">
            <button type="button" className="btn btn-sm" onClick={() => void lock()}>
              <Icon name="lock" size={13} /> 锁定
            </button>
          </div>
        ) : null}
      </CatBarPortal>

      {!hasPin ? (
        <div className="panel privacy-gate">
          <div className="privacy-gate-title">设置隐私空间密码</div>
          <input
            className="input"
            type="password"
            inputMode="numeric"
            maxLength={8}
            value={pin}
            placeholder="4–8 位数字密码"
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void createPin()
            }}
          />
          <input
            className="input"
            type="password"
            inputMode="numeric"
            maxLength={8}
            value={pin2}
            placeholder="再输一次"
            onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void createPin()
            }}
          />
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void createPin()}>
            {busy ? <span className="spin" /> : <Icon name="lock" size={13} />} 设置并进入
          </button>
          {note ? <div className="privacy-note">{note}</div> : null}
          <p className="muted fs-12">
            隐私空间有自己独立的收藏和历史，不会出现在首页「继续观看 / 收藏」，也不参与云同步。隐藏订阅平时不参与搜索和首页，只在这里用。
          </p>
        </div>
      ) : !unlocked ? (
        <div className="panel privacy-gate">
          <div className="privacy-gate-title">输入密码</div>
          <input
            className="input"
            type="password"
            inputMode="numeric"
            maxLength={8}
            autoFocus
            value={pin}
            placeholder="4–8 位数字密码"
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void doUnlock()
            }}
          />
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void doUnlock()}>
            {busy ? <span className="spin" /> : <Icon name="lock" size={13} />} 解锁
          </button>
          {note ? <div className="privacy-note">{note}</div> : null}
        </div>
      ) : (
        <>
          <section className="section">
            <div className="section-head">
              <h3 className="section-title">隐藏订阅找片</h3>
              <span className="section-more muted">
                {hiddenSubs ? `${hiddenSubs} 个隐藏订阅` : '还没有隐藏订阅，在设置 → 我的订阅里点「隐藏」'}
              </span>
            </div>
            <div className="privacy-search">
              <input
                className="input"
                value={wd}
                placeholder="在隐藏订阅里搜片名…"
                onChange={(e) => setWd(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void doSearch()
                }}
              />
              <button type="button" className="btn btn-primary" disabled={searching || !wd.trim() || !hiddenSubs} onClick={() => void doSearch()}>
                {searching ? <span className="spin" /> : <Icon name="search" size={13} />} 搜索
              </button>
            </div>
            {note ? <div className="privacy-note">{note}</div> : null}
            {results.length ? (
              <div className="poster-grid privacy-results">
                {results.map((b) => {
                  const v = b.items[0]
                  if (!v) return null
                  const saved = favs.some((f) => f.siteId === v.siteId && f.vodId === v.vodId)
                  return (
                    <div className="fav-item" key={`${v.siteId}-${v.vodId}`}>
                      <Link
                        className="result-card"
                        to={`/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`}
                        state={{
                          siteId: v.siteId,
                          siteName: v.siteName,
                          vodId: v.vodId,
                          name: v.name,
                          pic: v.pic,
                          year: v.year || '',
                          area: v.area || '',
                          typeName: v.typeName || '',
                          remarks: v.remarks
                        }}
                        onContextMenu={(e) =>
                          openMenu({ name: b.name || v.name, year: v.year }, e)
                        }
                      >
                        <div className="result-poster">
                          <Poster src={b.pic || v.pic} name={b.name} year={v.year} siteId={v.siteId} vodId={v.vodId} />
                        </div>
                        <div className="result-name">{b.name}</div>
                        <div className="result-sub">{cardMeta(v.remarks, v.year, v.siteName, v.area, v.typeName)}</div>
                      </Link>
                      <button
                        type="button"
                        className={`icon-btn${saved ? ' on' : ''}`}
                        title={saved ? '已在私藏里' : '加入私藏'}
                        onClick={() => void collect(v.name, v.pic || b.pic, v.remarks, v.siteId, v.siteName, v.vodId, v.year, v.area, v.typeName)}
                      >
                        <Icon name="star" size={14} />
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : searched && !searching ? (
              <div className="empty">
                <Icon name="search" size={22} />
                <p>隐藏订阅里没搜到这部片。</p>
              </div>
            ) : null}
          </section>

          <section className="section">
            <div className="section-head">
              <h3 className="section-title">私藏片库</h3>
              <span className="section-more muted">{favs.length} 部</span>
            </div>
            {favs.length ? (
              <div className="poster-grid">
                {favs.map((f) => (
                  <div className="fav-item" key={`${f.siteId}-${f.vodId}`}>
                    <Link
                      className="result-card"
                      to={`/detail/${encodeURIComponent(f.siteId)}/${encodeURIComponent(f.vodId)}`}
                      state={{
                        siteId: f.siteId,
                        siteName: f.siteName,
                        vodId: f.vodId,
                        name: f.name,
                        pic: f.pic,
                        year: f.year || '',
                        area: f.area || '',
                        typeName: f.typeName || '',
                        remarks: f.remarks
                      }}
                      onContextMenu={(e) => openMenu({ name: f.name, year: f.year }, e)}
                    >
                      <div className="result-poster">
                        <Poster src={f.pic} name={f.name} year={f.year} siteId={f.siteId} vodId={f.vodId} />
                      </div>
                      <div className="result-name">{f.name}</div>
                      <div className="result-sub">{cardMeta(f.remarks, f.year, f.siteName, f.area, f.typeName)}</div>
                    </Link>
                    <button type="button" className="icon-btn" title="移出私藏" onClick={() => void drop(f.siteId, f.vodId)}>
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty">
                <Icon name="star" size={24} />
                <p>私藏还是空的：在上面搜到片，点星标就会收进这里。</p>
              </div>
            )}
          </section>

          <section className="section">
            <div className="section-head">
              <h3 className="section-title">私密观看记录</h3>
              <span className="section-more muted">{history.length} 条</span>
            </div>
            {history.length ? (
              <div className="privacy-history">
                {history.map((h) => (
                  <Link
                    key={`${h.siteId}-${h.vodId}-${h.lineIndex}-${h.epIndex}`}
                    className="privacy-hist-row"
                    to={`/play/${encodeURIComponent(h.siteId)}/${encodeURIComponent(h.vodId)}/${h.lineIndex}/${h.epIndex}`}
                    state={{ name: h.name }}
                  >
                    <span className="privacy-hist-pic">
                      <Poster src={h.pic} name={h.name} siteId={h.siteId} vodId={h.vodId} />
                    </span>
                    <span className="privacy-hist-main">
                      <span className="privacy-hist-name">{h.name}</span>
                      <span className="privacy-hist-sub">
                        {[cardMeta(h.epName || `第 ${h.epIndex + 1} 集`, h.year, '', h.area, h.typeName), relativeTime(h.updatedAt)]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                  </Link>
                ))}
              </div>
            ) : (
              <div className="empty">
                <Icon name="clock" size={24} />
                <p>在隐私空间解锁状态下播放的片子会记在这里，不和外面的「继续观看」混在一起。</p>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}