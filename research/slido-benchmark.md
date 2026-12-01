# Slido 기능·운영 흐름 벤치마킹

검토일: 2026-12-01 (Asia/Seoul). 목적: Agora의 행동 명세와 검수 기준 도출.

## 조사 범위와 증거 수준

- **문서 확인:** Slido 공식 도움말·제품 페이지·직원 답변을 확인했다. 아래 기능 사실의 근거는 이 문서들이다.
- **직접 조작:** 로그인한 제작자 계정·유료 기능·실제 다중 기기 세션은 조작하지 않았다. 화면 캡처를 직접 수집한 시각적 복제 검증도 수행하지 않았다.
- **추론/자체 설계:** 아래 DB 상태·권한·네트워크·검수 기준은 관찰된 제품 행동을 구현하기 위한 Agora의 독립 설계다. Slido의 내부 코드·비공개 API·통신 프로토콜이라고 주장하지 않는다.
- 요청된 Reverse Engineering Anything 스킬은 루트에서 탐색 중이다. 이 조사만으로 해당 스킬 적용 완료라고 표시하면 안 된다.

## 핵심 발견

1. Slido는 실시간 투표뿐 아니라 **Q&A를 운영하는 진행 도구**다. 질문 검토, 공개, 강조, 답변 완료, 보관의 구분이 중요하다.
2. **응답 잠금, 결과 공개, 정답 공개는 별개의 동작**이다. 이를 단일 상태로 묶으면 진행자가 원하는 순서로 진행하기 어렵다.
3. 최신 공식 도움말은 기본 poll을 **6종**으로 제시한다. 객관식·평점·워드클라우드·주관식·순위·Ideas이며, quiz와 survey는 추가 구조다. 제품 소개 페이지의 5종 설명보다 2026-06-30 갱신 도움말이 구체적이다. [S01]
4. Slido quiz는 **정답 개수 우선, 동점이면 응답속도**로 순위를 정한다. Kahoot식 속도 가중 점수와 같은 규칙으로 설명하면 안 된다. [S03, S15]
5. Slido quiz는 개별 참여·진행자 통제 방식이며, 자체 팀 경쟁과 비동기 quiz는 현재 도움말상 지원하지 않는다. Agora에서 제공하면 자체 확장으로 표시한다. [S03]
6. Ideas에는 emoji 반응과 AI 군집화·되돌리기·수동 재분류가 있다. “AI 의견 분류” 자체는 이미 Slido의 기능이므로 단독 차별화 주장에 주의한다. [S11]

## 역할별 흐름

| 역할 | 문서에서 확인한 흐름 | Agora 설계 반영 |
|---|---|---|
| 제작자 | 계정 로그인 → slido 생성 → interaction 유형 추가 → 질문·선택지·설정 입력 → 자동 저장 → 참여자 보기로 테스트 [S01, S02] | 세션 라이브러리와 활동 편집기를 구분. 저장 상태 표시, 테스트와 운영 데이터 분리 |
| 진행자 | 활동 목록에서 시작 → 응답 수 확인 → Lock voting → Hide/Show results → 퀴즈라면 Reveal answer → 다음 문항 [S01, S03] | 진행 패널에서 독립 제어. 제한시간과 서버 마감시각 일치 |
| 발표 화면 | 전체화면으로 질문·집계·QR·참가코드 표시. 발표 화면에서도 제어 가능 [S04] | 읽기 전용 공개 표시 URL과 진행자 제어 권한 분리 |
| 참여자 | 코드·직접 링크·QR로 입장. 투표 응답, Q&A 작성·공감. 퀴즈 시작 시 이름 입력 [S03, S04] | 모바일 우선, 비회원 입장, 세션 안에서 활동 자동 전환 |
| 종료 후 운영자 | Analytics에서 전체/참여자별 결과·Q&A·리더보드 export, 세션/문항 복제 [S12, S13] | 세션별 결과 보존. 복제 시 응답·참여자 데이터 초기화 |

## 기능별 parity matrix

아래 ‘기준’은 구현 요구이며 구현 완료 여부는 아니다.

