# CARE Case Report Writer

EMR 기록을 바탕으로 CARE guideline 형식의 증례보고 초안을 만들고, 부족한 정보를 질문과 검토 흐름으로 보완한 뒤 최종 manuscript draft까지 정리하는 웹 애플리케이션입니다.

## 구성

```text
frontend/  React + Vite + TypeScript
backend/   Node.js + Express + TypeScript + MongoDB
```

## 주요 기능

- 여러 방문의 SOAP 형식 EMR 입력
- 근거 카드(evidence) 추출
- CARE 섹션별 초안 생성
- 누락 정보 탐지 및 질문 추천
- 답변 반영 후 섹션 초안 갱신
- 최종 manuscript draft 생성
- DOCX 내보내기
- Scaffold 학습 모드 지원
- Manuscript review import 지원

## 실행 환경

- Node.js 20 권장
- npm
- MongoDB
- OpenAI API key

## 환경 변수

백엔드는 `backend/.env` 파일을 사용합니다.

```env
OPENAI_API_KEY=your_openai_api_key
MONGODB_URI=mongodb://localhost:27017/care
PORT=5000
HOST=0.0.0.0
LLM_MODEL=gpt-4.1
FAST_LLM_MODEL=gpt-4.1-mini
QUALITY_LLM_MODEL=gpt-4.1
```

배포 환경에서 추가로 쓸 수 있는 값:

```env
CORS_ORIGIN=https://your-frontend-domain.com
```

- `OPENAI_API_KEY`: 필수
- `MONGODB_URI`: 필수
- `CORS_ORIGIN`: 프론트와 백엔드를 서로 다른 도메인으로 분리 배포할 때 권장

회원가입 인증 메일을 보내려면 아래 값을 `backend/.env`에 넣습니다.

```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=보내는_메일_주소
SMTP_PASS=메일_서비스에서_만든_앱_비밀번호
MAIL_FROM=증례보고 작성 도구 <보내는_메일_주소>
```

- 이 값이 없으면 인증 코드가 메일로 가지 않습니다. 개발 중(`NODE_ENV`가 `production`이 아닐 때)에는 코드가 서버 콘솔에 찍히고,
  운영(`NODE_ENV=production`)에서는 가입 화면에 "메일 발송 설정이 없다"는 오류가 납니다.
- Gmail 은 계정 비밀번호가 아니라 2단계 인증을 켠 뒤 만드는 "앱 비밀번호"를 `SMTP_PASS`에 넣습니다.

## 연구용 DB 와 배포용 DB (2026-11-30)

같은 MongoDB Atlas 클러스터에 데이터베이스를 둘로 나눠 씁니다.

| | 연구용 | 배포용 |
|---|---|---|
| 데이터베이스 | `test` | `casereport_prod` |
| 설정 파일 | `backend/.env` | `backend/.env.deploy` |
| 서버 켜기 | `npm run dev` (5000번 포트) | `npm run start:deploy` (5100번 포트) |
| 관리자 계정 만들기 | `npm run admin:create -- …` | `npm run admin:create:deploy -- …` |
| 사용량 기록 | `backend/data/llm_usage.jsonl` | `backend/data/llm_usage_deploy.jsonl` |
| 들어 있는 것 | 학생·전문가 실험 기록, 실험 화면용 사례 | 회원과 회원의 사례 |

- 두 설정 파일 모두 git 에 올라가지 않습니다. `.env.deploy`는 `.env`와 같은 값에 `MONGODB_URI`의 데이터베이스 이름만 다릅니다.
  OpenAI 키나 메일 설정을 바꾸면 두 파일을 함께 고칩니다.
- `.env.deploy`에는 `EXPECT_DB_NAME=casereport_prod`가 있습니다. 서버가 다른 데이터베이스에 붙으면 켜지지 않습니다.
  켜질 때 콘솔에 `MongoDB connected successfully (database: …)`로 붙은 데이터베이스 이름이 나옵니다.
