# Kahoot 벤치마킹 — Agora 구현 근거

확인일: 2026-12-01 (Asia/Seoul)

## 검증 범위

공식 도움말을 읽어 공개된 동작을 확인했다. 로그인한 서비스에서 게임을 생성하거나 실제 다중 기기 세션을 재현하지는 않았다. 따라서 아래의 ‘확인’은 **공식 문서 확인**을 의미한다. 서버 내부 구현, 비공개 API, DB 구조는 검증하지 않았다. Agora 구현 제안은 명시적으로 별도 표기한다. Reverse Engineering Anything 스킬 검색·적용은 부모 에이전트가 담당한다.

## 제품의 핵심 흐름

| 단계 | 공식 문서로 확인한 동작 | Agora 구현 제안 |
|---|---|---|
| 제작 | 대시보드 Create → Kahoot. 왼쪽 문항 목록에서 추가·순서 변경·복제·삭제. 정답 누락/길이 초과를 표시. [K1] | 하나의 편집기에서 문항 목록, 미리보기, 유형별 설정을 연결. 미완성 문항은 발행을 막고 오류 위치를 표시. |
| 세션 시작 | 콘텐츠 상세에서 Host live → 경험 선택 → 로비. PIN·QR·직접 링크 제공. 잠그지 않았다면 시작 후에도 참여 가능. [K2] | 콘텐츠와 실행 세션을 분리하여 같은 콘텐츠를 반복 사용. 로비 잠금 상태를 서버에서 검증. |
| 참여 | 웹/앱/QR/직접 링크로 입장. 일반 참가에는 계정이 필요하지 않지만 일부 세션은 식별/인증 설정 적용. PIN은 세션에 종속. [K3] | 휴대전화 브라우저에 코드와 닉네임 입력. 재접속용 참가자 식별자를 안전하게 보관. |
| 질문 | 호스트가 진행. 참여자 화면에 문제와 보기를 함께 보이게 할 수 있음. [K4] | 문제·보기·타이머를 휴대전화에서 읽을 수 있는 레이아웃을 기본값으로 설정. |
| 답변 결과 | 모든 참가자가 제출하거나 타이머가 끝나면 선택 분포와 정답 결과 표시. 이후 상위 5명 순위. 마지막에는 시상대. [K5] | 응답 수집과 정답 공개를 서로 다른 서버 상태로 관리. 발표 화면에서 설명을 위한 일시 정지 가능. |
| 종료·재사용 | 결과 분석, 다시 실행, 콘텐츠 복제가 가능. [K9,K10] | 종료된 실행 기록은 고정하고 다음 실행은 새 session ID 사용. |

## 기능 비교·우선순위

P0는 최초 실사용에 필요한 구현 항목, P1은 구현 여건을 확인하여 연결할 확장 항목이다. 어느 항목도 현재 Agora에서 구현되었다는 뜻은 아니다.

| 항목 | Kahoot 확인 | Agora 구현·검수 기준 | 우선순위 |
|---|---|---|---|
| 객관식/OX | Quiz, True/False 지원. 객관식은 2–6개 보기, 5–240초, 무배점·일반·두 배 배점. 일부 한도는 플랜 종속. [K6] | 최소 2개 보기와 정답 검증. 문항별 시간·배점 저장. 진행 중 변경은 해당 실행의 답안과 충돌하지 않도록 차단. | P0 |
| 복수선택 | 선택 후 Submit 버튼으로 확정. 오답을 함께 선택하면 0점. [K7] | 미선택/중복 제출 방지. 채점 규칙을 문항에 명시. Kahoot와 배점 숫자 완전 동일이라고 주장하지 않음. | P1 |
| 주관식/순서/수치/이미지 | Type Answer, Puzzle, Slider, Pin answer. [K6] | 최초 확장 시 각각 별도 응답 검증기를 사용. 정규화 규칙·순서 동치·수치 허용오차·정답 영역을 저장. | P1 |
| 의견 수집 | Poll, Word cloud, Brainstorm, Drop pin, Open-ended, Scale, NPS 및 설명 슬라이드. [K6] | 투표·워드클라우드·척도는 공통 세션 엔진 위의 독립 문항 유형으로 제공. | P0/P1 |
| 속도 채점 | 정답 속도에 따라 감점. 0.5초 미만은 최대 점수. streak 자체는 추가점수 없음. [K8] | 서버가 시작 시각·수신 시각·마감 시각으로 점수 계산. 정답 키는 공개 전 참가자에게 보내지 않음. | P0 |
| Accuracy 경험 | 정답 1점, 속도 무관, 두 배 배점 미적용. 무배점 존중, 무제한 응답시간 선택 가능. [K11] | 교육용 ‘정확도 중심’ 모드 제공. 일반 속도 모드와 명시적으로 분리. | P0 |
| 순위·시상대 | Classic은 문항 간 순위, 최종 상위 3명 시상대. Professional/Lecture는 호스트가 공개 여부 제어. [K4,K12] | 이름·점수·순위 변화를 발표 화면에 표시. 동점 처리 기준을 명시. | P0 |
| 팀 | 팀당 공용 기기 또는 개인 기기 방식. 공용 기기는 팀 대표 응답과 5초 토의시간. [K13] | 개인 모드 완성 후 팀 선택·팀별 평균점수·토의 상태를 구현. | P1 |
| 진행 설정 | 문항/보기 무작위, 자동진행, 닉네임 생성, 입장 잠금, 두 단계 입장, 음량·전체화면. [K14] | 코드 입장·닉네임·잠금·전체화면·수동 진행을 우선. 무작위 보기에는 안정된 option ID 사용. | P0/P1 |
| 결과 | Summary, Participants, Questions, Feedback. 정답률·미응답·최종점수·문항별 분석. [K9] | 실제 응답에서 참여율·정답률·평균응답시간 계산. 필터와 원자료 다운로드 제공. | P0 |
| 내보내기 | XLSX/Google Drive. 원자료는 참가자×문항별 응답·정오·점수·응답시간. [K15] | 최초 CSV부터 정확하게 제공하고 XLSX를 후속 확장. 샘플과 실제 결과를 혼동하지 않도록 명시. | P0 |
| AI | 주제·PDF·URL·슬라이드에서 문항 생성, 생성물 검토 권고. [K16] | OpenAI 서버 호출 → 구조 검증 → 사용자가 수정/선택 → 저장. 자동 생성 즉시 공개는 하지 않음. | P0 |
| 복제 | Library/Discover의 Duplicate로 편집 가능한 사본 생성. [K10] | 내 콘텐츠 복제 시 질문·설정만 복제, 기존 응답·참가자·PIN은 포함하지 않음. | P0 |

