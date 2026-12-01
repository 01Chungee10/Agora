/** Allowlisted, bounded evidence for AI summaries. No participant identity fields are copied. */
export const MAX_SUMMARY_INPUT_CHARS = 70_000;
const LIMITS = {
  questions: 100,
  responses: 1500,
  qna: 200,
  session_title_chars: 200,
  question_title_chars: 240,
  option_chars: 160,
  response_text_chars: 1000,
  qna_text_chars: 700,
  options_per_question: 12,
};
const TYPES = new Set(['poll', 'quiz', 'wordcloud', 'open', 'rating', 'ranking']);
const CHOICE_TYPES = new Set(['poll', 'quiz', 'ranking']);
type RecordValue = Record<string, unknown>;
type Cut = { fields: number; removed_characters: number };
type Cuts = Record<'session_title' | 'question_titles' | 'option_texts' | 'response_texts' | 'qna_texts', Cut>;
type SafeQuestion = { question_id: string; type: string; title: string; options: string[]; correct_options: number[] };
type SafeResponse = { question_id: string; answer: string | number | number[]; correct: boolean | null };
type SafeQna = { body: string; status: string; upvotes: number };
type Entry<T> = { value: T; cuts: Partial<Cuts> };

function record(value: unknown): RecordValue { return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {}; }
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function blankCut(): Cut { return { fields: 0, removed_characters: 0 }; }
function blankCuts(): Cuts { return { session_title: blankCut(), question_titles: blankCut(), option_texts: blankCut(), response_texts: blankCut(), qna_texts: blankCut() }; }
function clip(value: string, limit: number): { text: string; cut: Cut } {
  const chars = Array.from(value);
  return chars.length <= limit ? { text: value, cut: blankCut() } : { text: chars.slice(0, limit).join(''), cut: { fields: 1, removed_characters: chars.length - limit } };
}
function addCuts(target: Cuts, source: Partial<Cuts>) {
  for (const key of Object.keys(source) as (keyof Cuts)[]) {
    const cut = source[key];
    if (cut) { target[key].fields += cut.fields; target[key].removed_characters += cut.removed_characters; }
  }
}
function cost(value: unknown) { return JSON.stringify(value).length + 1; }

