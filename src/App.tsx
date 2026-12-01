import { useEffect, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { BarChart3, Bell, BookOpen, CheckCircle2, ChevronDown, CircleHelp, LayoutDashboard, Menu, MessageCircle, Plus, Radio, Settings as SettingsIcon, Sparkles, Users, X } from 'lucide-react';
import { getHostAuthFlow, getUser, initializeHostAuth, isConfigured, onAuthChange, onHostAuthFlowChange } from './api';
import { readAppRoute } from './auth-flow';
import { Badge, Breadcrumb, Logo, Spinner } from './components/ui';
import { Editor } from './components/Editor';
import { Host, Presenter } from './components/Session';
import { Join, Participant } from './components/Participant';
import { AIStudio, Report, Settings, Workspace } from './components/Workspace';
import './styles.css';

function readRoute() { return readAppRoute(location.hash); }
const nav = [
  { path: '/', label: '대시보드', Icon: LayoutDashboard },
  { path: '/library', label: '콘텐츠 라이브러리', Icon: BookOpen },
  { path: '/reports', label: '진행 기록', Icon: BarChart3 },
  { path: '/ai', label: 'AI 스튜디오', Icon: Sparkles },
];

export default function App() {
  const [route, setRoute] = useState(readRoute());
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authFlow, setAuthFlow] = useState(getHostAuthFlow);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [toast, setToast] = useState('');
  useEffect(() => { const handle = () => { setRoute(readRoute()); setSidebarOpen(false); window.scrollTo(0, 0); }; window.addEventListener('hashchange', handle); return () => window.removeEventListener('hashchange', handle); }, []);
  useEffect(() => { let live = true; const cleanup = onHostAuthFlowChange(value => { if (live) setAuthFlow(value); }); void initializeHostAuth().then(() => { if (live) setRoute(readRoute()); }); return () => { live = false; cleanup(); }; }, []);
  useEffect(() => { if (authFlow.pending) return; let live = true; getUser().then(value => { if (live) { setUser(value); setAuthReady(true); } }).catch(() => { if (live) setAuthReady(true); }); const cleanup = onAuthChange(value => { if (live) { setUser(value); setAuthReady(true); } }); return () => { live = false; cleanup(); }; }, [route.parts[0], authFlow.pending]);
  useEffect(() => { if (!authFlow.pending && authFlow.passwordRequired && location.hash !== '#/settings') location.hash = '/settings'; }, [authFlow.pending, authFlow.passwordRequired]);
  useEffect(() => { if (!toast) return; const timeout = setTimeout(() => setToast(''), 3800); return () => clearTimeout(timeout); }, [toast]);
  const notify = (text: string) => setToast(text);
  const current = route.parts[0] || '';
  const toastNode = toast && <div className="toast" role="status"><CheckCircle2 size={18} />{toast}<button aria-label="알림 닫기" onClick={() => setToast('')}><X size={15} /></button></div>;
  if (authFlow.pending) return <main className="page"><Spinner label="이메일 인증 링크를 확인하고 있습니다" /></main>;
  if (current === 'join') return <><Join key={route.query} initialCode={new URLSearchParams(route.query).get('code') || ''} />{toastNode}</>;
  if (current === 'play' && route.parts[1]) return <><Participant key={route.parts[1]} id={route.parts[1]} />{toastNode}</>;
  if (current === 'present' && route.parts[1]) return <><Presenter key={route.parts[1]} id={route.parts[1]} />{toastNode}</>;
  const needsLogin = isConfigured && (!user || user.is_anonymous);
  if (current === 'host' && route.parts[1] && !needsLogin) return <><Host key={route.parts[1]} id={route.parts[1]} notify={notify} />{toastNode}</>;
  const labels: Record<string, string> = { '': '대시보드', library: '콘텐츠 라이브러리', reports: '진행 기록', report: '세션 분석', editor: '콘텐츠 편집', ai: 'AI 스튜디오', settings: '공간 설정', host: '세션 진행' };
  return <div className={`app-shell ${current === 'editor' ? 'editor-shell' : ''}`}><a className="skip-link" href="#main-content" onClick={e => { e.preventDefault(); document.getElementById('main-content')?.focus(); }}>본문으로 이동</a>{sidebarOpen && <button className="sidebar-backdrop" aria-label="메뉴 닫기" onClick={() => setSidebarOpen(false)} />}
    <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}><div className="sidebar-brand"><Logo /><button className="icon-button mobile-only" onClick={() => setSidebarOpen(false)} aria-label="메뉴 닫기"><X size={20} /></button></div><div className="workspace-picker"><span className="workspace-avatar">A</span><div><strong>나의 공간</strong><span>Personal workspace</span></div><LockSmall /></div><div className="sidebar-section-label">WORKSPACE</div><nav className="main-nav" aria-label="주요 메뉴">{nav.map(item => <a key={item.path} className={(route.path === item.path || (item.path === '/library' && current === 'editor') || (item.path === '/reports' && current === 'report')) ? 'active' : ''} href={`#${item.path}`}><item.Icon size={19} strokeWidth={1.8} /><span>{item.label}</span>{item.path === '/ai' && <span className="new-label">AI</span>}</a>)}</nav><div className="sidebar-bottom"><div className="sidebar-note"><span className="sidebar-note-icon"><MessageCircle size={21} /></span><strong>더 많은 목소리가<br />만나는 곳.</strong><p>QR 코드 하나로<br />모두의 생각을 모아 보세요.</p><a href="#/join"><Users size={15} />참여자 화면</a></div><a href="#/settings" className={`settings-nav ${current === 'settings' ? 'active' : ''}`}><SettingsIcon size={18} />공간 설정</a><div className="sidebar-profile"><span className="profile-avatar">A</span><div><strong>나의 워크스페이스</strong><span>{isConfigured ? user?.email || '로그인이 필요합니다' : '브라우저 연습 공간'}</span></div></div></div></aside>
    <div className="workspace-main"><header className="workspace-header"><div className="button-row"><button className="icon-button mobile-only" onClick={() => setSidebarOpen(true)} aria-label="메뉴 열기"><Menu size={21} /></button><Breadcrumb items={['내 워크스페이스', labels[current] || '대시보드']} /></div><div className="workspace-header-actions"><a href="#/join" className="header-join"><Users size={16} />세션 참여</a><span className="header-divider" /><span className="header-date">{new Date().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' })}</span><span className="profile-avatar">A</span></div></header><main id="main-content" className="main-content" tabIndex={-1}>{!authReady ? <Spinner label="내 공간을 확인하고 있습니다" /> : needsLogin ? <Settings user={user} notify={notify} gate authError={authFlow.error} passwordRequired={authFlow.passwordRequired} /> : current === 'editor' ? <Editor key={route.parts[1] || 'new'} id={route.parts[1] || 'new'} notify={notify} /> : current === 'ai' ? <AIStudio notify={notify} /> : current === 'settings' ? <Settings user={user} notify={notify} authError={authFlow.error} passwordRequired={authFlow.passwordRequired} /> : current === 'report' && route.parts[1] ? <Report id={route.parts[1]} notify={notify} /> : <Workspace key={current} page={current === 'library' ? 'library' : current === 'reports' ? 'reports' : 'dashboard'} notify={notify} />}</main></div>{toastNode}</div>;
}

function LockSmall() { return <span className="workspace-lock" title="개인 공간"><ShieldSmall /></span>; }
function ShieldSmall() { return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="6" y="10" width="12" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>; }