## 채점 재현 명세

공식 일반 단일선택 채점 식 [K8]:

```text
정답이고 응답시간 < 0.5초: maximumPoints
정답이고 그 외: round((1 - responseTime / questionTime / 2) * maximumPoints)
오답: 0
```

30초·1000점 문항에 2초 응답이면 967점이다. streak는 격려 표시에 활용할 수 있으나 점수는 추가하지 않는다. Agora에서는 타임아웃 이후 도착한 응답을 거절하고, `UNIQUE(session_id, question_id, participant_id)` 등으로 이중 채점을 막아야 한다. 서버 지연 보정 정책은 Kahoot 비공개 구현을 추정하지 않고 Agora 규칙으로 정의해야 한다.

## 공식 문서의 충돌 — 미확정 사항

1. **재접속**: 최신 Host live/Join 가이드는 기존 닉네임으로 Resume하여 점수를 유지하도록 안내한다. Team 가이드는 같은 닉네임·점수 복원이 불가능하다고 쓴다. Connectivity 가이드는 자동 복구만 권하고 새로고침 시 0점이라고 쓴다. 모드/구현 전환/문서 갱신 차이인지 확인하지 못했다. Agora는 재접속 토큰과 서버 스냅샷 복구를 자체 기능으로 명시적으로 구현하고 테스트한다. [K2,K3,K13,K17]
2. **복수선택 배점**: 11/29 일반 점수문서는 정답당 최대 500점(두 배 1000점), 11/18 복수선택 문서는 최대 1000점(두 배 2000점)을 안내한다. 두 문서 모두 오답 혼합 시 0점. 실서비스 검증 없이 정확한 복수선택 배점 복제라고 쓰면 안 된다. [K7,K8]
3. **Brainstorm 배점**: 문항유형과 일반 점수문서의 설명이 서로 다르다. Agora의 최초 퀴즈 점수 검증에서 제외하고 독자 규칙을 확정한 후 도입하는 편이 안전하다. [K6,K8]
4. **streak**: 보고서 열 설명에 과거 Answer Streak Bonus 명칭이 남아 있지만 현재 점수문서는 bonus 없음으로 명시한다. [K8,K15]

## Agora 상태·데이터 설계 제안 (추론)

- 상태: `draft → lobby → question_preview → answering → results → leaderboard → next question / podium → ended`.
- 모든 상태전환은 호스트 권한과 session version을 서버에서 검사. 클라이언트는 표시를 담당.
- `question_started_at`, `question_deadline`, `current_question_id`, `state_version`을 영속화. Realtime 이벤트 누락 시 DB 스냅샷으로 복구.
- 참여자에게 공개 가능한 문항/보기와 호스트 전용 정답 키를 분리. RLS로 소유자·세션·참가자 경계를 강제.
- 제출은 idempotency key와 유일성 제약을 사용. 서버가 계산한 점수만 DB에 저장.
- 서버 마감과 호스트 ‘다음’ 클릭의 경쟁 조건을 트랜잭션/잠금으로 처리. 두 개 호스트 탭에서 동시 진행해도 문항을 건너뛰지 않게 검증.
- AI 생성과 일반 세션 진행을 분리하여 API 오류가 투표·퀴즈를 중단시키지 않게 함.

