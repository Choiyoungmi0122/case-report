/**
 * CARE 체크리스트(2013)의 13개 주제와 세부 30개 항목 (일반 Write 의 투고용 체크리스트, 2026-11-29).
 *
 * 출처: https://www.care-statement.org/checklist ("2013 CARE Checklist", CC BY-NC 4.0). 2026-11-29 에 페이지 본문과 대조했다.
 * 페이지는 3·5·8·9·10·11번의 세부 항목을 글머리표로 나열한다. 여기서는 체크리스트 양식의 관례대로 나열 순서에 a, b, c, d 를 붙였다.
 * `source` 는 페이지의 영문 문구이고 모델 입력에만 쓴다. `label` 은 화면과 Word 표에 쓰는 우리말 요약이다(공식 번역문이 아니다).
 *
 * 실험용 Write 의 `studyWrite/careItems.ts`(연구실 필수·선택 구분표)와는 별개다. 그 표는 3b·3c 를 합치는 등 번호가 공식 양식과 달라,
 * 학술지에 내는 체크리스트에는 쓰지 않는다.
 */
export interface CareChecklistItem {
  code: string;
  /** 이 항목이 보통 적히는 원고 섹션 */
  sectionId: string;
  topic: string;
  label: string;
  source: string;
}

export const CARE_CHECKLIST_ITEMS: CareChecklistItem[] = [
  { code: '1', sectionId: 'TITLE', topic: '제목', label: '주된 진단 또는 개입과 "증례보고"라는 말', source: 'The diagnosis or intervention of primary focus followed by the words "case report".' },
  { code: '2', sectionId: 'KEYWORDS', topic: '핵심어', label: '진단·개입을 나타내는 핵심어 2~5개("증례보고" 포함)', source: '2 to 5 key words that identify diagnoses or interventions in this case report (including "case report").' },
  { code: '3a', sectionId: 'ABSTRACT', topic: '초록', label: '소개: 이 증례의 고유한 점과 문헌에 더하는 것', source: 'Introduction: What is unique about this case and what does it add to the scientific literature?' },
  { code: '3b', sectionId: 'ABSTRACT', topic: '초록', label: '환자의 주요 호소와 중요한 임상 소견', source: "The patient's main concerns and important clinical findings." },
  { code: '3c', sectionId: 'ABSTRACT', topic: '초록', label: '주요 진단, 개입, 결과', source: 'The primary diagnoses, interventions, and outcomes.' },
  { code: '3d', sectionId: 'ABSTRACT', topic: '초록', label: '결론: 이 증례에서 얻는 교훈', source: 'Conclusion: What are one or more "take-away" lessons from this case report?' },
  { code: '4', sectionId: 'INTRODUCTION', topic: '서론', label: '이 증례가 고유한 이유의 간략한 요약(문헌 인용 가능)', source: 'Briefly summarizes why this case is unique and may include medical literature references.' },
  { code: '5a', sectionId: 'PATIENT_INFORMATION', topic: '환자 정보', label: '비식별된 환자 정보(나이, 성별 등)', source: 'De-identified patient specific information.' },
  { code: '5b', sectionId: 'PATIENT_INFORMATION', topic: '환자 정보', label: '환자의 주요 호소와 증상', source: 'Primary concerns and symptoms of the patient.' },
  { code: '5c', sectionId: 'PATIENT_INFORMATION', topic: '환자 정보', label: '의학적·가족·심리사회적 이력(관련 유전 정보 포함)', source: 'Medical, family, and psychosocial history including relevant genetic information.' },
  { code: '5d', sectionId: 'PATIENT_INFORMATION', topic: '환자 정보', label: '관련된 과거 개입과 그 결과', source: 'Relevant past interventions and their outcomes.' },
  { code: '6', sectionId: 'CLINICAL_FINDINGS', topic: '임상 소견', label: '중요한 신체 진찰 소견과 임상 소견', source: 'Describe significant physical examination (PE) and important clinical findings.' },
  { code: '7', sectionId: 'TIMELINE', topic: '타임라인', label: '이번 진료 과정의 과거·현재 정보를 시간 순서로 정리(그림 또는 표)', source: 'Historical and current information from this episode of care organized as a timeline (figure or table).' },
  { code: '8a', sectionId: 'DIAGNOSTIC_ASSESSMENT', topic: '진단 평가', label: '진단 방법(진찰, 검사, 영상, 설문·척도)', source: 'Diagnostic methods (PE, laboratory testing, imaging, surveys).' },
  { code: '8b', sectionId: 'DIAGNOSTIC_ASSESSMENT', topic: '진단 평가', label: '진단의 어려움', source: 'Diagnostic challenges.' },
  { code: '8c', sectionId: 'DIAGNOSTIC_ASSESSMENT', topic: '진단 평가', label: '진단(고려한 다른 진단 포함)', source: 'Diagnosis (including other diagnoses considered).' },
  { code: '8d', sectionId: 'DIAGNOSTIC_ASSESSMENT', topic: '진단 평가', label: '예후 특성(해당하는 경우)', source: 'Prognostic characteristics when applicable.' },
  { code: '9a', sectionId: 'THERAPEUTIC_INTERVENTIONS', topic: '치료 개입', label: '개입의 종류(약물, 수술, 예방 등)', source: 'Types of therapeutic intervention (pharmacologic, surgical, preventive).' },
  { code: '9b', sectionId: 'THERAPEUTIC_INTERVENTIONS', topic: '치료 개입', label: '개입의 시행 방법(용량, 강도, 기간)', source: 'Administration of therapeutic intervention (dosage, strength, duration).' },
  { code: '9c', sectionId: 'THERAPEUTIC_INTERVENTIONS', topic: '치료 개입', label: '개입의 변경과 그 이유', source: 'Changes in therapeutic interventions with explanations.' },
  { code: '10a', sectionId: 'FOLLOW_UP_OUTCOMES', topic: '추적 관찰 및 결과', label: '임상의와 환자가 평가한 결과', source: 'Clinician- and patient-assessed outcomes if available.' },
  { code: '10b', sectionId: 'FOLLOW_UP_OUTCOMES', topic: '추적 관찰 및 결과', label: '중요한 추적 검사 결과', source: 'Important follow-up diagnostic and other test results.' },
  { code: '10c', sectionId: 'FOLLOW_UP_OUTCOMES', topic: '추적 관찰 및 결과', label: '개입 순응도와 내약성(어떻게 평가했는지)', source: 'Intervention adherence and tolerability. (How was this assessed?)' },
  { code: '10d', sectionId: 'FOLLOW_UP_OUTCOMES', topic: '추적 관찰 및 결과', label: '이상반응과 예상하지 못한 사건', source: 'Adverse and unanticipated events.' },
  { code: '11a', sectionId: 'DISCUSSION_CONCLUSION', topic: '고찰', label: '이 증례 접근의 강점과 한계', source: 'Strengths and limitations in your approach to this case.' },
  { code: '11b', sectionId: 'DISCUSSION_CONCLUSION', topic: '고찰', label: '관련 의학 문헌에 대한 논의', source: 'Discussion of the relevant medical literature.' },
  { code: '11c', sectionId: 'DISCUSSION_CONCLUSION', topic: '고찰', label: '결론의 근거', source: 'The rationale for your conclusions.' },
  { code: '11d', sectionId: 'DISCUSSION_CONCLUSION', topic: '고찰', label: '이 증례의 주요 교훈(한 문단의 결론)', source: 'The primary "take-away" lessons from this case report (without references) in a one paragraph conclusion.' },
  { code: '12', sectionId: 'PATIENT_PERSPECTIVE', topic: '환자 관점', label: '받은 치료에 대한 환자의 관점', source: 'The patient should share their perspective on the treatment(s) they received.' },
  { code: '13', sectionId: 'INFORMED_CONSENT', topic: '동의', label: '환자의 동의', source: 'The patient should give informed consent. (Provide if requested.)' }
];

