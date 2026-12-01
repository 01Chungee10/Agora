# Agora: REA 기반 공개 참가 클라이언트 분석

조사일: 2026-12-01, 약 23:11~23:20 KST. 분석자: `rea_inspection`.

## 범위와 결론

설치된 **Reverse Engineer Anything (REA) 6.4.0** CLI와 `reverse-engineer-anything` 스킬 v37을 실제 사용했다. Slido와 Kahoot의 **공개 참가 진입 페이지 HTML 및 해당 페이지가 참조하는 초기 JavaScript 일부**를 내려받아 정적으로 분석했다. 로그인, 계정 생성, 비공개 API 탐색, 이벤트 참가, 응답 제출, 브라우저 실행 또는 서버 접근은 수행하지 않았다.

이번 작업은 선택한 배포 파일에 대한 정적 분석이다. 두 제품의 서버 내부를 복원하거나 모든 기능을 동일하게 재현했다는 의미는 아니다. REA의 application/semantic graph는 모두 **partial**이며, 완료된 summary/item view가 부모 분석 범위를 complete로 바꾸지 않는다.

핵심 설계 시사점은 다음과 같다.

- Slido의 공개 코드에서 `SimplePoll`·`Quiz`·`Survey` 구분, 활성 질문과 순서, `showResults`와 `votingLocked`의 별도 상태가 확인된다. Agora의 문항 유형과 진행 상태를 분리하는 설계를 뒷받침한다.
- Kahoot의 공개 코드에는 PIN 입력·게임 예약 조회 단계, 재연결 및 사용자에게 복구 정보를 요청하는 별도 상태, `relogin`과 `pin-recovery` 관련 코드가 있다. 재접속 설계를 별도로 다뤄야 한다는 근거다. 모든 요금제·모드에서 복구가 성공한다는 증거는 아니다.
- 앱 코드에 표시된 통신 수단이나 저장소 이름은 해당 코드가 배포되었다는 관찰이다. 실제 선택된 전송 방식, 사용자의 저장 값, 서버 검증 규칙은 관찰하지 않았다.
- Agora는 코드·프로토콜을 복사하지 않고, 확인한 상태 구분과 공식 문서상의 사용자 동작을 자체 Supabase 데이터 모델과 RPC로 구현한다.

## 실행한 스킬과 명령

읽은 지침:

- `~/.agents/skills/reverse-engineer-anything/SKILL.md`
- 같은 스킬의 `references/javascript-applications.md`
- 같은 스킬의 `references/runtime-observation.md`

실제 CLI의 `--help`로 옵션을 확인하고 아래 분석을 서비스별 한 번씩 실행했다. `--format json --full-output`은 해당 설치 버전의 실제 옵션이다.

```sh
rea analyze-javascript-application <slido-captured-directory> \
  --max-heap-mb 768 --analysis-timeout-ms 60000 --format json --full-output

rea analyze-javascript-application <kahoot-captured-directory> \
  --max-heap-mb 1536 --analysis-timeout-ms 60000 --format json --full-output

rea inspect-analysis-view <summary-request.json> --format json --full-output
rea inspect-analysis-view <modules-request.json> --format json --full-output
rea inspect-analysis-view <selected-module-request.json> --format json --full-output
```

각 전체 Evidence를 파일로 먼저 저장했다. 이후 같은 분석 결과를 inline Evidence로 전달하여 summary, 첫 module page, 선택한 asset item을 읽었다. 예산 제약이 나타난 생산자 분석은 재실행하지 않았다. 네이티브 분석 세션이나 브라우저 프로세스는 열지 않았다.

## 증거 식별자

