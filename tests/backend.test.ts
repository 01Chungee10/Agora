import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// This suite executes the production migrations and their RPCs in PostgreSQL.
// Only Supabase's identity and Realtime infrastructure are replaced by stubs.
const db = new PGlite();
type Identity = { id: string; anonymous: boolean };
const owner: Identity = { id: '10000000-0000-0000-0000-000000000001', anonymous: false };
const owner2: Identity = { id: '10000000-0000-0000-0000-000000000002', anonymous: false };
const alice: Identity = { id: '20000000-0000-0000-0000-000000000001', anonymous: true };
const bob: Identity = { id: '20000000-0000-0000-0000-000000000002', anonymous: true };
const outsider: Identity = { id: '20000000-0000-0000-0000-000000000003', anonymous: true };
const identities = [owner, owner2, alice, bob, outsider];

class ApiError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

async function asUser<T>(user: Identity | null, fn: (tx: any) => Promise<T>, role = 'authenticated'): Promise<T> {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${role}`);
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(user ? {
      sub: user.id, is_anonymous: user.anonymous, role,
    } : {})]);
    return fn(tx);
  });
}

async function rpc(user: Identity, action: string, payload: Record<string, any> = {}): Promise<any> {
  const value = await asUser(user, async tx => {
    const result = await tx.query(`select public.agora_api($1, $2::jsonb) as result`, [action, JSON.stringify(payload)]);
    return result.rows[0].result;
  });
  if (value?.error) throw new ApiError(value.error.code, value.error.message);
  return value;
}

function quiz(id = 'q1', overrides: Record<string, any> = {}) {
  return { id, type: 'quiz', title: '올바른 교육 설계의 출발점은?', options: ['요구분석', '도구 선택', '색상 선택'],
    correct: [0], seconds: 30, points: 1000, multiple: false, explanation: '요구와 학습목표를 먼저 확인합니다.', ...overrides };
}
function question(type: string, id = 'q1', overrides: Record<string, any> = {}) {
  return { ...quiz(id), type, options: ['poll', 'ranking'].includes(type) ? ['A', 'B', 'C'] : [],
    correct: [], seconds: 0, points: 0, explanation: '', ...overrides };
}
async function deck(questions = [quiz()], mode = 'kahoot', user = owner) {
  return rpc(user, 'save_deck', { deck: { title: '검증용 콘텐츠', description: '합성 테스트 자료', mode, questions } });
}
async function session(questions = [quiz()], mode = 'kahoot') {
  const d = await deck(questions, mode);
  return rpc(owner, 'start_session', { deck_id: d.id });
}
async function join(s: any, user = alice, nickname = user === alice ? 'Alice' : 'Bob') {
  return rpc(user, 'join', { code: s.code, nickname });
}
async function control(s: any, command: string, extra: Record<string, any> = {}) {
  const current = await rpc(owner, 'snapshot', { session_id: s.id });
  return rpc(owner, 'control', { session_id: s.id, command, expected_revision: current.revision, ...extra });
}
async function submit(s: any, user: Identity, answer: any, question_id = 'q1') {
  return rpc(user, 'submit', { session_id: s.id, question_id, answer });
}
async function report(s: any) { return rpc(owner, 'report', { session_id: s.id }); }
function expectCode(code: string) { return (e: any) => e instanceof ApiError && e.code === code; }

before(async () => {
  await db.waitReady;
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create role supabase_auth_admin;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,is_anonymous boolean default false);
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb;
    $$;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(auth.jwt()->>'sub','')::uuid;
    $$;
    grant usage on schema public,auth to anon,authenticated,service_role;
    grant execute on function auth.uid(),auth.jwt() to anon,authenticated,service_role;
    create schema realtime;
    create table realtime.messages(
      id bigint generated always as identity primary key,
      extension text not null default 'broadcast', topic text, event text, payload jsonb, private boolean
    );
    alter table realtime.messages enable row level security;
    grant usage on schema realtime to authenticated,service_role;
    grant select on realtime.messages to authenticated;
    create function realtime.topic() returns text language sql stable as $$
      select current_setting('realtime.topic',true);
    $$;
    create function realtime.send(p_payload jsonb,p_event text,p_topic text,p_private boolean)
    returns void language sql as $$
      insert into realtime.messages(payload,event,topic,private) values(p_payload,p_event,p_topic,p_private);
    $$;
  `);
  for (const filename of ['202612010001_agora.sql', '202612010002_ai_usage.sql', '202612020001_host_policy.sql']) {
    const sql = await readFile(new URL(`../supabase/migrations/${filename}`, import.meta.url), 'utf8');
    try { await db.exec(sql); }
    catch (error: any) {
      const line = error.position ? sql.slice(0, Number(error.position) - 1).split('\n').length : 'unknown';
      throw new Error(`${filename}: ${error.code} ${error.message}; line ${line}`);
    }
  }
}, { timeout: 60_000 });

