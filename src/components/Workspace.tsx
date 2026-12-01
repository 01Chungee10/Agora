import { useEffect, useRef, useState, type FormEvent } from 'react';
import { BarChart3, BookOpen, Check, CheckCircle2, ChevronDown, Clock3, Copy, Download, Edit3, ExternalLink, FileText, FolderOpen, HelpCircle, LayoutGrid, Library, List, Loader2, LockKeyhole, LogIn, LogOut, Mail, MessageCircle, MoreHorizontal, Play, Plus, Radio, Search, ShieldCheck, Sparkles, Trash2, Users, WandSparkles, X } from 'lucide-react';
import type { User } from '@supabase/supabase-js';
import { api, generateQuestions, getAIStatus, isConfigured, requestPasswordRecovery, setHostPassword, signIn, signInWithEmailLink, signOut, signUp, summarizeSession } from '../api';
import { sampleDeck } from '../sample';
import { passwordProblem } from '../auth-flow';
import { type Deck, type Mode, type Question, type SessionRow, go, modeLabels } from './model';
import { Badge, Empty, ErrorBox, KindIcon, Modal, Spinner, errorText, formatDate, kindOf, questionKinds } from './ui';

type AIConnection = {configured: boolean; allowed: boolean; model: string} | 'error' | null;
function useAIConnection(enabled = true) { const [status, setStatus] = useState<AIConnection>(null); useEffect(() => { let live = true; if (!enabled) { setStatus(null); return; } getAIStatus().then(s => { if(live) setStatus(s); }).catch(() => { if(live) setStatus('error'); }); return () => { live = false; }; }, [enabled]); return status; }
function AIConnectionNote({status}: {status: AIConnection}) { if (!status) return <p className="field-help">AI 연결 상태를 확인하고 있습니다.</p>; if (status === 'error') return <p className="field-help ai-connection-warning">AI 연결 상태를 확인하지 못했습니다. 잠시 후 다시 접속해 주세요.</p>; if (!status.configured) return <div className="practice-note"><strong>OpenAI API 키 연결이 필요합니다</strong><p>문항 생성과 요약을 사용하려면 운영 환경에 사용 가능한 API 키를 연결해 주세요.</p></div>; if (!status.allowed) return <p className="field-help ai-connection-warning">현재 계정은 AI 기능 사용 권한이 없습니다.</p>; return <p className="field-help">API 키가 설정되어 있습니다. 실제 호출 시 사용 가능 여부를 확인합니다.</p>; }

