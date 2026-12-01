import { createClient, type User } from '@supabase/supabase-js';
import { localApi, localSubscribe } from './practice';
import type { Mode, Question } from './types';

const url = import.meta.env.VITE_SUPABASE_URL || '';
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
export const isConfigured = Boolean(url && anon);
const host = isConfigured ? createClient(url, anon, {auth:{storageKey:'agora-host-auth',persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}}) : null;
const guest = isConfigured ? createClient(url, anon, {auth:{storageKey:'agora-participant-auth',persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}}) : null;
const isParticipant = () => /^#\/(join|play)(?:[/?]|$)/.test(location.hash);
const client = () => (isParticipant() ? guest : host)!;
const practiceUser = {id:'practice-owner',email:'practice@local',is_anonymous:false,user_metadata:{},app_metadata:{},aud:'authenticated',created_at:new Date().toISOString()} as User;
export async function getUser():Promise<User|null> {
  if (!isConfigured) return practiceUser;
  const {data,error} = await client().auth.getUser();
  if (error && error.name !== 'AuthSessionMissingError') console.warn('인증 상태를 확인하지 못했습니다.');
  return data.user;
}
export function onAuthChange(callback:(user:User|null)=>void) {
  if (!isConfigured) {queueMicrotask(()=>callback(practiceUser));return ()=>{};}
  const subscriptions=[host!,guest!].map(c=>c.auth.onAuthStateChange((_event,session)=>{if(c===client())callback(session?.user??null);}));
  return ()=>subscriptions.forEach(s=>s.data.subscription.unsubscribe());
}
export async function signIn(email:string,password:string) {
  if(!host) throw new Error('현재는 로컬 연습 공간입니다.');
  const {data,error}=await host.auth.signInWithPassword({email,password});if(error)throw error;return data;
}
export async function signUp(email:string,password:string) {
  if(!host) throw new Error('Supabase 연결 후 운영자 계정을 만들 수 있습니다.');
  const {data,error}=await host.auth.signUp({email,password,options:{emailRedirectTo:location.origin+location.pathname}});if(error)throw error;return data;
}
export async function signOut(){if(host){const{error}=await host.auth.signOut();if(error)throw error;}}
let guestAuth:Promise<void>|null=null;
export async function ensureParticipantAuth(){
  if(!guest)return;
  if(!guestAuth)guestAuth=(async()=>{const{data}=await guest.auth.getSession();if(!data.session){const{error}=await guest.auth.signInAnonymously();if(error)throw error;}})().finally(()=>{guestAuth=null;});
  return guestAuth;
}
export async function api<T=any>(action:string,payload:Record<string,unknown>={}):Promise<T>{
  if(!isConfigured)return localApi(action,payload) as Promise<T>;
  const requestClient=client();
  const participantRequest=isParticipant();
  if(participantRequest)await ensureParticipantAuth();
  const{data,error}=await requestClient.rpc('agora_api',{action,payload});
  if(error)throw new Error(error.message || '요청을 처리하지 못했습니다. 다시 시도해 주세요.');
  if(data?.error)throw new Error(data.error.message||data.error.code||'요청을 처리하지 못했습니다.');
  return data as T;
}
export function subscribeSession(id:string,onChange:()=>void){
  if(!isConfigured)return localSubscribe(onChange);
  const c=client();let timer:ReturnType<typeof setTimeout>|undefined;
  const notify=()=>{clearTimeout(timer);timer=setTimeout(onChange,80);};
  const channel=c.channel(`agora:session:${id}`,{config:{private:true}}).on('broadcast',{event:'changed'},notify).subscribe(status=>{if(status==='SUBSCRIBED')notify();});
  return()=>{clearTimeout(timer);void c.removeChannel(channel);};
}
async function aiRequest(body:Record<string,unknown>){
  if(!host)throw new Error('AI 기능은 Supabase와 OpenAI API를 연결한 운영 공간에서 사용할 수 있습니다.');
  const{data,error}=await host.functions.invoke('agora-ai',{body});
  if(error){let message='AI 요청을 처리하지 못했습니다.';try{const detail=await error.context?.json();message=detail?.error?.message||detail?.error||message;}catch{/* HTTP error may not contain JSON. */}throw new Error(typeof message==='string'?message:'AI 요청을 처리하지 못했습니다.');}
  if(data?.error)throw new Error(data.error.message||data.error);
  return data;
}
export async function generateQuestions(topic:string,count:number,mode:Mode):Promise<{questions:Question[]}>{return aiRequest({action:'generate',topic,count,mode});}
export async function summarizeSession(sessionId:string){return aiRequest({action:'summarize',session_id:sessionId});}
export async function getAIStatus():Promise<{configured:boolean;allowed:boolean;model:string}>{
  if(!isConfigured)return{configured:false,allowed:false,model:'gpt-6.2-sol'};
  return aiRequest({action:'status'});
}
