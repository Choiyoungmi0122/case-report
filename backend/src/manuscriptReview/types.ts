import { CareSection, SectionStatus } from '../types';

export type ImportedManuscriptSourceType = 'draft_reference' | 'imported_manuscript';
export type ManuscriptBlockType = 'heading' | 'paragraph' | 'table' | 'other';
export type ManuscriptReviewSectionId = `${CareSection}` | 'KEYWORDS';
export type ManuscriptReviewStatus =
  | 'PARSED'
  | 'NEEDS_SECTION_CONFIRMATION'
  | 'REVIEW_READY'
  | 'REVIEWED'
  | 'FAILED';
export type ManuscriptSectionCandidateStatus = 'PENDING' | 'CONFIRMED' | 'REJECTED';
export type ManuscriptMatchBasis = 'heading' | 'keyword' | 'semantic' | 'manual' | 'fallback';

export const MANUSCRIPT_REVIEW_SECTION_IDS: ManuscriptReviewSectionId[] = [
  'TITLE',
  'KEYWORDS',
  'ABSTRACT',
  'INTRODUCTION',
  'PATIENT_INFORMATION',
  'CLINICAL_FINDINGS',
  'TIMELINE',
  'DIAGNOSTIC_ASSESSMENT',
  'THERAPEUTIC_INTERVENTIONS',
  'FOLLOW_UP_OUTCOMES',
  'DISCUSSION_CONCLUSION',
  'PATIENT_PERSPECTIVE',
  'INFORMED_CONSENT'
];

export interface ImportedDocumentBlock {
  blockId: string;
  blockType: ManuscriptBlockType;
  text: string;
  headingLevel?: number;
  order: number;
}

export interface ManuscriptSectionCandidate {
  candidateId: string;
  blockIds: string[];
  headingText?: string;
  detectedText: string;
  matchedSection: ManuscriptReviewSectionId | null;
  confidence: number;
  matchBasis: ManuscriptMatchBasis;
  needsUserConfirmation: boolean;
  candidateSections: ManuscriptReviewSectionId[];
  status: ManuscriptSectionCandidateStatus;
  confirmedSection?: ManuscriptReviewSectionId;
  /** USER_REJECTED: 사용자가 뺌. NOT_CARE_CONTENT: 내용 분류가 CARE 본문이 아니라고 봄(저자, 참고문헌 등) */
  rejectedReason?: string;
  /** 원고에서의 순서 (내용 기반 분류, contentMapper.ts) */
  order?: number;
  /** 내용 분류가 함께 고려한 다른 섹션 */
  alternativeSection?: ManuscriptReviewSectionId;
  /** 이 조각에 든 문장 번호의 처음과 끝 */
  unitRange?: [number, number];
}

/** 섹션을 어떻게 나눴는지. content: 문장 내용으로(MR-SEC), heading: 소제목 글자로(예전 방식, 내용 분류가 실패했을 때) */
export interface ManuscriptSectionMapping {
  mode: 'content' | 'heading';
  promptVersion?: string;
  model?: string;
  unitCount?: number;
  /** 판정을 받지 못한 문장 수 */
  unlabeledCount?: number;
  mappedAt?: string;
  /** 내용 분류가 실패해 소제목 방식으로 돌아갔을 때의 이유 */
  error?: string;
}

export interface ManuscriptSectionAssessment {
  sectionId: ManuscriptReviewSectionId;
  status: SectionStatus;
  rationaleText: string;
}

export interface ManuscriptSectionReviewResult {
  sectionId: ManuscriptReviewSectionId;
  detectedText: string;
  matchedSection: ManuscriptReviewSectionId | null;
  confidence: number;
  assessmentStatus: SectionStatus;
  adequacy: 'INSUFFICIENT' | 'BORDERLINE' | 'ADEQUATE';
  summary: string;
  missingItems: string[];
  depthIssues: string[];
  suggestedQuestions: string[];
}

export interface ManuscriptReviewRunResult {
  sectionAssessments: ManuscriptSectionAssessment[];
  sectionResults: ManuscriptSectionReviewResult[];
  commonMissingItems: Array<{
    item: string;
    relatedSectionIds: CareSection[];
    category?:
      | 'psychosocial_context'
      | 'symptom_course'
      | 'functional_impact'
      | 'treatment_response'
      | 'patient_perspective'
      | 'diagnostic_reasoning'
      | 'follow_up_outcome'
      | 'adverse_event'
      | 'consent'
      | 'timeline_clarification';
  }>;
  commonQuestionSets: Array<{
    question: string;
    targetSectionIds: CareSection[];
    category?:
      | 'psychosocial_context'
      | 'symptom_course'
      | 'functional_impact'
      | 'treatment_response'
      | 'patient_perspective'
      | 'diagnostic_reasoning'
      | 'follow_up_outcome'
      | 'adverse_event'
      | 'consent'
      | 'timeline_clarification';
  }>;
  sectionTextsBySection: Partial<Record<ManuscriptReviewSectionId, string>>;
}

export interface ManuscriptReviewDocument {
  id: string;
  createdAt: string;
  updatedAt: string;
  /** 올린 회원 */
  ownerId?: string | null;
  sourceType: ImportedManuscriptSourceType;
  fileName: string;
  parseStatus: ManuscriptReviewStatus;
  rawText: string;
  rawHtml?: string;
  blocks: ImportedDocumentBlock[];
  sectionCandidates: ManuscriptSectionCandidate[];
  sectionMapping?: ManuscriptSectionMapping | null;
  sectionTextsBySection: Partial<Record<ManuscriptReviewSectionId, string>>;
  reviewResults?: ManuscriptReviewRunResult | null;
  manualConfirmationRequired: boolean;
  errorMessage?: string | null;
}
