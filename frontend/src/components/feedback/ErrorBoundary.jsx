import { Component } from 'react'

/** @extends {Component<{children: import('react').ReactNode}, {hasError: boolean}>} */
export class ErrorBoundary extends Component {
  /** @param {{children: import('react').ReactNode}} props */
  constructor(props) {
    super(props)
    this.state = { hasError: false }
  }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  render() {
    if (!this.state.hasError) return this.props.children
    return <main id="main-content" className="foundation">
      <h1>页面加载出现异常</h1>
      <p className="page-description">页面渲染遇到意外错误，可以刷新重试或回到总览页。</p>
      <div className="actions">
        <button type="button" onClick={() => window.location.reload()}>刷新页面</button>
        <a className="button-link quiet" href="/overview">返回总览</a>
      </div>
    </main>
  }
}
