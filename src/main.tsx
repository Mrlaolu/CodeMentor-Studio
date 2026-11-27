import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './style.css';
import './compiler.css';
import './workbench.css';
import './tutor.css';
import './oj.css';

class ErrorBoundary extends React.Component<React.PropsWithChildren, { error: string }> {
  state = { error: '' };
  static getDerivedStateFromError(error: Error) { return { error: error.message }; }
  render() { return this.state.error ? <main className="fatal"><h1>界面暂时无法载入</h1><p>{this.state.error}</p><p>请关闭并重新打开 CodeMentor Studio。工程中的已保存文件不受影响。</p></main> : this.props.children; }
}
createRoot(document.getElementById('root')!).render(<ErrorBoundary><App /></ErrorBoundary>);
