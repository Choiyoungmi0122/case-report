/**
 * 프롬프트 레지스트리: 체인마다 (1) 프롬프트 버전, (2) 시스템 프롬프트 템플릿 해시, (3) 지금 쓰는 모델을
 * 한 곳에서 묻는다.
 *
 * 왜 필요한가 (docs/prompt_chain_review_v1.md §3): 2026-10-11까지는 프롬프트를 고쳐도 promptVersion 이 그대로였고,
 * 어떤 캐시 키에도 프롬프트·모델이 들어가지 않아 옛 프롬프트의 결과가 재사용됐다. 이제
 *  - 캐시 항목에 `promptFingerprint`(버전 + 템플릿 해시 + 모델)를 남기고, 캐시 적중 판정에서 비교한다
 *    (지문이 없는 옛 항목은 호환을 위해 그대로 인정한다: 학생 V1 문서가 다시 LLM을 돌리지 않도록).
 *  - 성능 로그·생성 메타데이터·실험용 Write 이력에 promptVersion 과 promptTemplateHash 를 기록한다.
 *
 * 규칙: 시스템 프롬프트 문구를 고치면 여기의 버전을 올린다. 버전 이력은 아래 PROMPT_VERSION_HISTORY 에 적는다.
 */
import { createHash } from 'crypto';
import { chain1SystemPrompt } from './prompts/chain1_splitTag';
import { chain2SystemPrompt } from './prompts/chain2_assess';
import { chain3SystemPrompt } from './prompts/chain3_draft';
import { chain3VerifySystemPrompt } from './prompts/chain3_verify';
import { chain4MissingSystemPrompt } from './prompts/chain4_missing';
import { chain5QuestionSystemPrompt } from './prompts/chain5_questions';
import { chain6UpdateSystemPrompt } from './prompts/chain6_update';
import { chain7SystemPrompt } from './prompts/chain7_final';
import { chain7ChecklistSystemPrompt } from './prompts/chain7_checklist';
import { sectionAdequacyReviewSystemPrompt } from './prompts/section_adequacy_review';
import {
  STUDY_WRITE_CARE_CHECK_PROMPT_VERSION,
  STUDY_WRITE_DRAFT_PROMPT_VERSION,
  STUDY_WRITE_REVISE_PROMPT_VERSION,
  studyWriteCareCheckSystemPrompt,
  studyWriteDraftSystemPrompt,
  studyWriteReviseSystemPrompt
} from './prompts/studyWrite_draft';
import { STUDY_WRITE_QUESTIONS_PROMPT_VERSION, studyWriteGapQuestionsSystemPrompt } from './prompts/studyWrite_questions';
import { STUDY_WRITE_CARE_QUESTION_PROMPT_VERSION, studyWriteCareQuestionSystemPrompt } from './prompts/studyWrite_careQuestion';
import { STUDY_WRITE_CHAT_QUESTION_PROMPT_VERSION, studyWriteChatQuestionSystemPrompt } from './prompts/studyWrite_chatQuestion';
import {
  STUDY_WRITE_DISCUSSION_QUESTIONS_PROMPT_VERSION,
  studyWriteDiscussionQuestionsSystemPrompt
} from './prompts/studyWrite_discussionQuestions';
import {
  STUDY_WRITE_VERIFY_CROSS_PROMPT_VERSION,
  STUDY_WRITE_VERIFY_EVIDENCE_PROMPT_VERSION,
  STUDY_WRITE_VERIFY_SECTION_PROMPT_VERSION,
  studyWriteVerifyCrossSystemPrompt,
  studyWriteVerifyEvidenceSystemPrompt,
  studyWriteVerifySectionSystemPrompt
} from './prompts/studyWrite_verify';
import { MANUSCRIPT_SECTIONS_PROMPT_VERSION, manuscriptSectionsSystemPrompt } from './prompts/manuscript_sections';
import { getModelForChain } from './models';
import { PromptSet, SharedChainKey, SHARED_CHAIN_KEYS } from './promptSets';
import { chain1SystemPrompt as studyWriteChain1SystemPrompt } from './prompts/studyWriteAnalysis/chain1_splitTag';
import { chain2SystemPrompt as studyWriteChain2SystemPrompt } from './prompts/studyWriteAnalysis/chain2_assess';
import { chain3SystemPrompt as studyWriteChain3SystemPrompt } from './prompts/studyWriteAnalysis/chain3_draft';
import { chain4MissingSystemPrompt as studyWriteChain4SystemPrompt } from './prompts/studyWriteAnalysis/chain4_missing';
import { chain5QuestionSystemPrompt as studyWriteChain5SystemPrompt } from './prompts/studyWriteAnalysis/chain5_questions';
import { chain6UpdateSystemPrompt as studyWriteChain6SystemPrompt } from './prompts/studyWriteAnalysis/chain6_update';
import { chain7SystemPrompt as studyWriteChain7SystemPrompt } from './prompts/studyWriteAnalysis/chain7_final';
import { sectionAdequacyReviewSystemPrompt as studyWriteReviewSystemPrompt } from './prompts/studyWriteAnalysis/section_adequacy_review';
import { chain1SystemPrompt as scaffoldChain1SystemPrompt } from './prompts/scaffold/chain1_splitTag';
import { chain2SystemPrompt as scaffoldChain2SystemPrompt } from './prompts/scaffold/chain2_assess';
import {
  buildScaffoldRevealSystemPrompt,
  chain3SystemPrompt as scaffoldChain3SystemPrompt
} from './prompts/scaffold/chain3_draft';
import { chain4MissingSystemPrompt as scaffoldChain4SystemPrompt } from './prompts/scaffold/chain4_missing';
import { chain5QuestionSystemPrompt as scaffoldChain5SystemPrompt } from './prompts/scaffold/chain5_questions';
import { sectionAdequacyReviewSystemPrompt as scaffoldReviewSystemPrompt } from './prompts/scaffold/section_adequacy_review';

