# casereport 작업 규칙

## 프롬프트는 세 세트로 분리되어 있다 (2026-10-12 Scaffold 분리, 2026-11-26 실험용 Write 분리)
- 일반 Write: `backend/src/llm/prompts/` 바로 아래의 `chain1~7`, `chain3_verify.ts`, `chain7_checklist.ts`(투고용 CARE 체크리스트), `section_adequacy_review.ts`, `writeRules.ts`. 용어 판정기는 `backend/src/rag/openAILlmResolver.ts`.
- 실험용 Write(전문가 실험에 쓴 것): 분석 단계는 고정 사본 `backend/src/llm/prompts/studyWriteAnalysis/`, 질의응답·초안은 `prompts/studyWrite_*.ts`, 공통 원칙은 `prompts/common.ts`. **이 파일들은 고치지 않는다.** 해시가 실험 때와 같은지 `npm run test:prompt-sets`가 확인한다.
- Scaffold: `backend/src/llm/prompts/scaffold/`.
- 세트는 사례로 정한다(`backend/src/llm/promptSets.ts`의 `promptSetForCase`): scaffold 모드 → `scaffold`, write 모드 + 연구 세션 → `studyWrite`, 그 밖 → `write`.
- 자기 세트의 파일만 고치고, 고친 체인의 버전을 `backend/src/llm/promptRegistry.ts`에서 올린다(일반 Write 는 `CHAIN*`·`REVIEW`, Scaffold 는 `SCAFFOLD_*`).
- 공유 코드(`llm/client.ts`, `llm/schemas/`, `llm/chains.ts`, `questions/questionState.ts`, `config/careSectionRubric.ts`, `deid/`, `rag/` 매칭 코드)를 고치면 세 세트에 다 영향이 간다. 한 세트에만 넣을 동작은 `promptSet`으로 가른다. 자세한 규칙과 돌릴 테스트: `docs/prompt_sets_scaffold_write_v1.md`, 일반 Write 개선 기록: `docs/write_dev_2026-11_v1.md`.

## 연구용 DB 와 배포용 DB (2026-11-30)
- 연구용은 `backend/.env`의 `test` 데이터베이스(학생·전문가 실험 기록), 배포용은 `backend/.env.deploy`의 `casereport_prod`(회원과 회원 사례)다. 같은 Atlas 클러스터다.
- 테스트, 스크립트, 화면 확인(`capture_tmp_*`)은 지금처럼 `.env` 기준으로 돈다. **배포용 DB 에 시험 자료를 넣지 않는다.** 배포용을 써야 하는 명령은 `npm run start:deploy`, `npm run admin:create:deploy` 둘뿐이다.
- `EXPECT_DB_NAME`이 있으면 서버는 그 이름의 데이터베이스가 아닐 때 켜지지 않는다(`db/schema.ts`의 `initDatabase`). 배포용 사용량 기록은 `data/llm_usage_deploy.jsonl`이다(`LLM_USAGE_LOG_FILE`).

## 연구 자료 보호
- 학생 V1(S1~S10, S3-1) 기록은 수정·삭제하지 않는다. 고정 연구 사례를 다시 얼리지 않는다(`npm run study:freeze`는 `ALLOW_STUDY_REFREEZE=1` 없이는 막혀 있다). 출처: `docs/study_ai_draft_prompt_provenance_v1.md`.
- `backend/data/llm_usage.jsonl`은 비용 산정 자료다. 테스트는 가짜 클라이언트(`__setOpenAIClientForTests`) 또는 `LLM_USAGE_LOG_DISABLED=1`로 기록을 끈다.
- 사용량 기록의 사례 id는 요청 경로(`/api/cases/:id`, `/api/study-write/cases/:caseId`)에서 자동으로 붙는다. 경로에 사례 id가 없는 곳에서 LLM 을 부르는 새 경로를 만들면 `setUsageCaseId(caseId)`를 호출한다(`backend/src/llm/usageContext.ts`). 집계: `npm run usage:summary -- --db`.

## 로그인과 사례 주인 (2026-11-30)
- 일반 Write·일반 Scaffold·원고 리뷰는 로그인한 회원만 쓴다. 회원이 만든 사례에는 `ownerId`가 붙고, 주인과 관리자만 연다(관리자는 조회만). 관문은 `backend/src/auth/caseAccess.ts` 하나다.
- **실험 화면(`/study/*`, 실험번호 조회)과 주인 없는 사례는 관리자만 연다(2026-11-30 사용자 결정).** 실험번호로 만든 사례, 실험용 Write 컬렉션, 로그인 도입 전 사례에는 주인이 없다. 서버에서는 `/api/research`, `/api/study-write`, `/api/cases/study`, 주인 없는 사례 목록, 연구 세션 사례 만들기가 관리자 전용이다. 실험은 연구자가 관리자로 로그인해 둔 브라우저에서 한다. 이 조건을 다시 풀거나 바꾸려면 먼저 사용자에게 알린다.
- 관문은 `mountAccessGates`(`auth/caseAccess.ts`) 한곳에서 건다. 라우터 안에는 넣지 않았다: 사전 준비 스크립트(`prepareStudyWrite*.ts`)와 다른 통합 테스트가 라우터만 따로 올려 쓰기 때문이다.
- 사례 id 를 받는 새 API 경로를 `/api/cases`·`/api/study-write/cases` 밖에 만들면 관문을 직접 걸어야 한다. 사례 목록을 돌려주는 경로는 `ownerId`로 걸러야 회원 사례가 남에게 나가지 않는다.
- 테스트: `npm run test:auth`(실제 MongoDB 의 별도 DB 를 쓰고 끝나면 지운다).