| ID | 기능 | Slido에서 확인한 행동 | Agora 구현 기준 | 근거 |
|---|---|---|---|---|
| SLD-01 | 참여 | 참가코드, 직접 링크, QR. 코드는 행사 날짜에 제약, 링크/QR는 행사 날짜 외 사전 질문 수집에도 사용 | QR와 링크는 동일 세션을 가리킴. 코드 활성 정책은 별도 정의 | S04 |
| SLD-02 | 진행 제어 | 한 방에서 개별 poll은 하나씩 활성. survey는 여러 질문을 함께 제공 | `active_activity_id`로 단일 진행 대상 지정, survey는 문항 집합 | S01, S14 |
| SLD-03 | 객관식 | 단일/복수 응답, 결과 숨김, 정답 표시 가능. 결과 기본 정렬은 인기순, 비율 표시 | 단일/복수 검증, 개수/비율, 원순서/빈도순 선택 | S05 |
| SLD-04 | 복수응답 비율 | 분모는 선택 수가 아닌 응답자 수이므로 합계 100% 초과 가능 | 항목 선택 인원 / 유효 응답자 수 ×100, 분모 명시 | S05 |
| SLD-05 | 평점 | 기본 1–5, 최댓값 2–10, 양끝 레이블, 별/emoji, 결과 평균 | 척도 저장, 범위 검증, 빈도 분포+평균 | S06 |
| SLD-06 | 순위 | 항목 선택 후 drag/drop. 필요한 선택 수와 무작위 순서 설정 | 키보드 이동 대안, 중복/누락 검증, 순위 값 서버 집계 | S07 |
| SLD-07 | 순위 계산 | 3개를 순위화하면 3·2·1점, 미선택 0점. 합계를 참여자 수로 나눈 평균 | 예시 X=7/3, Y=8/3, Z=3/3 재현 | S07 |
| SLD-08 | 워드클라우드 | 반복 빈도에 따라 크기 변화. 한 줄이 하나의 entry. 여러 응답 허용, 길이 제한, profanity filter, 삭제 관리 | 원문과 정규화값 보존. 한국어 Unicode NFC 정규화, 집계 빈도 명시, 관리자 숨김 | S08 |
| SLD-09 | 주관식 | 복수 응답, 응답자 표시 선택. 최신 종합 도움말에는 응답 최대 10,000자 | 입력 제한 명시, 이름 노출 정책 준수 | S01, S16 |
| SLD-10 | Q&A | 익명 또는 이름, 공감, 인기순/최신순, 강조, 답변 완료·보관, 진행자 답변 | 질문 상태와 강조 여부 분리, 공감 toggle, 공개 질문만 참여자 노출 | S09 |
| SLD-11 | 질문 검토 | 대기→승인/기각. 기각은 보관에서 복구. 작성자는 검토 대기 표시. 승인 후 5분 편집 가능, 편집 시 재검토 | 검토 상태 서버 판정, 본인 대기 질문만 열람, 수정은 재승인 | S10 |
| SLD-12 | 익명성 | 기본 익명/항상 익명/기본 이름/항상 이름의 4정책. quiz는 이름 필수 예외 | 응답별 공개 이름/비공개 식별자 분리, 익명 export에서 이름 누출 금지 | S17 |
| SLD-13 | 퀴즈 제작 | 최소 2선택지, 최소 1정답. 복수 정답이면 모두 맞춰야 정답. 기본 20초, 타이머 변경/제거 | 정답·기간 검증. 타이머 설정은 문항별 | S03 |
| SLD-14 | 퀴즈 진행 | 이름 등록 대기실→문항 시작→응답 잠금/집계→정답 공개→다음. 타이머 종료 시 잠금·집계 자동 | 서버 기준 시작·마감, 중복 응답 방지, 늦은 응답 거절 | S03 |
| SLD-15 | 퀴즈 순위 | 정답 수·응답속도. 발표 화면 top 5, 개인 기기에는 본인 순위. 중간 리더보드도 가능 | Slido형 점수 모드와 Kahoot형 모드 별도 설정 | S03, S15 |
| SLD-16 | Survey | 여러 poll 동시 노출, 필수 문항, 직접 링크, 발표 시 결과는 문항별 선택 | 문항 묶음과 응답 제출 단위 정의, 필수 검증 | S18 |
| SLD-17 | Ideas | 여러 아이디어, emoji 반응, 인기/최신순, AI 군집·undo·이동. 현재 도움말 한도 200개 | 자체 아이디어 보드, 서버 OpenAI 분석, 원본 삭제 없이 분류 결과 저장 | S11 |
| SLD-18 | 결과 저장 | Q&A 상태·공감·레이블·익명 식별자, poll 결과/참여자별 결과, 파일 export | UTF-8 CSV 우선. aggregate와 raw export 구분, formula injection 방지 | S12 |
| SLD-19 | 재사용 | 세션 설정·문항 복제, 응답·질문·분석·co-host는 복제 안 함 | 복제는 새로운 session_id와 참가코드, 원본 응답 불변 | S13 |
| SLD-20 | 리허설 | 참여자 모드로 테스트하고 결과 reset | 운영 기록을 지우는 reset 대신 테스트 실행 별도 제공 권장 | S01, S02 |

