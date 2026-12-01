# Agora Supabase backend

## 구현 상태

`supabase/migrations/202612010001_agora.sql`은 Supabase PostgreSQL용 스키마, 권한 정책, 진행·응답·Q&A RPC를 구성한다. 전용 프로젝트 `YOUR_PROJECT_REF`에 두 마이그레이션과 AI Edge Function을 배포했다. 실제 Supabase 통합 검증 14개, 동시 응답 API 100건, private WebSocket 검증을 완료했다. 실행 조건과 한계는 [구현 및 검증 상태](implementation-status.md)와 `evidence/` 기록을 따른다. 실제 행사 전체 환경이나 100대 브라우저 연결을 시험했다는 의미는 아니다.

데이터 저장·사용자 인증·Realtime은 Supabase를 사용한다. OpenAI 호출은 별도의 `agora-ai` Edge Function을 통하며, 브라우저에 OpenAI 또는 Supabase service role 비밀키를 전달하지 않는다. AI 구현은 별도 마이그레이션/함수 담당 범위다.

## 실행 전 설정

1. 독립된 Supabase 프로젝트에 마이그레이션을 순서대로 적용한다.
2. 관리자에게 이메일/비밀번호 또는 OAuth 로그인을 제공하고, Auth에서 Anonymous Sign-Ins를 활성화한다. 참가자는 `signInAnonymously()`로 Auth 사용자 ID를 발급받는다.
3. 익명 계정 생성의 남용을 줄이도록 Supabase Auth의 CAPTCHA/Turnstile과 가입 속도 제한을 설정한다. RPC의 참가코드 제한은 사용자 ID별이며, 신규 익명 계정을 계속 만드는 공격의 전체 방어를 대신하지 않는다.
4. Realtime은 private channel을 사용한다. 전용 프로젝트에서는 Realtime의 **Allow public access**를 꺼 private 채널만 허용하는 구성을 권장한다.
5. 프론트엔드는 프로젝트 URL과 publishable/anon key만 사용한다. `service_role` 키는 브라우저 빌드에 포함하지 않는다.