/**
 * 버전 이력 (문구가 바뀐 커밋 기준).
 *  - CHAIN1~7, REVIEW v1: 2026-04-29 ~ 2026-10-04 (`c18c6e5`). 학생 V1·Scaffold V2 의 고정 AI 초안은 이 v1 chain3 로 만들었다
 *    (promptTemplateHash e4e87023…, docs/study_ai_draft_prompt_provenance_v1.md).
 *  - CHAIN1~7, REVIEW v2: 2026-10-11 `0a56cfa` "프롬프트 정비" (공통 원칙 P1~P7 도입, 4부 구조). 그때 버전을 올리지 않아 여기서 소급해 v2 로 둔다.
 *  - CHAIN6 v3: 2026-10-11 답변-기록 충돌 정책을 "기록 우선, 차이는 표시"로 통일.
 *  - SW-Q2 v3 / SW-D v3 / SW-R v3 / SW-C v2: 2026-10-11 공통 원칙을 common.ts 에서 가져오도록 통일(문구 동일화).
 *  - SCAFFOLD-CHAIN1~5, SCAFFOLD-REVIEW v2: 2026-10-12 Scaffold 전용 사본으로 분리(`prompts/scaffold/`). 본문은 분리 시점의
 *    Write v2 와 같고, 라벨이 달라 템플릿 해시는 다르다. 이후 각자 따로 버전을 올린다.
 *  - CHAIN3_STUDY_REVEAL: 2026-10-12부터 Scaffold 사본의 CHAIN3 를 가리킨다. 분리 시점 본문이 같아 해시도 그대로다.
 *  - SCAFFOLD-CHAIN3 v3, CHAIN3_STUDY_REVEAL v3: 2026-10-12 Scaffold CHAIN3 개선(평가 후보 v3.2) 적용.
 *    고정 연구 사례(학생 V1, V2)는 고정 초안을 먼저 돌려주므로(routes/scaffold.ts) 영향이 없다.
 *  - SCAFFOLD-CHAIN3 v4, CHAIN3_STUDY_REVEAL v4: 2026-10-12 v3.3 규칙(없는 내용 서술·표기 변경·마무리 문장 금지) 적용.
 *    공개 단계는 공개하는 섹션만 생성하도록 바꿨다(대표 프롬프트는 치료 개입 전용).
 *  - SW-Q2 v4 / SW-D v4 / SW-R v4: 2026-10-12 `3d6e831` 국내 한의 증례보고 5편의 서술 관례 반영(docs/case_report_style_basis_v1.md).
 *  - SW-Q3 v1: 2026-10-12 CARE 점검의 "없음" 항목 하나를 쓰기 위한 질문 (새 체인).
 *  - SW-C v3: 2026-10-12 하위 요소 판정(subItems) 추가. 환자 정보·진단 평가·치료 개입·추적 관찰만 (docs/care_subelements_v1.md).
 *  - SW-D v5 / SW-R v5: 2026-10-12 섹션별 쓰기 규칙(studyWrite/careItems.ts)을 CARE 설명 문서 원문(Riley 2017)과 대조해 빠진 요소를 더함.
 *  - SW-D v6 / SW-R v6: 2026-10-12 초록 분량을 국내 관례(6~10문장)에서 CARE 기준(영문 100~250단어 수준, 학술지 규정 우선)으로 바꿈.
 *  - SW-D v7 / SW-R v7: 2026-10-12 우선순위 블록 추가: 제1조건 CARE 세부 항목 완수, 제2조건 그 안에서 국내 증례보고 형식(사용자 결정).
 *  - SW-Q4 v1: 2026-10-12 수정 요청 채팅의 "질문 받기" (새 체인). CARE 점검의 빠진 필수 → 선택 → 세부 사항 순으로 질문 하나.
 *  - SW-Q2 v5 / SW-Q5 v1: 2026-10-13 프리셋 EMR 질문 사전 준비. SW-Q2 상한을 사용자 메시지로 받음(사전 준비 최대 4개), SW-Q5 는 질문이 5개 미만일 때 고찰(11a~11c) 질문으로 채우는 새 체인.
 *  - SW-Q5 v2: 2026-10-13 상한까지 채우지 않고 꼭 필요한 고찰 질문만 (사용자: "꼭 6개일 필요는 없다").
 *  - STUDY_WRITE_CHAIN1~7, STUDY_WRITE_REVIEW: 2026-11-26 실험용 Write 사례의 분석 단계를 고정 사본(prompts/studyWriteAnalysis/)으로 분리.
 *    본문·라벨·해시는 전문가 실험 때의 CHAIN1~5 v2, CHAIN6 v3, CHAIN7 v2, REVIEW v2 와 같다(tests/llm/promptSets.test.ts 가 고정).
 *    이후 CHAIN1~7·REVIEW 는 일반 Write 만 쓴다.
 *  - CHAIN4 v3 / CHAIN5 v3: 2026-11-26 일반 Write 질문 품질(docs/write_dev_2026-11_v1.md). 이미 있는 정보·형식만 다른 것·더 깊은 세부를
 *    누락으로 내지 않기, 비식별 표기를 누락으로 보지 않기, 이미 묻고 답한 내용(새 입력) 다시 내지 않기, 섹션당 최대 2개,
 *    문장 작성 요청 금지.
 *  - CHAIN3 v3 / CHAIN6 v4 / CHAIN7 v3: 2026-11-26 일반 Write 초안 정확성. 사실 보존 규칙 F1~F7(prompts/writeRules.ts: 계획과 시행 구분,
 *    행위·진술 주체, 시점, 범위, 기록에 없는 연결, 표기 보존, 관례 문장)을 더하고 진단 평가·치료 개입·환자 관점 지침을 구체화.
 *  - CHAIN3V v1: 2026-11-26 일반 Write 초안 검증(새 체인). CHAIN3 초안을 섹션별로 문장 단위로 근거와 대조해 F1~F7 위반을 고치거나 지운다.
 *    WRITE_DRAFT_VERIFY=0 으로 끈다. Scaffold·실험용 Write 는 부르지 않는다.
 *  - CHAIN3 v4 / CHAIN3V v2 / CHAIN7 v4: 2026-11-26 일반 Write 타임라인에 방문 날짜. 근거 맨 위에 방문 번호별 날짜 표(새 입력)를 붙이고,
 *    타임라인은 그 날짜를 "2026년 3월 11일" 형식으로 쓴다. 초안의 방문 날짜는 외부 전송 때 가리지 않는다(deid/outbound.ts shieldVisitDates).
 *  - CHAIN7C v1 / CHAIN7 v5: 2026-11-29 일반 Write 투고용 CARE 체크리스트(새 체인). 최종 원고를 CARE 세부 항목 30개별로 판정하고 원고에서의
 *    위치를 낸다(llm/careItemChecklist.ts 가 위치를 다시 확인). WRITE_CARE_ITEM_CHECKLIST=0 으로 끈다. Scaffold·실험용 Write 는 부르지 않는다.
 *    CHAIN7 v5 는 핵심어를 CARE 2번 항목에 맞춤(2~5개, 그중 하나는 "증례보고").
 *  - SW-Q2 v4 로 되돌림: 2026-10-13 실험 진행 중(S01·S02)이라 v5 문구를 되돌림. 본문·해시가 S01 기록(d50ca841…)과 같다. 사전 준비 경로는 꺼 둠.
 *  - SW-Q4 v2: 2026-10-12 빠진 CARE 요소 목록 안에서만 질문(세부 사항 순서 삭제), 기전·이론적 근거·"기록에 있나요?" 질문 금지. 제목·초록·문헌 요소·빠진 것 없음은 코드가 거름.
 *  - SW-D v8 / SW-R v8: 2026-10-12 타임라인 진단 검사 칸 규칙(질의응답의 모든 답에서 검사·과거력, 타 기관 검사는 과거력 행). 타임라인은 섹션과 상관없이 모든 답을 받음(drafting.buildQaText, SW-C 입력도 같음).
 *  - SW-D v9 / SW-R v9: 2026-10-12 작업 규칙 1-1(다른 섹션용 답은 이 섹션 규칙에 맞는 사실만). 환자 정보·임상 소견·진단 평가·초록도 모든 답을 받음. 임상 소견에 타 기관 과거 검사·주소 중복 금지.
 *  - MR-SEC v1: 2026-11-30 원고 리뷰의 내용 기반 섹션 분류 (새 체인). 올린 원고의 문장마다 CARE 섹션을 판정한다. 고치지 않고 판정만.
 *  - SW-V1 v1 / SW-V2 v1 / SW-V3 v1: 2026-10-12 AI 원고 검사 (새 체인). V1 섹션별 기록·답 대조, V2 섹션 사이 불일치, V3 "근거 없음" 지적의 근거 다시 찾기. 고치지 않고 찾기만.
 */