## 실사용 승인에 필요한 acceptance criteria (자체 설계)

1. 관리자 로그인 → 콘텐츠 작성 → 저장 → 재진입해 동일 문항 확인.
2. 새 세션 PIN/QR로 서로 다른 브라우저 참가. 결과는 같은 서버 세션에 저장.
3. 로비 잠금 후 신규 참가 거절, 기존 참가자 재접속 허용.
4. 화면 새로고침/네트워크 단절 후 동일 참가자·응답·점수 복구.
5. 투표/정답 제출 연타·재전송에도 응답과 점수가 한 번만 반영.
6. 참가자가 호스트 상태전환, 다른 세션 데이터, 공개 전 정답에 접근하지 못함.
7. 퀴즈 타이머 시작·마감·전체 응답 완료 시 화면 상태가 일치.
8. 0.49초, 0.5초, 2초/30초, 마감 직전, 마감 후의 채점 경계 검증.
9. 결과 화면과 CSV의 응답 수·정답 수·최종점수가 DB 원자료와 일치.
10. 같은 콘텐츠를 다시 진행해도 이전 결과가 유지되고 새 실행의 점수는 0에서 시작.
11. OpenAI 실패/속도제한 시 편집 가능한 오류를 보이고 기본 퀴즈는 정상 진행.
12. 목표 동시접속 부하는 실제 다중 클라이언트로 확인한 측정값만 보고. 로컬 단일 브라우저 테스트로 100명 수용을 주장하지 않음.

## 출처와 검색 reference ID

부모 에이전트가 최종 답변에 인용하려면 해당 URL 또는 reference ID를 직접 open/search 해야 한다.

| ID | 공식 자료 | URL | Retrieval reference |
|---|---|---|---|
| K1 | How to make a kahoot | https://support.kahoot.com/hc/en-us/articles/115002884788-How-to-make-a-kahoot | turn655573687view1 |
| K2 | How to host a live kahoot | https://support.kahoot.com/hc/en-us/articles/360039422694-How-to-host-a-live-kahoot | turn479265622view1 |
| K3 | How to join a Kahoot game | https://support.kahoot.com/hc/en-us/articles/360039890713-Kahoot-join-How-to-join-a-Kahoot-game | turn888897909search1 |
| K4 | Questions on participants screens | https://support.kahoot.com/hc/en-us/articles/115003197928-How-to-enable-See-questions-on-participant-s-screen-in-Kahoot-live-games | turn479265622view3 |
| K5 | Tips for hosting a live game | https://support.kahoot.com/hc/en-us/articles/360039900153-Tips-for-hosting-a-live-game | turn655573687view0 |
| K6 | Kahoot question types | https://support.kahoot.com/hc/en-us/articles/115002308428-Kahoot-question-types | turn479265622view0 |
| K7 | Multiple answers | https://support.kahoot.com/hc/en-us/articles/360055064374-How-to-let-Kahoot-participants-choose-more-than-one-answer | turn243858895view0 |
| K8 | How points work | https://support.kahoot.com/hc/en-us/articles/115002303908-How-points-work | turn888897909search0 |
| K9 | Quiz reports | https://support.kahoot.com/hc/en-us/articles/360035063054-Kahoot-quiz-reports | turn479265622view2 |
| K10 | Duplicate kahoots | https://support.kahoot.com/hc/en-us/articles/115000472987-How-to-duplicate-kahoots | turn708130366search0 |
| K11 | Accuracy experience | https://support.kahoot.com/hc/en-us/articles/39818967108627-Accuracy-experience-How-to-host-a-kahoot | turn243858895search8 |
| K12 | Event quiz playbook | https://support.kahoot.com/hc/en-us/articles/42321615442707--Playbook-Use-Kahoot-for-an-event-where-you-can-test-the-knowledge-of-your-audience-while-keeping-them-active-and-engaged-with-quiz-questions-and-points-adding-a-competitive-element-to-your-event | turn243858895search7 |
| K13 | Team experience | https://support.kahoot.com/hc/en-us/articles/4408679135891-Team-experience-How-to-play-kahoot-in-groups | turn479265622view4 |
| K14 | Live game settings | https://support.kahoot.com/hc/en-us/articles/115016055107-Live-game-settings | turn888897909search6 |
| K15 | Spreadsheet reports | https://support.kahoot.com/hc/en-us/articles/360035547493-How-to-download-and-use-spreadsheet-reports | turn888897909search3 |
| K16 | AI tools | https://support.kahoot.com/hc/en-us/articles/17152945038355-How-to-use-Kahoot-AI-tools | turn243858895view1 |
| K17 | Connectivity | https://support.kahoot.com/hc/en-us/articles/115003198708-How-to-avoid-connectivity-issues | turn888897909search4 |