## 독립적인 구현 상태 설계

아래 명세는 Slido 내부 구현의 주장 없이 Agora가 위 행동을 안정적으로 지원하기 위한 설계다.

- `session.status`: draft / lobby / live / ended.
- `session.active_activity_id`: 현재 참여자에게 보이는 활동. Q&A 수집 여부는 별도 설정 가능.
- `activity.status`: draft / open / locked / ended.
- `activity.results_visible`: 응답 수집 여부와 독립.
- `activity.answer_revealed`: 퀴즈 정답은 이 값이 참이 되기 전까지 참여자 응답/API payload에서 제외.
- `question.status`: pending / live / answered / rejected / archived; `highlighted` 별도.
- `quiz_run`: 참가자·문항·응답·서버 시간·점수 기록. 콘텐츠와 실행 기록을 분리해 복제·재실행을 지원.
- 익명 participant도 재접속과 중복 응답 방지용 서버 식별자가 필요하다. “이름을 받지 않음”과 “운영자가 개인 이름을 알 수 없음”의 정책을 UI에 명확히 표현.
- 서버 원본 DB가 상태 기준. Realtime은 변경 알림/갱신 용도이며, 재접속 시 현재 스냅샷을 다시 읽음.
- 개인용 구현에서 익명 참여자가 브라우저/기기를 바꿔 재입장하는 행위를 완전히 방지했다고 주장하지 말 것. 이를 방지하려면 인증/초대 검증이 별도로 필요하다.

## 구현 검수 시나리오

1. 관리자·발표화면·서로 다른 참여자 2명으로 같은 세션에 입장한다. QR와 코드가 같은 세션으로 연결되는지 확인한다.
2. 객관식이 open+hidden인 동안 서로 다른 답을 제출한다. 진행자는 집계, 참여자와 발표화면은 결과 숨김을 확인한다.
3. 진행자가 results_visible만 바꾸면 결과가 나타나고, lock만 적용하면 새 응답은 서버에서 거부된다.
4. 복수선택에서 참가자 2명이 모두 A와 B를 선택하면 A=100%, B=100%를 표시한다.
5. 순위 예시 3명의 순서 (X,Y,Z), (Y,X,Z), (Y,X,Z)에 대해 평균 X=2.33, Y=2.67, Z=1.00을 확인한다.
6. moderation=on일 때 참여자 A의 대기 질문은 A와 진행자에게만 보이고 B에게 보이지 않는다. 승인 후 B에게 보인다.
7. 같은 질문 공감을 반복 toggle해도 사용자별 최종 공감은 0/1이며 다른 사용자 공감은 사라지지 않는다.
8. 답변 완료·기각·보관이 export에서 각각 구분된다. 강조는 단지 화면 상태이며 원문이나 질문 상태를 지우지 않는다.
9. 20초 퀴즈에서 정답은 공개 전 네트워크 응답에도 포함되지 않는다. 만료 이후 요청, 변조된 점수, 다른 문항 응답은 거절된다.
10. 복수 정답 문제에서 일부만 정답인 선택은 Slido형 채점 모드에서 0점이다.
11. Slido형 순위에서 정답 2개/응답시간 30초는 정답 1개/응답시간 1초보다 높다. 같은 정답 개수는 더 짧은 시간 우선.
12. 참여자 새로고침 후 이미 제출한 답과 현재 진행 상태가 복구되고, 동일 제출 재시도가 중복 집계되지 않는다.
13. 새로 복제된 세션에는 문항·설정만 있으며 기존 질문/응답/점수는 없고 원본 데이터는 남는다.
14. CSV export의 이름·텍스트에 쉼표·줄바꿈·따옴표·수식 접두사가 있어도 손상이나 수식 실행을 방지한다.
15. AI 군집화 실패 시 기존 의견·질문·실시간 진행에 영향이 없다. AI 분류는 undo 가능하며 원본 텍스트를 바꾸지 않는다.

## 중요한 문서 차이·미검증 항목