export const PROMPT_VERSIONS = {
  CHAIN1: 'v2',
  CHAIN2: 'v2',
  CHAIN3: 'v4',
  /** 일반 Write 초안 검증(문장 단위로 근거와 대조해 고침). chains.ts 의 WRITE_DRAFT_VERIFY_VERSION 과 맞춘다. */
  CHAIN3V: 'v2',
  CHAIN4: 'v3',
  CHAIN5: 'v3',
  CHAIN6: 'v4',
  CHAIN7: 'v5',
  /** 일반 Write 투고용 CARE 체크리스트(최종 원고를 세부 항목별로 판정). */
  CHAIN7C: 'v1',
  REVIEW: 'v2',
  /** 공개 단계는 Scaffold 세트의 chain3 프롬프트를 쓴다. */
  CHAIN3_STUDY_REVEAL: 'v4',
  SCAFFOLD_CHAIN1: 'v2',
  SCAFFOLD_CHAIN2: 'v2',
  SCAFFOLD_CHAIN3: 'v4',
  SCAFFOLD_CHAIN4: 'v2',
  SCAFFOLD_CHAIN5: 'v2',
  SCAFFOLD_REVIEW: 'v2',
  /**
   * 실험용 Write 사례의 분석 단계. 전문가 실험(2026-10) 때의 본문·버전으로 고정한다(prompts/studyWriteAnalysis/).
   * 라벨은 "CHAIN1:v2"처럼 그때와 같게 내므로 템플릿 해시·캐시 지문도 그때와 같다. 올리지 않는다.
   */
  STUDY_WRITE_CHAIN1: 'v2',
  STUDY_WRITE_CHAIN2: 'v2',
  STUDY_WRITE_CHAIN3: 'v2',
  STUDY_WRITE_CHAIN4: 'v2',
  STUDY_WRITE_CHAIN5: 'v2',
  STUDY_WRITE_CHAIN6: 'v3',
  STUDY_WRITE_CHAIN7: 'v2',
  STUDY_WRITE_REVIEW: 'v2',
  SW_Q2: STUDY_WRITE_QUESTIONS_PROMPT_VERSION.split(':')[1],
  SW_D: STUDY_WRITE_DRAFT_PROMPT_VERSION.split(':')[1],
  SW_R: STUDY_WRITE_REVISE_PROMPT_VERSION.split(':')[1],
  SW_C: STUDY_WRITE_CARE_CHECK_PROMPT_VERSION.split(':')[1],
  SW_Q3: STUDY_WRITE_CARE_QUESTION_PROMPT_VERSION.split(':')[1],
  SW_Q4: STUDY_WRITE_CHAT_QUESTION_PROMPT_VERSION.split(':')[1],
  SW_Q5: STUDY_WRITE_DISCUSSION_QUESTIONS_PROMPT_VERSION.split(':')[1],
  SW_V1: STUDY_WRITE_VERIFY_SECTION_PROMPT_VERSION.split(':')[1],
  SW_V2: STUDY_WRITE_VERIFY_CROSS_PROMPT_VERSION.split(':')[1],
  SW_V3: STUDY_WRITE_VERIFY_EVIDENCE_PROMPT_VERSION.split(':')[1],
  // 원고 리뷰의 내용 기반 섹션 분류 (2026-11-30)
  MR_SEC: MANUSCRIPT_SECTIONS_PROMPT_VERSION.split(':')[1]
} as const;

