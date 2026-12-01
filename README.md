# Agora · 실시간 참여 공간

강의·회의·워크숍에서 투표, 퀴즈, 워드클라우드, 평점, 순위 투표와 Q&A를 한 세션으로 진행하는 개인용 웹 플랫폼입니다.

**구현:** React + TypeScript + Vite, Supabase PostgreSQL/Auth/Realtime, OpenAI Responses API용 Edge Function.

[공개 서비스](https://01chungee10.github.io/Agora/) · [MIT License](LICENSE)

## 사용 흐름

1. 운영자 이메일로 로그인 링크를 받아 처음 시작하거나, 이메일과 비밀번호로 로그인합니다.
2. 새 콘텐츠 또는 HRD 예시를 만들고, 문항·보기·정답·시간을 편집합니다.
3. 세션을 열고 QR·6자리 코드·참여 링크를 공유합니다.
4. 참여자는 별도 계정 가입 없이 이름을 입력하고 응답합니다.
5. 진행자가 응답 마감, 집계 공개, 정답 공개, 순위 화면을 제어합니다.
6. 세션을 마친 뒤 결과를 보고 CSV로 내보냅니다. 다음 행사는 콘텐츠를 재사용해 새 세션으로 시작합니다.

Supabase 환경변수가 없는 개발 환경에는 **같은 브라우저에서만 작동하는 연습 모드**가 있습니다. 운영 서비스·다중 기기 동기화의 대체 수단이 아닙니다. 실제 배포는 Supabase 연결을 사용합니다.

## 개발

```sh
npm install
cp .env.example .env.local
# .env.local에 Supabase URL과 공개 anon/publishable key를 입력합니다.
npm run dev
npm test
npm run build
```

OpenAI API 키와 Supabase service role 키를 프런트엔드 환경변수에 넣지 않습니다. 서버에서만 보관합니다.

## 데이터베이스와 AI 서버

`supabase/migrations`에는 실행 가능한 SQL과 RLS·RPC 권한 정책이 있습니다. 새 Supabase 프로젝트에 순서대로 적용합니다. `scripts/deploy_supabase.py`는 프로젝트 이름을 확인하고 원문 해시를 기록하는 배포 도구입니다. 이미 적용한 파일을 수정하면 재배포를 거부합니다.

Auth에서 anonymous sign-ins를 허용해야 비회원 참여가 작동합니다. 운영자 이메일 인증은 Supabase의 설정을 따릅니다. `agora-ai` 함수는 Supabase Auth로 토큰을 확인한 뒤 운영자 이메일 허용 목록과 요청 한도를 검사합니다.

서버 secrets:

| 이름 | 용도 |
|---|---|
| `OPENAI_API_KEY` | 활성화된 OpenAI API 키 |
| `OPENAI_MODEL` | 기본값 `gpt-6.2-sol`, 운영자가 변경 가능 |
| `AGORA_OWNER_EMAILS` | AI를 사용할 운영자 이메일, 쉼표로 구분 |

AI는 문항 초안을 작성하고 세션 결과를 요약합니다. 생성 문항은 검토 후 저장합니다. AI 호출이 실패해도 기존 세션 진행은 계속됩니다. API 키가 없으면 실제 생성 기능은 연결 필요 상태로 응답하며 예시 답변으로 대체하지 않습니다.

## 조사와 검증

- `research/slido-benchmark.md`: 공식 문서 기반 기능·진행 흐름·검수 기준.
- `research/kahoot-benchmark.md`: 공식 채점 규칙, 참가 흐름, 문서 간 충돌.
- `research/rea-analysis.md`: 설치된 REA 6.4.0의 실제 정적 분석과 Evidence ID.
- `tests/`: 실제 PostgreSQL 엔진에서 실행하는 권한·채점·상태 검증.
- `docs/`: 구현 계약, 보안 검토, 운영 및 범위 안내.

REA는 공개 참가 페이지의 일부 클라이언트 번들을 분석했습니다. 내부 서버 소스·비공개 프로토콜·상용 서비스 전체의 재현을 의미하지 않습니다. 원본 번들은 `evidence/rea-private/`에만 보관하며 Git·배포에서 제외합니다. Agora 코드는 직접 작성했습니다.

콘텐츠·세션·응답은 분리 저장합니다. 진행중에 콘텐츠 원본을 수정해도 기존 실행 세션의 문항은 바뀌지 않습니다. 서버가 제출 시각·허용 상태·정답·점수를 판단하고 세션별 고유 응답 제약으로 중복을 막습니다. 클라이언트는 재연결할 때 데이터베이스 스냅샷을 다시 가져옵니다.

## 프로젝트 정본과 현재 작업

- GitHub: `01Chungee10/Agora`.
- Mac 작업 경로: `~/Github/Agora`.
- 검증: PostgreSQL 24개, 실제 Supabase 통합 14개, 동시 응답 API 100/100건, private WebSocket 5개 확인 통과. AI 성공 호출은 활성 키 등록 후 확인이 필요합니다.
- [API·계정 연결](docs/api-setup.md) · [운영 안내](docs/operator-guide.md) · [구현 및 검증 상태](docs/implementation-status.md) · [보안 검토](docs/security-review.md).
- 타사 클라이언트 원본 및 로컬 인증 자료는 비공개 증거 경로에만 두고 저장소에서 제외합니다.

## GitHub Pages 배포

GitHub Actions workflow는 main 브랜치의 테스트와 빌드를 실행하고 dist만 Pages에 배포합니다. 저장소 변수 VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY에 자체 Supabase 공개 클라이언트 설정을 등록합니다. OpenAI API 키는 GitHub와 브라우저에 넣지 않고 Supabase Edge Function Secrets에서만 설정합니다.

공개 운영 인스턴스에서는 agora_private.host_policy.require_allowlist를 활성화하고 verified email 허용 목록을 설정합니다. 다른 사용자는 자신의 Supabase 프로젝트를 연결하여 독립적으로 운영할 수 있습니다.

비공개 운영 이력, QA 증거와 타사 분석 원본은 공개 저장소에 포함하지 않습니다.
