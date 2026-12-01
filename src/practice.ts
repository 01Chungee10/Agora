import {sampleDeck} from './sample';
import type {Deck,SessionSnapshot,Question} from './types';

// Explicit browser-local practice adapter. This is never used when Supabase is configured.
// It is not an authentication boundary or a cross-device transport.
const KEY='agora-practice-v1';
const tabId=(()=>{let id=sessionStorage.getItem('agora-practice-tab');if(!id){id=crypto.randomUUID();sessionStorage.setItem('agora-practice-tab',id);}return id;})();
const bus=typeof BroadcastChannel==='undefined'?null:new BroadcastChannel('agora-practice');
type Answer={session_id:string;question_id:string;participant_id:string;answer:any;correct:boolean;score:number;elapsed_ms:number;created_at:string;};
type StoredSession=SessionSnapshot&{owner_tab:string;responses:Answer[];members:Record<string,string>;created_at:string};
type State={decks:Deck[];sessions:StoredSession[]};
function read():State{try{const s=localStorage.getItem(KEY);if(s)return JSON.parse(s);}catch{/* Safe first use. */}return{decks:[sampleDeck()],sessions:[]};}
function write(s:State){localStorage.setItem(KEY,JSON.stringify(s));bus?.postMessage('changed');window.dispatchEvent(new Event('agora-practice-change'));}
if(!localStorage.getItem(KEY))write(read());
export function localSubscribe(fn:()=>void){const event=()=>fn();bus?.addEventListener('message',event);window.addEventListener('storage',event);window.addEventListener('agora-practice-change',event);return()=>{bus?.removeEventListener('message',event);window.removeEventListener('storage',event);window.removeEventListener('agora-practice-change',event);};}
function validate(d:Deck){if(!d.title.trim())throw new Error('콘텐츠 제목을 입력해 주세요.');if(d.questions.length<1||d.questions.length>100)throw new Error('문항은 1~100개로 구성해 주세요.');for(const q of d.questions){if(!q.title.trim())throw new Error('모든 문항에 질문을 입력해 주세요.');if(['poll','quiz','ranking'].includes(q.type)&&(q.options.length<2||q.options.some(o=>!o.trim())))throw new Error('보기는 빈칸 없이 2개 이상 입력해 주세요.');if(q.type==='quiz'&&!q.correct.length)throw new Error('퀴즈의 정답을 선택해 주세요.');}}
function effectiveSession(s:StoredSession):StoredSession{
 // Expiry is a derived view on reads; only an explicit mutation persists it.
 return s.status==='question'&&s.deadline&&Date.now()>=Date.parse(s.deadline)
  ? {...s,status:'results',answers_open:false,results_visible:true}:s;
}
function snapshot(s:StoredSession):SessionSnapshot{
 s=effectiveSession(s);const q=s.questions[s.current_index];
 const isHost=!s.members[tabId];const pid=s.members[tabId];const own=s.responses.find(a=>a.question_id===q?.id&&a.participant_id===pid);
 const answers=s.responses.filter(a=>a.question_id===q?.id);const counts=q?.options.map((_,i)=>answers.filter(a=>Array.isArray(a.answer)&&a.answer.includes(i)).length)||[];
 const wordMap=new Map<string,number>();if(q?.type==='wordcloud')for(const a of answers){const w=String(a.answer).normalize('NFC').trim();wordMap.set(w,(wordMap.get(w)||0)+1);}
 const board=s.participants.map(p=>{const a=s.responses.filter(a=>a.participant_id===p.id);return{...p,score:a.reduce((sum,x)=>sum+x.score,0),correct_count:a.filter(x=>x.correct).length,elapsed_ms:a.filter(x=>x.correct).reduce((sum,x)=>sum+x.elapsed_ms,0)};}).sort((a,b)=>s.mode==='slido'?b.correct_count-a.correct_count||a.elapsed_ms-b.elapsed_ms:b.score-a.score||a.elapsed_ms-b.elapsed_ms);
 const visible=isHost||s.results_visible;const {responses:_,members:__,owner_tab:___,...rest}=s;
 return{...structuredClone(rest),is_host:isHost,questions:s.questions.map((x,i)=>({...x,correct:isHost||(i===s.current_index&&s.correct_visible)||s.status==='ended'?x.correct:[],explanation:isHost||s.correct_visible?x.explanation:''})),participant:pid?{...s.participants.find(p=>p.id===pid)!,submitted:!!own,answer:own?.answer,correct:s.correct_visible?own?.correct:undefined,score:s.correct_visible?own?.score:undefined}:null,answer_count:answers.length,results:{counts:visible?counts:[],words:visible?[...wordMap].map(([text,count])=>({text,count})).sort((a,b)=>b.count-a.count):[],texts:visible&&q?.type==='open'?answers.map(a=>String(a.answer)):[],average:visible&&q?.type==='rating'&&answers.length?answers.reduce((sum,a)=>sum+Number(a.answer),0)/answers.length:0,ranking:visible&&q?.type==='ranking'?q.options.map((_,i)=>answers.reduce((sum,a)=>{const rank=a.answer.indexOf(i);return sum+(rank<0?0:q.options.length-rank);},0)/(answers.length||1)):[]},leaderboard:isHost||s.correct_visible||s.status==='leaderboard'||s.status==='ended'?board:[],qna:s.qna.filter(x=>isHost||x.status==='published'||x.status==='answered'||x.mine),server_now:new Date().toISOString()};
}
export async function localApi(action:string,p:any):Promise<any>{
 const state=read();const now=new Date().toISOString();let result:any;
 if(action==='list')return{decks:state.decks,sessions:state.sessions.map(s=>({...snapshot(s),participant_count:s.participants.length,response_count:s.responses.length}))};
 if(action==='save_deck'){const d={...p.deck,id:p.deck.id||crypto.randomUUID(),updated_at:now};validate(d);state.decks=state.decks.filter(x=>x.id!==d.id);state.decks.unshift(d);result=d;}
 else if(action==='delete_deck'){state.decks=state.decks.filter(x=>x.id!==p.id);result={ok:true};}
 else if(action==='start_session'){
  const d=state.decks.find(x=>x.id===p.deck_id);if(!d)throw new Error('콘텐츠를 찾을 수 없습니다.');validate(d);
  const s:StoredSession={id:crypto.randomUUID(),code:String(Math.floor(100000+Math.random()*900000)),title:d.title,mode:d.mode,status:'lobby',current_index:0,questions:structuredClone(d.questions),question_started_at:null,deadline:null,answers_open:false,results_visible:false,correct_visible:false,locked:false,moderation:true,revision:0,is_host:true,participants:[],participant:null,answer_count:0,results:{counts:[],words:[],texts:[]},leaderboard:[],qna:[],server_now:now,created_at:now,owner_tab:tabId,responses:[],members:{}};state.sessions.unshift(s);result=snapshot(s);
 }else{
  let s=action==='join'?state.sessions.find(x=>x.code===String(p.code).replace(/\s/g,'')):state.sessions.find(x=>x.id===p.session_id);
  if(!s)throw new Error('세션을 찾을 수 없습니다. 참가 코드를 확인해 주세요.');
  // Snapshot/report must never write or broadcast: subscribers use these reads to refresh.
  if(action==='snapshot')return snapshot(s);
  if(action==='report')return{session:snapshot(s),participants:s.participants,responses:s.responses,qna:s.qna};
  if(action==='join'&&s.members[tabId])return snapshot(s);
  const effective=effectiveSession(s);
  if(effective!==s){const index=state.sessions.findIndex(value=>value.id===effective.id);state.sessions[index]=effective;s=effective;}
  if(action==='join'){if(!s.members[tabId]){if(s.locked||s.status==='ended')throw new Error('참가가 마감된 세션입니다.');const nickname=String(p.nickname||'').trim().slice(0,24);if(!nickname)throw new Error('참가 이름을 입력해 주세요.');const id=crypto.randomUUID();s.participants.push({id,nickname});s.members[tabId]=id;}result=snapshot(s);}
  else if(action==='control'){
   const command=p.command;const start=()=>{s.status='question';s.question_started_at=now;s.deadline=s.questions[s.current_index].seconds>0?new Date(Date.now()+s.questions[s.current_index].seconds*1000).toISOString():null;s.answers_open=true;s.results_visible=false;s.correct_visible=false;};
   if(command==='start'){if(s.status!=='lobby')throw new Error('이미 시작한 세션입니다.');start();}
   else if(command==='next'){if(s.current_index>=s.questions.length-1){s.status='ended';s.answers_open=false;s.correct_visible=true;s.results_visible=true;}else{s.current_index++;start();}}
   else if(command==='show_results'){s.results_visible=true;}
   else if(command==='hide_results'){s.results_visible=false;}
   else if(command==='reveal_answer'){s.correct_visible=true;s.results_visible=true;s.answers_open=false;s.status='results';}
   else if(command==='lock_answers'){s.answers_open=false;s.status='results';}
   else if(command==='unlock_answers'){if(s.correct_visible||s.deadline&&Date.now()>Date.parse(s.deadline))throw new Error('정답 공개 또는 시간 종료 후에는 다시 열 수 없습니다.');s.answers_open=true;s.status='question';}
   else if(command==='leaderboard'){s.status='leaderboard';s.answers_open=false;s.correct_visible=true;}
   else if(command==='end'){s.status='ended';s.answers_open=false;s.results_visible=true;s.correct_visible=true;}
   else if(command==='toggle_lock')s.locked=!s.locked;
   else if(command==='toggle_moderation')s.moderation=!s.moderation;
   s.revision++;result=snapshot(s);
  }else if(action==='submit'){
   const pid=s.members[tabId];const q=s.questions[s.current_index];if(!pid)throw new Error('먼저 참가해 주세요.');if(s.responses.some(a=>a.participant_id===pid&&a.question_id===p.question_id))return snapshot(s);
   if(!s.answers_open||s.status!=='question'||q.id!==p.question_id||s.deadline&&Date.now()>=Date.parse(s.deadline))throw new Error('응답 시간이 종료되었습니다.');
   const selected=Array.isArray(p.answer)?[...new Set(p.answer as number[])].sort((a,b)=>a-b):[];const correct=q.type==='quiz'&&JSON.stringify(selected)===JSON.stringify([...q.correct].sort((a,b)=>a-b));const elapsed=Date.now()-Date.parse(s.question_started_at!);const score=correct?(s.mode==='kahoot'?(elapsed<500||q.seconds===0?q.points:Math.round((1-elapsed/(q.seconds*1000)/2)*q.points)):1):0;
   s.responses.push({session_id:s.id,question_id:q.id,participant_id:pid,answer:p.answer,correct,score,elapsed_ms:elapsed,created_at:now});result=snapshot(s);
  }else if(action==='ask'){const pid=s.members[tabId];const body=String(p.body||'').trim();if(!pid||!body)throw new Error('질문을 입력해 주세요.');s.qna.push({id:crypto.randomUUID(),body:body.slice(0,1000),nickname:p.anonymous===false?s.participants.find(x=>x.id===pid)!.nickname:'익명',status:s.moderation?'pending':'published',highlighted:false,upvotes:0,mine:true,voted:false,created_at:now});result=snapshot(s);}
  else if(action==='upvote'){const q=s.qna.find(x=>x.id===p.question_id);if(q){q.upvotes+=q.voted?-1:1;q.voted=!q.voted;}result=snapshot(s);}
  else if(action==='moderate'){const q=s.qna.find(x=>x.id===p.question_id);if(q){if(p.status)q.status=p.status;if(p.highlighted!==undefined)q.highlighted=p.highlighted;}result=snapshot(s);}
  else throw new Error('지원하지 않는 요청입니다.');
 }
 write(state);return result;
}