export type PromptKey = keyof typeof PROMPT_VERSIONS;

const SYSTEM_PROMPTS: Record<PromptKey, string> = {
  CHAIN1: chain1SystemPrompt,
  CHAIN2: chain2SystemPrompt,
  CHAIN3: chain3SystemPrompt,
  CHAIN3V: chain3VerifySystemPrompt,
  CHAIN4: chain4MissingSystemPrompt,
  CHAIN5: chain5QuestionSystemPrompt,
  CHAIN6: chain6UpdateSystemPrompt,
  CHAIN7: chain7SystemPrompt,
  CHAIN7C: chain7ChecklistSystemPrompt,
  REVIEW: sectionAdequacyReviewSystemPrompt,
  // 공개 단계는 공개하는 섹션만 쓴다(2026-10-12 v4). V2 의 공개 섹션인 치료 개입 프롬프트를 대표로 등록한다.
  // 다른 섹션을 공개할 때의 실제 프롬프트 해시는 생성 메타데이터(routes/scaffold.ts)에 따로 남는다.
  CHAIN3_STUDY_REVEAL: buildScaffoldRevealSystemPrompt('THERAPEUTIC_INTERVENTIONS'),
  SCAFFOLD_CHAIN1: scaffoldChain1SystemPrompt,
  SCAFFOLD_CHAIN2: scaffoldChain2SystemPrompt,
  SCAFFOLD_CHAIN3: scaffoldChain3SystemPrompt,
  SCAFFOLD_CHAIN4: scaffoldChain4SystemPrompt,
  SCAFFOLD_CHAIN5: scaffoldChain5SystemPrompt,
  SCAFFOLD_REVIEW: scaffoldReviewSystemPrompt,
  STUDY_WRITE_CHAIN1: studyWriteChain1SystemPrompt,
  STUDY_WRITE_CHAIN2: studyWriteChain2SystemPrompt,
  STUDY_WRITE_CHAIN3: studyWriteChain3SystemPrompt,
  STUDY_WRITE_CHAIN4: studyWriteChain4SystemPrompt,
  STUDY_WRITE_CHAIN5: studyWriteChain5SystemPrompt,
  STUDY_WRITE_CHAIN6: studyWriteChain6SystemPrompt,
  STUDY_WRITE_CHAIN7: studyWriteChain7SystemPrompt,
  STUDY_WRITE_REVIEW: studyWriteReviewSystemPrompt,
  SW_Q2: studyWriteGapQuestionsSystemPrompt,
  SW_D: studyWriteDraftSystemPrompt,
  SW_R: studyWriteReviseSystemPrompt,
  SW_C: studyWriteCareCheckSystemPrompt,
  SW_Q3: studyWriteCareQuestionSystemPrompt,
  SW_Q4: studyWriteChatQuestionSystemPrompt,
  SW_Q5: studyWriteDiscussionQuestionsSystemPrompt,
  SW_V1: studyWriteVerifySectionSystemPrompt,
  SW_V2: studyWriteVerifyCrossSystemPrompt,
  SW_V3: studyWriteVerifyEvidenceSystemPrompt,
  MR_SEC: manuscriptSectionsSystemPrompt
};