beforeEach(async () => {
  await db.exec('truncate auth.users cascade; truncate realtime.messages restart identity; truncate agora_private.host_emails; update agora_private.host_policy set require_allowlist=false;');
  for (const identity of identities) await db.query('insert into auth.users(id) values($1)', [identity.id]);
});
after(async () => { await db.close(); });

test('anonymous users cannot create content or host sessions; unauthenticated callers cannot execute RPC', async () => {
  await assert.rejects(() => deck([quiz()], 'kahoot', alice), expectCode('42501'));
  const d = await deck();
  await assert.rejects(() => rpc(alice, 'start_session', { deck_id: d.id }), expectCode('42501'));
  await assert.rejects(() => asUser(null, tx => tx.query(`select public.agora_api('list','{}')`), 'anon'), /permission denied/i);
  await assert.rejects(() => asUser(null, tx => tx.query(`select public.agora_api('list','{}')`)), /로그인이 필요/);
});

test('owner isolation holds for listing, updating, deleting, starting, controlling and reporting', async () => {
  const d = await deck();
  const s = await rpc(owner, 'start_session', { deck_id: d.id });
  assert.deepEqual(await rpc(owner2, 'list'), { decks: [], sessions: [] });
  await assert.rejects(() => rpc(owner2, 'save_deck', { deck: { ...d, title: '타인 변경' } }), expectCode('42501'));
  await assert.rejects(() => rpc(owner2, 'delete_deck', { id: d.id }), expectCode('42501'));
  await assert.rejects(() => rpc(owner2, 'start_session', { deck_id: d.id }), expectCode('42501'));
  await assert.rejects(() => rpc(outsider, 'snapshot', { session_id: s.id }), expectCode('42501'));
  await join(s, alice);
  await assert.rejects(() => rpc(alice, 'control', { session_id: s.id, command: 'start' }), expectCode('42501'));
  await assert.rejects(() => rpc(alice, 'report', { session_id: s.id }), expectCode('42501'));
  assert.equal((await rpc(owner, 'list')).decks[0].title, '검증용 콘텐츠');
});

test('RLS blocks raw participant reads and all direct writes; private helper execution is denied', async () => {
  const s = await session(); await join(s); await control(s, 'start'); await submit(s, alice, [0]);
  const participantRows = await asUser(alice, tx => tx.query('select * from public.agora_sessions'));
  const responseRows = await asUser(alice, tx => tx.query('select * from public.agora_responses'));
  assert.equal(participantRows.rows.length, 0); assert.equal(responseRows.rows.length, 0);
  const ownerRows = await asUser(owner, tx => tx.query('select * from public.agora_responses'));
  assert.equal(ownerRows.rows.length, 1);
  await assert.rejects(() => asUser(alice, tx => tx.query(`update public.agora_sessions set correct_visible=true where id=$1`, [s.id])), /permission denied/i);
  await assert.rejects(() => asUser(alice, tx => tx.query(`select public.agora_snapshot($1)`, [s.id])), /permission denied/i);
  await assert.rejects(() => asUser(alice, tx => tx.query(`select public.agora_touch($1,false)`, [s.id])), /permission denied/i);
});

