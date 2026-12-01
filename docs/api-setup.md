# API와 운영자 계정 연결

Agora의 기본 서비스는 Supabase PostgreSQL, Auth, Realtime 및 Edge Functions를 사용합니다. AI 문항 생성·결과 요약만 OpenAI Responses API를 호출합니다. QR 코드는 앱에서 생성하므로 별도 QR API가 필요하지 않습니다.

## 연결 항목

| 항목 | 연결 위치 | 완료 기준 |
|---|---|---|
| Supabase 공개 클라이언트 설정 | GitHub Actions repository variables의 `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | 공개 사이트에서 해당 프로젝트의 Auth·RPC에 연결됨 |
| 데이터베이스·권한 정책 | Supabase 프로젝트에 `supabase/migrations` 순서대로 적용 | 운영자 권한, 비회원 참가, 세션별 데이터 분리 검증 |
| 운영자 로그인 | 같은 프로젝트의 Supabase Auth | 허용 이메일 소유자가 인증하고 실제 운영 세션을 열 수 있음 |
| OpenAI API | Supabase Edge Function Secrets | 활성 키로 Responses 검증 후 실제 앱 생성·요약 성공 |
| 인증 메일 | Supabase Auth의 SMTP 또는 Send Email Hook | 사용하는 운영자 이메일로 인증·복구 메일이 도착함 |

GitHub의 공개 변수에는 **Supabase 공개 클라이언트 값만** 넣습니다. `OPENAI_API_KEY`, Supabase service-role/secret key와 Management API 토큰은 공개 저장소, GitHub Pages 번들, 브라우저 설정에 넣지 않습니다.

## 기존 OpenAI 연결을 우선 재사용하기

이미 쓰는 활성 OpenAI API 프로젝트와 키가 있다면 그 키를 재사용할 수 있습니다. 사용자가 지정한 자격증명 관리 경로에서 현재 유효한 키를 제공하세요. 과거 키가 계정 비활성, 폐기 또는 권한 부족으로 거부되면 해당 키를 서버에 저장하지 않습니다.

이 저장소의 연결 도구는 다른 프로젝트나 홈 폴더에서 키를 찾지 않습니다. `.env` 파일, 브라우저 로그인 정보, Codex 인증 파일도 자동으로 읽지 않습니다. 기존 활성 키를 사용할 수 없을 때는 OpenAI Platform 또는 공식 OpenAI Developers plugin으로 애플리케이션용 프로젝트 키를 발급하는 경로를 사용할 수 있습니다. plugin 설치는 기존 키 재사용의 필수 조건이 아닙니다.

배포 앱의 장기 운영에는 해당 프로젝트의 service account와 API key를 사용할 수 있습니다. API 프로젝트·모델 접근 권한과 사용 가능한 API 크레딧 또는 결제 상태를 함께 확인합니다. ChatGPT 로그인이나 구독만으로 이 서버의 API 키가 자동 설정되지는 않습니다.

## 명시한 키를 검증하고 서버에 적용하기

저장소 루트의 대화형 터미널에서 실행합니다. `YOUR_PROJECT_REF`를 연결할 Supabase 프로젝트의 reference로 바꿉니다.

```sh
python3 scripts/configure_openai.py --help
python3 scripts/configure_openai.py YOUR_PROJECT_REF
```

`OPENAI_API_KEY` 환경변수가 이미 명시적으로 전달되어 있으면 이를 사용합니다. 없으면 키를 화면에 표시하지 않는 입력란을 엽니다. 키 값을 명령 인자에 쓰면 안 됩니다. 비대화형 환경에서 환경변수가 없으면 입력을 추측하거나 파일을 탐색하지 않고 중단합니다.

Supabase 관리 인증은 명시된 `SUPABASE_ACCESS_TOKEN` 환경변수 또는 macOS의 기존 **Supabase CLI** Keychain 항목만 사용합니다. 로그인되어 있지 않으면 정식 `supabase login`을 먼저 완료합니다.

다른 모델을 명시하려면 다음 형식을 사용합니다.

```sh
python3 scripts/configure_openai.py YOUR_PROJECT_REF --model gpt-6.2-sol
```

도구는 다음 순서로 작동합니다.

1. 대상 프로젝트 이름이 `agora-personal-live`인지 확인합니다. 프로젝트가 다르면 변경하지 않습니다.
2. `agora_private.host_emails` 테이블이 있으면 운영자 허용 목록을 읽습니다. 테이블이 있는데 목록이 비었거나 형식이 잘못되면 중단합니다.
3. 제공된 키와 모델로 작은 Responses 요청을 한 번 보냅니다. `store: false`, 추론 수준 `low`, 출력 한도 256 tokens와 엄격한 JSON schema를 사용합니다. 이 검증에는 소량의 API 사용량이 발생할 수 있습니다.
4. 응답이 완료되고 예상 JSON·모델·사용량 형식까지 검증된 경우에만 `OPENAI_API_KEY`와 `OPENAI_MODEL`을 Supabase secrets에 저장합니다.
5. 운영자 허용 목록 테이블이 있으면 그 목록으로 `AGORA_OWNER_EMAILS`도 함께 맞춥니다. 테이블이 없으면 기존 `AGORA_OWNER_EMAILS`를 유지합니다.

OpenAI 검증이 실패하면 secrets 저장 요청을 보내지 않습니다. 마지막 Supabase 저장 요청에서 네트워크 오류가 발생하면 적용 여부를 단정할 수 없으므로, 도구는 자동 재시도하지 않고 Dashboard 확인을 안내합니다. 기존 키를 먼저 삭제하거나 교체할 때까지 앱을 멈추는 작업은 하지 않습니다.

성공 시 상태, 검증 모델과 토큰 수만 출력합니다. 키, 운영자 이메일, 인증 토큰, 원본 모델 응답은 출력하거나 파일로 저장하지 않습니다. 앱의 인증·사용량 제한·생성/요약 처리까지 검증한 결과는 아니므로 아래 실제 사용 확인도 수행합니다.

## 운영자 계정과 인증 메일

Supabase Dashboard/CLI 계정은 프로젝트를 관리하는 계정입니다. Agora 운영자 계정은 해당 프로젝트의 **Authentication → Users**에서 관리하는 앱 사용자입니다. 관리 계정 로그인이 앱 로그인까지 대신하지 않습니다.

공개 운영 인스턴스에서는 운영자 이메일 허용 목록과 이메일 소유 확인을 유지합니다. 참여자는 익명 Auth와 세션 참여 코드를 사용합니다.

Supabase 기본 메일 서비스는 현재 **Supabase 조직 팀원 이메일 주소로만** 전송하며 프로젝트 전체 **시간당 2통**으로 제한됩니다. Agora의 운영자 허용 목록에 이메일을 추가하는 것만으로 기본 메일 수신 대상이 되지는 않습니다. 다른 주소를 사용하거나 안정적인 인증·복구 메일 전달이 필요하면 기존 SMTP 연결을 재사용하거나 custom SMTP/Send Email Hook을 설정합니다. 이메일 확인을 꺼서 이 제한을 우회하지 않습니다.

GitHub Pages 배포는 Supabase의 Site URL과 인증 redirect URL을 실제 배포 base URL에 맞춥니다. 예를 들어 프로젝트 페이지는 `https://YOUR_ACCOUNT.github.io/YOUR_REPOSITORY/` 형태입니다. 인증 응답이 URL fragment를 사용할 수 있으므로 앱의 hash router가 SDK의 인증 처리를 덮어쓰지 않아야 합니다.