/** getModelForChain 의 키. */
const MODEL_KEYS: Record<PromptKey, string> = {
  CHAIN1: 'chain1',
  CHAIN2: 'chain2',
  CHAIN3: 'chain3',
  CHAIN3V: 'chain3',
  CHAIN4: 'chain4',
  CHAIN5: 'chain5',
  CHAIN6: 'chain6',
  CHAIN7: 'chain7',
  CHAIN7C: 'chain7',
  REVIEW: 'review',
  CHAIN3_STUDY_REVEAL: 'chain3',
  SCAFFOLD_CHAIN1: 'chain1',
  SCAFFOLD_CHAIN2: 'chain2',
  SCAFFOLD_CHAIN3: 'chain3',
  SCAFFOLD_CHAIN4: 'chain4',
  SCAFFOLD_CHAIN5: 'chain5',
  SCAFFOLD_REVIEW: 'review',
  STUDY_WRITE_CHAIN1: 'chain1',
  STUDY_WRITE_CHAIN2: 'chain2',
  STUDY_WRITE_CHAIN3: 'chain3',
  STUDY_WRITE_CHAIN4: 'chain4',
  STUDY_WRITE_CHAIN5: 'chain5',
  STUDY_WRITE_CHAIN6: 'chain6',
  STUDY_WRITE_CHAIN7: 'chain7',
  STUDY_WRITE_REVIEW: 'review',
  SW_Q2: 'chain5',
  SW_D: 'chain6',
  SW_R: 'chain6',
  SW_C: 'chain4',
  SW_Q3: 'chain4',
  SW_Q4: 'chain4',
  SW_Q5: 'chain6',
  SW_V1: 'chain6',
  SW_V2: 'chain6',
  SW_V3: 'chain4',
  MR_SEC: 'review'
};

