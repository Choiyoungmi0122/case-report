# casereport 작업 규칙

## 프롬프트는 세 세트로 분리되어 있다 (2026-10-12 Scaffold 분리, 2026-11-26 실험용 Write 분리)
- 일반 Write: `backend/src/llm/prompts/` 바로 아래의 `chain1~7`, `chain3_verify.ts`, `chain7_checklist.ts`(투고용 CARE 체크리스트), `section_adequacy_review.ts`, `writeRules.ts`. 용어 판정기는 `backend/src/rag/openAILlmResolver.ts`.
- 실험용 Write(전문가 실험에 쓴 것): 분석 단계는 고정 사본 `backend/src/llm/prompts/studyWriteAnalysis/`, 질의응답·초안은 `prompts/studyWrite_*.ts`, 공통 원칙은 `prompts/common.ts`. **이 파일들은 고치지 않는다.** 해시가 실험 때와 같은지 `npm run test:prompt-sets`가 확인한다.
- Scaffold: `backend/src/llm/prompts/scaffold/`.
- 세트는 사례로 정한다(`backend/src/llm/promptSets.ts`의 `promptSetForCase`): scaffold 모드 → `scaffold`, write 모드 + 연구 세션 → `studyWrite`, 그 밖 → `write`.
- 자기 세트의 파일만 고치고, 고친 체인의 버전을 `backend/src/llm/promptRegistry.ts`에서 올린다(일반 Write 는 `CHAIN*`·`REVIEW`, Scaffold 는 `SCAFFOLD_*`).
- 공유 코드(`llm/client.ts`, `llm/schemas/`, `llm/chains.ts`, `questions/questionState.ts`, `config/careSectionRubric.ts`, `deid/`, `rag/` 매칭 코드)를 고치면 세 세트에 다 영향이 간다. 한 세트에만 넣을 동작은 `promptSet`으로 가른다. 자세한 규칙과 돌릴 테스트: `docs/prompt_sets_scaffold_write_v1.md`, 일반 Write 개선 기록: `docs/write_dev_2026-11_v1.md`.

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

## 공유 작업 트리
- 여러 세션이 같은 작업 트리를 쓴다. 자기 파일만 `git add -- <경로>`로 커밋하고, `git stash`·`git add -A`를 쓰지 않는다.
- 다른 세션이 이미 스테이징해 둔 파일이 있을 수 있다. 커밋 전에 `git diff --cached --name-only`를 확인하고, 내 파일만 담으려면 `git commit -- <내 경로들>`(경로 지정 커밋)을 쓴다. 그냥 `git commit`은 남이 스테이징한 것까지 담는다.
