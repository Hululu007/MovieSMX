import type { AiUpscaleModel } from '@shared/types'
import type { AiUpscaleState } from '@/lib/anime4k/useAiUpscale'

const MODEL_NAME: Record<AiUpscaleModel, string> = {
  realcugan: 'Real-CUGAN · 动画',
  realesrgan: 'Real-ESRGAN · 通用'
}

interface Props {
  state: AiUpscaleState | null
  onClose: () => void
}

/**
 * 当前帧 AI 超分的全屏浮层：
 *   - 下载/推理中：显示阶段文字、下载进度条或不确定进度条；
 *   - 成功：显示超分后的整张图、输出尺寸与耗时，可打开所在文件夹；
 *   - 失败：直接显示原因。
 * 推理中不允许点遮罩关闭，避免用户以为任务被取消了。
 */
export function AiUpscaleOverlay({ state, onClose }: Props): JSX.Element | null {
  if (!state) return null
  const busy = !state.result && !state.error
  const p = state.progress
  const percent = typeof p?.percent === 'number' ? p.percent : -1

  return (
    <div
      className="ai-up-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div className="ai-up-card" role="dialog" aria-modal="true">
        <div className="ai-up-head">
          <div>
            <div className="ai-up-title">AI 画质超分</div>
            <div className="ai-up-sub">{MODEL_NAME[state.model]}</div>
          </div>
          {!busy ? (
            <button type="button" className="ai-up-x" aria-label="关闭" onClick={onClose}>
              ×
            </button>
          ) : null}
        </div>

        {busy ? (
          <div className="ai-up-busy">
            <div className="ai-up-spin" aria-hidden="true" />
            <div className="ai-up-msg">{p?.text || '正在处理当前帧…'}</div>
            {p?.stage === 'downloading' && percent >= 0 ? (
              <div className="ai-up-bar">
                <span style={{ width: `${Math.max(2, Math.min(100, percent))}%` }} />
              </div>
            ) : (
              <div className="ai-up-bar is-indeterminate">
                <span />
              </div>
            )}
            <div className="ai-up-hint">
              {p?.stage === 'downloading'
                ? '首次使用需要下载模型，之后会直接复用本地文件'
                : '模型正在用显卡推理，画面越复杂耗时越长，请不要关闭软件'}
            </div>
          </div>
        ) : null}

        {state.error ? (
          <div className="ai-up-error">
            <div className="ai-up-msg">{state.error}</div>
            <div className="ai-up-actions">
              <button type="button" className="ai-up-btn primary" onClick={onClose}>
                知道了
              </button>
            </div>
          </div>
        ) : null}

        {state.result?.ok ? (
          <div className="ai-up-result">
            <div className="ai-up-preview">
              {state.result.url ? <img src={state.result.url} alt="AI 超分结果" /> : null}
            </div>
            <div className="ai-up-meta">
              {state.result.width && state.result.height
                ? `输出 ${state.result.width} × ${state.result.height}`
                : '已生成图片'}
              {state.result.ms ? ` · 用时 ${(state.result.ms / 1000).toFixed(1)} 秒` : ''}
            </div>
            <div className="ai-up-actions">
              <button
                type="button"
                className="ai-up-btn"
                onClick={() => {
                  if (state.result?.path) void window.api.upscaleAi.reveal(state.result.path)
                }}
              >
                在文件夹中显示
              </button>
              <button type="button" className="ai-up-btn primary" onClick={onClose}>
                关闭
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}