/** 기존 generationMetadata.promptTemplateHash 와 같은 방식: sha256(version + system prompt, 구분자 포함). */
export function promptTemplateHash(key: PromptKey): string {
  return templateHashOf(promptVersionLabel(key), SYSTEM_PROMPTS[key]);
}

/** 버전 라벨과 시스템 프롬프트 본문으로 템플릿 해시를 낸다(promptTemplateHash 와 같은 계산). 섹션별 프롬프트처럼 등록 본문과 다른 실제 본문에 쓴다. */
export function templateHashOf(versionLabel: string, systemPrompt: string): string {
  return createHash('sha256').update([versionLabel, systemPrompt].join('\n\n---\n\n')).digest('hex');
}

/** 예: "CHAIN3:v2", "SW-D:v3", "SCAFFOLD-CHAIN3:v2" */
export function promptVersionLabel(key: PromptKey): string {
  // 실험용 Write 분석 단계는 실험 때와 같은 라벨("CHAIN1:v2")을 낸다.
  if (key.startsWith('STUDY_WRITE_')) return `${key.replace('STUDY_WRITE_', '')}:${PROMPT_VERSIONS[key]}`;
  const name = key.startsWith('SW_')
    ? key.replace('SW_', 'SW-')
    : key.startsWith('MR_')
      ? key.replace('MR_', 'MR-')
    : key.startsWith('SCAFFOLD_')
      ? key.replace('SCAFFOLD_', 'SCAFFOLD-')
      : key;
  return `${name}:${PROMPT_VERSIONS[key]}`;
}