| 서비스 | 분석 | Evidence ID |
|---|---|---|
| Slido | 전체 정적 분석 | `ev_282e307e583fb6b32dc2d2792ee9d876b5407d61fdd27aa568a6b06580fb92af` |
| Slido | summary view | `ev_5bedc423dd900150373e72b152690a0150f02037f72fd2e46a3997264cbf2680` |
| Slido | 선택한 index asset view | `ev_ed478991eb46312c16c43a761c406af9bb2af003792790c20dfd63d39e700806` |
| Kahoot | 전체 정적 분석 | `ev_26ec9145599b2658735e101c51ea7b75befd10f2ad6d5fddb7c87dd674cf686d` |
| Kahoot | summary view | `ev_f7e76395dea4dc662b9c3fb660585d81dc7a03df8998d0643b9cf76a1c49adc3` |
| Kahoot | 선택한 controller asset view | `ev_518134480323ab65a14403c2e706b42e36c912c4576e892c8fb5972f1a63db07` |

| 항목 | Slido | Kahoot |
|---|---:|---:|
| 선택한 파일 | HTML 1개, JS 4개 | HTML 1개, JS 2개 |
| 읽은 텍스트 바이트 | 3,150,497 | 5,683,122 |
| REA의 JavaScript parse failures | 0 | 0 |
| application coverage | partial | partial |
| semantic coverage | partial | partial |

`parse failures = 0`은 전체 의미 분석 완료를 뜻하지 않는다. Slido의 vendor 번들 의미 분석은 worker heap 제약, main 번들 관계 그래프는 결과 예산 제약이 있었다. Kahoot controller 의미 그래프도 결과 예산 제약으로 부분 보존되었다. 정적 파일 사실, AST 관찰 및 해당 범위의 식별자는 보존되었다.

선택 artifact digest:

- Slido: `48a4f267a0c289ec73e6e29718b8b53c094958d00d0eb9cfb108ce83d01abe43`
- Kahoot: `c6cc906c3dec4fa1b7df6b4c9a00445b3fbde7e2c69bd41cee7c9d05d6204900`

## 공개 배포 파일의 출처와 무결성

아래는 실제 공개 HTML에서 찾거나 그 엔트리 JS가 직접 import한 URL이다. 인증이 필요 없는 HTTP GET만 사용했다. HTML과 코드 원본은 연구용 비공개 evidence 폴더에 보존하며 앱 소스나 배포물에 넣지 않는다.

| 서비스 | 원본 URL | 바이트 | SHA-256 |
|---|---|---:|---|
| Slido | https://app.sli.do/ | 75,159 | `d8f82cb74b89216b9e3e64c5053671771c5ac9a6dfe1de44792b2a59f6820a74` |
| Slido | https://app.sli.do/static/runtime.e3f56700b869a5893fc1.bundle.js | 11,480 | `d4e2057968c28a2ac17f3f76752328da155239a4d0db179b5cc21000dceadd14` |
| Slido | https://app.sli.do/static/preEntry.f43dd4d9f5e39bbfe7e9.bundle.js | 17,248 | `2e6ef7902ea1c0a07d2937da2c0baaa6776b990433d2aa9e4590ab3081be19e3` |
| Slido | https://app.sli.do/static/4577.7538d7cb64f54ca0229d.bundle.js | 1,516,073 | `0a35209ae9aa00aced710db4f7b620d6d11e68cf34acc549eac6b05f6019db6d` |
| Slido | https://app.sli.do/static/index.ec70180753bbfd12fde7.bundle.js | 1,530,537 | `a8e0ba6b726234e80dd75d62d266e998b3f00b3dc7642b609170089fdcd7027b` |
| Kahoot | https://kahoot.it/ | 7,285 | `dac8d4d98d283d6a54866731902768ec8f743436b74b80ebd0f4daad7a3f0a52` |
| Kahoot | https://assets-cdn.kahoot.it/controller/v2/assets/index-R8YoacRR.js | 49 | `2a4296e8cd9a769e8920e340166414ed12b106471a646b65a46bb6616c884c50` |
| Kahoot | https://assets-cdn.kahoot.it/controller/v2/assets/controller-CsPZDiOw.js | 5,675,788 | `63becbe50bcecbc4eb989d8947e79bba05c791f458c07ce15c45825244d53e19` |

## 관찰·추론·미확인 대장

`REA-static`은 REA가 생성한 사실이다. `source-reading`은 내려받은 공개 코드에 대한 일반 문자열 검색·직접 읽기이며 REA 추적 결과라고 부르지 않는다. 코드 내용은 상태 이름과 필드만 요약하고, 서비스 구현 본문은 재배포하지 않는다.