## 실제 성공 확인

연결 상태는 다음 단계별로 구분합니다.

- **Supabase 연결 확인:** 공개 사이트가 올바른 프로젝트를 사용하고 익명 참가·응답·실시간 변경을 처리함.
- **운영자 사용 확인:** 소유자가 정상 인증으로 로그인하고 콘텐츠 저장·세션 시작·결과 조회를 수행함.
- **OpenAI 키 검증:** 연결 도구의 작은 Responses 호출이 완료됨.
- **Agora AI 사용 확인:** 허용 운영자가 앱에서 문항을 생성하고 저장 전 초안을 검토할 수 있으며, 실제 소유 세션 결과를 요약할 수 있음.

키 저장만으로 마지막 단계까지 완료되었다고 보고하지 않습니다. OpenAI가 연결되지 않아도 기존 콘텐츠로 진행하는 투표·퀴즈·Q&A는 계속 사용할 수 있습니다.

## 공식 문서

- [Supabase Auth 사용자](https://supabase.com/docs/guides/auth/users)
- [Supabase custom SMTP와 기본 메일 제한](https://supabase.com/docs/guides/auth/auth-smtp)
- [Supabase 인증 redirect URL](https://supabase.com/docs/guides/auth/redirect-urls)
- [OpenAI API keys와 service accounts](https://developers.openai.com/api/docs/guides/api-keys)
- [OpenAI Developers plugin](https://developers.openai.com/learn/developers-codex-plugin)
- [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)