- 회원 계정은 데이터베이스마다 따로입니다. 배포용에는 관리자 계정을 새로 만들어야 합니다.
- 다른 서버(Render 등)에 올릴 때는 그 서버의 `MONGODB_URI`에 `.env.deploy`의 값을 넣고 `EXPECT_DB_NAME=casereport_prod`도 함께 넣습니다.
- 포트를 다르게 둔 것은 두 서버를 함께 켤 수 있게 하고, 외부에 여는 터널이 연구용 서버(5000)를 가리키는 일을 막기 위해서입니다.
  터널은 5100번에만 겁니다: `tailscale funnel --bg 5100` (끄기: `tailscale funnel reset`).
- 배포용 서버는 `frontend/dist`를 그대로 내보냅니다. 화면을 고쳤으면 `npm run build --prefix frontend`를 먼저 합니다.

## 회원가입·로그인 (2026-11-30)

- 가입: 이름, 전화번호, 소속(대학), 이메일, 비밀번호 → 이메일로 온 6자리 코드 입력 → **관리자 승인** → 로그인.
- 일반 Write·일반 Scaffold·원고 리뷰는 로그인한 회원만 씁니다. 회원이 만든 사례는 그 회원과 관리자만 엽니다.
- 관리자는 `/admin`에서 가입을 승인·거절하고, 회원별 사례의 방문 기록·질의응답·Word 를 봅니다. 볼 수만 있고 고치지는 못합니다.
- **실험 화면(`/study/*`, 실험번호 조회)은 관리자만 엽니다.** 실험은 연구자가 관리자로 로그인해 둔 브라우저에서 진행합니다(참가자는 계정을 만들지 않습니다).
  첫 화면의 실험용 버튼과 실험번호 조회도 관리자로 로그인했을 때만 보입니다.
- 실험번호로 만든 사례와 로그인 도입 전에 만든 사례에는 주인이 없고, 관리자만 열고 고칩니다.
- 로그인은 7일 동안 유지됩니다. 참가자가 쓰는 컴퓨터에서 관리자로 로그인했다면 그 브라우저로 `/admin`(회원 관리)도 열리므로, 실험이 끝나면 로그아웃합니다.
- 관리자 계정 만들기(비밀번호는 실행한 터미널에서 직접 입력):

```powershell
cd backend
npm run admin:create -- --email 관리자_이메일 --name 이름
```

- 일반 Write 는 2026-11-30부터 질의응답 흐름으로 진행합니다: 기록 넣기(직접 입력, xlsx·docx 올리기, 예시 사례 불러오기) →
  질의응답(채팅) → 전체 초안 → 섹션별 채팅 수정(표·그림 올리기) → 최종 원고·Word. 초안은 질의응답이 끝난 뒤에 보입니다.
  실험용 Write 와 같은 화면을 쓰지만 상태는 따로 저장하고(`writeFlow`), 분석은 일반 Write 프롬프트로 돕니다.
- "기존 Word 원고 검토"는 올린 원고를 문장 단위로 읽어 CARE 가이드라인의 어느 섹션 내용인지 붙이고, 섹션별로 빠진 것을 점검합니다.
  소제목이 학술지 형식(Abstract, Introduction, Case report, Discussion)이어도 "Case report" 안의 내용이 환자 정보·진단·치료·경과로 나뉩니다.
  결과 화면에서 본문 옆의 섹션을 직접 바꿀 수 있습니다. 원고를 올린 것, 섹션을 바꾼 것, 평가를 다시 한 것은
  `manuscript_review_logs` 컬렉션에 변경 이력으로 남고(앞선 평가 결과 포함), 결과 화면 아래 "변경 이력"에서 볼 수 있습니다.
- Write 에서 한 일은 모두 DB 에 남습니다. 초안의 버전별 본문·섹션 채팅·질의응답은 사례 문서에, 그리고 직접 편집·AI 재생성·채팅·CARE 점검·
  AI 원고 검사·표·그림 변경·Word 내려받기까지 시간순 작업 내역이 `write_activity_logs` 컬렉션에 저장됩니다. 관리자 화면의 사례 상세에서
  "초안 버전"과 "작업 내역"으로 볼 수 있습니다.
- 코드 위치: `backend/src/auth/`(회원·세션·메일·사례 접근 관문), `backend/src/routes/auth.ts`, `backend/src/routes/admin.ts`,
  `frontend/src/auth/AuthContext.tsx`, `frontend/src/pages/LoginPage.tsx`·`SignupPage.tsx`·`AdminPage.tsx`. 테스트: `npm run test:auth`.