## 일반 Write 의 질의응답 흐름 (2026-11-30)
- 일반 Write 는 실험용 Write 와 같은 흐름을 쓴다: 기록 넣기(직접 입력·xlsx·docx·예시 사례) → 질의응답(채팅) → 전체 초안 → 섹션별 채팅 수정(표·그림) → 최종 원고·Word. 라우터(`routes/studyWrite.ts`)와 화면(`StudyWrite*Page.tsx`)은 같은 파일이다.
- 가르는 곳: 서버는 `/api/write-flow`(일반, `routes/writeFlow.ts`)와 `/api/study-write`(실험용), 화면은 `/write/cases/:id/...`와 `/study/write/cases/:id/...`. 일반 요청인지는 `isGeneralWriteFlow()`(`studyWrite/flowVariant.ts`), 화면에서는 `isGeneralWriteFlowPath()`(`frontend/src/utils/writeFlow.ts`)로 본다.
- **일반 사례의 상태는 `writeFlow` 칸에 저장한다. 일반 사례에 `studyWrite` 칸을 만들지 않는다.** `studyWrite`가 있으면 그 사례가 실험용 Write 로 취급되어, 분석이 실험 때 고정한 프롬프트로 돌고 "이름을 지우고 올린 기록"용의 가벼운 이름 규칙이 쓰인다(회원은 원래 기록을 넣으므로 식별정보가 나갈 수 있다). 라우터가 쓰는 저장소 `flowCaseModel`이 일반 요청에서 두 칸을 바꿔 준다.
- 이 흐름의 질문·초안·수정 프롬프트는 `prompts/studyWrite_*.ts`(SW-*)이고 실험용 Write 와 함께 쓰는 고정본이다. 고치지 않는다. 일반 Write 에만 다르게 할 동작은 코드에서 `isGeneralWriteFlow()`로 가른다(예: `interview.ts`의 재질문 거르기, 답·지시의 비식별 기준, Word 의 AI 안내 상자와 CARE 체크리스트). 분석 단계(CHAIN1~5, CHAIN3V)는 일반 Write 프롬프트다.
- 예시 사례는 가상환자 한 건만 준다. 실험용 사례 목록의 전문가 기록은 실제 환자의 익명 기록이라 회원에게 내주지 않는다.
- 2026-11-30 전에 만든 일반 Write 사례는 옛 화면(`/cases/:id`, 개요 → 섹션 질문 → 최종 원고)으로 열린다. 옛 화면과 그 API 는 그대로 있다.
- **작업 내역**: 이 흐름에서 바꾸는 요청은 모두 `write_activity_logs` 컬렉션에 한 줄씩 남는다(`studyWrite/activityLog.ts`의 `writeActivityRecorder`, 라우터 맨 앞). 사용자가 보낸 것(답, 지시, 고친 본문)과 AI 결과(새 본문, 질문, 점검 판정, AI 원고 검사)를 함께 담는다. 응답 본문에서 골라 담으므로, 라우트를 새로 만들면 `activityLog.ts`의 `extract`에 그 경로를 넣는다(넣지 않아도 "METHOD 경로"로 요청은 남는다). 응답 뒤에 이어지는 작업의 결과는 `recordWriteActivity`를 직접 부른다(초안 생성이 그렇다).
- 테스트: `npm run test:auth`가 두 칸이 섞이지 않는지와 접근 권한을 확인한다.

## 원고 리뷰의 섹션 분류 (2026-11-30)
- "기존 Word 원고 검토"는 올린 원고를 문장으로 나눠 문장마다 CARE 섹션을 판정한다(MR-SEC, `llm/prompts/manuscript_sections.ts`, `manuscriptReview/contentMapper.ts`). 같은 문단에서 섹션이 같은 이웃 문장을 한 조각으로 묶은 것이 `sectionCandidates`다. 학술지 형식(Abstract·Introduction·Case report·Discussion) 원고의 "Case report" 문단이 환자 정보·임상 소견·진단·치료·경과로 갈린다.
- 소제목 글자만 보던 예전 방식(`sectionMapper.ts`의 `mapBlocksToSectionCandidates`)은 내용 분류가 실패했을 때만 쓴다. 어느 방식으로 나눴는지는 리뷰 문서의 `sectionMapping.mode`에 남는다.
- 문장은 외부로 보내기 전에 비식별 처리한다. 화면에서 섹션을 바꾸면 지정만 저장하고(`rerun: false`), 평가는 "CARE 검토 다시 실행"으로 한꺼번에 다시 돌린다.
- **변경 이력**: 리뷰 문서에는 섹션 지정과 평가의 지금 상태만 있다. 올림·다시 나눔·섹션 바꿈·평가 실행은 `manuscript_review_logs` 컬렉션에 한 줄씩 남긴다(`manuscriptReview/history.ts`). 올림·다시 나눔에는 그때의 섹션 지정 전체가, 평가 실행에는 평가 결과 전체가 함께 들어간다. 리뷰를 바꾸는 경로를 새로 만들면 `recordReviewEvent`를 부른다.
- 테스트: `npm run test:manuscript-sections`(LLM 호출 없음).

## 공유 작업 트리
- 여러 세션이 같은 작업 트리를 쓴다. 자기 파일만 `git add -- <경로>`로 커밋하고, `git stash`·`git add -A`를 쓰지 않는다.
- 다른 세션이 이미 스테이징해 둔 파일이 있을 수 있다. 커밋 전에 `git diff --cached --name-only`를 확인하고, 내 파일만 담으려면 `git commit -- <내 경로들>`(경로 지정 커밋)을 쓴다. 그냥 `git commit`은 남이 스테이징한 것까지 담는다.
