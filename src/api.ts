import { createClient, type User } from '@supabase/supabase-js';
import { localApi, localSubscribe } from './practice';
import type { Mode, Question } from './types';
import { authRedirectTo, consumeAuthCallback, inspectAuthCallback, passwordProblem, requireVerifiedHost, type HostAuthFlow } from './auth-flow';

const url = import.meta.env.VITE_SUPABASE_URL || '';
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
export const isConfigured = Boolean(url && anon);
const initialCallback = inspectAuthCallback(location.hash);
let hostAuthFlow: HostAuthFlow = {pending: isConfigured && initialCallback.present, passwordRequired: false, error: ''};
const authFlowListeners = new Set<(flow:HostAuthFlow)=>void>();
const host = isConfigured ? createClient(url, anon, {auth:{storageKey:'agora-host-auth',persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,flowType:'implicit'}}) : null;
const guest = isConfigured ? createClient(url, anon, {auth:{storageKey:'agora-participant-auth',persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}}) : null;
const isParticipant = () => /^#\/(join|play)(?:[/?]|$)/.test(location.hash);
const client = () => (isParticipant() ? guest : host)!;
const practiceUser = {id:'practice-owner',email:'practice@local',is_anonymous:false,user_metadata:{},app_metadata:{},aud:'authenticated',created_at:new Date().toISOString()} as User;
export function getHostAuthFlow():HostAuthFlow { return {...hostAuthFlow}; }
function updateHostAuthFlow(update:Partial<HostAuthFlow>) {
  hostAuthFlow={...hostAuthFlow,...update};
  authFlowListeners.forEach(callback=>callback(getHostAuthFlow()));
}
export function onHostAuthFlowChange(callback:(flow:HostAuthFlow)=>void) {
  authFlowListeners.add(callback);return ()=>{authFlowListeners.delete(callback);};
}
let initialization:Promise<void>|null=null;
export async function initializeHostAuth() {
  if(!host||!initialCallback.present)return;
  if(!initialization)initialization=(async()=>{
    const flow=await consumeAuthCallback(host.auth,initialCallback,()=>{
      if(inspectAuthCallback(location.hash).present||!location.hash) {
        history.replaceState(history.state,'',authRedirectTo(location)+'#/settings');
      }
    });
    updateHostAuthFlow(flow);
  })();
  await initialization;
}
export async function getUser():Promise<User|null> {
  if (!isConfigured) return practiceUser;
  await initializeHostAuth();
  const {data,error} = await client().auth.getUser();
  if (error && error.name !== 'AuthSessionMissingError') console.warn('인증 상태를 확인하지 못했습니다.');
  return data.user;
}
export function onAuthChange(callback:(user:User|null)=>void) {
  if (!isConfigured) {queueMicrotask(()=>callback(practiceUser));return ()=>{};}
  const subscriptions=[host!,guest!].map(c=>c.auth.onAuthStateChange((event,session)=>{
    if(c===host&&event==='PASSWORD_RECOVERY'&&session?.user&&!session.user.is_anonymous)updateHostAuthFlow({passwordRequired:true});
    if(c===host&&event==='SIGNED_OUT')updateHostAuthFlow({passwordRequired:false,error:''});
    if(c===client())callback(session?.user??null);
  }));
  return ()=>subscriptions.forEach(s=>s.data.subscription.unsubscribe());
}
export async function signIn(email:string,password:string) {
  if(!host) throw new Error('현재는 로컬 연습 공간입니다.');
  const {data,error}=await host.auth.signInWithPassword({email:email.trim(),password});if(error)throw error;updateHostAuthFlow({error:''});return data;
}
export async function signUp(email:string,password:string) {
  if(!host) throw new Error('Supabase 연결 후 운영자 계정을 만들 수 있습니다.');
  const {data,error}=await host.auth.signUp({email:email.trim(),password,options:{emailRedirectTo:authRedirectTo(location)}});if(error)throw error;updateHostAuthFlow({error:''});return data;
}
export async function signInWithEmailLink(email:string) {
  if(!host)throw new Error('Supabase 연결 후 이메일로 로그인할 수 있습니다.');
  // The production Auth hook enforces the host allowlist for any new account.
  const{error}=await host.auth.signInWithOtp({email:email.trim(),options:{emailRedirectTo:authRedirectTo(location),shouldCreateUser:true}});
  if(error)throw error;updateHostAuthFlow({error:''});
}
export async function requestPasswordRecovery(email:string) {
  if(!host)throw new Error('Supabase 연결 후 비밀번호를 복구할 수 있습니다.');
  const{error}=await host.auth.resetPasswordForEmail(email.trim(),{redirectTo:authRedirectTo(location)});
  if(error)throw error;updateHostAuthFlow({error:''});
}
export async function setHostPassword(password:string) {
  if(!host)throw new Error('운영자 로그인이 필요합니다.');
  const problem=passwordProblem(password,password);if(problem)throw new Error(problem);
  await requireVerifiedHost(host.auth);
  const{data,error}=await host.auth.updateUser({password});
  if(error) {
    if(error.code==='reauthentication_needed')throw new Error('이메일 링크로 다시 로그인하거나 비밀번호 복구 메일을 요청한 뒤 변경해 주세요.');
    throw error;
  }
  updateHostAuthFlow({passwordRequired:false,error:''});return data.user;
}
export async function signOut(){if(host){const{error}=await host.auth.signOut();if(error)throw error;updateHostAuthFlow({passwordRequired:false,error:''});}}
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
