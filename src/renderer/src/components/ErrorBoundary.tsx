import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  /** 换页就换 key，页面自己崩了不影响别的页 */
  resetKey: string
  children: ReactNode
}

interface State {
  err: Error | null
}

/**
 * 兜底：单个页面炸了只炸这个页面，别把整棵树带下去变白屏。
 *
 * 之前遇到过：片源数据缺字段时某个页面 render 抛错，React 把整棵树卸载，
 * 用户看到的就是「软件卡住了 / 一片空白」，只能重开。有了它至少能给个
 * 明确的报错和「回首页」按钮。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { err: null }

  static getDerivedStateFromError(err: Error): State {
    return { err }
  }

  componentDidCatch(err: Error, info: ErrorInfo): void {
    // 留在控制台里，报障时能直接看到哪一行
    console.error('[页面出错]', err, info.componentStack)
    // 同时记进本地崩溃日志，用户可在设置页一键导出
    try {
      const detail = `${err.name}: ${err.message}\n${err.stack ?? ''}\n组件栈:\n${info.componentStack ?? ''}`
      void window.api.crashReport('renderer-error', detail)
    } catch {
      /* 日志失败不影响页面兜底 */
    }
  }

  componentDidUpdate(prev: Props): void {
    if (prev.resetKey !== this.props.resetKey && this.state.err) this.setState({ err: null })
  }

  render(): ReactNode {
    const { err } = this.state
    if (!err) return this.props.children
    return (
      <div className="err-boundary">
        <div className="eb-title">这个页面出了点问题</div>
        <div className="eb-msg">{err.message || String(err)}</div>
        <div className="eb-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              this.setState({ err: null })
              location.hash = '#/categories'
            }}
          >
            回首页
          </button>
          <button type="button" className="btn" onClick={() => this.setState({ err: null })}>
            就地重试
          </button>
          <button
            type="button"
            className="btn"
            title="把本地崩溃日志导出成文件，方便发给作者排查"
            onClick={() => void window.api.crashExport()}
          >
            导出崩溃日志
          </button>
        </div>
      </div>
    )
  }
}
