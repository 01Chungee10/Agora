import { useEffect, useState, type ReactNode } from 'react';
import { X, Loader2, Check, AlertCircle, ChevronRight, Radio, BarChart3, MessageCircle, Cloud, ListOrdered, Star, HelpCircle } from 'lucide-react';
import QRCode from 'qrcode';

export const questionKinds = [
  { value: 'poll', label: '실시간 투표', short: '투표', Icon: BarChart3, color: 'orange', description: '여러 사람의 생각을 한눈에' },
  { value: 'quiz', label: '퀴즈', short: '퀴즈', Icon: HelpCircle, color: 'violet', description: '함께 풀며 이해를 확인해요' },
  { value: 'wordcloud', label: '워드클라우드', short: '키워드', Icon: Cloud, color: 'blue', description: '짧은 단어로 모으는 의견' },
  { value: 'open', label: '자유 응답', short: '자유 응답', Icon: MessageCircle, color: 'teal', description: '제한 없이 펼치는 생각' },
  { value: 'rating', label: '척도 평가', short: '척도', Icon: Star, color: 'amber', description: '1부터 5까지, 지금의 생각' },
  { value: 'ranking', label: '순위 정하기', short: '순위', Icon: ListOrdered, color: 'pink', description: '우선순위를 함께 찾아요' },
] as const;

export function kindOf(type: string) { return questionKinds.find(k => k.value === type) || questionKinds[0]; }
export function KindIcon({ type, size = 18 }: { type: string; size?: number }) { const k = kindOf(type); return <span className={`kind-icon ${k.color}`}><k.Icon size={size} /></span>; }
export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: string }) { return <span className={`badge ${tone}`}>{children}</span>; }
export function Spinner({ label = '불러오는 중' }: { label?: string }) { return <div className="loading-state"><Loader2 className="spin" size={23} /><span>{label}</span></div>; }
export function Empty({ icon, title, text, action }: { icon?: ReactNode; title: string; text: string; action?: ReactNode }) { return <div className="empty-state"><div className="empty-icon">{icon || <Radio size={26} />}</div><h3>{title}</h3><p>{text}</p>{action}</div>; }
export function ErrorBox({ message, retry }: { message: string; retry?: () => void }) { return <div className="error-box" role="alert"><AlertCircle size={19} /><span>{message}</span>{retry && <button className="text-button" onClick={retry}>다시 시도</button>}</div>; }
export function Modal({ title, subtitle, children, onClose, wide = false }: { title: string; subtitle?: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => { const fn = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; document.addEventListener('keydown', fn); const old = document.body.style.overflow; document.body.style.overflow = 'hidden'; return () => { document.removeEventListener('keydown', fn); document.body.style.overflow = old; }; }, [onClose]);
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><section className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}><div className="modal-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button className="icon-button" onClick={onClose} aria-label="닫기"><X size={21} /></button></div>{children}</section></div>;
}
export function Qr({ value, size = 180 }: { value: string; size?: number }) {
  const [url, setUrl] = useState('');
  useEffect(() => { let active = true; QRCode.toDataURL(value, { width: size * 2, margin: 2, color: { dark: '#172b3a', light: '#ffffff' }, errorCorrectionLevel: 'M' }).then(v => { if (active) setUrl(v); }); return () => { active = false; }; }, [value, size]);
  return url ? <img className="qr-code" src={url} width={size} height={size} alt="세션 참여 QR 코드" /> : <div className="qr-placeholder" style={{ width: size, height: size }} />;
}
export function CheckLine({ children }: { children: ReactNode }) { return <div className="check-line"><Check size={17} />{children}</div>; }
export function Breadcrumb({ items }: { items: string[] }) { return <div className="breadcrumb">{items.map((v, i) => <span key={i}>{i > 0 && <ChevronRight size={14} />}{v}</span>)}</div>; }
export function formatDate(value?: string, compact = false) { if (!value) return '방금 전'; const d = new Date(value); if (Number.isNaN(d.getTime())) return '—'; return d.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', ...(!compact ? { year: 'numeric' as const } : {}) }); }
export function errorText(e: unknown) { return e instanceof Error ? e.message : '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.'; }
export function Logo({ compact = false, light = false }: { compact?: boolean; light?: boolean }) { return <a href="#/" className={`brand ${light ? 'light' : ''}`} aria-label="Agora 홈"><span className="brand-mark"><span /><span /><span /></span>{!compact && <span>agora<span className="brand-period">.</span></span>}</a>; }