| ID | 구분 | 확인 내용 | 근거 | Agora에 반영할 결정 |
|---|---|---|---|---|
| R01 | REA-static | Slido 초기 배포물은 webpack 표시와 복수 JavaScript asset을 갖는다. 정적 import 및 module 관계가 일부 복원된다. | Slido parent Evidence 및 index asset view | 편집기·진행자·참여자 화면을 코드상 분리하되 원본 bundler 구조는 따라 할 필요 없음 |
| R02 | REA-static | Kahoot의 엔트리 JS는 별도 controller 파일을 참조하며 controller에서 Vite/esbuild 표식과 많은 지연 import 후보가 확인된다. 일부 import 대상은 수집 범위 밖이다. | Kahoot parent Evidence 및 controller asset view | 초기 참여 화면은 가볍게 유지하고 보고서·편집기 등을 필요할 때 로드하는 방안 검토 |
| R03 | REA-static | 두 클라이언트에는 local/session storage 접근 구문이 존재한다. 저장 값이나 실제 실행 여부는 조사하지 않았다. | 두 parent Evidence의 storage 노드 | Agora의 복구용 participant identity와 서버 스냅샷을 구분. 클라이언트 저장소를 권한의 근거로 삼지 않음 |
| S01 | source-reading | Slido index의 유형 분기는 `isQuiz`/`isSurvey`를 사용하고 `SimplePoll`, `Quiz`, `Survey`를 구분한다. 활성 질문과 질문의 `order`도 별도로 다룬다. | index JS, line 4, character offset 약 431,058; focused-state-observations.json | 콘텐츠의 유형, 현재 문항, 실행 세션을 별도 모델로 구현 |
| S02 | source-reading | Slido index에서 `resultsVisible`을 `showResults`로 옮기는 코드와 별도 `votingLocked` 필드가 확인된다. UI 문구도 Poll locked와 Results are hidden을 구분한다. | index JS, line 4, offset 약 432,762 및 1,074,284 | 응답 잠금과 집계 공개를 독립 제어. 퀴즈 정답 공개도 별도 권한/상태로 구현 |
| S03 | source-reading | Slido runtime에 wordcloud-form, poll-question-input-ranking 등 명명된 지연 chunk 후보가 있다. | runtime JS, line/offset는 ordinary-string-observations.json | 워드클라우드와 순위 질문에 서로 다른 입력 UI 제공 |
| S04 | source-reading | Slido 번들에는 stream 상태와 리소스 구독, 연결 open/close 처리 구문이 있다. 실제 메시지 형식·네트워크 경로는 관찰하지 않았다. | 4577 JS 및 index JS, ordinary-string-observations.json | 이벤트 알림과 영속 스냅샷을 분리하고 재연결 시 DB 기준으로 복구 |
| K01 | source-reading | Kahoot controller에는 PIN 입력, 예약 조회, 조회 성공/실패를 구분하는 action 이름이 있다. | controller JS, line 24, offset 약 1,189,252 | 참가 코드를 검증하는 단계와 참가자 이름 등록 단계를 구분하고 실패 이유를 표시 |
| K02 | source-reading | Kahoot controller에 OK, RECONNECTING, REQUESTING_DATA_FROM_PLAYER, REQUESTING_RECOVERY_DATA_FROM_PLAYER, RETRYING_INITIAL_CONNECTION의 재연결 상태 열거형이 있다. | controller JS, line 24, offset 1,200,220 | 네트워크 연결 상태를 단순 온라인/오프라인으로 취급하지 않고 재시도·복구 UX 구현 |
| K03 | source-reading | Kahoot controller에 relogin 및 pin-recovery 관련 코드가 있다. | controller JS, line 10 및 24; focused-code-observations.json | 브라우저 재진입 시 기존 참가자와 점수를 서버에서 복구. 모든 모드에서 원본이 동일 동작한다는 주장은 보류 |
| K04 | source-reading | Kahoot controller는 WebSocket과 long-polling 전송 이름을 포함한다. | controller JS, line 10, offset 약 1,095,873 | Agora는 Supabase Realtime을 쓰되 구독 복구 실패 때 스냅샷 재조회 경로를 마련. 원본 프로토콜 복제는 불필요 |
| I01 | 설계 추론 | 참여 앱은 문항 정보, 응답 제출 여부, 연결 상태, 서버 진행 상태를 조합해야 한다. | S01~S04, K01~K04 | UI 상태와 서버 권한·채점을 분리하고 모순된 상태를 검증 |
| U01 | 미확인 | 실제 로그인한 편집기/진행자 화면의 모든 기능과 요금제별 차이 | 이번 수집 범위 밖 | 공식 문서 벤치마킹 표를 근거로 구현 범위 명시 |
| U02 | 미확인 | Kahoot 서버 채점, Slido 서버 순위 계산, 중복 제출·타이머 보정의 내부 구현 | 비공개 서버 코드는 없음 | 점수 규칙은 별도 공식 도움말 근거와 Agora 자체 명세로 검증 |
| U03 | 미확인 | 브라우저에서 실제로 사용된 통신 방식과 재연결 성공 여부 | runtime/network capture 미수행 | 실제 Agora 테스트를 별도로 수행. 원본 서비스에서 검증했다고 주장하지 않음 |
| U04 | 미확인 | 수집하지 않은 지연 모듈 및 리소스의 동작 | 초기 JS 제한 수집 | 제한된 정적 분석 결과를 전체 코드베이스 관찰로 일반화하지 않음 |

