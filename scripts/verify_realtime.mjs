// Real Supabase Broadcast smoke test. Read disposable host credentials from stdin.
import {createClient} from '@supabase/supabase-js';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';

const env=Object.fromEntries(readFileSync('.env.local','utf8').split('\n').filter(x=>x.includes('=')).map(x=>[x.slice(0,x.indexOf('=')),x.slice(x.indexOf('=')+1)]));
const options={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}};
const clients=Array.from({length:3},()=>createClient(env.VITE_SUPABASE_URL,env.VITE_SUPABASE_ANON_KEY,options));
const [host,participant,outsider]=clients;
console.log('Ready for disposable QA host credentials on stdin.');
const rl=createInterface({input:process.stdin});const [line]=await once(rl,'line');rl.close();
const credential=JSON.parse(line);const ids=[];const channels=[];
const rpc=async(c,action,payload={})=>{const{data,error}=await c.rpc('agora_api',{action,payload});if(error)throw error;if(data?.error)throw Error(data.error.message);return data;};
function subscribe(client,sessionId,onEvent){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Realtime subscribe timeout')),15000);const channel=client.channel(`agora:session:${sessionId}`,{config:{private:true}}).on('broadcast',{event:'changed'},event=>onEvent(event.payload)).subscribe((status,err)=>{if(status==='SUBSCRIBED'){clearTimeout(timer);resolve(channel);}if(status==='CHANNEL_ERROR'||status==='TIMED_OUT'){clearTimeout(timer);reject(Error(`Subscription ${status}: ${err?.message||''}`));}});channels.push([client,channel]);});}
const result={verified_at:new Date().toISOString(),live_websocket_clients:2,checks:[],latency_ms:null};
try{
 const{error}=await host.auth.signInWithPassword(credential);if(error)throw error;
 for(const c of [participant,outsider]){const{data,error}=await c.auth.signInAnonymously();if(error)throw error;ids.push(data.user.id);}
 mkdirSync('evidence/private',{recursive:true});writeFileSync('evidence/private/realtime-test-state.json',JSON.stringify({user_ids:ids}));
 const q={id:crypto.randomUUID(),type:'poll',title:'Realtime delivery verification',options:['A','B'],correct:[],seconds:0,points:0,multiple:false,explanation:''};
 const d=await rpc(host,'save_deck',{deck:{title:'QA · Realtime verification',description:'Disposable verification only',mode:'kahoot',questions:[q]}});
 const session=await rpc(host,'start_session',{deck_id:d.id});await rpc(participant,'join',{code:session.code,nickname:'QA realtime'});
 let resolveHost;let resolveParticipant;
 let hostEvent=new Promise(r=>{resolveHost=r;});let participantEvent=new Promise(r=>{resolveParticipant=r;});
 await subscribe(host,session.id,e=>resolveHost(e));await subscribe(participant,session.id,e=>resolveParticipant(e));
 result.checks.push('host_and_member_private_channels_subscribed');
 let denied=false;try{await subscribe(outsider,session.id,()=>{});}catch(e){if(String(e).includes('CHANNEL_ERROR'))denied=true;else throw e;}
 if(!denied)throw Error('An unjoined user subscribed to a private session');result.checks.push('unjoined_user_channel_denied');
 await rpc(host,'control',{session_id:session.id,command:'start'});
 await Promise.race([Promise.all([hostEvent,participantEvent]),new Promise((_,reject)=>setTimeout(()=>reject(Error('Control broadcast missing')),15000))]);
 result.checks.push('control_change_broadcast_to_host_and_member');
 hostEvent=new Promise(r=>{resolveHost=r;});participantEvent=new Promise(r=>{resolveParticipant=r;});
 const t=performance.now();await rpc(participant,'submit',{session_id:session.id,question_id:q.id,answer:[0]});
 const events=await Promise.race([Promise.all([hostEvent,participantEvent]),new Promise((_,reject)=>setTimeout(()=>reject(Error('Response broadcast missing')),15000))]);
 result.latency_ms=Math.round(performance.now()-t);
 const messageId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 for(const event of events){
  // Supabase realtime.send adds its generated message UUID to object payloads.
  if(!event||typeof event!=='object'||Array.isArray(event)||Object.keys(event).some(k=>!['session_id','revision','id'].includes(k))||event.session_id!==session.id||!Number.isSafeInteger(event.revision)||event.revision<1||typeof event.id!=='string'||!messageId.test(event.id))throw Error('Unexpected private broadcast payload');
 }
 result.payload_keys=Object.keys(events[0]).sort();
 result.checks.push('response_broadcast_contains_only_invalidation_metadata');
 const snapshot=await rpc(participant,'snapshot',{session_id:session.id});if(!snapshot.participant.submitted||snapshot.answer_count!==1)throw Error('Reconnected snapshot is inconsistent');
 result.checks.push('database_snapshot_matches_received_broadcast');
 await rpc(host,'control',{session_id:session.id,command:'end'});await rpc(host,'delete_deck',{id:d.id});
 result.status='passed';
}catch(e){result.status='failed';result.error=e.message;process.exitCode=1;}
finally{for(const[c,channel]of channels)await c.removeChannel(channel);for(const c of clients)await c.removeAllChannels();mkdirSync('evidence',{recursive:true});writeFileSync('evidence/realtime-verification.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));}
process.exit(process.exitCode||0);