function sessionStatus(status: string) { return status === 'ended' ? '종료' : status === 'lobby' ? '대기 중' : '진행 중'; }
function useWorkspace() {
  const [decks, setDecks] = useState<Deck[]>([]); const [sessions, setSessions] = useState<SessionRow[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const refresh = async () => { setLoading(true); try { const data = await api('list', {}); setDecks(data.decks || []); setSessions(data.sessions || []); setError(''); } catch (e) { setError(errorText(e)); } finally { setLoading(false); } };
  useEffect(() => { void refresh(); }, []);
  return { decks, sessions, loading, error, refresh };
}

function DeckCard({ deck, start, duplicate, deleteDeck, busy }: { deck: Deck; start: (deck: Deck) => void; duplicate: (deck: Deck) => void; deleteDeck: (deck: Deck) => void; busy: string }) {
  const [menu, setMenu] = useState(false);
  const types = [...new Set(deck.questions.map(q => q.type))];
  const firstType = deck.questions[0]?.type || 'poll';
  return <article className="deck-card"><div className={`deck-cover cover-${kindOf(firstType).color}`} onClick={() => go(`/editor/${deck.id}`)}><div className="deck-cover-word">{firstType === 'quiz' ? 'Let’s think.' : firstType === 'wordcloud' ? 'Every voice.' : 'Let’s connect.'}</div><div className="cover-graphic" aria-hidden="true"><span /><span /><span /><span /></div><span className="cover-label">{modeLabels[deck.mode]}</span></div><div className="deck-card-body"><div className="deck-card-heading"><h3><a href={`#/editor/${deck.id}`}>{deck.title}</a></h3><div className="menu-wrap"><button className="icon-button small" onClick={() => setMenu(!menu)} aria-label={`${deck.title} 더보기`} aria-expanded={menu}><MoreHorizontal size={19} /></button>{menu && <><button className="menu-close-area" aria-label="메뉴 닫기" onClick={() => setMenu(false)} /><div className="dropdown-menu"><button onClick={() => { setMenu(false); duplicate(deck); }}><Copy size={15} />복제</button><button className="danger" onClick={() => { setMenu(false); deleteDeck(deck); }}><Trash2 size={15} />삭제</button></div></>}</div></div><p className="deck-description">{deck.description || '질문을 모아 새로운 참여를 시작하세요.'}</p><div className="deck-meta"><span>{deck.questions.length}개 질문</span><span className="meta-divider" /><span>{formatDate(deck.updated_at || deck.created_at, true)}</span></div><div className="deck-card-footer"><div className="deck-type-icons">{types.slice(0, 5).map(type => <span key={type} title={kindOf(type).label}><KindIcon type={type} size={15} /></span>)}</div><button className="button primary compact-button" disabled={busy === deck.id} onClick={() => start(deck)}><Play size={14} fill="currentColor" />{busy === deck.id ? '준비 중' : '진행'}</button></div></div></article>;
}

export function Workspace({ page, notify }: { page: 'dashboard' | 'library' | 'reports'; notify: (text: string) => void }) {
  const { decks, sessions, loading, error, refresh } = useWorkspace();
  const [search, setSearch] = useState(''); const [filter, setFilter] = useState('all'); const [busy, setBusy] = useState(''); const [operationError, setOperationError] = useState(''); const [deleting, setDeleting] = useState<Deck | null>(null);
  const start = async (deck: Deck) => { setBusy(deck.id || 'start'); try { const s = await api('start_session', { deck_id: deck.id }); go(`/host/${s.id}`); } catch (e) { setOperationError(errorText(e)); } finally { setBusy(''); } };
  const duplicate = async (deck: Deck) => { try { await api('save_deck', { deck: { ...deck, id: undefined, title: `${deck.title} · 복사`, questions: deck.questions.map(q => ({ ...q, id: crypto.randomUUID() })) } }); notify('콘텐츠를 복제했습니다.'); await refresh(); } catch (e) { setOperationError(errorText(e)); } };
  const remove = async () => { if (!deleting) return; setBusy('delete'); try { await api('delete_deck', { id: deleting.id }); setDeleting(null); notify('콘텐츠를 삭제했습니다.'); await refresh(); } catch (e) { setOperationError(errorText(e)); } finally { setBusy(''); } };
  const addSample = async () => { setBusy('sample'); try { const d = await api('save_deck', { deck: sampleDeck() }); notify('워크숍 예시를 추가했습니다.'); go(`/editor/${d.id}`); } catch (e) { setOperationError(errorText(e)); } finally { setBusy(''); } };
  const filtered = decks.filter(d => (filter === 'all' || d.questions.some(q => q.type === filter)) && `${d.title} ${d.description}`.toLowerCase().includes(search.toLowerCase()));
  const active = sessions.filter(s => s.status !== 'ended');
  const reportRows = sessions.filter(s => s.title.toLowerCase().includes(search.toLowerCase()));
  return <div className={`page workspace-page ${page}`}><div className="page-heading"><div><div className="eyebrow">{page === 'dashboard' ? 'YOUR PERSONAL WORKSPACE' : page === 'library' ? 'CONTENT LIBRARY' : 'SESSION REPORTS'}</div><h1>{page === 'dashboard' ? '충님, 오늘은 어떤 대화를 열까요?' : page === 'library' ? '나의 콘텐츠 라이브러리' : '참여의 기록'}</h1><p>{page === 'dashboard' ? '좋은 질문 하나로, 함께 생각하는 시간을 만들어 보세요.' : page === 'library' ? '한 번 만든 질문을, 다음 만남에서도 꺼내 쓰세요.' : '함께 나눈 생각과 배움이 차곡차곡 쌓이는 곳.'}</p></div>{page !== 'reports' && <div className="button-row"><button className="button secondary" onClick={() => go('/ai')}><Sparkles size={17} />AI로 시작</button><button className="button primary" onClick={() => go('/editor/new')}><Plus size={18} />새 콘텐츠 만들기</button></div>}</div>
    {!isConfigured && <div className="practice-banner"><div><Radio size={18} /><strong>연습 공간으로 둘러보고 있어요</strong><span>이 브라우저에 저장됩니다. 실제 참여자와 연결하려면 운영 환경을 연결해 주세요.</span></div><a href="#/settings">연결 안내</a></div>}
    {error && <ErrorBox message={error} retry={() => void refresh()} />}{operationError && <ErrorBox message={operationError} />}
    {page === 'dashboard' && <><section className="dashboard-welcome"><div className="welcome-copy"><div className="welcome-tag"><span className="mini-spark" />MAKE ROOM FOR EVERY VOICE</div><h2>질문이 모이면,<br />새로운 생각이 시작됩니다.</h2><p>투표부터 퀴즈, 자유로운 질문까지.<br />당신만의 방식으로 참여의 순간을 만드세요.</p><button className="button ink" disabled={busy === 'sample'} onClick={() => void addSample()}><Play size={16} fill="currentColor" />워크숍 예시로 시작하기</button></div><div className="welcome-visual" aria-hidden="true"><div className="visual-note note-back"><span>당신의 생각은?</span><i /><i /><i /></div><div className="visual-note note-front"><span className="note-cloud-icon"><MessageCircle size={22} /></span><strong>작은 질문,<br />넓어지는 관점.</strong><div className="visual-avatars"><span>나</span><span>너</span><span>우리</span></div></div><span className="visual-plus plus-a">+</span><span className="visual-plus plus-b">+</span></div><div className="quick-start-note"><span className="section-label">시작은 간단하게</span><div><span>01</span><p><strong>질문을 만들고</strong>목적에 맞는 참여 방식 선택</p></div><div><span>02</span><p><strong>함께 접속하고</strong>QR 코드와 참가 코드로 입장</p></div><div><span>03</span><p><strong>생각을 모으세요</strong>실시간 결과를 보며 대화</p></div></div></section>
      <section className="quick-actions" aria-label="질문 유형별 빠른 시작">{questionKinds.slice(0, 4).map(k => <button key={k.value} onClick={() => go(`/editor/new?type=${k.value}`)}><KindIcon type={k.value} size={21} /><div><strong>{k.label}</strong><span>{k.description}</span></div><Plus size={17} /></button>)}</section>
      {active.length > 0 && <section className="active-sessions"><div className="section-heading"><h2><Radio size={20} />진행 중인 세션</h2><Badge tone="orange">{active.length}</Badge></div>{active.slice(0, 3).map(s => <div className="active-session-row" key={s.id}><span className="live-indicator" /><div><strong>{s.title}</strong><span>참가 코드 {s.code} · {sessionStatus(s.status)}</span></div><button className="button secondary compact-button" onClick={() => go(`/host/${s.id}`)}><Play size={15} />이어 진행하기</button></div>)}</section>}
    </>}
    {page !== 'reports' ? <section className="library-section"><div className="section-heading"><div className="button-row"><h2>{page === 'dashboard' ? '최근 콘텐츠' : '모든 콘텐츠'}</h2><span className="count-label">{decks.length}</span></div>{page === 'dashboard' ? <a href="#/library" className="text-button">라이브러리 전체 보기</a> : <button className="text-button" disabled={busy === 'sample'} onClick={() => void addSample()}><BookOpen size={16} />워크숍 예시 추가</button>}</div>{page === 'library' && <div className="library-toolbar"><div className="filter-tabs">{[['all', '전체'], ['poll', '투표'], ['quiz', '퀴즈'], ['wordcloud', '워드클라우드']].map(([value, label]) => <button key={value} className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{label}</button>)}</div><label className="search-field"><Search size={17} /><input aria-label="콘텐츠 검색" placeholder="콘텐츠 검색" value={search} onChange={e => setSearch(e.target.value)} /></label></div>}
      {loading ? <Spinner /> : filtered.length ? <div className="deck-grid">{filtered.slice(0, page === 'dashboard' ? 3 : undefined).map(deck => <DeckCard key={deck.id} deck={deck} start={d => void start(d)} duplicate={d => void duplicate(d)} deleteDeck={setDeleting} busy={busy} />)}{page === 'dashboard' && filtered.length < 3 && <button className="new-deck-card" onClick={() => go('/editor/new')}><span><Plus size={25} /></span><strong>다음 대화를 준비하세요</strong><p>새로운 질문과 함께<br />당신만의 콘텐츠를 만들어 보세요.</p></button>}</div> : <Empty icon={<FolderOpen size={28} />} title={search || filter !== 'all' ? '찾으시는 콘텐츠가 없어요' : '첫 콘텐츠를 만들어 보세요'} text={search || filter !== 'all' ? '다른 검색어나 유형으로 다시 찾아보세요.' : '질문을 직접 만들거나, 워크숍 예시로 가볍게 시작할 수 있습니다.'} action={<button className="button primary" onClick={() => go('/editor/new')}><Plus size={17} />콘텐츠 만들기</button>} />}</section> : <section className="reports-list"><div className="report-list-toolbar"><span>{sessions.length}개의 세션</span><label className="search-field"><Search size={17} /><input aria-label="진행 기록 검색" placeholder="세션 제목 검색" value={search} onChange={e => setSearch(e.target.value)} /></label></div>{loading ? <Spinner /> : reportRows.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>세션</th><th>진행일</th><th>상태</th><th>채점 방식</th><th>결과</th></tr></thead><tbody>{reportRows.map(s => <tr key={s.id}><td><strong>{s.title}</strong><small>참가 코드 {s.code}</small></td><td>{formatDate(s.created_at || s.started_at)}</td><td><Badge tone={s.status === 'ended' ? 'neutral' : 'teal'}>{sessionStatus(s.status)}</Badge></td><td>{modeLabels[s.mode]}</td><td><a className="button secondary compact-button" href={`#/report/${s.id}`}><BarChart3 size={15} />분석 보기</a></td></tr>)}</tbody></table></div> : <Empty icon={<BarChart3 size={29} />} title="첫 번째 기록을 기다리고 있어요" text="세션을 진행하면 참여자와 문항별 결과가 여기에 모입니다." action={<button className="button primary" onClick={() => go('/library')}><Library size={17} />콘텐츠에서 시작하기</button>} />}</section>}
    {page === 'dashboard' && <div className="dashboard-footer"><ShieldCheck size={16} /><span>당신의 콘텐츠, 당신의 공간.</span><span>만들고 · 진행하고 · 다시 꺼내 쓰세요.</span></div>}
    {deleting && <Modal title="콘텐츠를 삭제할까요?" subtitle={`‘${deleting.title}’이 라이브러리에서 제거됩니다.`} onClose={() => setDeleting(null)}><div className="modal-actions"><button className="button secondary" onClick={() => setDeleting(null)}>취소</button><button className="button danger-solid" disabled={busy === 'delete'} onClick={() => void remove()}><Trash2 size={16} />삭제</button></div></Modal>}
  </div>;
}

export function AIStudio({ notify }: { notify: (text: string) => void }) {
  const connection = useAIConnection();
  const [topic, setTopic] = useState(''); const [count, setCount] = useState(5); const [mode, setMode] = useState<Mode>('kahoot'); const [questions, setQuestions] = useState<Question[]>([]); const [selected, setSelected] = useState<number[]>([]); const [busy, setBusy] = useState(''); const [error, setError] = useState('');
  const generate = async (e: FormEvent) => { e.preventDefault(); if (!topic.trim()) return; setBusy('generate'); setError(''); try { const result = await generateQuestions(topic.trim(), count, mode); setQuestions(result.questions); setSelected(result.questions.map((_, i) => i)); } catch (e) { setError(errorText(e)); } finally { setBusy(''); } };
  const save = async () => { setBusy('save'); setError(''); try { const d = await api('save_deck', { deck: { title: topic.split('\n')[0].slice(0, 70), description: 'AI와 함께 만든 콘텐츠 · 진행 전 문항과 정답을 검토해 주세요.', mode, questions: questions.filter((_, i) => selected.includes(i)).map(q => ({ ...q, id: crypto.randomUUID() })) } }); notify('선택한 문항을 저장했습니다. 편집기에서 다듬어 주세요.'); go(`/editor/${d.id}`); } catch (e) { setError(errorText(e)); } finally { setBusy(''); } };
  return <div className="page ai-page"><div className="page-heading"><div><span className="eyebrow">AI STUDIO</span><h1>아이디어를 참여의 순간으로.</h1><p>목적과 대상을 알려 주세요. AI와 함께 첫 질문을 만들어 봅니다.</p></div><Badge tone="violet"><Sparkles size={14} />OpenAI</Badge></div><div className="ai-layout"><section className="ai-brief"><div className="ai-brief-heading"><span className="ai-icon"><WandSparkles size={25} /></span><h2>어떤 시간을 만들고 싶으세요?</h2><p>주제, 참여 대상, 확인하고 싶은 내용을 구체적으로 적어 주세요.</p></div><AIConnectionNote status={connection} /><form onSubmit={e => void generate(e)}><label className="field-label" htmlFor="ai-topic">주제와 진행 목적</label><textarea id="ai-topic" rows={7} maxLength={5000} value={topic} onChange={e => setTopic(e.target.value)} placeholder="예: 인재개발 담당자 20명을 대상으로 AI 업무 활용 워크숍을 진행합니다. AI 활용 경험을 묻는 투표와 ADDIE 이해도를 확인하는 퀴즈를 함께 구성해 주세요." required /><div className="ai-config-row"><div><label className="field-label" htmlFor="ai-count">질문 수</label><select id="ai-count" value={count} onChange={e => setCount(Number(e.target.value))}>{[3, 5, 7, 10].map(n => <option key={n} value={n}>{n}개</option>)}</select></div><div><label className="field-label" htmlFor="ai-mode">퀴즈 채점 방식</label><select id="ai-mode" value={mode} onChange={e => setMode(e.target.value as Mode)}>{Object.entries(modeLabels).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></div></div>{error && <ErrorBox message={error} />}<button className="button primary full-width large" disabled={!!busy || !topic.trim() || !connection || connection === 'error' || !connection.configured || !connection.allowed} type="submit">{busy === 'generate' ? <Loader2 className="spin" size={18} /> : <Sparkles size={18} />}{busy === 'generate' ? '질문을 구성하고 있습니다' : '질문 초안 만들기'}</button><p className="field-help">초안을 확인한 뒤 필요한 문항만 저장합니다. 중요한 사실과 정답은 진행 전에 검토해 주세요.</p></form><div className="prompt-suggestions"><span className="section-label">이런 주제로 시작해 보세요</span>{['팀 워크숍의 시작을 여는 아이스브레이킹', 'ADDIE를 처음 배우는 인재개발 담당자', '교육 종료 후 배움과 적용 계획 나누기'].map(text => <button key={text} onClick={() => setTopic(text)}>{text}<Plus size={14} /></button>)}</div></section><section className="ai-results">{questions.length ? <><div className="section-heading"><div><h2>질문 초안을 검토해 주세요</h2><p>{selected.length} / {questions.length}개 선택</p></div><button className="button primary" disabled={!!busy || !selected.length} onClick={() => void save()}><Check size={17} />편집기로 가져오기</button></div><div className="generated-questions">{questions.map((q, i) => <article className={`generated-question ${selected.includes(i) ? 'selected' : ''}`} key={q.id || i}><div className="generated-question-head"><label><input type="checkbox" checked={selected.includes(i)} onChange={e => setSelected(v => e.target.checked ? [...v, i] : v.filter(n => n !== i))} /><span>질문 {i + 1}</span></label><Badge tone={kindOf(q.type).color}>{kindOf(q.type).label}</Badge></div><h3>{q.title}</h3>{q.options?.length > 0 && <div className="generated-options">{q.options.map((v, n) => <span key={n} className={q.correct?.includes(n) ? 'correct' : ''}><span>{String.fromCharCode(65 + n)}</span>{v}{q.correct?.includes(n) && <Check size={15} />}</span>)}</div>}{q.explanation && <p className="generated-explanation">{q.explanation}</p>}</article>)}</div></> : <div className="ai-empty"><div className="ai-empty-symbol"><Sparkles size={36} /></div><h2>좋은 질문의 시작을 함께.</h2><p>왼쪽에 만들고 싶은 세션을 설명하면<br />검토하고 편집할 수 있는 문항 초안이 나타납니다.</p><div className="ai-process"><span><FileText size={18} />목적 설명</span><span><Sparkles size={18} />초안 생성</span><span><CheckCircle2 size={18} />검토·저장</span></div>{!isConfigured && <div className="practice-note"><strong>AI 연결이 필요합니다</strong><p>실제 OpenAI API가 연결된 운영 공간에서 생성할 수 있습니다. 예시 응답을 AI 결과로 표시하지 않습니다.</p></div>}</div>}</section></div></div>;
}

type LoginMode = 'password' | 'create' | 'link' | 'recover';

function PasswordSettings({ required, email, notify }: { required: boolean; email: string; notify: (text: string) => void }) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const passwordInput = useRef<HTMLInputElement>(null);
  const confirmationInput = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  useEffect(() => { if (required) passwordInput.current?.focus(); }, [required]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    setError(''); setSuccess('');
    const issue = passwordProblem(password, confirmation);
    setProblem(issue);
    if (issue) { (password.length < 8 ? passwordInput : confirmationInput).current?.focus(); return; }
    inFlight.current = true; setBusy(true);
    try {
      await setHostPassword(password);
      setPassword(''); setConfirmation(''); setProblem('');
      setSuccess('비밀번호를 저장했습니다. 다음부터 이메일과 비밀번호로 로그인할 수 있습니다.');
      notify('운영자 비밀번호를 저장했습니다.');
    } catch (error) { setError(errorText(error)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return <form className="auth-form" onSubmit={event => void submit(event)} aria-busy={busy} aria-labelledby="password-settings-heading">
    <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
    <div className="property-divider" />
    <h3 id="password-settings-heading">{required ? '새 비밀번호를 설정해 주세요' : '비밀번호 설정·변경'}</h3>
    <p className="field-help" id="password-settings-help">이메일 링크로 로그인한 계정도 비밀번호를 설정할 수 있습니다. 8자 이상 입력해 주세요.</p>
    <label className="field-label" htmlFor="new-password">새 비밀번호</label>
    <input ref={passwordInput} id="new-password" name="new-password" type="password" minLength={8} autoComplete="new-password" value={password} onChange={event => { setPassword(event.target.value); setProblem(''); }} required aria-describedby={`password-settings-help${problem ? ' password-settings-error' : ''}`} aria-invalid={!!problem && password.length < 8} />
    <label className="field-label" htmlFor="confirm-password">새 비밀번호 확인</label>
    <input ref={confirmationInput} id="confirm-password" name="confirm-password" type="password" minLength={8} autoComplete="new-password" value={confirmation} onChange={event => { setConfirmation(event.target.value); setProblem(''); }} required aria-describedby={problem ? 'password-settings-error' : undefined} aria-invalid={!!problem && password.length >= 8} />
    {problem && <p className="error-box" id="password-settings-error">{problem}</p>}
    {error && <ErrorBox message={error} />}
    <div role="status" aria-live="polite">{success && <div className="success-inline"><CheckCircle2 size={17} aria-hidden="true" />{success}</div>}</div>
    <button className="button primary full-width" type="submit" aria-disabled={busy}>{busy ? <Loader2 className="spin" size={17} aria-hidden="true" /> : <LockKeyhole size={17} aria-hidden="true" />}비밀번호 저장</button>
  </form>;
}

export function Settings({ user, notify, gate = false, authError = '', passwordRequired = false }: { user: User | null; notify: (text: string) => void; gate?: boolean; authError?: string; passwordRequired?: boolean }) {
  const connection = useAIConnection(Boolean(user && !user.is_anonymous));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<LoginMode>('password');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const inFlight = useRef(false);
  const emailInput = useRef<HTMLInputElement>(null);
  const isOwner = user && !user.is_anonymous;
  const needsPassword = mode === 'password' || mode === 'create';
  const labels = { password: '로그인', create: '운영자 계정 만들기', link: '로그인 링크 받기', recover: '비밀번호 복구 메일 받기' };
  const changeMode = (value: LoginMode) => { if (inFlight.current) return; setMode(value); setPassword(''); setError(''); setSuccess(''); emailInput.current?.focus(); };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setSuccess('');
    try {
      if (mode === 'create') {
        const result = await signUp(email, password);
        if (!result?.session) setSuccess('인증 메일을 보냈습니다. 메일의 링크를 확인한 뒤 로그인해 주세요.');
        else notify('운영자 계정으로 연결되었습니다.');
      } else if (mode === 'link') {
        await signInWithEmailLink(email);
        setSuccess('로그인 링크를 요청했습니다. 허용된 운영자 이메일의 받은편지함을 확인해 주세요.');
      } else if (mode === 'recover') {
        await requestPasswordRecovery(email);
        setSuccess('복구 메일을 요청했습니다. 등록된 이메일의 링크를 열면 새 비밀번호를 설정할 수 있습니다.');
      } else {
        await signIn(email, password); setPassword(''); notify('내 공간에 로그인했습니다.'); go('/');
      }
    } catch (error) { setError(errorText(error)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return <div className="page settings-page">
    <div className="page-heading"><div><span className="eyebrow">WORKSPACE SETTINGS</span><h1>{gate ? '나만의 진행 공간에 로그인하세요' : '공간 설정'}</h1><p>{gate ? '콘텐츠와 참여 결과를 안전하게 보관하고, 언제든 이어서 사용하세요.' : '계정과 운영 환경의 연결 상태를 확인합니다.'}</p></div></div>
    {authError && <ErrorBox message={authError} />}
    <div className="settings-layout">
      <section className="settings-card">
        <div className="settings-card-title"><span className="settings-icon"><LockKeyhole size={23} /></span><div><h2>운영자 계정</h2><p>제작과 진행은 운영자만 사용할 수 있습니다.</p></div></div>
        {isOwner ? <>
          <div className="account-row"><span className="account-avatar">A</span><div><strong>{isConfigured ? user.email || '운영자' : '나의 연습 공간'}</strong><span>{isConfigured ? '이 계정에 콘텐츠와 결과가 저장됩니다.' : '현재 브라우저에 연습 기록을 저장합니다.'}</span></div><Badge tone={isConfigured ? 'teal' : 'amber'}>{isConfigured ? '로그인됨' : '연습'}</Badge></div>
          {isConfigured && <>
            <button className="button secondary" onClick={async () => { try { await signOut(); notify('로그아웃했습니다.'); } catch (error) { setError(errorText(error)); } }}><LogOut size={17} />로그아웃</button>
            {error && <ErrorBox message={error} />}
            <PasswordSettings key={user.id} required={passwordRequired} email={user.email || ''} notify={notify} />
          </>}
        </> : <form className="auth-form" onSubmit={event => void submit(event)} aria-busy={busy} aria-describedby="agora-login-help">
          <p className="field-help" id="agora-login-help">Agora 운영자용 계정입니다. Supabase 관리 화면 로그인과 별개이며, 이 공간에 허용된 이메일을 사용해 주세요.</p>
          {mode === 'link' && <p className="field-help">이메일의 로그인 링크를 열면 비밀번호 없이 내 공간에 들어갑니다.</p>}
          {mode === 'recover' && <p className="field-help">계정의 이메일로 복구 링크를 요청하세요. 링크를 확인한 뒤 새 비밀번호를 설정합니다.</p>}
          <label className="field-label" htmlFor="login-email">이메일</label>
          <input ref={emailInput} id="login-email" name="email" type="email" inputMode="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="name@example.com" autoComplete="username" spellCheck={false} required />
          {needsPassword && <><label className="field-label" htmlFor="login-password">비밀번호</label><input id="login-password" name="password" type="password" value={password} minLength={8} onChange={event => setPassword(event.target.value)} placeholder="8자 이상" autoComplete={mode === 'create' ? 'new-password' : 'current-password'} required /></>}
          {error && <ErrorBox message={error} />}
          <div role="status" aria-live="polite">{success && <div className="success-inline"><CheckCircle2 size={17} aria-hidden="true" />{success}</div>}</div>
          <button className="button primary full-width" type="submit" disabled={!isConfigured} aria-disabled={busy}>{busy ? <Loader2 className="spin" size={17} aria-hidden="true" /> : mode === 'link' || mode === 'recover' ? <Mail size={17} aria-hidden="true" /> : <LogIn size={17} aria-hidden="true" />}{labels[mode]}</button>
          {mode !== 'link' && <button className="button secondary full-width" type="button" disabled={busy} onClick={() => changeMode('link')}><Mail size={17} />이메일 링크로 로그인</button>}
          {mode === 'password' && <button className="text-button auth-switch" type="button" disabled={busy} onClick={() => changeMode('recover')}>비밀번호를 잊으셨나요?</button>}
          <button className="text-button auth-switch" type="button" disabled={busy} onClick={() => changeMode(mode === 'password' ? 'create' : 'password')}>{mode === 'password' ? '처음 사용하시나요? · 계정 만들기' : '이메일과 비밀번호로 로그인'}</button>
        </form>}
      </section>
      <section className="settings-card">
        <div className="settings-card-title"><span className="settings-icon"><Radio size={23} /></span><div><h2>운영 환경</h2><p>실시간 참여와 데이터 저장의 연결 상태입니다.</p></div></div>
        <div className="connection-row"><div><strong>Supabase</strong><span>계정 · 콘텐츠 · 실시간 참여</span></div><Badge tone={isConfigured ? 'teal' : 'amber'}>{isConfigured ? '설정됨' : '연결 필요'}</Badge></div>
        <div className="connection-row"><div><strong>OpenAI API</strong><span>문항 생성 · 세션 요약</span></div><Badge tone={connection && connection !== 'error' && connection.configured ? 'teal' : 'amber'}>{!isOwner ? '로그인 후 확인' : !connection ? '확인 중' : connection === 'error' ? '확인 실패' : connection.configured ? '키 설정됨' : '키 연결 필요'}</Badge></div>
        <div className="settings-note"><ShieldCheck size={20} /><p>{isConfigured ? '참여자는 계정 없이 입장하고, 운영자 계정으로 콘텐츠와 결과를 관리합니다. AI 키 설정 여부와 실제 요청 성공 여부는 별도로 확인합니다.' : '현재는 브라우저 연습 공간입니다. 서로 다른 기기에서 참여하려면 Supabase 프로젝트를 연결하고, AI 기능에는 OpenAI API 서버 설정이 필요합니다.'}</p></div>
        <a className="button secondary" href="#/join"><Users size={17} />참여자 화면 열기</a>
      </section>
    </div>
  </div>;
}

export function Report({ id, notify }: { id: string; notify: (text: string) => void }) {
  const [data, setData] = useState<any>(null); const [error, setError] = useState(''); const [tab, setTab] = useState('questions'); const [summary, setSummary] = useState<any>(null); const [aiBusy, setAiBusy] = useState(false);
  const load = async () => { try { setData(await api('report', { session_id: id })); setError(''); } catch (e) { setError(errorText(e)); } };
  useEffect(() => { void load(); }, [id]);
  if (!data) return <div className="page">{error ? <ErrorBox message={error} retry={() => void load()} /> : <Spinner label="진행 결과를 정리하고 있습니다" />}</div>;
  const session = data.session; const participants: any[] = data.participants || []; const responses: any[] = data.responses || []; const questions: Question[] = session.questions || []; const quizzes = questions.filter(q => q.type === 'quiz');
  const quizResponses = responses.filter(r => quizzes.some(q => q.id === r.question_id)); const correctCount = quizResponses.filter(r => r.correct || r.is_correct).length;
  const answerRate = questions.length && participants.length ? Math.round(responses.length / (questions.length * participants.length) * 100) : 0;
  const toCsv = () => { const header = ['세션', '참가자', '문항번호', '문항유형', '질문', '응답', '정답여부', '문항점수', '응답시간(ms)', '제출시각']; const rows = responses.map(r => { const question = questions.find(q => q.id === r.question_id); const p = participants.find(p => p.id === r.participant_id); let answer = r.answer; if (Array.isArray(answer)) answer = answer.map((i: number) => question?.options?.[i] ?? i).join(' | '); return [session.title, p?.nickname || r.nickname || '', question ? questions.indexOf(question) + 1 : '', question?.type || '', question?.title || '', typeof answer === 'object' ? JSON.stringify(answer) : answer, r.correct ?? r.is_correct ?? '', r.score ?? '', r.elapsed_ms ?? '', r.created_at ?? r.submitted_at ?? '']; }); const escape = (value: unknown) => { let text = String(value ?? ''); if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; return `"${text.replace(/"/g, '""')}"`; }; const csv = '\uFEFF' + [header, ...rows].map(r => r.map(escape).join(',')).join('\r\n'); const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' })); const a = document.createElement('a'); a.href = url; a.download = `agora-results-${session.code || id.slice(0, 8)}.csv`; a.click(); URL.revokeObjectURL(url); notify('응답 원자료를 다운로드했습니다.'); };
  const summarize = async () => { setAiBusy(true); try { setSummary(await summarizeSession(id)); } catch (e) { setError(errorText(e)); } finally { setAiBusy(false); } };
  return <div className="page report-page"><div className="page-heading"><div><a className="text-button report-back" href="#/reports"><Library size={15} />전체 진행 기록</a><h1>{session.title}</h1><p>{formatDate(session.created_at || session.started_at)} · {modeLabels[session.mode as Mode]} · 참가 코드 {session.code}</p></div><div className="button-row"><button className="button secondary" disabled={aiBusy} onClick={() => void summarize()}>{aiBusy ? <Loader2 size={17} className="spin" /> : <Sparkles size={17} />}AI 요약</button><button className="button primary" onClick={toCsv}><Download size={17} />CSV 다운로드</button></div></div>{error && <ErrorBox message={error} />}<div className="report-stats"><div><span><Users size={17} />참여자</span><strong>{participants.length}<small>명</small></strong></div><div><span><MessageCircle size={17} />수집한 응답</span><strong>{responses.length}<small>개</small></strong></div><div><span><CheckCircle2 size={17} />응답률</span><strong>{answerRate}<small>%</small></strong></div><div><span><HelpCircle size={17} />퀴즈 정답률</span><strong>{quizResponses.length ? Math.round(correctCount / quizResponses.length * 100) : '—'}<small>{quizResponses.length ? '%' : ''}</small></strong></div></div><p className="stat-definition">응답률은 전체 참여자 × 전체 문항 대비 제출한 응답의 비율입니다. 퀴즈 정답률은 제출된 퀴즈 응답을 기준으로 합니다.</p>{summary && <section className="report-ai-summary"><div className="section-heading"><h2><Sparkles size={20} />AI가 정리한 세션</h2><Badge>실제 응답 기반</Badge></div>{<div className="structured-summary">{Object.entries(typeof summary.summary === 'object' ? summary.summary : summary).filter(([key]) => !['usage', 'model', 'id'].includes(key)).map(([key, value]) => <div key={key}><h3>{({ overview: '전체 요약', themes: '주요 주제', insights: '주요 발견', recommendations: '다음 운영 제안', next_steps: '다음 실행 제안', limitations: '해석의 한계', takeaways: '핵심 내용', summary: '요약' } as Record<string, string>)[key] || key}</h3>{Array.isArray(value) ? <ul>{value.map((v, i) => <li key={i}>{typeof v === 'string' ? v : JSON.stringify(v)}</li>)}</ul> : <p>{typeof value === 'string' ? value : JSON.stringify(value)}</p>}</div>)}</div>}</section>}
    <section className="report-detail"><div className="filter-tabs report-tabs">{[['questions', '문항별 분석'], ['participants', '참여자'], ['qna', '질문과 답변']].map(([value, label]) => <button key={value} className={tab === value ? 'active' : ''} onClick={() => setTab(value)}>{label}</button>)}</div>{tab === 'questions' ? <div className="question-report-list">{questions.map((q, i) => { const rows = responses.filter(r => r.question_id === q.id); const right = rows.filter(r => r.correct || r.is_correct).length; const respondentCount = new Set(rows.map(r => r.participant_id)).size; const counts = q.options.map((_, n) => q.type === 'ranking' ? rows.reduce((sum, r) => { const rank = Array.isArray(r.answer) ? r.answer.indexOf(n) : -1; return sum + (rank >= 0 ? q.options.length - rank : 0); }, 0) / (respondentCount || 1) : new Set(rows.filter(r => Array.isArray(r.answer) && r.answer.includes(n)).map(r => r.participant_id)).size); return <article className="question-report-card" key={q.id}><div className="question-report-heading"><span className="question-number">{i + 1}</span><KindIcon type={q.type} /><div><span>{kindOf(q.type).label}</span><h3>{q.title}</h3></div><Badge>{respondentCount}명 응답</Badge></div>{q.type === 'quiz' && <div className="quiz-report-summary"><CheckCircle2 size={16} />정답 {right}명 · 정답률 {rows.length ? Math.round(right / rows.length * 100) : 0}%</div>}{q.options.length ? <div className="report-option-list">{q.options.map((v, n) => <div key={n}><span>{v}{q.type === 'quiz' && q.correct.includes(n) && <Check size={14} />}</span><div><i style={{ width: `${q.type === 'ranking' ? counts[n] / q.options.length * 100 : respondentCount ? counts[n] / respondentCount * 100 : 0}%` }} /></div><strong>{q.type === 'ranking' ? `${counts[n].toFixed(1)}점` : `${counts[n]}명`}</strong></div>)}</div> : q.type === 'rating' ? <div className="quiz-report-summary">평균 {rows.length ? (rows.reduce((sum, r) => sum + Number(r.answer), 0) / rows.length).toFixed(1) : '—'} / 5</div> : rows.length ? <div className="report-text-responses">{rows.slice(0, 12).map((r, n) => <p key={n}>{String(r.answer)}</p>)}{rows.length > 12 && <span className="field-help">전체 응답은 CSV로 확인할 수 있습니다.</span>}</div> : <p className="field-help">수집된 응답이 없습니다.</p>}</article>; })}</div> : tab === 'participants' ? participants.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>참여자</th><th>제출</th><th>정답</th><th>총점</th></tr></thead><tbody>{participants.map(p => { const rows = responses.filter(r => r.participant_id === p.id); return <tr key={p.id}><td><strong>{p.nickname}</strong></td><td>{rows.length} / {questions.length}</td><td>{rows.filter(r => r.correct || r.is_correct).length}개</td><td>{rows.reduce((sum, r) => sum + Number(r.score || 0), 0).toLocaleString()}점</td></tr>; })}</tbody></table></div> : <Empty title="참여자가 없었습니다" text="다음 세션의 참여 기록은 이곳에서 확인할 수 있습니다." /> : <div className="report-qna-list">{data.qna?.length ? data.qna.map((v: any) => <article className="qna-card" key={v.id}><div className="qna-card-top"><span>{v.nickname || participants.find(p => p.id === v.participant_id)?.nickname || '익명'}</span><Badge>{v.status === 'answered' ? '답변 완료' : v.status === 'pending' ? '검토 대기' : v.status === 'hidden' ? '숨김' : '공개'}</Badge></div><p>{v.body}</p><span className="field-help">공감 {v.upvotes || 0}</span></article>) : <Empty icon={<MessageCircle size={26} />} title="등록된 질문이 없습니다" text="참여자가 남긴 질문과 공감 기록이 표시됩니다." />}</div>}</section></div>;
}