프론트엔드는 기본적으로 같은 도메인의 `/api`를 사용합니다. 별도 API 주소를 쓰고 싶다면 프론트 빌드 시 아래 값을 설정할 수 있습니다.

```env
VITE_API_BASE_URL=https://your-api-domain.com/api
```

## 로컬 실행

### 1. 의존성 설치

```powershell
npm run install:all
```

### 2. 백엔드 실행

```powershell
cd backend
npm run dev
```

기본 주소:

```text
http://localhost:5000
```

### 3. 프론트엔드 실행

```powershell
cd frontend
npm install
npm run dev
```

기본 주소:

```text
http://localhost:3000
```

개발 환경에서는 Vite 프록시가 `/api` 요청을 백엔드 `http://localhost:5000`으로 전달합니다.

## 배포 방식

현재 프로젝트는 단일 서비스 방식으로 바로 배포할 수 있습니다.

- 프론트엔드를 빌드한 뒤
- 백엔드가 `frontend/dist` 정적 파일을 함께 서빙하고
- `/api/*` 요청은 같은 서버의 API 라우트가 처리합니다

이 방식의 장점:

- 프론트와 백엔드 도메인을 따로 맞출 필요가 거의 없음
- `VITE_API_BASE_URL` 없이도 동작 가능
- 운영 시 배포 구성이 단순함

## 배포용 스크립트

루트에서 아래 명령으로 한 번에 처리할 수 있습니다.

```powershell
npm run install:all
npm run build
npm run start
```

의미:

- `npm run install:all`: 프론트와 백엔드 의존성 설치
- `npm run build`: 프론트 빌드 후 백엔드 빌드
- `npm run start`: 백엔드 실행, 빌드된 프론트까지 함께 서비스

헬스체크:

```text
/health
```

## Render 배포

`render.yaml` 파일이 포함되어 있어 Render에서 바로 사용할 수 있습니다.

### Render에서 필요한 값

- `MONGODB_URI`
- `OPENAI_API_KEY`
- `PORT`
- `CORS_ORIGIN` (프론트/백엔드 분리 배포 시)
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` (회원가입 인증 메일)

### Render 배포 순서

1. Git 저장소를 Render에 연결합니다.
2. Blueprint 또는 Web Service로 `render.yaml`을 읽게 합니다.
3. 환경 변수 `MONGODB_URI`, `OPENAI_API_KEY`를 설정합니다.
4. 배포가 끝나면 `/health`로 상태를 확인합니다.

단일 서비스 배포라면 보통 `CORS_ORIGIN`은 비워둬도 됩니다.

## 분리 배포 시 주의점

프론트와 백엔드를 다른 서비스에 올린다면:

- 프론트 빌드 시 `VITE_API_BASE_URL` 설정
- 백엔드에 `CORS_ORIGIN` 설정

예시:

```env
VITE_API_BASE_URL=https://api.example.com/api
CORS_ORIGIN=https://app.example.com
```

## 빌드 및 타입 체크

### 루트

```powershell
npm run type-check
npm run build
```

### 백엔드

```powershell
cd backend
npm run type-check
npm run build
```

### 프론트엔드

```powershell
cd frontend
npx tsc --noEmit
npm run build
```

## API 개요

주요 라우트:

- `GET /health`
- `POST /api/cases`
- `POST /api/cases/:caseId/process`
- `GET /api/cases/:caseId`
- `GET /api/cases/:caseId/sections/:sectionId`
- `POST /api/cases/:caseId/sections/:sectionId/review`
- `POST /api/cases/:caseId/final-compose`
- `POST /api/cases/:caseId/export-docx`
- `GET /api/cases/:caseId/scaffold`
- `POST /api/manuscript-review/import`

## 프로젝트 구조

```text
casereport/
  backend/
    src/
      db/
      llm/
      models/
      routes/
      types/
  frontend/
    src/
      components/
      pages/
      services/
      utils/
```

## 보안 주의

- `.env` 파일은 커밋하지 않습니다
- 운영용 MongoDB는 인증과 IP 제한을 권장합니다
- 로그와 내보내기 파일에 민감 정보가 남지 않도록 주의해야 합니다
- 실제 환자 데이터는 반드시 비식별화 후 사용해야 합니다

## License

ISC