- 제품 개요의 poll 5종과 최신 도움말의 6종이 다르다. Ideas를 별도로 누락하지 않아야 한다.
- 일부 오래된 개별 설명은 주관식 길이 제한 없음을 언급하지만 최신 종합 도움말은 10,000자라고 명시한다. Agora에서는 자체 상한을 정의하고 Slido 동일 상한이라고 과장하지 않는다.
- 응답 재연결 프로토콜, 네트워크 지연 보정, 동시접속 SLA, 내부 DB 설계는 공식 도움말만으로 확인되지 않았다.
- “완전 익명”, “무제한”, “부정참여 완전 방지”는 제품 문구를 그대로 복제할 대상이 아니다. 실제 권한·로그·기기 정책을 기준으로 주장해야 한다.
- 외부 앱(PowerPoint/Google Slides/Teams/Zoom/Webex) 통합은 별도 parity 범위다. 웹앱의 발표화면만 구현하고 통합 완료로 표시하면 안 된다.
- 프로토콜 분석·유료 계정 실측·실제 다중 디바이스 UX 검증을 수행하지 않았으므로 현재 증거 수준은 **공식 문서 기반 행동 명세**다.

## 근거 목록

각 출처는 원문 전체를 복제하지 않고 핵심 행동만 요약했다. 루트가 최종 답변에서 citation reference를 쓰려면 해당 URL을 직접 open/search해야 한다.

| ID | 공식 출처 | 최신 표시일/비고 | 검색 reference |
|---|---|---|---|
| S01 | [All about live polls](https://community.slido.com/poll-creation-editing-211/all-about-live-polls-400) | 2026-06-30 | turn426222537view2 |
| S02 | [Create a poll, quiz, or survey](https://community.slido.com/poll-creation-editing-211/create-a-poll-quiz-or-survey-414) | 2026-03-06 | turn467470668search1 |
| S03 | [Create and run a quiz](https://community.slido.com/interactive-poll-types-210/create-and-run-a-quiz-538) | 2026-03-26 | turn992551877view0 |
| S04 | [How to join Slido as a participant](https://community.slido.com/slido-fundamentals-205/how-to-join-slido-as-a-participant-472) | 2026-03-03 | turn992551877view3 |
| S05 | [Create and run a multiple choice poll](https://community.slido.com/interactive-poll-types-210/create-and-run-a-multiple-choice-poll-854) | 2026-04-15 | turn943376655view1 |
| S06 | [Create and run a rating poll](https://community.slido.com/interactive-poll-types-210/create-and-run-a-rating-poll-855) | 2026-03-09 | turn958879831search0 |
| S07 | [Create and run a ranking poll](https://community.slido.com/interactive-poll-types-210/create-and-run-a-ranking-poll-727) | 2026-03-09 | turn151303679search0 |
| S08 | [Create and run a word cloud](https://community.slido.com/interactive-poll-types-210/create-and-run-a-word-cloud-418) | 2026-03-09 | turn943376655view2 |
| S09 | [Run a Q&A session](https://community.slido.com/live-q-a-management-216/run-a-q-a-session-404) | 2026-03-09 | turn426222537view0 |
| S10 | [Use Moderation and manage audience questions](https://community.slido.com/q-a-settings-222/use-moderation-and-manage-audience-questions-477) | 2026-03-06 | turn943376655view0 |
| S11 | [Create and run an ideas poll](https://community.slido.com/interactive-poll-types-210/create-and-run-an-ideas-poll-8010) | 2026-09-18 | turn943376655view3 |
| S12 | [Export your poll results and Q&A questions](https://community.slido.com/analytics-data-exports-230/export-your-poll-results-and-q-a-questions-532) | 조회 2026-12-01 | turn151303679search2 |
| S13 | [Duplicate your slido](https://community.slido.com/duplicate-transfer-or-delete-a-slido-227/duplicate-your-slido-447) | 2026-03-10 | turn992551877view2 |
| S14 | [How can I activate polls in Multiple Rooms at the same time?](https://community.slido.com/community-q-a-7/how-can-i-activate-polls-in-multiple-rooms-at-the-same-time-7918) | 직원 답변, 2026-04 | turn490576812search2 |
| S15 | [Can there be a tie for winners in a quiz?](https://community.slido.com/community-q-a-7/can-there-be-a-tie-for-winners-in-a-quiz-993) | Verified for 2026 | turn958879831search6 |
| S16 | [Create and run an open text poll](https://community.slido.com/interactive-poll-types-210/create-and-run-an-open-text-poll-885) | 조회 2026-12-01 | turn958879831search18 |
| S17 | [Participant Privacy: Choose anonymous or named participation](https://community.slido.com/security-privacy-essentials-224/participant-privacy-choose-anonymous-or-named-participation-1609) | 조회 2026-12-01 | turn467470668search7 |
| S18 | [Create and run a survey](https://community.slido.com/interactive-poll-types-210/create-and-run-a-survey-405) | 2026-03-09 | turn958879831search2 |