/** 세트에 맞는 키. scaffold 세트의 CHAIN1~5·REVIEW 는 SCAFFOLD_* 키, 나머지는 그대로. */
export function promptKeyFor(key: SharedChainKey | 'CHAIN6' | 'CHAIN7', set: PromptSet = 'write'): PromptKey {
  if (set === 'studyWrite') return `STUDY_WRITE_${key}` as PromptKey;
  if (set === 'scaffold' && key !== 'CHAIN6' && key !== 'CHAIN7') return `SCAFFOLD_${key}` as PromptKey;
  return key;
}

export function promptModel(key: PromptKey): string {
  return getModelForChain(MODEL_KEYS[key]);
}

/** 캐시 항목에 남기는 지문. 버전·템플릿·모델 중 하나라도 바뀌면 달라진다. */
export function promptFingerprint(key: PromptKey): string {
  return `${promptVersionLabel(key)}|${promptTemplateHash(key).slice(0, 16)}|${promptModel(key)}`;
}

/**
 * chainCache / chainPerformanceLogs 의 chainName 에서 프롬프트 키를 찾는다.
 * 예: "CHAIN1", "REVIEW:THERAPEUTIC_INTERVENTIONS", "CHAIN3_STUDY_REVEAL:THERAPEUTIC_INTERVENTIONS".
 */
export function promptKeyForChainName(chainName: string, set: PromptSet = 'write'): PromptKey | undefined {
  const head = String(chainName || '').split(':')[0].toUpperCase();
  if (head === 'CHAIN3_STUDY_REVEAL') return 'CHAIN3_STUDY_REVEAL';
  if ((SHARED_CHAIN_KEYS as string[]).includes(head)) return promptKeyFor(head as SharedChainKey, set);
  if (head === 'CHAIN6' || head === 'CHAIN7') return promptKeyFor(head, set);
  if (head in PROMPT_VERSIONS) return head as PromptKey;
  return undefined;
}

export function promptMetaForChainName(chainName: string, set: PromptSet = 'write'):
  | { promptVersion: string; promptTemplateHash: string; model: string; promptFingerprint: string }
  | undefined {
  const key = promptKeyForChainName(chainName, set);
  if (!key) return undefined;
  return {
    promptVersion: promptVersionLabel(key),
    promptTemplateHash: promptTemplateHash(key),
    model: promptModel(key),
    promptFingerprint: promptFingerprint(key)
  };
}

export function promptMeta(key: PromptKey) {
  return {
    promptVersion: promptVersionLabel(key),
    promptTemplateHash: promptTemplateHash(key),
    model: promptModel(key),
    promptFingerprint: promptFingerprint(key)
  };
}