test('correct answers, explanations, per-response scores and score deltas stay hidden until revealed', async () => {
  const s = await session([quiz('q1'), quiz('q2', { correct: [1] })]);
  await join(s); await control(s, 'start');
  let snapshot = await submit(s, alice, [0]);
  assert.deepEqual(snapshot.questions.map((q: any) => q.correct), [[], []]);
  assert(snapshot.questions.every((q: any) => q.explanation === ''));
  assert(!('correct' in snapshot.participant)); assert(!('score' in snapshot.participant));
  assert(snapshot.leaderboard.every((p: any) => p.score === 0 && p.correct_count === 0 && p.elapsed_ms === 0));
  assert.deepEqual(snapshot.results, { counts: [], words: [], texts: [] });
  assert.equal(snapshot.answer_count, 1);
  await control(s, 'reveal_answer');
  snapshot = await rpc(alice, 'snapshot', { session_id: s.id });
  assert.deepEqual(snapshot.questions[0].correct, [0]);
  assert.equal(snapshot.participant.correct, true); assert(snapshot.participant.score > 0);
  assert.deepEqual(snapshot.questions[1].correct, []);
  const revealedScore = snapshot.leaderboard[0].score;
  await control(s, 'next');
  snapshot = await submit(s, alice, [1], 'q2');
  assert.equal(snapshot.leaderboard[0].score, revealedScore);
  assert(!('correct' in snapshot.participant)); assert(!('score' in snapshot.participant));
  assert.deepEqual(snapshot.questions[1].correct, []);
});

test('result visibility and answer locking are independently controlled', async () => {
  const s = await session([question('poll')]); await join(s); await join(s, bob); await control(s, 'start');
  await submit(s, alice, [1]);
  await control(s, 'show_results');
  let snapshot = await rpc(bob, 'snapshot', { session_id: s.id });
  assert.equal(snapshot.answers_open, true); assert.deepEqual(snapshot.results.counts, [0, 1, 0]);
  await submit(s, bob, [2]);
  await control(s, 'hide_results'); await control(s, 'lock_answers');
  snapshot = await rpc(alice, 'snapshot', { session_id: s.id });
  assert.equal(snapshot.answers_open, false); assert.equal(snapshot.results_visible, false);
  assert.deepEqual(snapshot.results.counts, []);
  await control(s, 'unlock_answers');
  assert.equal((await rpc(alice, 'snapshot', { session_id: s.id })).answers_open, true);
});

test('repeat identical submissions are idempotent and changing an accepted response is rejected', async () => {
  const s = await session(); await join(s); await control(s, 'start');
  const first = await submit(s, alice, [0]);
  const repeated = await submit(s, alice, [0]);
  assert.equal(first.answer_count, 1); assert.equal(repeated.answer_count, 1);
  await assert.rejects(() => submit(s, alice, [1]), expectCode('22023'));
  const r = await report(s); assert.equal(r.responses.length, 1); assert.deepEqual(r.responses[0].answer, [0]);
});

test('stale unanswered question IDs cannot be accepted after a host transition', async () => {
  const s = await session([quiz('q1'), quiz('q2')]);
  await join(s); await control(s, 'start'); await control(s, 'next');
  await assert.rejects(() => submit(s, alice, [0], 'q1'), expectCode('22023'));
  assert.equal((await report(s)).responses.length, 0);
  const accepted = await submit(s, alice, [0], 'q2'); assert.equal(accepted.answer_count, 1);
});

test('server deadlines reject late answers and persist the close transition', async () => {
  const s = await session(); await join(s); await control(s, 'start');
  await db.query(`update public.agora_sessions set deadline=clock_timestamp()-interval '1 second' where id=$1`, [s.id]);
  await assert.rejects(() => submit(s, alice, [0]), expectCode('DEADLINE'));
  const snapshot = await rpc(alice, 'snapshot', { session_id: s.id });
  assert.equal(snapshot.status, 'results'); assert.equal(snapshot.answers_open, false);
  assert.equal(snapshot.correct_visible, false); assert.deepEqual(snapshot.questions[0].correct, []);
  assert.equal((await report(s)).responses.length, 0);
  await assert.rejects(() => control(s, 'unlock_answers'), expectCode('22023'));
});

