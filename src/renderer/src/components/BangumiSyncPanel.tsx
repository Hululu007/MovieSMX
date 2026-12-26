import { useCallback, useEffect, useState } from 'react'
import { Icon } from './Icon'
import type { BangumiSyncPriority, BangumiSyncState } from '@shared/types'

function fmtAt(ts?: number): string {
  if (!ts) return '还没同步过'
  const d = new Date(ts)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const BGM_PRIORITIES: { value: BangumiSyncPriority; label: string; desc: string }[] = [
  { value: 0, label: '本地优先', desc: '两边状态冲突时，以本机状态更新 Bangumi' },
  { value: 1, label: 'Bangumi 优先', desc: '两边状态冲突时，用 Bangumi 状态更新本机' },
  { value: 2, label: '最新优先', desc: '比较两边更新时间，新的覆盖旧的' }
]

export function BangumiSyncPanel({ onChanged }: { onChanged?: () => void }): JSX.Element {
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
        onChanged?.()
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
      onChanged?.()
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
      onChanged?.()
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
      onChanged?.()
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