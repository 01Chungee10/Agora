import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSummaryInput, MAX_SUMMARY_INPUT_CHARS } from '../supabase/functions/agora-ai/summary-input.ts';

const question = (id: string, type = 'quiz', extra: Record<string, unknown> = {}) => ({ id, type, title: '가장 먼저 수행할 단계는?', options: type === 'quiz' || type === 'poll' || type === 'ranking' ? ['분석', '설계', '개발'] : [], correct: type === 'quiz' ? [0] : [], ...extra });

test('summary preserves option interpretation while excluding participant identity fields', () => {
  const result = JSON.parse(buildSummaryInput({ session: { id: 'secret-session-id', title: '교육 평가', owner_id: 'secret-owner-id', questions: [question('original-question-id')] }, participants: [{ id: 'secret-participant-id', user_id: 'secret-auth-id', nickname: 'SECRET_NICKNAME', email: 'secret@example.com', ip: '203.0.113.7' }], responses: [{ participant_id: 'secret-participant-id', user_id: 'secret-auth-id', nickname: 'SECRET_NICKNAME', question_id: 'original-question-id', answer: [0], correct: true, score: 967, elapsed_ms: 2000 }], qna: [{ body: '요구분석을 현업에서 어떻게 시작할까요?', status: 'published', nickname: 'SECRET_NICKNAME', participant_id: 'secret-participant-id', upvotes: 3 }] }));
  assert.equal(result.participant_count, 1);
  assert.equal(result.questions[0].question_id, 'q1');
  assert.equal(result.responses[0].question_id, 'q1');
  assert.equal(result.questions[0].options[result.responses[0].answer[0]], '분석');
  assert.deepEqual(result.questions[0].correct_options, [0]);
  assert.equal(result.qna[0].upvotes, 3);
  const serialized = JSON.stringify(result);
  for (const identity of ['SECRET_NICKNAME', 'secret@example.com', '203.0.113.7', 'secret-participant-id', 'secret-auth-id', 'secret-owner-id', 'secret-session-id', 'original-question-id']) assert.ok(!serialized.includes(identity), identity);
  assert.deepEqual(Object.keys(result.responses[0]).sort(), ['answer', 'correct', 'question_id']);
  assert.equal(result.metadata.partial, false);
});

test('oversized evidence remains complete JSON within 70,000 characters with exact omission totals', () => {
  const questions = Array.from({ length: 110 }, (_, i) => question(`q-${i}`, i % 2 ? 'open' : 'quiz', { title: '질문'.repeat(500), options: i % 2 ? [] : ['가'.repeat(500), '나'.repeat(500), '다'.repeat(500)] }));
  const responses = Array.from({ length: 1800 }, (_, i) => ({ question_id: `q-${i % 110}`, participant_id: `private-${i}`, answer: i % 2 ? '응답😀\n"'.repeat(400) : [1], correct: i % 2 ? null : false }));
  const qna = Array.from({ length: 230 }, (_, i) => ({ body: '질문"\n😀'.repeat(400), status: i % 10 ? 'published' : 'hidden', participant_id: `private-qna-${i}` }));
  const text = buildSummaryInput({ session: { title: '제목'.repeat(400), questions }, participants: [], responses, qna });
  assert.ok(text.length <= MAX_SUMMARY_INPUT_CHARS);
  const result = JSON.parse(text);
  assert.equal(result.metadata.partial, true);
  for (const type of ['questions', 'responses', 'qna']) {
    const counts = result.metadata.counts[type];
    assert.equal(counts.included, result[type].length);
    assert.equal(counts.total, counts.included + counts.omitted);
    assert.equal(Object.values(counts.reasons).reduce((a: number, b: any) => a + b, 0), counts.omitted);
  }
  const ids = new Set(result.questions.map((q: any) => q.question_id));
  assert.ok(result.responses.every((r: any) => ids.has(r.question_id)));
  assert.ok(result.metadata.counts.responses.reasons.row_limit > 0);
  assert.ok(result.metadata.counts.questions.reasons.row_limit > 0);
  assert.ok(result.metadata.counts.qna.reasons.hidden > 0);
  assert.ok(result.metadata.truncation.question_titles.fields > 0);
  assert.ok(result.metadata.truncation.option_texts.fields > 0);
  assert.ok(result.metadata.truncation.response_texts.fields > 0);
  assert.ok(result.metadata.truncation.qna_texts.fields > 0);
  assert.ok(!text.includes('private-'));
});

test('unknown questions, invalid indices and hidden questions cannot turn into summary evidence', () => {
  const result = JSON.parse(buildSummaryInput({ session: { title: '검증', questions: [question('valid'), question('bad-options', 'quiz', { options: Array.from({ length: 13 }, (_, i) => `보기 ${i}`) }), question('ranking', 'ranking')] }, participants: [], responses: [{ question_id: 'missing', answer: '누락', correct: false }, { question_id: 'bad-options', answer: [12], correct: true }, { question_id: 'valid', answer: [88], correct: true }, { question_id: 'ranking', answer: [0, 1], correct: null }, { question_id: 'valid', answer: [2], correct: false }], qna: [{ body: 'HIDDEN_CONTENT', status: 'hidden' }] }));
  assert.equal(result.responses.length, 1);
  assert.equal(result.responses[0].answer[0], 2);
  assert.equal(result.metadata.counts.responses.reasons.question_not_in_input, 2);
  assert.equal(result.metadata.counts.responses.reasons.invalid, 2);
  assert.equal(result.metadata.counts.questions.reasons.invalid, 1);
  assert.equal(result.metadata.counts.qna.reasons.hidden, 1);
  assert.ok(!JSON.stringify(result).includes('HIDDEN_CONTENT'));
});

test('empty evidence and exact text truncation are disclosed without manufacturing outcomes', () => {
  const result = JSON.parse(buildSummaryInput({ session: { title: '😀'.repeat(202), questions: [question('open', 'open', { title: '가'.repeat(243) })] }, participants: [{ nickname: 'hidden-name' }], responses: [], qna: [] }));
  assert.equal(result.metadata.no_included_evidence, true);
  assert.equal(result.responses.length, 0);
  assert.equal(result.qna.length, 0);
  assert.equal(Array.from(result.title).length, 200);
  assert.deepEqual(result.metadata.truncation.session_title, { fields: 1, removed_characters: 2 });
  assert.deepEqual(result.metadata.truncation.question_titles, { fields: 1, removed_characters: 3 });
  assert.equal(result.participant_count, 1);
  assert.ok(!JSON.stringify(result).includes('hidden-name'));
});