test('stale host revisions reject conflicting controls while participant events do not invalidate a host view', async () => {
  const s = await session();
  await join(s);
  const started = await rpc(owner, 'control', { session_id: s.id, command: 'start', expected_revision: s.revision });
  await assert.rejects(() => rpc(owner, 'control', { session_id: s.id, command: 'show_results', expected_revision: s.revision }), expectCode('40001'));
  await submit(s, alice, [0]);
  const result = await rpc(owner, 'control', { session_id: s.id, command: 'show_results', expected_revision: started.revision });
  assert.equal(result.results_visible, true);
});

test('Kahoot scoring uses server elapsed time: immediate answers earn 1000; 2/30 second answers round to 967', async () => {
  const s = await session(); await join(s); await join(s, bob); await control(s, 'start');
  await submit(s, alice, [0]);
  await asUser(bob, async tx => {
    // Controlled server fixture; no client-reported elapsed time is trusted.
    await tx.exec('reset role');
    await tx.query(`update public.agora_sessions set question_started_at=clock_timestamp()-interval '2 seconds', deadline=clock_timestamp()+interval '28 seconds' where id=$1`, [s.id]);
    await tx.exec('set local role authenticated');
    const value = (await tx.query(`select public.agora_api('submit',$1::jsonb) result`, [JSON.stringify({ session_id: s.id, question_id: 'q1', answer: [0], elapsed_ms: 0, score: 999999 })])).rows[0].result;
    assert(!value.error, JSON.stringify(value));
  });
  const r = await report(s);
  const immediate = r.responses.find((x: any) => x.elapsed_ms < 500);
  const delayed = r.responses.find((x: any) => x.elapsed_ms >= 2000);
  assert(immediate); assert.equal(immediate.score, 1000);
  assert(delayed); assert.equal(delayed.score, Math.round((1 - delayed.elapsed_ms / 30000 / 2) * 1000));
  assert.equal(delayed.score, 967, `Measured server elapsed ${delayed.elapsed_ms}ms`);
});

test('Slido ranks by correct count and then elapsed time; accuracy mode leaves speed ties equal', async () => {
  for (const mode of ['slido', 'accuracy']) {
    const s = await session([quiz()], mode); const a = await join(s); const b = await join(s, bob); await control(s, 'start');
    await submit(s, alice, [0]);
    await db.query(`update public.agora_sessions set question_started_at=clock_timestamp()-interval '3 seconds' where id=$1`, [s.id]);
    await submit(s, bob, [0]); await control(s, 'leaderboard');
    const board = (await rpc(alice, 'snapshot', { session_id: s.id })).leaderboard;
    assert.equal(board[0].id, a.participant.id); assert.equal(board[1].id, b.participant.id);
    assert(board.every((x: any) => x.score === 1 && x.correct_count === 1));
    assert.equal(board[0].rank, 1); assert.equal(board[1].rank, mode === 'slido' ? 2 : 1);
  }
});