Supabase 문서상 익명 Auth 사용자도 `authenticated` 역할을 사용한다. 따라서 역할 이름만으로 제작자를 판별하지 않고 JWT의 `is_anonymous=false`를 추가 확인한다. [Anonymous Sign-Ins](https://supabase.com/docs/guides/auth/auth-anonymous)

## 데이터 구조

| 테이블 | 역할 | 보존 정책 |
|---|---|---|
| `agora_decks` | 제작 콘텐츠·문항·채점 모드 | 소유자별 저장 |
| `agora_sessions` | 콘텐츠 실행 사본·진행 상태·마감시각 | 원본 콘텐츠 삭제 후에도 기록 유지 |
| `agora_participants` | 세션별 참여 ID·닉네임·Auth 연결 | 익명 Auth 계정 정리 시 결과 유지 |
| `agora_responses` | 문항별 원본 응답·서버 채점·응답시간 | 세션/문항/참여자 조합당 1건 |
| `agora_qna` | 질문·검토 상태·강조 여부 | 세션에 종속 |
| `agora_upvotes` | 질문별 참여자 공감 | 참여자당 0/1 toggle |
| `agora_rate_limits` | 사용자별 요청 횟수 | 고정 bucket 행 재사용 |

세션 개설 시 문항과 채점 모드를 복사한다. 이후 원본 콘텐츠를 수정하더라도 진행 중 세션의 정답이나 순서가 바뀌지 않는다. 새로 실행하면 새로운 session ID와 참가코드가 생성된다.

## API 계약

공개 작업 진입점은 다음 함수다.

```sql
public.agora_api(action text, payload jsonb default '{}') returns jsonb
```

모든 호출에 유효한 Supabase Auth JWT가 필요하다. 브라우저 예시:

```ts
const { data, error } = await supabase.rpc('agora_api', {
  action: 'snapshot',
  payload: { session_id: sessionId },
});
if (error) throw error;
if (data?.error) throw new Error(data.error.message);
```

**`error`와 `data.error`를 모두 검사해야 한다.** 잘못된 참가코드 같은 실패도 요청 제한 카운터에 남기기 위해 예상 가능한 업무 오류는 `{error:{code,message}}`로 반환한다. SQL 예외를 그대로 전파하면 해당 요청의 카운터 변경까지 rollback되기 때문이다. 인증 자체의 실패나 예기치 않은 DB 오류는 PostgREST 오류로 전달될 수 있다.

| action | payload | 응답·권한 |
|---|---|---|
| `list` | `{}` | 자신의 최근 콘텐츠·세션 각각 최대 100건 |
| `save_deck` | `{deck}` | 저장한 deck. 익명 사용자 불가 |
| `delete_deck` | `{id}` | `{ok:true}`. 소유자만 |
| `start_session` | `{deck_id}` | 새 세션 snapshot. 소유자만 |
| `join` | `{code,nickname}` | snapshot. 같은 Auth 사용자는 기존 참가 ID로 복귀 |
| `snapshot` | `{session_id}` | 해당 세션 진행자/참여자만 |
| `control` | `{session_id,command,index?,expected_revision?}` | snapshot. 진행자만 |
| `submit` | `{session_id,question_id,answer}` | snapshot. 참여자만 |
| `ask` | `{session_id,body,anonymous?}` | snapshot. 참여자만, 익명 기본값 true |
| `upvote` | `{session_id,question_id}` | snapshot. 공개 질문 공감 toggle |
| `moderate` | `{session_id,question_id,status?,highlighted?}` | snapshot. 진행자만 |
| `report` | `{session_id}` | `{session,participants,responses,qna}` 원본. 소유자만 |

### 문항 및 응답 형식

문항 공통 필드:

```ts
type Question = {
  id: string;
  type: 'poll' | 'quiz' | 'wordcloud' | 'open' | 'rating' | 'ranking';
  title: string;
  options: string[];
  correct: number[];
  seconds: number;
  points: number;
  multiple: boolean;
  explanation: string;
};
```

| 문항 | `answer` | 서버 검증 |
|---|---|---|
| poll / quiz | `[0,2]` 등 0부터 시작하는 보기 인덱스 | 범위·중복·단일/복수 선택 수 검증 |
| ranking | `[2,0,1]` 등 전체 보기를 순서대로 나열 | 모든 보기를 1회씩 포함 |
| rating | 정수 1–5 | 고정 5점 척도 |
| wordcloud | 문자열 | 공백 제외 1–80자 |
| open | 문자열 | 공백 제외 1–2000자 |

콘텐츠는 최대 100문항, 선택형 문항은 최대 12보기다. 초안 저장은 빈 문항 목록과 빈 질문/보기 텍스트를 허용하지만, 세션 개설 시에는 제목·보기·정답을 다시 엄격하게 검사한다. 문항 ID 중복, 보기 범위를 벗어난 정답, 비정수 제한시간/점수는 저장 단계에서도 거부한다. 퀴즈 시간은 5–240초, 다른 문항은 0–3600초이며 0초는 제한시간 없음이다.

응답은 최초 제출 후 불변이다. 동일 문항의 동일 응답을 다시 전송하면 성공한 현재 snapshot을 반환하며 중복 집계하지 않는다. 다른 답으로 재제출하면 오류를 반환한다. 이는 Slido의 일반 poll 응답 수정 기능을 그대로 제공한다는 뜻이 아니다.

### Snapshot

다음 키를 반환한다.

```ts
{
  id, code, title, mode, status, current_index, questions,
  question_started_at, deadline,
  answers_open, results_visible, correct_visible, locked, moderation,
  revision, is_host, participants, participant, answer_count,
  results, leaderboard, qna, server_now
}
```

- 로비에서 `current_index=-1`이고, 문항 진행 후 0부터 증가한다.
- `participant`는 해당 Auth 사용자의 참여 정보이며 진행자로만 입장한 경우 `null`이다.
- `participant.submitted`와 `answer`는 현재 문항 기준이다. 정답 공개 전에는 비진행자의 `correct`·`score` 키를 반환하지 않는다.
- 참여자의 `questions` 중 공개되지 않은 문항은 `correct:[]`, `explanation:''`로 반환한다. 서버에는 원본이 남는다.
- 참여자에게 반환하는 리더보드 역시 공개된 문항만 합산한다. 점수 증감으로 정답을 추측하는 우회 노출을 막는다.
- 진행자는 항상 현재 집계를 볼 수 있다. 참여자 집계는 `results_visible=true`일 때만 제공한다.
- Q&A는 공개/답변완료 질문과 본인이 작성한 질문만 참여자에게 제공한다. 진행자는 검토 중·숨김 질문까지 볼 수 있다. 익명 질문은 진행자에게도 이름을 `익명`으로 표시한다.
- snapshot의 Q&A는 인기순 최대 500개, 워드클라우드는 빈도순 최대 100개를 전달한다. 원본 export는 저장한 전체 데이터를 포함한다.

## 진행 명령

| 명령 | 동작 |
|---|---|
| `start` | 로비에서 첫 문항 시작 |
| `next` | question/results/leaderboard에서 다음 문항 시작 |
| `show_results` | 집계 공개. 진행 중이면 응답 수집은 계속 |
| `hide_results` | 참여자 집계 숨김 |
| `lock_answers` | 응답 수집 중단. 집계 공개 여부는 그대로 |
| `unlock_answers` | 정답 공개 전·마감 전이라면 수집 재개 |
| `reveal_answer` | 응답 잠금·집계 공개·해당 문항 정답/개인 채점 공개 |
| `leaderboard` | 해당 문항 채점을 공개하고 순위 화면으로 전환 |
| `toggle_lock` | 새로운 참여자의 입장 허용/차단. 기존 참여자 재접속은 허용 |
| `toggle_moderation` | 새 Q&A 질문의 검토 필요 여부 변경 |
| `end` | 세션 종료, 전체 정답·집계 공개, 새 응답·입장 차단 |

`next`의 선택적 `index`는 현재보다 뒤쪽 문항으로 이동할 때만 허용한다. 이미 채점된 문항을 이전 위치로 돌아가 재실행할 수 없다. 마지막 문항 이후 `next`는 오류를 반환하므로 순위 화면이나 종료 버튼을 사용한다. 종료한 세션을 재개하려면 새 세션을 만든다.

`show_results`, `lock_answers`, `reveal_answer`는 독립 제어를 제공한다. `reveal_answer`와 `leaderboard`는 정답을 노출하므로 동시에 응답 수집을 닫는다. 이후 다시 열 수 없다.

`deadline`은 서버 시각으로 저장한다. 제출 처리 시 잠금을 획득한 후의 서버 시각으로 마감 여부를 판정한다. 첫 snapshot 조회가 마감을 관찰하면 DB 상태를 `results`로 바꾸고 집계를 공개한다. 진행자가 브라우저 탭을 닫아도 마감 후 제출이 승인되지는 않는다. 별도 지속 실행 타이머 작업은 없다.

## 동시성·재접속

모든 세션 쓰기 작업은 `agora_sessions`의 같은 행에 `FOR UPDATE` 잠금을 얻는다. 문항 이동과 응답 수신, 공감 toggle, 참가자 생성이 충돌해도 한 작업씩 원자적으로 처리한다. DB unique 제약은 응답과 참여자 중복을 한 번 더 차단한다.

`revision`은 모든 상태·응답 변경 때 증가한다. 내부 `control_revision`은 진행 명령이나 타이머 전환에만 갱신한다. `control.expected_revision`이 마지막 진행상태 변경보다 오래되면 충돌 오류를 반환한다. 그 사이 단순히 참여자 응답이 추가된 경우에는 진행 명령을 불필요하게 거절하지 않는다.

네트워크 재접속은 현재 snapshot을 다시 읽어 복구한다. 익명 사용자가 브라우저 데이터를 삭제하거나 다른 기기로 옮기면 같은 Auth 사용자를 복원할 수 없다. Supabase 익명 Auth의 특성상 동일인 다중 기기 참가를 완전히 막는 구현이라고 주장하지 않는다. [Anonymous Sign-Ins](https://supabase.com/docs/guides/auth/auth-anonymous)

## 채점 및 집계

### Kahoot 방식 단일 선택

정답일 때 응답시간 500ms 미만은 설정한 최대 점수다. 그 외는 다음 식을 사용한다.

```text
round(points × (1 − elapsed_ms / (seconds × 1000) / 2))
```

오답은 0점이다. 시간·정답·점수는 브라우저가 전달하지 않고 서버에서 계산한다. 해당 규칙의 근거는 Kahoot 공식 [How points work](https://support.kahoot.com/hc/en-us/articles/115002303908-How-points-work)다. 네트워크 지연 보정이나 Kahoot의 비공개 전송 프로토콜을 재현했다는 뜻은 아니다.

**복수 정답은 전체 일치 시에만 정답으로 처리하는 Agora 규칙**이다. Kahoot의 여러 선택형 문항·부분점수 정책 전체와 동일하다고 표시하지 않는다.

### Slido 방식

정답당 1점, 정답 수가 같으면 **맞힌 문항의 총 응답시간**이 짧은 사람이 먼저다. `accuracy` 모드는 정답당 1점이며 시간으로 순위를 나누지 않는다. 같은 순위는 같은 `rank` 값을 반환하고 화면 배열은 닉네임·ID로 안정적으로 정렬한다.

Slido의 공식 [quiz 도움말](https://community.slido.com/interactive-poll-types-210/create-and-run-a-quiz-538)과 [동점 처리 설명](https://community.slido.com/community-q-a-7/can-there-be-a-tie-for-winners-in-a-quiz-993)은 정답 수와 밀리초 단위 응답속도를 기준으로 설명한다. 서버의 시간 측정 방식과 네트워크 보정은 자체 구현이다.

### 기타 집계

- 객관식 `counts`는 보기별 선택 인원이다. 복수선택 비율의 분모는 `answer_count`이므로 합계가 100%를 초과할 수 있다.
- 평점은 1–5 각 빈도와 산술평균을 반환한다.
- 순위는 N개 항목에 N…1점을 부여하고 항목별 합계를 응답자 수로 나눈다. [Slido ranking 도움말](https://community.slido.com/interactive-poll-types-210/create-and-run-a-ranking-poll-727)
- 워드클라우드는 Unicode NFC, 공백 정리, 대소문자 정규화 후 동일 문자열을 집계한다. 한국어 형태소 분석·동의어 병합·욕설 필터를 구현한 상태는 아니다.

## Q&A

상태는 `pending | published | answered | hidden`이다. Slido의 기각/보관 구분을 그대로 복제한 것이 아니라 개인 운영에 맞춰 숨김 상태로 합친 현재 구현이다. 같은 세션에서 강조하는 질문은 최대 1개다. 검토를 해제해도 기존 검토 중 질문을 자동 승인하지 않는다.

참여 이름은 참가자가 입력한 **닉네임**이며 실명 확인을 의미하지 않는다. 질문마다 `anonymous`를 선택하며 기본값은 true다. 익명 질문은 진행자 snapshot과 export에서 작성자 이름을 숨기고 export의 `participant_id`도 null로 반환한다. 일반 Auth 클라이언트에는 Q&A 작성자 매핑 열의 직접 SELECT 권한을 부여하지 않는다. 운영 DB의 관리자·서비스키까지 포함한 완전 비식별 저장을 뜻하지는 않는다. 한 참여자는 세션당 최대 20개 질문을 제출할 수 있다.

## 접근 통제

모든 앱 테이블에 RLS를 적용하고 일반 클라이언트의 직접 INSERT/UPDATE/DELETE 권한을 회수한다. 직접 SELECT는 소유자의 자료에만 허용한다. 참가자 읽기·쓰기에는 RPC가 필요하다. 다른 세션 ID, 문항 ID, 참가 ID를 전달해 권한을 바꿀 수 없다. API는 실제 참여자 ID를 `auth.uid()`에서 조회한다.

보조 SECURITY DEFINER 함수는 빈 `search_path`를 사용하고 클라이언트 EXECUTE 권한을 회수한다. `agora_api`와 Realtime 정책용 membership 판별 함수만 `authenticated` 역할에 공개한다.

### Realtime

채널: `agora:session:<session-uuid>`

이벤트: `changed`

Payload: `{session_id, revision}`

Supabase의 `realtime.send()`는 객체 payload에 메시지 UUID인 `id`를 추가할 수 있으므로 실제 수신 payload는 `{session_id, revision, id}`이며, 이 `id`는 응답 내용이 아닌 전송 메시지 식별자다.

```ts
await supabase.realtime.setAuth(session.access_token);
const channel = supabase
  .channel(`agora:session:${sessionId}`, { config: { private: true } })
  .on('broadcast', { event: 'changed' }, () => refreshSnapshot())
  .subscribe();
```

`realtime.messages`의 SELECT 정책은 소유자/참가자 membership을 확인한다. 참가자가 서버 이벤트를 사칭해 보내는 INSERT 정책은 추가하지 않는다. 데이터 변경은 DB의 `realtime.send()`로 알리고, 응답·정답·이름 자체는 broadcast하지 않는다. [Broadcast](https://supabase.com/docs/guides/realtime/broadcast), [Realtime Authorization](https://supabase.com/docs/guides/realtime/authorization)

Supabase는 채널 접근 권한을 연결 중 캐시할 수 있으므로, snapshot API는 매 호출에서 권한을 다시 검사한다. 빈번한 이벤트는 프론트에서 짧게 합쳐 갱신하고, 연결 복구 때 전체 snapshot을 다시 가져오는 것이 필요하다.

## 검증 범위와 남은 운영 확인

실제 Supabase 프로젝트에서 다음을 별도로 확인해야 한다.

- 소유자·다른 소유자·서로 다른 익명 참가자의 교차 세션 접근 차단
- 정답 공개 전 JSON payload와 리더보드에서 정답/점수 비노출
- 동시 중복 제출, 잠금/문항 전환 경쟁, 마감 후 제출 차단
- private channel 접속 및 무권한 수신/송신 차단
- Auth 만료·재연결 후 상태 복구
- 실패한 참가코드 시도에도 요청 횟수 누적
- 실제 행사 환경에서 동시 참여·burst 응답·DB/Realtime 사용량 측정

테이블의 1,000명 참가 제한은 방어용 상한이며, 1,000명 운영 성능을 검증했다는 의미가 아니다. 이 구현은 투표·퀴즈·Q&A 핵심 경로를 제공한다. Survey, 팀전, 참가자 Q&A 수정/철회, 세션 전체의 익명 강제 정책, Wordcloud 복수 응답, Slido의 전체 유료 통합 기능을 모두 제공하는 구현은 아니다.
