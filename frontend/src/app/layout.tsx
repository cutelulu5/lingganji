import React from 'react';
import { createRoot } from 'react-dom/client';
import ThemeProvider from '@/components/ThemeProvider';
import App from './page';
import './globals.css';

class Boundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="startup">
        <h2>这个页面暂时打不开</h2>
        <p>已保存的收藏仍在手机上。</p>
        <button className="primary" onClick={() => location.reload()}>
          重新打开
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}
createRoot(document.getElementById('root')!).render(
  <Boundary>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </Boundary>
);