test('pending Q&A is visible only to author and host; publication, single highlight and upvotes work', async () => {
  const s = await session(); await join(s); await join(s, bob);
  const own = await rpc(alice, 'ask', { session_id: s.id, body: '복습은 어떻게 하나요?' });
  const q = own.qna[0]; assert.equal(q.status, 'pending'); assert.equal(q.mine, true);
  assert.equal((await rpc(bob, 'snapshot', { session_id: s.id })).qna.length, 0);
  assert.equal((await rpc(owner, 'snapshot', { session_id: s.id })).qna.length, 1);
  await assert.rejects(() => rpc(bob, 'upvote', { session_id: s.id, question_id: q.id }), expectCode('42501'));
  await assert.rejects(() => rpc(alice, 'moderate', { session_id: s.id, question_id: q.id, status: 'published' }), expectCode('42501'));
  await rpc(owner, 'moderate', { session_id: s.id, question_id: q.id, status: 'published', highlighted: true });
  let other = await rpc(bob, 'upvote', { session_id: s.id, question_id: q.id });
  assert.equal(other.qna[0].upvotes, 1); assert.equal(other.qna[0].voted, true);
  other = await rpc(bob, 'upvote', { session_id: s.id, question_id: q.id }); assert.equal(other.qna[0].upvotes, 0);
  const second = await rpc(alice, 'ask', { session_id: s.id, body: '학습자료도 받을 수 있나요?' });
  const q2 = second.qna.find((item: any) => item.id !== q.id);
  const highlighted = await rpc(owner, 'moderate', { session_id: s.id, question_id: q2.id, status: 'published', highlighted: true });
  assert.equal(highlighted.qna.filter((item: any) => item.highlighted).length, 1);
  assert.equal(highlighted.qna.find((item: any) => item.highlighted).id, q2.id);
  await rpc(owner, 'moderate', { session_id: s.id, question_id: q.id, status: 'hidden' });
  assert.equal((await rpc(bob, 'snapshot', { session_id: s.id })).qna.length, 1);
  assert.equal((await rpc(alice, 'snapshot', { session_id: s.id })).qna.length, 2);
});

test('anonymous Q&A hides author identity from the host, exports and raw authenticated column reads', async () => {
  const s = await session(); await join(s); await join(s, bob);
  const asked = await rpc(alice, 'ask', { session_id: s.id, body: '익명으로 묻습니다.' });
  const q = asked.qna[0]; assert.equal(q.anonymous, true); assert.equal(q.nickname, '익명');
  const host = await rpc(owner, 'snapshot', { session_id: s.id }); assert.equal(host.qna[0].nickname, '익명');
  const exported = (await report(s)).qna[0]; assert.equal(exported.participant_id, null); assert.equal(exported.nickname, '익명');
  await assert.rejects(() => asUser(owner, tx => tx.query('select participant_id from public.agora_qna')), /permission denied/i);
  await rpc(owner, 'moderate', { session_id: s.id, question_id: q.id, status: 'published' });
  const publicSnapshot = await rpc(bob, 'snapshot', { session_id: s.id }); assert.equal(publicSnapshot.qna[0].nickname, '익명');
  const named = await rpc(bob, 'ask', { session_id: s.id, body: '이름을 표시합니다.', anonymous: false });
  assert.equal(named.qna.find((item: any) => item.mine).nickname, 'Bob');
});

test('locked and ended sessions reject new participants but preserve an existing participant identity', async () => {
  const s = await session(); const first = await join(s); await control(s, 'toggle_lock');
  await assert.rejects(() => join(s, bob), expectCode('42501'));
  const second = await join(s, alice, 'Changed nickname');
  assert.equal(second.participant.id, first.participant.id); assert.equal(second.participant.nickname, 'Alice');
  assert.equal(second.participants.length, 1);
  await control(s, 'end');
  const ended = await join(s); assert.equal(ended.participant.id, first.participant.id);
  await assert.rejects(() => join(s, bob), expectCode('42501'));
  await assert.rejects(() => control(s, 'start'), expectCode('22023'));
});

test('deck validation rejects invalid correct indices, duplicate IDs, invalid timers and unstartable drafts', async () => {
  await assert.rejects(() => deck([quiz('q1', { correct: [3] })]), expectCode('22023'));
  await assert.rejects(() => deck([quiz('q1', { correct: [-1] })]), expectCode('22023'));
  await assert.rejects(() => deck([quiz('q1', { correct: [0, 0], multiple: true })]), expectCode('22023'));
  await assert.rejects(() => deck([quiz('same'), quiz('same')]), expectCode('22023'));
  await assert.rejects(() => deck([quiz('q1', { seconds: 0 })]), expectCode('22023'));
  const draft = await deck([quiz('q1', { title: '', correct: [] })]);
  await assert.rejects(() => rpc(owner, 'start_session', { deck_id: draft.id }), expectCode('22023'));
  const empty = await deck([]); await assert.rejects(() => rpc(owner, 'start_session', { deck_id: empty.id }), expectCode('22023'));
});

