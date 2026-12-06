import { AppProvider, useApp, type Route } from '../app/store';
import { Coach } from './Coach';
import { ExamPlayer } from './exam/ExamPlayer';
import { DeviceCheck } from './pages/DeviceCheck';
import { Learn } from './pages/Learn';
import { Onboarding } from './pages/Onboarding';
import { ProfilePage } from './pages/Profile';
import { Review } from './pages/Review';
import { Test } from './pages/Test';
import { Today } from './pages/Today';
import { DebugPanel, useDebug } from '../debug/DebugPanel';
import { isDesktop } from '../audio/nativeAsr';
import { asrAvailable } from '../audio/asr';
import { useState } from 'react';

function WebBanner() {
  const [hidden, setHidden] = useState(() => { try { return sessionStorage.getItem('pte.webBanner') === '0'; } catch { return false; } });
  if (isDesktop() || hidden) return null;
  return (
    <div className="web-banner">
      <strong>网页版</strong>
      <span>数据保存在当前浏览器（换浏览器/清除站点数据会丢失，可在「我的」导出）。
        {asrAvailable() ? '口语题使用浏览器实时语音识别（准确度低于桌面版离线识别）。' : '当前浏览器不支持语音识别，口语题内容需自查；推荐 Chrome，或使用桌面版。'}</span>
      <div className="spacer" />
      <button className="ghost" onClick={() => { setHidden(true); try { sessionStorage.setItem('pte.webBanner', '0'); } catch { /* ignore */ } }}>知道了</button>
    </div>
  );
}

const NAV: { name: Route['name']; label: string }[] = [
  { name: 'today', label: 'Today / Sprint' },
  { name: 'learn', label: 'Learn' },
  { name: 'test', label: 'Test' },
  { name: 'review', label: 'Review' },
  { name: 'profile', label: '我的' },
];

function Shell() {
  const app = useApp();
  const dbg = useDebug();
  if (app.loading) return <div className="main">加载中…</div>;
  if (!app.profile?.onboarded) return <div className="app-col"><WebBanner /><div style={{ flex: 1, overflow: 'auto' }}><Onboarding /></div><DebugPanel /></div>;
  const r = app.route;
  if (r.name === 'exam') return <><ExamPlayer key={r.sessionId} sessionId={r.sessionId} taskRef={r.taskRef} /><DebugPanel /></>;
  const page = r.name === 'today' ? <Today /> : r.name === 'learn' ? <Learn /> : r.name === 'test' ? <Test />
    : r.name === 'review' ? <Review key={r.sessionId ?? 'center'} /> : r.name === 'device' ? <DeviceCheck /> : <ProfilePage />;
  const showCoach = r.name === 'today' || r.name === 'learn' || r.name === 'review';
  return (
    <div className="app-col">
    <WebBanner />
    <div className={`shell ${showCoach ? '' : 'no-coach'}`}>
      <nav className="nav">
        <div className="brand">PTE Sprint</div>
        <div className="tagline">Learn. Test. Review. Repeat.</div>
        {NAV.map((n) => (
          <button key={n.name} className={r.name === n.name ? 'active' : ''} onClick={() => app.go({ name: n.name } as Route)}>{n.label}</button>
        ))}
        <div className="spacer" />
        {dbg.enabled && <span className="badge warn" style={{ margin: '0 10px 6px' }}>调试模式</span>}
        <div className="small muted" style={{ padding: '0 10px' }}>v0.1 · RA / RS / WFD · {isDesktop() ? '桌面版' : '网页版'}</div>
      </nav>
      {page}
      {showCoach && <Coach />}
    </div>
    <DebugPanel />
    </div>
  );
}

export function App() {
  return <AppProvider><Shell /></AppProvider>;
}
