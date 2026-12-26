import { useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import type { FollowItem } from '@shared/types'
import { followHasUpdate, latestEpisodeText } from '@shared/follow'
import { Icon } from '@/components/Icon'
import { CatBarPortal } from '@/components/CatBarPortal'
import { Poster } from '@/components/Poster'
import { useDoubanMark } from '@/components/DoubanMarkMenu'
import { cardMeta } from '@/lib/cardMeta'
import {
  checkFollows,
  loadFollows,
  removeFollow,
  toggleFollowPaused,
  toast,
  useStore
} from '@/store'

function playPath(it: FollowItem): string {
  const lineCount = Number(it.lineEpisodes) || 0
  const latest = Number(it.latestEpisodes) || 0
  const targetEp = lineCount > 0 ? lineCount : Math.max(latest, 1)
  const lineIdx = Math.max(0, Number(it.lineIndex) || 0)
  const epIdx = targetEp - 1
  return `/play/${encodeURIComponent(it.siteId)}/${encodeURIComponent(it.vodId)}/${lineIdx}/${epIdx}?n=${encodeURIComponent(it.name)}`
}

function detailState(it: FollowItem): Record<string, string> {
  return {
    siteId: it.siteId,
    siteName: it.siteName,
    vodId: it.vodId,
    name: it.name,
    pic: it.pic,
    year: it.year || '',
    remarks: it.remarks || ''
  }
}

export function Follow(): JSX.Element {
  const follows = useStore((s) => s.follows)
  const checking = useStore((s) => s.followChecking)
  const { openMenu } = useDoubanMark()
  useEffect(() => {
    void loadFollows()
  }, [])

  const shown = useMemo(
    () =>
      [...follows].sort((a, b) => {
        const ua = followHasUpdate(a) ? 1 : 0
        const ub = followHasUpdate(b) ? 1 : 0
        if (ua !== ub) return ub - ua
        return (b.updatedAt || b.checkedAt || b.addedAt) - (a.updatedAt || a.checkedAt || a.addedAt)
      }),
    [follows]
  )
  const updateCount = shown.filter((f) => followHasUpdate(f)).length
  const lastCheck = follows.reduce((max, f) => Math.max(max, f.checkedAt || 0), 0)

  async function runCheck(): Promise<void> {
    const r = await checkFollows()
    if (!r) return
    if (!follows.length) {
      toast('还没追剧，先在详情页点「追剧」')
    } else if (r.errors > 0) {
      toast(r.updated > 0 ? `检查完成：${r.updated} 部有更新，${r.errors} 部片源异常` : `检查完成，${r.errors} 部片源异常`)
    } else {
      toast(r.updated > 0 ? `检查完成：${r.updated} 部有更新` : '检查完成：全部已追平')
    }
  }

  return (
    <div className="page page-cat follow-page">
      <CatBarPortal className="follow-cat-bar">
        <h2 className="page-title">追剧</h2>
        <div className="cat-tools">
          {follows.length ? (
            <span className="cat-count" title={lastCheck ? `上次检查：${new Date(lastCheck).toLocaleString()}` : ''}>
              {follows.length} 部{updateCount ? ` · ${updateCount} 部有更新` : ''}
            </span>
          ) : null}

          <button
            type="button"
            className="btn btn-sm follow-check-btn"
            disabled={checking}
            title={lastCheck ? `上次检查：${new Date(lastCheck).toLocaleString()}` : '检查追的剧有没有新集'}
            onClick={() => void runCheck()}
          >
            {checking ? <span className="spin" /> : <Icon name="refresh" size={13} />}
            {checking ? '检查中…' : '检查更新'}
          </button>
        </div>
      </CatBarPortal>

      {!follows.length ? (
        <div className="empty">
          <Icon name="bell" size={26} />
          <p>还没追剧。打开剧集、动漫或综艺的详情页，点一下「追剧」，追的剧都会显示在这里；有新集时会排在前面亮橙边并提醒你。</p>
          <Link className="btn btn-sm btn-primary" to="/">
            去首页找剧
          </Link>
        </div>
      ) : (
        <div className="follow-grid">
          {shown.map((it) => {
            const hasUpdate = followHasUpdate(it)
            const seen = Number(it.seenEpisodes) || 0
            const latest = Number(it.latestEpisodes) || 0
            return (
              <div
                className={`follow-card${hasUpdate ? ' has-update' : ''}`}
                key={`${it.siteId}-${it.vodId}`}
                onContextMenu={(e) => openMenu({ name: it.name, year: it.year }, e)}
              >
                <Link className="follow-poster" to={`/detail/${encodeURIComponent(it.siteId)}/${encodeURIComponent(it.vodId)}`} state={detailState(it)}>
                  <Poster src={it.pic} name={it.name} siteId={it.siteId} vodId={it.vodId} />
                </Link>
                <div className="follow-body">
                  <div className="follow-head">
                    <Link
                      className="follow-name"
                      title={it.name}
                      to={`/detail/${encodeURIComponent(it.siteId)}/${encodeURIComponent(it.vodId)}`}
                      state={detailState(it)}
                    >
                      {it.name}
                    </Link>
                    <div className="follow-tags">
                      {it.lastError ? (
                        <span className="follow-tag is-error" title={it.lastError}>
                          片源异常
                        </span>
                      ) : null}
                      {it.paused ? <span className="follow-tag">已暂停提醒</span> : null}
                      {hasUpdate ? <span className="follow-tag is-update">有更新</span> : null}
                    </div>
                  </div>

                  <div className="follow-meta">
                    <span className="follow-latest">{cardMeta(latestEpisodeText(it), it.year, '', it.area, it.typeName)}</span>
                    <span className="follow-sep">·</span>
                    <span>{seen > 0 ? `看到第 ${seen} 集` : '还没开始看'}</span>
                  </div>

                  {it.lastError ? (
                    <div className="follow-err" title={it.lastError}>
                      片源异常：{it.lastError}
                    </div>
                  ) : hasUpdate ? (
                    <div className="follow-hint">
                      {seen > 0
                        ? `最新已到第 ${latest} 集，你看到第 ${Math.min(seen, latest)} 集`
                        : `最新已到第 ${latest} 集，还没开始看`}
                    </div>
                  ) : (
                    <div className="follow-hint is-muted">
                      {seen > 0 ? '已追平最新进度' : '还没开始看，点击播放最新一集'}
                    </div>
                  )}

                  <div className="follow-actions">
                    <Link className={`btn btn-sm${hasUpdate ? ' btn-update' : ' btn-primary'}`} to={playPath(it)}>
                      <Icon name="play" size={13} /> 播放最新一集
                    </Link>
                    <button
                      type="button"
                      className="btn btn-sm"
                      title={it.paused ? '恢复提醒' : '暂停提醒（仍会记录更新，只是不通知）'}
                      onClick={() => void toggleFollowPaused(it.siteId, it.vodId, !it.paused)}
                    >
                      <Icon name={it.paused ? 'refresh' : 'pause'} size={13} />
                      {it.paused ? '恢复提醒' : '暂停提醒'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm follow-remove"
                      title="移除追剧"
                      onClick={() => void removeFollow(it.siteId, it.vodId)}
                    >
                      <Icon name="trash" size={13} /> 移除
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}