test('answers reject out-of-range indices, duplicate choices, partial rankings and invalid ratings', async () => {
  const s = await session([quiz('q1'), question('ranking', 'q2'), question('rating', 'q3')]);
  await join(s); await control(s, 'start');
  for (const invalid of [[-1], [3], ['0'], [0, 0], [], 0]) await assert.rejects(() => submit(s, alice, invalid), expectCode('22023'));
  await control(s, 'next');
  for (const invalid of [[0, 1], [0, 1, 1], [0, 1, 3]]) await assert.rejects(() => submit(s, alice, invalid, 'q2'), expectCode('22023'));
  await control(s, 'next');
  for (const invalid of [0, 6, 2.5, '3', [3]]) await assert.rejects(() => submit(s, alice, invalid, 'q3'), expectCode('22023'));
  assert.equal((await report(s)).responses.length, 0);
});

test('poll counts use respondents; rating averages and ranking weights match submitted records', async () => {
  const s = await session([question('poll', 'q1', { multiple: true }), question('rating', 'q2'), question('ranking', 'q3')]);
  await join(s); await join(s, bob); await control(s, 'start');
  await submit(s, alice, [0, 1]); await submit(s, bob, [1]); await control(s, 'show_results');
  let snapshot = await rpc(alice, 'snapshot', { session_id: s.id });
  assert.equal(snapshot.answer_count, 2); assert.deepEqual(snapshot.results.counts, [1, 2, 0]);
  await control(s, 'next'); await submit(s, alice, 2, 'q2'); await submit(s, bob, 5, 'q2'); await control(s, 'show_results');
  snapshot = await rpc(alice, 'snapshot', { session_id: s.id });
  assert.equal(snapshot.results.average, 3.5); assert.deepEqual(snapshot.results.counts, [0, 1, 0, 0, 1]);
  await control(s, 'next'); await submit(s, alice, [0, 1, 2], 'q3'); await submit(s, bob, [1, 2, 0], 'q3'); await control(s, 'show_results');
  snapshot = await rpc(alice, 'snapshot', { session_id: s.id });
  assert.deepEqual(snapshot.results.ranking, [2, 2.5, 1.5]);
  assert.equal((await report(s)).responses.length, 6);
});

test('word cloud normalization counts equivalent inputs without fabricating participants', async () => {
  const s = await session([question('wordcloud')]); await join(s); await join(s, bob); await control(s, 'start');
  await submit(s, alice, '  AI   교육  '); await submit(s, bob, 'ai 교육'); await control(s, 'show_results');
  const snapshot = await rpc(alice, 'snapshot', { session_id: s.id });
  assert.deepEqual(snapshot.results.words, [{ text: 'ai 교육', count: 2 }]);
  assert.equal(snapshot.participants.length, 2);
});

test('session snapshots retain content when the original deck is changed or deleted', async () => {
  const d = await deck(); const s = await rpc(owner, 'start_session', { deck_id: d.id });
  await rpc(owner, 'save_deck', { deck: { ...d, title: '변경된 콘텐츠', questions: [quiz('new')] } });
  await rpc(owner, 'delete_deck', { id: d.id });
  const snapshot = await rpc(owner, 'snapshot', { session_id: s.id });
  assert.equal(snapshot.title, '검증용 콘텐츠'); assert.equal(snapshot.questions[0].id, 'q1');
  assert.equal((await report(s)).session.deck_id, null);
});