위 offset은 UTF-8 바이트가 아니라 Python 문자열의 character offset이다. 원본 파일의 SHA-256으로 버전을 고정했다. 한 줄로 압축된 파일은 줄 번호보다 해시와 offset을 함께 사용하는 것이 정확하다.

## 보존 위치

Mac의 비공개 증거 루트:

`~/Github/Agora/evidence/rea-private/`

서비스별 디렉터리에 다음 자료가 있다.

- `captured/`: 선택한 원본 HTML·JavaScript
- `acquisition-manifest.json`: 실제 URL, 취득 시각, 파일 길이·SHA-256
- `rea-evidence.json`: 전체 REA 원본 응답
- `rea-summary.json`, `rea-modules.json`, `rea-selected-module.json`: 후속 조회 Evidence
- 해당 `*-request.json`: 후속 조회에 사용한 입력 Evidence와 selector
- `ordinary-string-observations.json`, `focused-code-observations.json`: 일반 소스 읽기 근거
- Slido의 `focused-state-observations.json`: 상태 필드 확인 근거

`rea-private/research-summary.json`에는 원본 코드 없이 manifest, Evidence ID, coverage 및 limitations를 모은 공유 가능한 요약이 있다. 최종 프로젝트에는 이 요약과 본 문서를 반영하고 `rea-private/` 전체는 Git/배포 대상에서 제외한다.

## 완료 판정

| 질문 | 상태 |
|---|---|
| 요청한 REA 스킬과 도구를 실제 사용했는가 | 완료: 설치 버전 확인, 스킬 읽기, CLI 분석·후속 조회 실행 |
| 어떤 공개 파일을 분석했는지 재현 가능한가 | 완료: URL·시각·SHA-256·원본 Evidence 보존 |
| 핵심 참가/잠금/집계/재연결 상태 구분을 찾았는가 | 부분 완료: 선택한 클라이언트 정적 코드에서 확인 |
| 두 서비스를 로그인해 모든 기능을 실제 실행했는가 | 미수행 |
| 내부 서버 구현·프로토콜을 완전히 복원했는가 | 미수행; 이번 범위의 목표가 아님 |
| Agora의 자체 구현과 실사용 검증이 완료됐는가 | 이 문서가 판단하지 않음. 구현 담당자의 별도 검증 필요 |

작업 상태: `complete` (이 제한된 REA 분석 과업). 파일 이동·삭제 없음. 실행한 CLI 프로세스 모두 종료, 열린 브라우저/네이티브 세션 없음.