export const CARE_CHECKLIST_SECTION_NAMES: Record<string, string> = {
  TITLE: '제목',
  KEYWORDS: '핵심어',
  ABSTRACT: '초록',
  INTRODUCTION: '서론',
  PATIENT_INFORMATION: '환자 정보',
  CLINICAL_FINDINGS: '임상 소견',
  TIMELINE: '타임라인',
  DIAGNOSTIC_ASSESSMENT: '진단 평가',
  THERAPEUTIC_INTERVENTIONS: '치료 개입',
  FOLLOW_UP_OUTCOMES: '추적 관찰 및 결과',
  DISCUSSION_CONCLUSION: '고찰',
  PATIENT_PERSPECTIVE: '환자 관점',
  INFORMED_CONSENT: '동의'
};

/** 원고에 실리는 순서 */
export const CARE_CHECKLIST_SECTION_ORDER = Object.keys(CARE_CHECKLIST_SECTION_NAMES);

export type CareItemStatus = 'REPORTED' | 'PARTIAL' | 'NOT_REPORTED' | 'CHECK';

export const CARE_ITEM_STATUS_LABELS: Record<CareItemStatus, string> = {
  REPORTED: '보고됨',
  PARTIAL: '일부 보고',
  NOT_REPORTED: '없음',
  CHECK: '확인 필요'
};

export interface CareItemChecklistEntry {
  code: string;
  /** 화면이 항목 표를 따로 갖지 않도록 주제와 항목 문구를 함께 저장한다. */
  topic: string;
  label: string;
  status: CareItemStatus;
  /** 그 내용이 실제로 적힌 섹션. 찾지 못했으면 '' */
  sectionId: string;
  /** 원고에 적힌 그대로의 문장 앞부분. 위치를 찾는 데 쓴다. 찾지 못했으면 '' */
  quote: string;
  note: string;
}

export interface CareItemChecklist {
  items: CareItemChecklistEntry[];
  generatedAt: string;
  promptVersion: string;
  model: string;
}