/** Returns complete JSON, including honest evidence coverage and truncation metadata. */
export function buildSummaryInput(input: unknown): string {
  const report = record(input);
  const session = record(report.session);
  const sourceQuestions = array(session.questions);
  const sourceResponses = array(report.responses);
  const sourceQna = array(report.qna);
  const sourceParticipants = array(report.participants);
  const title = clip(typeof session.title === 'string' ? session.title : '', LIMITS.session_title_chars);
  const questions: Entry<SafeQuestion>[] = [];
  const responses: Entry<SafeResponse>[] = [];
  const qna: Entry<SafeQna>[] = [];
  const questionMap = new Map<string, SafeQuestion>();
  const seenQuestionIds = new Set<string>();
  const omissions = {
    questions: { row_limit: 0, invalid: 0, json_budget: 0 },
    responses: { row_limit: 0, question_not_in_input: 0, invalid: 0, json_budget: 0 },
    qna: { hidden: 0, row_limit: 0, invalid: 0, json_budget: 0 },
  };
  // Fixed metadata is small. Reserve 8,000 serialized characters for metadata and growth.
  // Partitioning prevents long question banks from consuming the entire response budget.
  const CONTENT_BUDGET = MAX_SUMMARY_INPUT_CHARS - 8000;
  const QUESTION_BUDGET = 24000;
  let used = cost(title.text);
  let questionUsed = 0;

  sourceQuestions.forEach((raw, index) => {
    if (index >= LIMITS.questions) { omissions.questions.row_limit++; return; }
    const item = record(raw);
    const type = typeof item.type === 'string' ? item.type : '';
    const rawId = typeof item.id === 'string' ? item.id : '';
    if (!rawId || seenQuestionIds.has(rawId) || !TYPES.has(type) || typeof item.title !== 'string') { omissions.questions.invalid++; return; }
    seenQuestionIds.add(rawId);
    const questionTitle = clip(item.title, LIMITS.question_title_chars);
    const rawOptions = CHOICE_TYPES.has(type) ? array(item.options) : [];
    // Dropping an option changes the meaning of numeric answer indices. Omit malformed
    // questions instead; valid Agora questions contain at most twelve options.
    if (rawOptions.length > LIMITS.options_per_question || rawOptions.some(v => typeof v !== 'string') || (CHOICE_TYPES.has(type) && rawOptions.length < 2)) { omissions.questions.invalid++; return; }
    const optionCuts = blankCut();
    const options = rawOptions.map(value => { const result = clip(value as string, LIMITS.option_chars); optionCuts.fields += result.cut.fields; optionCuts.removed_characters += result.cut.removed_characters; return result.text; });
    const correct = type === 'quiz' ? array(item.correct).filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < options.length) : [];
    const value: SafeQuestion = { question_id: `q${index + 1}`, type, title: questionTitle.text, options, correct_options: [...new Set(correct)] };
    const size = cost(value);
    if (questionUsed + size > QUESTION_BUDGET) { omissions.questions.json_budget++; return; }
    questionUsed += size; used += size;
    questions.push({ value, cuts: { question_titles: questionTitle.cut, option_texts: optionCuts } });
    questionMap.set(rawId, value);
  });

  const hasEligibleQna = sourceQna.some(raw => record(raw).status !== 'hidden');
  const responseBudget = CONTENT_BUDGET - (hasEligibleQna ? 6000 : 0);
  sourceResponses.forEach((raw, index) => {
    if (index >= LIMITS.responses) { omissions.responses.row_limit++; return; }
    const item = record(raw);
    const question = typeof item.question_id === 'string' ? questionMap.get(item.question_id) : undefined;
    if (!question) { omissions.responses.question_not_in_input++; return; }
    let answer: SafeResponse['answer'];
    let cut = blankCut();
    if (CHOICE_TYPES.has(question.type)) {
      const values = item.answer;
      if (!Array.isArray(values) || !values.length || values.length > question.options.length || values.some(n => typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n >= question.options.length) || new Set(values).size !== values.length || (question.type === 'ranking' && values.length !== question.options.length)) { omissions.responses.invalid++; return; }
      answer = values as number[];
    } else if (question.type === 'rating') {
      if (typeof item.answer !== 'number' || !Number.isInteger(item.answer) || item.answer < 1 || item.answer > 5) { omissions.responses.invalid++; return; }
      answer = item.answer;
    } else {
      if (typeof item.answer !== 'string') { omissions.responses.invalid++; return; }
      const clipped = clip(item.answer, LIMITS.response_text_chars); answer = clipped.text; cut = clipped.cut;
    }
    const value: SafeResponse = { question_id: question.question_id, answer, correct: question.type === 'quiz' && typeof item.correct === 'boolean' ? item.correct : null };
    const size = cost(value);
    if (used + size > responseBudget) { omissions.responses.json_budget++; return; }
    used += size; responses.push({ value, cuts: { response_texts: cut } });
  });

  let qnaConsidered = 0;
  sourceQna.forEach(raw => {
    const item = record(raw);
    if (item.status === 'hidden') { omissions.qna.hidden++; return; }
    if (qnaConsidered++ >= LIMITS.qna) { omissions.qna.row_limit++; return; }
    if (typeof item.body !== 'string' || !item.body.trim()) { omissions.qna.invalid++; return; }
    const body = clip(item.body, LIMITS.qna_text_chars);
    const value: SafeQna = { body: body.text, status: ['pending', 'published', 'answered'].includes(String(item.status)) ? String(item.status) : 'unspecified', upvotes: typeof item.upvotes === 'number' && Number.isSafeInteger(item.upvotes) && item.upvotes >= 0 ? item.upvotes : 0 };
    const size = cost(value);
    if (used + size > CONTENT_BUDGET) { omissions.qna.json_budget++; return; }
    used += size; qna.push({ value, cuts: { qna_texts: body.cut } });
  });

  const makePayload = () => {
    const truncation = blankCuts(); truncation.session_title = title.cut;
    [...questions, ...responses, ...qna].forEach(entry => addCuts(truncation, entry.cuts));
    const partial = sourceQuestions.length !== questions.length || sourceResponses.length !== responses.length || sourceQna.length !== qna.length || Object.values(truncation).some(v => v.fields > 0);
    return {
      title: title.text,
      participant_count: sourceParticipants.length,
      questions: questions.map(v => v.value),
      responses: responses.map(v => v.value),
      qna: qna.map(v => v.value),
      metadata: {
        limits: { json_characters: MAX_SUMMARY_INPUT_CHARS, ...LIMITS },
        counts: {
          questions: { total: sourceQuestions.length, included: questions.length, omitted: sourceQuestions.length - questions.length, reasons: omissions.questions },
          responses: { total: sourceResponses.length, included: responses.length, omitted: sourceResponses.length - responses.length, reasons: omissions.responses },
          qna: { total: sourceQna.length, included: qna.length, omitted: sourceQna.length - qna.length, reasons: omissions.qna },
        },
        truncation,
        text_length_unit: 'Unicode code points; JSON budget uses UTF-16 code units',
        answer_encoding: { choice: 'zero-based option indices', ranking: 'ordered zero-based option indices, highest priority first', rating: 'integer from 1 to 5' },
        selection: 'Source-order rows within explicit row and JSON budgets; not a random sample.',
        partial,
        no_included_evidence: responses.length === 0 && qna.length === 0,
        identity_fields_excluded: true,
        free_text_may_contain_self_disclosed_information: true,
      },
    };
  };

  let result = JSON.stringify(makePayload());
  // Final whole-object guard: metadata growth never causes broken JSON or an oversize
  // request. Questions are removed only after all referencing responses are removed.
  while (result.length > MAX_SUMMARY_INPUT_CHARS) {
    if (qna.length) { qna.pop(); omissions.qna.json_budget++; }
    else if (responses.length) { responses.pop(); omissions.responses.json_budget++; }
    else if (questions.length) { questions.pop(); omissions.questions.json_budget++; }
    else throw new Error('요약 메타데이터가 입력 한도를 초과했습니다.');
    result = JSON.stringify(makePayload());
  }
  return result;
}