test('Realtime channel membership is scoped and broadcasts contain invalidation metadata only', async () => {
  const s = await session(); await join(s); await control(s, 'start');
  const topic = `agora:session:${s.id}`;
  for (const [user, expected] of [[owner, true], [alice, true], [outsider, false]] as const) {
    const result = await asUser(user, tx => tx.query('select public.agora_can_read_topic($1) allowed', [topic]));
    assert.equal(result.rows[0].allowed, expected);
  }
  const messages = await db.query<{ payload: Record<string, any>; private: boolean }>('select payload,private from realtime.messages');
  assert(messages.rows.length > 0);
  for (const message of messages.rows) {
    assert.equal(message.private, true);
    assert.deepEqual(Object.keys(message.payload).sort(), ['revision', 'session_id']);
  }
  await assert.rejects(() => asUser(alice, tx => tx.query(`insert into realtime.messages(topic,event,payload,private) values($1,'changed','{}',true)`, [topic])), /permission denied/i);
});

test('failed join attempts consume rate allowance, preventing unlimited PIN guesses with one identity', async () => {
  for (let i = 0; i < 12; i++) await assert.rejects(() => rpc(alice, 'join', { code: '999999', nickname: 'Alice' }), expectCode('22023'));
  await assert.rejects(() => rpc(alice, 'join', { code: '999999', nickname: 'Alice' }), expectCode('RATE_LIMIT'));
  const result = await db.query<{ hits: number }>(`select hits from public.agora_rate_limits where user_id=$1 and bucket='join-minute'`, [alice.id]);
  assert.equal(result.rows[0].hits, 13);
});

test('AI quota rejects anonymous users, enforces per-owner hourly limits and protects raw usage rows', async () => {
  const reserve = (u: Identity) => asUser(u, tx => tx.query(`select public.agora_reserve_ai('generate') id`));
  await assert.rejects(() => reserve(alice), /운영자 로그인/);
  for (let i = 0; i < 10; i++) assert((await reserve(owner)).rows[0].id);
  await assert.rejects(() => reserve(owner), /시간당 AI 요청 한도/);
  assert((await reserve(owner2)).rows[0].id);
  const rows = await asUser(owner, tx => tx.query('select * from public.agora_ai_usage'));
  assert.equal(rows.rows.length, 10); assert(rows.rows.every((x: any) => x.user_id === owner.id));
  const anonymousRows = await asUser(alice, tx => tx.query('select * from public.agora_ai_usage')); assert.equal(anonymousRows.rows.length, 0);
  await assert.rejects(() => asUser(owner, tx => tx.query(`update public.agora_ai_usage set status='failed'`)), /permission denied/i);
});

test('AI daily quota remains enforced when the hourly window has expired', async () => {
  await db.query(`insert into public.agora_ai_usage(user_id,action,created_at)
    select $1::uuid,'generate',clock_timestamp()-interval '2 hours' from generate_series(1,30)`, [owner.id]);
  await assert.rejects(() => asUser(owner, tx => tx.query(`select public.agora_reserve_ai('summarize')`)), /일일 AI 요청 한도/);
});

test('public instance host allowlist restricts creation without blocking anonymous participants', async () => {
  await db.query("update auth.users set email='host@example.invalid',email_confirmed_at=now() where id=$1",[owner.id]);
  await db.query("update auth.users set email='other@example.invalid',email_confirmed_at=now() where id=$1",[owner2.id]);
  await db.exec("insert into agora_private.host_emails(email) values('host@example.invalid'); update agora_private.host_policy set require_allowlist=true;");
  await assert.rejects(() => deck([quiz()], 'kahoot', owner2), /허용된 운영자/);
  const s = await session(); await join(s,alice);
  await assert.rejects(() => asUser(owner2, tx => tx.query("select public.agora_api_core('list','{}')")), /permission denied/i);
  await assert.rejects(() => asUser(alice, tx => tx.query("select * from agora_private.host_emails")), /permission denied/i);
  const anon = await db.query('select public.agora_before_user_created($1::jsonb) as result',[JSON.stringify({user:{is_anonymous:true}})]);
  assert.deepEqual(anon.rows[0].result,{});
  const denied = await db.query('select public.agora_before_user_created($1::jsonb) as result',[JSON.stringify({user:{email:'other@example.invalid'}})]);
  assert.equal(denied.rows[0].result.error.http_code,403);
});
