import { randomUUID } from 'crypto';
import { callLLMWithSchema, LLMUsageMetrics } from './client';
import { Chain1OutputSchema, EvidenceCard } from './schemas/chain1_splitTag';
import { Chain2OutputSchema, SectionAssessment } from './schemas/chain2_assess';
import { Chain3ModelOutputSchema, SectionDraft } from './schemas/chain3_draft';
import { Chain4MissingOutputSchema, CommonMissingItem, SectionMissing } from './schemas/chain4_missing';
import { Chain5QuestionOutputSchema, CommonQuestionSet, SectionQuestionSet } from './schemas/chain5_questions';
import { Chain6ModelOutputSchema, Chain6SectionUpdateOutput } from './schemas/chain6_update';
import { FinalDraftModelOutputSchema, FinalDraft } from './schemas/chain7_final';
import { CareSection, CareSectionEnum } from './schemas/common';
import { cardMatchesSection } from './evidenceScope';
import {
  SectionAdequacyReviewOutput,
  SectionAdequacyReviewOutputSchema
} from './schemas/section_adequacy_review';
import { buildCareRubricSummary, careSectionRubricMap, SupportedCareSectionId } from '../config/careSectionRubric';
import { chainLabel, chainPrompts, PromptSet } from './promptSets';
import { chain3VerifySystemPrompt, buildChain3VerifyUserPrompt } from './prompts/chain3_verify';
import { summarizeError } from '../utils/errorSummary';
import { buildVisitDateTable, collectVisitDates, findNonVisitDates, monthDayKeysInText } from '../utils/visitDates';
import { Chain3VerifyOutputSchema, DraftVerification } from './schemas/chain3_verify';
import { buildScaffoldChain3SystemPrompt, isScaffoldChain3Section } from './prompts/scaffold/chain3_draft';
import { filterScaffoldDraftText, isFilterReportEmpty } from './postFilters/scaffoldDraftFilter';
import {
  buildSectionHintsFromTerms,
  normalizeLookupKey,
  normalizeTextWithTerms
} from '../rag/termNormalizer';
import { TermNormalizationResult } from '../rag/types';
import { RetrievedTermResolver } from '../rag/resolver';
import {
  COMMON_QUESTION_FALLBACK_TEMPLATES,
  inferQuestionCategoryFromText,
  normalizeQuestionComparisonKey,
  normalizeQuestionText
} from '../questions/questionTemplates';
import { DeidentifiedEMR, deidentifyEMR } from '../deid';
import { deidentifyCaseEMRs } from '../deid';
import { isFixedStudyCaseText } from '../study/cases/defaultStudyCase';
import {
  DeidentifiedVisitRecord,
  PendingTermConfirmation,
  ReviewRequiredState
} from '../types';
import { repairSplitClinicalEvidenceCards } from '../utils/evidenceCardRepair';

import { getModelForChain } from './models';
export { getModelForChain };

const CORE_AI_SECTIONS: CareSection[] = [
  'PATIENT_INFORMATION',
  'CLINICAL_FINDINGS',
  'TIMELINE',
  'DIAGNOSTIC_ASSESSMENT',
  'THERAPEUTIC_INTERVENTIONS',
  'FOLLOW_UP_OUTCOMES',
  'PATIENT_PERSPECTIVE'
];

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type VisitInput = {
  index: number;
  date: string;
  text: string;
};

type DeidentifiedVisitInput = {
  index: number;
  date: string;
  text: string;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
};

type PreprocessedChain1Input = {
  deidentifiedEMRs: DeidentifiedVisitRecord[];
  deidentifiedVisits: DeidentifiedVisitInput[];
  preparedVisits: PreparedVisit[];
  pendingTermConfirmations: PendingTermConfirmation[];
  reviewRequired: ReviewRequiredState | null;
};

type TermDecisionMap = Map<string, PendingTermConfirmation>;

type PreparedClause = {
  sourceText: string;
  normalizedText: string;
  terms: TermNormalizationResult[];
  sectionHints: CareSection[];
  start: number;
  end: number;
  score: number;
};

type PreparedVisit = {
  index: number;
  date: string;
  text: string;
  normalizedText: string;
  clauses: PreparedClause[];
};

type NormalizerSemanticMatcher = NonNullable<Parameters<typeof normalizeTextWithTerms>[1]>['semanticMatcher'];
type NormalizerLlmResolver = RetrievedTermResolver;

type ChainRuntimeMeta = {
  onUsage?: (usage: LLMUsageMetrics | null) => void;
  /** 프롬프트 세트. 사례 mode 가 scaffold 이면 'scaffold' (llm/promptSets.ts). 없으면 write. */
  promptSet?: PromptSet;
  /** CHAIN3 섹션별 생성: 이 섹션만 쓰게 한다. Scaffold 세트에서만 쓴다 (2026-10-12, 실험용 Scaffold 공개 단계). */
  sectionIds?: string[];
};

function normalizeForGrounding(text: string): string {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function uniqueStrings(items: string[]): string[] {
  return Array.from(new Set((items || []).map((item) => String(item || '').trim()).filter(Boolean)));
}

function uniqueSections(items: string[]): CareSection[] {
  const validSet = new Set(CareSectionEnum.options);
  return Array.from(
    new Set(
      (items || [])
        .map((item) => String(item || '').trim())
        .filter((item): item is CareSection => validSet.has(item as CareSection))
    )
  );
}

function clampConfidence(value: number | undefined): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0.85;
  return Math.max(0, Math.min(1, Number(value.toFixed(3))));
}

// Chain1's evidenceType is a per-card content judgement, so it is a steadier
// signal than the free-form tags array and guarantees a card reaches the
// section its own type names.
const EVIDENCE_TYPE_SECTION: Record<string, CareSection> = {
  patient_information: 'PATIENT_INFORMATION',
  clinical_finding: 'CLINICAL_FINDINGS',
  timeline: 'TIMELINE',
  diagnostic_assessment: 'DIAGNOSTIC_ASSESSMENT',
  therapeutic_intervention: 'THERAPEUTIC_INTERVENTIONS',
  treatment: 'THERAPEUTIC_INTERVENTIONS',
  follow_up_outcome: 'FOLLOW_UP_OUTCOMES',
  patient_perspective: 'PATIENT_PERSPECTIVE'
};

function inferEvidenceType(sectionHints: CareSection[]): string {
  if (sectionHints.includes('THERAPEUTIC_INTERVENTIONS')) return 'treatment';
  if (sectionHints.includes('FOLLOW_UP_OUTCOMES')) return 'follow_up_outcome';
  if (sectionHints.includes('DIAGNOSTIC_ASSESSMENT')) return 'diagnostic_assessment';
  if (sectionHints.includes('TIMELINE')) return 'timeline';
  if (sectionHints.includes('CLINICAL_FINDINGS')) return 'clinical_finding';
  if (sectionHints.includes('PATIENT_INFORMATION')) return 'patient_information';
  if (sectionHints.includes('PATIENT_PERSPECTIVE')) return 'patient_perspective';
  return 'other';
}

function isSingleLetterClinicalAbbreviation(text: string, periodIndex: number): boolean {
  const letter = text[periodIndex - 1] || '';
  const beforeLetter = text[periodIndex - 2] || '';
  const followingText = text.slice(periodIndex + 1);
  return (
    /[A-Za-z]/.test(letter) &&
    !/[A-Za-z]/.test(beforeLetter) &&
    /^\s*[a-z][A-Za-z-]*/.test(followingText)
  );
}

/**
 * `attachParentheticals`(일반 Write): 문장 끝 뒤에 따로 적힌 괄호 덧말을 앞 절에 붙인다.
 *   "…무렵부터 심해짐. (배우자 진술)" 은 마침표에서 잘려 "(배우자 진술)" 이 혼자 한 절이 됐고, 근거 카드에서
 *   누구의 진술인지·무엇에 대한 설명인지가 떨어져 나갔다(2026-11-26 기준선: 남편의 "(노인복지관 봉사 모임)" 이
 *   환자의 사회력으로 쓰임). 같은 줄에서 바로 앞 절에 붙여 한 절로 둔다.
 */
export function splitIntoClauses(
  text: string,
  options: { attachParentheticals?: boolean } = {}
): Array<{ text: string; start: number; end: number }> {
  const clauses: Array<{ text: string; start: number; end: number }> = [];
  let clauseStart = 0;

  const pushClause = (rawStart: number, rawEnd: number) => {
    const raw = text.slice(rawStart, rawEnd);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const start = rawStart + raw.indexOf(trimmed);
    clauses.push({
      text: trimmed,
      start,
      end: start + trimmed.length
    });
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '\n') {
      pushClause(clauseStart, index);
      clauseStart = index + 1;
      continue;
    }
    if (!'.!?'.includes(character)) continue;
    if (character === '.' && isSingleLetterClinicalAbbreviation(text, index)) continue;
    // Decimal numbers ("5.61g", "0.5cc") and list numbering ("1. 불면") are not
    // sentence ends; splitting there cut dosages in half.
    if (character === '.' && /\d/.test(text[index - 1] || '')) {
      if (/\d/.test(text[index + 1] || '')) continue;
      if (/^\d+$/.test(text.slice(clauseStart, index).trim())) continue;
    }

    let end = index + 1;
    while (end < text.length && '.!?'.includes(text[end])) end += 1;
    pushClause(clauseStart, end);
    clauseStart = end;
    index = end - 1;
  }

  pushClause(clauseStart, text.length);

  if (clauses.length === 0 && text.trim()) {
    clauses.push({
      text: text.trim(),
      start: 0,
      end: text.trim().length
    });
  }

  if (options.attachParentheticals) {
    const merged: Array<{ text: string; start: number; end: number }> = [];
    for (const clause of clauses) {
      const previous = merged[merged.length - 1];
      const isParenthetical = /^\([^()\n]{1,80}\)[.!?]*$/.test(clause.text);
      const sameLine = previous ? !text.slice(previous.end, clause.start).includes('\n') : false;
      if (previous && isParenthetical && sameLine) {
        previous.text = text.slice(previous.start, clause.end);
        previous.end = clause.end;
      } else {
        merged.push({ ...clause });
      }
    }
    return merged;
  }

  return clauses;
}

function scoreClause(clauseText: string, terms: TermNormalizationResult[]): number {
  const normalized = normalizeForGrounding(clauseText);
  let score = Math.min(6, normalized.length / 24);
  if (/\d/.test(clauseText)) score += 0.7;
  if (/[A-Za-z]{2,}/.test(clauseText)) score += 0.2;
  if (terms.length > 0) score += 1.2 + terms.length * 0.4;
  if (clauseText.includes('진단') || clauseText.includes('평가')) score += 0.5;
  if (clauseText.includes('치료') || clauseText.includes('처방') || clauseText.includes('복용')) score += 0.5;
  if (clauseText.includes('호전') || clauseText.includes('악화') || clauseText.includes('추적')) score += 0.4;
  return Number(score.toFixed(3));
}

function splitDraftSentences(text: string): string[] {
  return String(text || '')
    .split(/(?<=[.!?。！？])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

function characterBigrams(text: string): Set<string> {
  const normalized = normalizeForGrounding(text);
  const bigrams = new Set<string>();
  for (let index = 0; index < normalized.length - 1; index += 1) {
    bigrams.add(normalized.slice(index, index + 2));
  }
  return bigrams;
}

// A draft sentence usually merges several evidence cards, so support is judged
// against the pooled evidence (how much of the sentence is covered at all),
// while links go to the individual cards that overlap it most.
const UNSUPPORTED_COVERAGE_THRESHOLD = 0.4;
const EVIDENCE_LINK_THRESHOLD = 0.4;

/**
 * 문장별 근거 연결(evidenceLinks)·미지원 문장(unsupportedClaims)은 **휴리스틱**이다.
 * 모델에게 문장별 인용을 요구하지 않고, 초안 문장과 근거 카드 본문의 문자 2-gram 겹침으로 추정한다
 * (연결 임계 0.4, 미지원 판정은 겹침 비율 0.4 미만·12자 이상 문장). 화면·DOCX 부록에도 이 성격을 밝힌다.
 */
function buildDraftTraceability(params: {
  draftText: string;
  evidenceCards: EvidenceCard[];
  preferredEvidenceIds?: string[];
  supplementalTexts?: string[];
}) {
  const sentences = splitDraftSentences(params.draftText);
  const preferredIds = new Set(params.preferredEvidenceIds || []);
  const cardBigrams = params.evidenceCards.map((card) => ({
    id: card.id,
    bigrams: new Set([...characterBigrams(card.sourceText || ''), ...characterBigrams(card.normalizedText || '')])
  }));
  const pooledBigrams = new Set<string>();
  for (const card of cardBigrams) card.bigrams.forEach((bigram) => pooledBigrams.add(bigram));
  for (const text of params.supplementalTexts || []) {
    characterBigrams(text).forEach((bigram) => pooledBigrams.add(bigram));
  }

  const analysed = sentences.map((sentence) => {
    const sentenceBigrams = characterBigrams(sentence);
    const covered = Array.from(sentenceBigrams).filter((bigram) => pooledBigrams.has(bigram)).length;
    const coverage = covered / Math.max(sentenceBigrams.size, 1);
    const ranked = cardBigrams
      .map((card) => {
        const overlap = Array.from(card.bigrams).filter((bigram) => sentenceBigrams.has(bigram)).length;
        return {
          id: card.id,
          score: overlap / Math.max(Math.min(card.bigrams.size, sentenceBigrams.size), 1)
        };
      })
      .filter((item) => item.score >= EVIDENCE_LINK_THRESHOLD)
      .sort(
        (a, b) =>
          Number(preferredIds.has(b.id)) - Number(preferredIds.has(a.id)) || b.score - a.score
      )
      .slice(0, 3)
      .map((item) => item.id);

    return { sentence, coverage, evidenceCardIds: uniqueStrings(ranked) };
  });

  const evidenceLinks = analysed.map(({ sentence, evidenceCardIds }) => ({ sentence, evidenceCardIds }));

  const unsupportedClaims = analysed
    .filter((item) => item.sentence.length >= 12 && item.coverage < UNSUPPORTED_COVERAGE_THRESHOLD)
    .map((item) => ({
      sentence: item.sentence,
      reason: '자동 문자 일치 검사에서 이 문장과 충분히 겹치는 기록 근거를 찾지 못했습니다. 실제 근거 여부는 기록을 확인해 판단하세요.'
    }));

  return { evidenceLinks, unsupportedClaims };
}

/** 테스트에서 휴리스틱 근거 연결을 직접 확인할 때 쓴다(tests/rag/termNormalizer.test.ts). */
export function buildSectionDraftTraceability(params: {
  draftText: string;
  evidenceCards: EvidenceCard[];
  preferredEvidenceIds?: string[];
  supplementalTexts?: string[];
}) {
  return buildDraftTraceability(params);
}

function toStoredDeidentifiedVisitRecord(
  deidentifiedEMR: DeidentifiedEMR,
  visit: VisitInput
): DeidentifiedVisitRecord {
  return {
    visitIndex: visit.index,
    visitDate: visit.date || '',
    emrId: deidentifiedEMR.emrId,
    deidentifiedText: deidentifiedEMR.deidentifiedText,
    phiSpans: deidentifiedEMR.phiSpans,
    replacementMap: deidentifiedEMR.replacementMap,
    riskLevel: deidentifiedEMR.riskLevel
  };
}

function buildReviewRequiredState(visits: DeidentifiedVisitRecord[]): ReviewRequiredState | null {
  const highestRisk = visits.some((visit) => visit.riskLevel === 'HIGH')
    ? 'HIGH'
    : visits.some((visit) => visit.riskLevel === 'MEDIUM')
      ? 'MEDIUM'
      : null;

  if (!highestRisk) return null;

  return {
    riskLevel: highestRisk,
    reasons: visits
      .filter((visit) => visit.riskLevel === highestRisk)
      .map((visit) => `Visit ${visit.visitIndex} de-identification risk is ${visit.riskLevel}.`),
    createdAt: new Date().toISOString()
  };
}

function buildPendingTermConfirmations(preparedVisits: PreparedVisit[]): PendingTermConfirmation[] {
  const seen = new Set<string>();
  const pending: PendingTermConfirmation[] = [];

  for (const visit of preparedVisits) {
    for (const clause of visit.clauses) {
      for (const term of clause.terms) {
        if (!term.needsUserConfirmation) continue;
        const key = `${visit.index}:${clause.sourceText}:${term.surface}:${term.termId}`;
        if (seen.has(key)) continue;
        seen.add(key);

        pending.push({
          pendingId: randomUUID(),
          visitIndex: visit.index,
          visitDate: visit.date || '',
          sourceText: clause.sourceText,
          normalizedText: clause.normalizedText,
          surface: term.surface,
          normalizedTerm: term.normalizedTerm || '',
          termId: term.termId,
          category: term.category,
          matchType: term.matchType,
          confidence: term.confidence,
          needsUserConfirmation: true,
          candidates: term.candidates || [],
          status: 'PENDING',
          decisionReuseKey: buildTermDecisionReuseKey(term.surface, term.candidates || [], term.category),
          reuseEligible: isReuseEligible(term)
        });
      }
    }
  }

  return pending;
}

function buildPendingOccurrenceKey(params: {
  visitIndex: number;
  sourceText: string;
  surface: string;
  termId: string;
}) {
  return `${params.visitIndex}:${params.sourceText}:${params.surface}:${params.termId}`;
}

function buildTermDecisionReuseKey(
  surface: string,
  candidates: Array<{ termId: string }>,
  category: string
): string {
  const normalizedSurface = normalizeLookupKey(surface);
  const candidateKey = (candidates || [])
    .map((item) => item.termId)
    .filter(Boolean)
    .sort()
    .join('|');
  return `${category}:${normalizedSurface}:${candidateKey}`;
}

function isReuseEligible(term: Pick<
  TermNormalizationResult,
  'category' | 'preserveSurfaceForm' | 'semanticTags' | 'normalizationPolicy' | 'candidates'
>): boolean {
  if (term.preserveSurfaceForm) return false;
  if (term.normalizationPolicy === 'PRESERVE_ORIGINAL') return false;
  if (!term.candidates || term.candidates.length === 0) return false;
  if (['diagnosis', 'timeline_marker', 'other'].includes(term.category)) return false;

  const normalizedTags = new Set((term.semanticTags || []).map((item) => normalizeLookupKey(item)));
  if (normalizedTags.has('diagnosticuncertainty') || normalizedTags.has('timelinemarker')) {
    return false;
  }

  return true;
}

function buildTermDecisionMap(pendingTermConfirmations: PendingTermConfirmation[]): TermDecisionMap {
  const decisionMap = new Map<string, PendingTermConfirmation>();

  for (const item of pendingTermConfirmations || []) {
    if (item.status !== 'CONFIRMED' && item.status !== 'REJECTED') continue;

    decisionMap.set(
      buildPendingOccurrenceKey({
        visitIndex: item.visitIndex,
        sourceText: item.sourceText,
        surface: item.surface,
        termId: item.termId
      }),
      item
    );

    if (item.reuseEligible && item.decisionReuseKey) {
      decisionMap.set(`reuse:${item.decisionReuseKey}`, item);
    }
  }

  return decisionMap;
}

function applyTermDecisionToText(
  text: string,
  terms: TermNormalizationResult[],
  decisions: TermDecisionMap,
  params: {
    visitIndex: number;
    sourceText: string;
  }
): string {
  let nextText = text;
  for (const term of terms) {
    const decision =
      decisions.get(
        buildPendingOccurrenceKey({
          visitIndex: params.visitIndex,
          sourceText: params.sourceText,
          surface: term.surface,
          termId: term.termId
        })
      ) ||
      decisions.get(
        `reuse:${buildTermDecisionReuseKey(term.surface, term.candidates || [], term.category)}`
      );
    if (!decision) continue;
    const replacement =
      decision.status === 'CONFIRMED'
        ? decision.confirmedTerm || term.normalizedTerm
        : decision.customReplacement || '';
    if (!replacement) continue;
    nextText = nextText.split(term.surface).join(replacement);
  }
  return nextText;
}

function applyTermConfirmationDecisions(
  preparedVisits: PreparedVisit[],
  storedConfirmations: PendingTermConfirmation[] = []
): PreparedVisit[] {
  const decisions = buildTermDecisionMap(storedConfirmations);
  if (decisions.size === 0) return preparedVisits;

  return preparedVisits.map((visit) => {
    const nextClauses = visit.clauses.map((clause) => {
      const nextTerms = clause.terms.map((term) => {
        const decision =
          decisions.get(
            buildPendingOccurrenceKey({
              visitIndex: visit.index,
              sourceText: clause.sourceText,
              surface: term.surface,
              termId: term.termId
            })
          ) ||
          decisions.get(
            `reuse:${buildTermDecisionReuseKey(term.surface, term.candidates || [], term.category)}`
          );
        if (!decision) return term;

        if (decision.status === 'CONFIRMED') {
          return {
            ...term,
            normalizedTerm: decision.confirmedTerm || term.normalizedTerm,
            needsUserConfirmation: false
          };
        }

        if (decision.customReplacement) {
          return {
            ...term,
            normalizedTerm: decision.customReplacement,
            needsUserConfirmation: false
          };
        }

        return {
          ...term,
          normalizedTerm: '',
          needsUserConfirmation: false
        };
      });

      const normalizedText = applyTermDecisionToText(
        clause.normalizedText || clause.sourceText,
        nextTerms,
        decisions,
        {
          visitIndex: visit.index,
          sourceText: clause.sourceText
        }
      );

      return {
        ...clause,
        terms: nextTerms,
        normalizedText,
        sectionHints: uniqueSections([
          ...clause.sectionHints,
          ...buildSectionHintsFromTerms(nextTerms.filter((term) => !term.needsUserConfirmation))
        ])
      };
    });

    return {
      ...visit,
      clauses: nextClauses,
      normalizedText: nextClauses.map((clause) => clause.normalizedText).join(' ')
    };
  });
}

function mergePendingTermConfirmations(
  existing: PendingTermConfirmation[],
  nextPending: PendingTermConfirmation[]
): PendingTermConfirmation[] {
  const pendingByKey = new Map(
    (nextPending || []).map((item) => [
      buildPendingOccurrenceKey({
        visitIndex: item.visitIndex,
        sourceText: item.sourceText,
        surface: item.surface,
        termId: item.termId
      }),
      item
    ] as const)
  );
  const resolved = (existing || []).filter((item) => item.status !== 'PENDING');

  return [
    ...resolved,
    ...Array.from(pendingByKey.values()).map((item) => {
      const existingMatch = (existing || []).find(
        (candidate) =>
          buildPendingOccurrenceKey({
            visitIndex: candidate.visitIndex,
            sourceText: candidate.sourceText,
            surface: candidate.surface,
            termId: candidate.termId
          }) ===
          buildPendingOccurrenceKey({
            visitIndex: item.visitIndex,
            sourceText: item.sourceText,
            surface: item.surface,
            termId: item.termId
          })
      );

      if (!existingMatch || existingMatch.status === 'PENDING') {
        return {
          ...item,
          pendingId: existingMatch?.pendingId || item.pendingId
        };
      }

      return {
        ...existingMatch,
        pendingId: existingMatch.pendingId || item.pendingId
      };
    })
  ];
}

export async function preprocessVisitsForChain1(
  visits: VisitInput[],
  options: {
    storedConfirmations?: PendingTermConfirmation[];
    semanticMatcher?: NormalizerSemanticMatcher;
    llmResolver?: NormalizerLlmResolver;
    /** 실험용 Write: 날짜는 가리지 않는다 */
    keepDates?: boolean;
    /** 실험용 Write: 참여자가 이름을 지우고 올린 기록. 표지가 분명한 이름 규칙만 쓴다 */
    anonymizedRecord?: boolean;
    /** 일반 Write: 문장 뒤의 괄호 덧말("(배우자 진술)")을 앞 절에 붙인다 (splitIntoClauses 참고) */
    attachParentheticals?: boolean;
  } = {}
): Promise<PreprocessedChain1Input> {
  // The fixed virtual-patient study case has no real identifiers; running the
  // detector on it only produces false positives that corrupt the evidence text.
  const deidentifiedOnly: DeidentifiedEMR[] = isFixedStudyCaseText(visits.map((visit) => visit.text || ''))
    ? visits.map((visit) => ({
        emrId: `visit_${visit.index}`,
        originalTextStoredLocalOnly: true,
        deidentifiedText: visit.text || '',
        phiSpans: [],
        replacementMap: [],
        riskLevel: 'LOW'
      }))
    : await deidentifyCaseEMRs(
        visits.map((visit) => ({
          text: visit.text || '',
          emrId: `visit_${visit.index}`
        })),
        {
          ...(options.keepDates ? { dateMode: 'KEEP' as const } : {}),
          ...(options.anonymizedRecord ? { detectionProfile: 'anonymized_record' as const } : {})
        }
      );
  const deidentifiedResults = visits.map((visit, index) => ({
    visit,
    deidentifiedEMR: deidentifiedOnly[index]
  }));

  const deidentifiedEMRs = deidentifiedResults.map(({ visit, deidentifiedEMR }) =>
    toStoredDeidentifiedVisitRecord(deidentifiedEMR, visit)
  );

  const deidentifiedVisits: DeidentifiedVisitInput[] = deidentifiedResults.map(({ visit, deidentifiedEMR }) => ({
    index: visit.index,
    date: visit.date,
    text: deidentifiedEMR.deidentifiedText,
    riskLevel: deidentifiedEMR.riskLevel
  }));

  const reviewRequired = buildReviewRequiredState(deidentifiedEMRs);

  // Privacy gate ahead of every external call. `prepareVisitsForChain1` reaches
  // the OpenAI embedding and terminology-resolver APIs, so the HIGH-risk
  // decision has to be made BEFORE it runs - otherwise a case the system itself
  // flagged as still carrying identifiers would already have been sent out.
  // Returning early keeps the outbound call count at zero; the caller detects
  // `reviewRequired.riskLevel === 'HIGH'` and blocks the rest of the pipeline.
  if (reviewRequired?.riskLevel === 'HIGH') {
    return {
      deidentifiedEMRs,
      deidentifiedVisits,
      preparedVisits: [],
      pendingTermConfirmations: options.storedConfirmations || [],
      reviewRequired
    };
  }

  const preparedVisits = applyTermConfirmationDecisions(
    await prepareVisitsForChain1(deidentifiedVisits, options),
    options.storedConfirmations || []
  );
  const pendingTermConfirmations = mergePendingTermConfirmations(
    options.storedConfirmations || [],
    buildPendingTermConfirmations(preparedVisits)
  );

  return {
    deidentifiedEMRs,
    deidentifiedVisits,
    preparedVisits,
    pendingTermConfirmations,
    reviewRequired
  };
}

const CLAUSE_NORMALIZATION_CONCURRENCY = 6;
const CHAIN1_VISIT_CONCURRENCY = 8;
const CHAIN1_CLAUSES_PER_CALL = 20;

async function mapInOrderWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function prepareVisitsForChain1(
  visits: DeidentifiedVisitInput[],
  options: {
    semanticMatcher?: NormalizerSemanticMatcher;
    llmResolver?: NormalizerLlmResolver;
    attachParentheticals?: boolean;
  } = {}
): Promise<PreparedVisit[]> {
  // The semantic matcher builds its terminology index lazily on first use;
  // warm it once so concurrent clauses do not each trigger that build.
  const splitOptions = { attachParentheticals: Boolean(options.attachParentheticals) };
  const firstClause = splitIntoClauses(visits[0]?.text || '', splitOptions)[0];
  if (firstClause && options.semanticMatcher) {
    await normalizeTextWithTerms(firstClause.text, {
      semanticMatcher: options.semanticMatcher,
      llmResolver: options.llmResolver
    }).catch(() => undefined);
  }

  return Promise.all(
    visits.map(async (visit) => {
      const rawClauses = splitIntoClauses(visit.text || '', splitOptions);
      // Each clause needs its own embedding / resolver round trips, so waiting
      // for them one by one made preprocessing the slowest stage.
      const clauses: PreparedClause[] = await mapInOrderWithConcurrency(
        rawClauses,
        CLAUSE_NORMALIZATION_CONCURRENCY,
        async (clause) => {
          // 용어는 찾아 두되 본문은 바꾸지 않는다. 환자의 말("두근거림")과 기록 표기를 그대로
          // 두고, 사용자가 전문용어 확인에서 고른 것만 applyTermDecisionToText 로 반영한다
          // (사용자 결정 2026-10-11).
          const normalized = await normalizeTextWithTerms(clause.text, {
            semanticMatcher: options.semanticMatcher,
            llmResolver: options.llmResolver,
            rewriteText: false
          });
          return {
            sourceText: clause.text,
            normalizedText: normalized.normalizedText || clause.text,
            terms: normalized.terms,
            sectionHints: normalized.sectionHints,
            start: clause.start,
            end: clause.end,
            score: scoreClause(clause.text, normalized.terms)
          };
        }
      );

      const normalizedText = clauses.map((clause) => clause.normalizedText).join(' ');

      return {
        index: visit.index,
        date: visit.date,
        text: visit.text || '',
        normalizedText,
        clauses
      };
    })
  );
}

function selectPromptClauses(clauses: PreparedClause[], maxClauses = 40): PreparedClause[] {
  if (clauses.length <= maxClauses) return clauses;

  const selected = new Map<number, PreparedClause>();
  const sortedByScore = [...clauses].sort((a, b) => b.score - a.score);

  if (clauses[0]) selected.set(clauses[0].start, clauses[0]);
  if (clauses[clauses.length - 1]) selected.set(clauses[clauses.length - 1].start, clauses[clauses.length - 1]);

  for (const clause of sortedByScore) {
    if (selected.size >= maxClauses) break;
    selected.set(clause.start, clause);
  }

  return Array.from(selected.values()).sort((a, b) => a.start - b.start);
}

function buildNarrativeVisitPromptText(preparedVisits: PreparedVisit[]): string {
  return preparedVisits
    .map((visit) => {
      const selectedClauses = selectPromptClauses(visit.clauses);
      const clauseText = selectedClauses
        .map((clause, index) => {
          const termText =
            clause.terms.length > 0
              ? clause.terms
                  .map((term) =>
                    `${term.surface}=>${term.normalizedTerm || '(confirmation needed)'}:${term.matchType}:${term.confidence}`
                  )
                  .join(', ')
              : '-';
          const hintText = clause.sectionHints.length > 0 ? clause.sectionHints.join(', ') : '-';
          return [
            `- Clause ${index + 1}`,
            `  source: ${clause.sourceText}`,
            `  normalized: ${clause.normalizedText}`,
            `  sectionHints: ${hintText}`,
            `  terms: ${termText}`
          ].join('\n');
        })
        .join('\n');

      return [`[Visit ${visit.index}] date=${visit.date || '(unknown)'}`, clauseText].join('\n');
    })
    .join('\n\n');
}

function textSimilarity(a: string, b: string): number {
  const normalizedA = normalizeLookupKey(a);
  const normalizedB = normalizeLookupKey(b);
  if (!normalizedA || !normalizedB) return 0;
  if (normalizedA === normalizedB) return 1;
  if (normalizedA.includes(normalizedB) || normalizedB.includes(normalizedA)) {
    return Math.min(normalizedA.length, normalizedB.length) / Math.max(normalizedA.length, normalizedB.length);
  }

  const aTokens = normalizedA.match(/.{1,2}/g) || [];
  const bTokens = normalizedB.match(/.{1,2}/g) || [];
  const aSet = new Set(aTokens);
  const bSet = new Set(bTokens);
  const overlap = Array.from(aSet).filter((token) => bSet.has(token)).length;
  return overlap / Math.max(aSet.size, bSet.size, 1);
}

function findBestClauseMatch(cardText: string, visit: PreparedVisit | undefined): PreparedClause | null {
  if (!visit || !cardText.trim()) return null;

  let bestClause: PreparedClause | null = null;
  let bestScore = 0;

  for (const clause of visit.clauses) {
    const score = Math.max(
      textSimilarity(cardText, clause.sourceText),
      textSimilarity(cardText, clause.normalizedText)
    );
    if (score > bestScore) {
      bestScore = score;
      bestClause = clause;
    }
  }

  return bestScore >= 0.35 ? bestClause : null;
}

/**
 * `collapseRepeats`(일반 Write): 여러 방문에 글자까지 같은 내용으로 되풀이 적힌 근거(방문마다 다시 적는 진단명 목록,
 * 같은 처치 줄)를 한 줄로 묶고 방문 번호를 함께 적는다. 따로 두면 초안이 "2차 방문에서 진단이 추가되었다",
 * "진단명이 반복적으로 확인되었다"처럼 되풀이 자체를 사건으로 쓴다(2026-11-26 실행에서 확인).
 */
function collapseRepeatedEvidence(cards: EvidenceCard[]): Array<{ card: EvidenceCard; visits: number[] }> {
  const byText = new Map<string, { card: EvidenceCard; visits: number[] }>();
  const ordered: Array<{ card: EvidenceCard; visits: number[] }> = [];
  for (const card of cards) {
    const key = normalizeForGrounding(card.normalizedText || card.sourceText || '');
    const existing = key ? byText.get(key) : undefined;
    if (existing) {
      if (!existing.visits.includes(card.visitIndex)) existing.visits.push(card.visitIndex);
      continue;
    }
    const entry = { card, visits: [card.visitIndex] };
    if (key) byText.set(key, entry);
    ordered.push(entry);
  }
  return ordered;
}

/**
 * `visitDateTable`(일반 Write, 2026-11-26): 근거 맨 위에 방문 번호별 날짜 표를 붙인다. 타임라인 초안이 방문 날짜를 쓸 수 있게 한다.
 * 줄마다 날짜를 붙이지 않고 표로 한 번만 보낸다(줄 표기 "[visit N]"은 그대로라 다른 세트의 입력과 줄 형식이 같다).
 */
function buildTaggedEvidenceSummary(
  evidenceCards: EvidenceCard[],
  options: {
    includeVisitDates?: boolean;
    sectionIds?: readonly string[];
    collapseRepeats?: boolean;
    visitDateTable?: boolean;
  } = {}
): string {
  const sections = options.sectionIds ? CORE_AI_SECTIONS.filter((id) => options.sectionIds!.includes(id)) : CORE_AI_SECTIONS;
  const dateTable = options.visitDateTable ? buildVisitDateTable(evidenceCards) : '';
  const body = sections.map((sectionId) => {
    const relevant = evidenceCards.filter((card) => {
      const hints = uniqueSections([...(card.tags || []), ...(card.sectionHints || [])]);
      return hints.includes(sectionId);
    });

    if (options.collapseRepeats && relevant.length > 0) {
      const lines = collapseRepeatedEvidence(relevant).map(({ card, visits }) => {
        const sortedVisits = [...visits].sort((a, b) => a - b);
        const visitLabel =
          sortedVisits.length > 1 ? `visit ${sortedVisits.join(', ')} 에 같은 내용` : `visit ${sortedVisits[0]}`;
        return `- (${card.id}) [${visitLabel}] ${card.normalizedText || card.sourceText || ''}`;
      });
      return `[${sectionId}]\n${lines.join('\n')}`;
    }

    const items =
      relevant.length > 0
        ? relevant
            .map(
              (card) =>
                `- (${card.id}) [visit ${card.visitIndex}${
                  options.includeVisitDates && card.visitDateTime ? `, ${card.visitDateTime}` : ''
                }] ${card.normalizedText || card.sourceText || ''}`
            )
            .join('\n')
        : '- (none)';

    return `[${sectionId}]\n${items}`;
  }).join('\n\n');
  return dateTable ? `${dateTable}\n\n${body}` : body;
}

function buildSectionAssessmentSummary(
  evidenceCards: EvidenceCard[],
  targetSectionIds: CareSection[] = CORE_AI_SECTIONS
): string {
  return targetSectionIds.map((sectionId) => {
    const relevant = evidenceCards.filter((card) => {
      const hints = uniqueSections([...(card.tags || []), ...(card.sectionHints || [])]);
      return hints.includes(sectionId);
    });
    const items =
      relevant.length > 0
        ? relevant
            .map((card) => `- [visit ${card.visitIndex}] ${card.normalizedText || card.sourceText || ''}`)
            .join('\n')
        : '- (none)';
    return `[${sectionId}] evidenceCount=${relevant.length}\n${items}`;
  }).join('\n\n');
}

function getEvidenceForSection(evidenceCards: EvidenceCard[], sectionId: CareSection): EvidenceCard[] {
  return evidenceCards.filter((card) => cardMatchesSection(card, sectionId));
}

function hasMeaningfulText(cards: EvidenceCard[], minLength = 12): boolean {
  return cards.some((card) => String(card.normalizedText || card.sourceText || '').trim().length >= minLength);
}

function buildHeuristicAssessment(sectionId: CareSection, evidenceCards: EvidenceCard[]): SectionAssessment {
  const relevant = getEvidenceForSection(evidenceCards, sectionId);
  const count = relevant.length;

  if (sectionId === 'TITLE' || sectionId === 'ABSTRACT' || sectionId === 'INTRODUCTION' || sectionId === 'INFORMED_CONSENT') {
    return {
      sectionId,
      status: 'IMPOSSIBLE',
      rationaleText: '이 섹션은 EMR 근거만으로는 작성하기 어렵고 저자가 제공하는 맥락이 필요합니다.'
    };
  }

  if (sectionId === 'DISCUSSION_CONCLUSION') {
    return {
      sectionId,
      status: count > 0 ? 'INCOMPLETE' : 'IMPOSSIBLE',
      rationaleText:
        count > 0
          ? '증례 관련 근거는 일부 있으나 해석과 고찰에는 저자의 추가 입력이 필요합니다.'
          : '현재 EMR만으로는 고찰에 사용할 근거가 확인되지 않았습니다.'
    };
  }

  if (sectionId === 'PATIENT_PERSPECTIVE') {
    return {
      sectionId,
      status: hasMeaningfulText(relevant, 8) ? 'INCOMPLETE' : 'IMPOSSIBLE',
      rationaleText:
        hasMeaningfulText(relevant, 8)
          ? '환자가 표현한 내용이 일부 있으나 환자 관점을 충분히 기술하려면 직접적인 표현이나 맥락이 더 필요합니다.'
          : '현재 EMR에는 환자가 직접 표현한 관점이 명확히 기록되어 있지 않습니다.'
    };
  }

  if (sectionId === 'TIMELINE') {
    return {
      sectionId,
      status: count >= 2 ? 'READY' : count === 1 ? 'INCOMPLETE' : 'IMPOSSIBLE',
      rationaleText:
        count >= 2
          ? '시점이 드러나는 근거가 여러 개 있어 타임라인 초안을 구성할 수 있습니다.'
          : count === 1
            ? '시점 관련 근거가 일부 있으나 경과 전체를 구성하기에는 부족합니다.'
            : '타임라인 초안에 사용할 시점 근거를 찾지 못했습니다.'
    };
  }

  if (sectionId === 'THERAPEUTIC_INTERVENTIONS' || sectionId === 'FOLLOW_UP_OUTCOMES') {
    return {
      sectionId,
      status: count >= 2 ? 'READY' : count === 1 ? 'INCOMPLETE' : 'IMPOSSIBLE',
      rationaleText:
        count >= 2
          ? '치료 또는 경과 근거가 충분하여 EMR만으로 초안을 작성할 수 있습니다.'
          : count === 1
            ? '관련 근거가 일부 있으나 치료 또는 결과에 대한 세부 내용이 제한적입니다.'
            : '이 섹션에 사용할 치료 또는 경과 근거가 확인되지 않았습니다.'
    };
  }

  return {
    sectionId,
    status: count >= 1 ? 'READY' : 'IMPOSSIBLE',
    rationaleText:
      count >= 1
        ? '이 섹션의 초안을 작성할 수 있는 근거가 있습니다.'
        : '이 섹션의 초안을 작성할 근거가 아직 충분하지 않습니다.'
  };
}

function shouldRefineAssessmentWithLLM(
  sectionId: CareSection,
  heuristic: SectionAssessment,
  evidenceCards: EvidenceCard[]
): boolean {
  const relevant = getEvidenceForSection(evidenceCards, sectionId);
  const count = relevant.length;

  if (count === 0) {
    return false;
  }

  if (sectionId === 'PATIENT_PERSPECTIVE' || sectionId === 'DISCUSSION_CONCLUSION') {
    return true;
  }

  return heuristic.status === 'INCOMPLETE';
}

function buildDraftSummary(sectionDrafts: Array<{ sectionId: string; draftText?: string }>): string {
  return sectionDrafts
    .map((draft) => `[${draft.sectionId}]\n${draft.draftText || '(empty)'}`)
    .join('\n\n');
}

function buildSectionMissingSummary(sectionMissing: SectionMissing[]): string {
  return sectionMissing
    .map((item) => `[${item.sectionId}]\n${item.missingItems.length ? item.missingItems.map((v) => `- ${v}`).join('\n') : '- (none)'}`)
    .join('\n\n');
}

function buildCommonMissingSummary(commonMissing: CommonMissingItem[]): string {
  if (!commonMissing.length) return '(none)';
  return commonMissing
    .map(
      (item) =>
        `- ${item.item} (relatedSectionIds: ${(item.relatedSectionIds || []).join(', ') || 'none'}${
          item.category ? `, category: ${item.category}` : ''
        })`
    )
    .join('\n');
}

export function normalizeOverlapKey(text: string): string {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[?.,:;()[\]{}"'`~!@#$%^&*+=\\|/_\-\s]/g, '');
}

function tokenizeOverlapText(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[?.,:;()[\]{}"'`~!@#$%^&*+=\\|/_\-]/g, ' ')
    .replace(/가족/g, ' family ')
    .replace(/갈등/g, ' conflict ')
    .replace(/스트레스/g, ' stress ')
    .replace(/증상/g, ' symptom ')
    .replace(/변화/g, ' change ')
    .replace(/관련성|연결되었는지|연결/g, ' relation ')
    .replace(/요인/g, ' factor ')
    .replace(/설명해|알려줘|알려주세요|주세요|구체적으로|있다면|어떻게/g, ' ')
    .split(/\s+/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 2)
    .filter((item) => !['the', 'and', 'factor'].includes(item));
}

function questionSemanticSimilarity(a: string, b: string): number {
  const normalizedA = normalizeQuestionComparisonKey(a) || normalizeOverlapKey(a);
  const normalizedB = normalizeQuestionComparisonKey(b) || normalizeOverlapKey(b);
  if (!normalizedA || !normalizedB) return 0;
  if (normalizedA === normalizedB) return 1;

  const tokensA = new Set(tokenizeOverlapText(a));
  const tokensB = new Set(tokenizeOverlapText(b));
  const overlap = Array.from(tokensA).filter((token) => tokensB.has(token)).length;
  const jaccard = overlap / Math.max(tokensA.size + tokensB.size - overlap, 1);
  const coverage = overlap / Math.max(Math.min(tokensA.size, tokensB.size), 1);
  const charScore = textSimilarity(a, b);
  return Math.max(jaccard, coverage, charScore);
}

function preferQuestionText(current: string, candidate: string): string {
  const currentNormalized = normalizeQuestionText(current);
  const candidateNormalized = normalizeQuestionText(candidate);
  if (!currentNormalized) return candidateNormalized;
  if (!candidateNormalized) return currentNormalized;
  const currentHasKorean = /[가-힣]/.test(currentNormalized);
  const candidateHasKorean = /[가-힣]/.test(candidateNormalized);
  if (!currentHasKorean && candidateHasKorean) return candidateNormalized;
  if (currentHasKorean && !candidateHasKorean) return currentNormalized;
  return candidateNormalized.length < currentNormalized.length ? candidateNormalized : currentNormalized;
}

export function sanitizeGeneratedQuestionSets(result: {
  commonQuestions: CommonQuestionSet[];
  sectionQuestions: SectionQuestionSet[];
}): { commonQuestions: CommonQuestionSet[]; sectionQuestions: SectionQuestionSet[] } {
  const commonQuestions: CommonQuestionSet[] = [];
  for (const item of result.commonQuestions || []) {
    const normalizedQuestion = normalizeQuestionText(item.question, item.category);
    if (!normalizedQuestion) continue;
    commonQuestions.push({
      ...item,
      question: normalizedQuestion,
      category: item.category || inferQuestionCategoryFromText(normalizedQuestion)
    });
  }

  return {
    commonQuestions,
    sectionQuestions: (result.sectionQuestions || []).map((entry) => ({
      ...entry,
      questions: uniqueStrings(
        (entry.questions || [])
          .map((question) =>
            normalizeQuestionText(question, inferQuestionCategoryFromText(question))
          )
          .filter(Boolean)
      )
    }))
  };
}

function hasExplicitPsychosocialSignal(text: string): boolean {
  const normalized = normalizeOverlapKey(text);
  return [
    '가족',
    '가정',
    '스트레스',
    '직장',
    '갈등',
    '생활사건',
    '심리사회',
    '대인관계'
  ].some((keyword) => normalized.includes(normalizeOverlapKey(keyword)));
}

function inferCommonMissingCategory(item: {
  item: string;
  relatedSectionIds: string[];
  category?: CommonMissingItem['category'];
}): NonNullable<CommonMissingItem['category']> {
  if (item.category) return item.category;

  const sections = new Set(item.relatedSectionIds || []);
  const normalized = normalizeOverlapKey(item.item);

  if (
    sections.has('TIMELINE') &&
    sections.has('FOLLOW_UP_OUTCOMES')
  ) {
    return normalized.includes(normalizeOverlapKey('추적')) ||
      normalized.includes(normalizeOverlapKey('재방문'))
      ? 'follow_up_outcome'
      : 'symptom_course';
  }

  if (sections.has('THERAPEUTIC_INTERVENTIONS') && sections.has('FOLLOW_UP_OUTCOMES')) {
    return 'treatment_response';
  }

  if (sections.has('PATIENT_PERSPECTIVE') && sections.has('DISCUSSION_CONCLUSION')) {
    return 'patient_perspective';
  }

  if (sections.has('DIAGNOSTIC_ASSESSMENT') && sections.has('DISCUSSION_CONCLUSION')) {
    return 'diagnostic_reasoning';
  }

  if (sections.has('PATIENT_INFORMATION') && sections.has('DISCUSSION_CONCLUSION')) {
    return hasExplicitPsychosocialSignal(item.item) ? 'psychosocial_context' : 'functional_impact';
  }

  if (normalized.includes(normalizeOverlapKey('수면')) || normalized.includes(normalizeOverlapKey('식사')) || normalized.includes(normalizeOverlapKey('일상'))) {
    return 'functional_impact';
  }
  if (normalized.includes(normalizeOverlapKey('호전')) || normalized.includes(normalizeOverlapKey('잔여')) || normalized.includes(normalizeOverlapKey('치료 후'))) {
    return 'treatment_response';
  }
  if (normalized.includes(normalizeOverlapKey('추적')) || normalized.includes(normalizeOverlapKey('재방문'))) {
    return 'follow_up_outcome';
  }
  if (normalized.includes(normalizeOverlapKey('진단')) || normalized.includes(normalizeOverlapKey('감별')) || normalized.includes(normalizeOverlapKey('배제'))) {
    return 'diagnostic_reasoning';
  }
  if (normalized.includes(normalizeOverlapKey('환자')) || normalized.includes(normalizeOverlapKey('소감')) || normalized.includes(normalizeOverlapKey('느낀'))) {
    return 'patient_perspective';
  }
  if (normalized.includes(normalizeOverlapKey('부작용')) || normalized.includes(normalizeOverlapKey('이상반응'))) {
    return 'adverse_event';
  }
  if (normalized.includes(normalizeOverlapKey('동의'))) {
    return 'consent';
  }

  return 'symptom_course';
}

function isEligibleCommonMissing(item: CommonMissingItem): boolean {
  const sections = uniqueSections(item.relatedSectionIds || []);
  if (sections.length < 2) return false;

  const category = inferCommonMissingCategory(item);
  if (category === 'psychosocial_context') {
    const relevantSections = sections.filter((sectionId) =>
      ['PATIENT_INFORMATION', 'DIAGNOSTIC_ASSESSMENT', 'DISCUSSION_CONCLUSION', 'PATIENT_PERSPECTIVE'].includes(sectionId)
    );
    return relevantSections.length >= 2 && hasExplicitPsychosocialSignal(item.item);
  }

  if (category === 'adverse_event' || category === 'consent') {
    return false;
  }

  return true;
}

export function mergeCommonMissingWithOverlaps(result: {
  sectionMissing: SectionMissing[];
  commonMissing: CommonMissingItem[];
}): { sectionMissing: SectionMissing[]; commonMissing: CommonMissingItem[] } {
  const existingCommon = new Map<string, CommonMissingItem>();

  for (const item of result.commonMissing || []) {
    const key = normalizeOverlapKey(item.item);
    if (!key) continue;
    const existing = existingCommon.get(key);
    if (existing) {
      existing.relatedSectionIds = uniqueSections([...(existing.relatedSectionIds || []), ...(item.relatedSectionIds || [])]);
      existing.category = existing.category || item.category || inferCommonMissingCategory(item);
    } else {
      existingCommon.set(key, {
        item: item.item,
        relatedSectionIds: uniqueSections(item.relatedSectionIds || []),
        category: item.category || inferCommonMissingCategory(item)
      });
    }
  }

  const overlapMap = new Map<string, { item: string; relatedSectionIds: string[] }>();
  for (const section of result.sectionMissing || []) {
    for (const missingItem of section.missingItems || []) {
      const key = normalizeOverlapKey(missingItem);
      if (!key) continue;
      const entry = overlapMap.get(key);
      if (entry) {
        entry.relatedSectionIds = uniqueSections([...entry.relatedSectionIds, section.sectionId]);
      } else {
        overlapMap.set(key, {
          item: missingItem,
          relatedSectionIds: [section.sectionId]
        });
      }
    }
  }

  for (const [key, entry] of overlapMap.entries()) {
    if ((entry.relatedSectionIds || []).length < 2) continue;
    const existing = existingCommon.get(key);
    if (existing) {
      existing.relatedSectionIds = uniqueSections([...(existing.relatedSectionIds || []), ...(entry.relatedSectionIds || [])]);
    } else {
      existingCommon.set(key, {
        item: entry.item,
        relatedSectionIds: uniqueSections(entry.relatedSectionIds || []),
        category: inferCommonMissingCategory(entry)
      });
    }
  }

  const promotedKeys = new Set(
    Array.from(existingCommon.entries())
      .filter(([, item]) => isEligibleCommonMissing(item))
      .map(([key]) => key)
  );

  const sectionMissing = (result.sectionMissing || []).map((section) => ({
    ...section,
    missingItems: uniqueStrings((section.missingItems || []).filter((item) => !promotedKeys.has(normalizeOverlapKey(item))))
  }));

  return {
    sectionMissing,
    commonMissing: Array.from(existingCommon.values()).filter((item) => isEligibleCommonMissing(item))
  };
}

export function mergeCommonQuestionsWithOverlaps(result: {
  commonQuestions: CommonQuestionSet[];
  sectionQuestions: SectionQuestionSet[];
}): { commonQuestions: CommonQuestionSet[]; sectionQuestions: SectionQuestionSet[] } {
  const commonByKey = new Map<string, CommonQuestionSet>();

  function findParaphraseKey(question: string): string | null {
    const normalized = normalizeQuestionComparisonKey(question) || normalizeOverlapKey(question);
    if (!normalized) return null;

    for (const existingKey of commonByKey.keys()) {
      const existingQuestion = commonByKey.get(existingKey)?.question || '';
      if (questionSemanticSimilarity(question, existingQuestion) >= 0.72) {
        return existingKey;
      }
    }

    return normalized;
  }

  for (const item of result.commonQuestions || []) {
    const normalizedQuestion = normalizeQuestionText(item.question, item.category);
    const key = findParaphraseKey(normalizedQuestion);
    if (!key) continue;
    const existing = commonByKey.get(key);
    if (existing) {
      existing.targetSectionIds = uniqueSections([...(existing.targetSectionIds || []), ...(item.targetSectionIds || [])]);
      existing.category = existing.category || item.category;
      existing.question = preferQuestionText(existing.question, normalizedQuestion);
    } else {
      commonByKey.set(key, {
        question: normalizedQuestion,
        targetSectionIds: uniqueSections(item.targetSectionIds || []),
        category: item.category || inferQuestionCategoryFromText(normalizedQuestion)
      });
    }
  }

  const overlapByKey = new Map<string, { question: string; targetSectionIds: string[] }>();
  for (const section of result.sectionQuestions || []) {
    for (const question of section.questions || []) {
      const normalizedQuestion = normalizeQuestionText(question, inferQuestionCategoryFromText(question));
      const key = normalizeQuestionComparisonKey(normalizedQuestion) || normalizeOverlapKey(normalizedQuestion);
      if (!key) continue;
      const entry = overlapByKey.get(key);
      if (entry) {
        entry.targetSectionIds = uniqueSections([...entry.targetSectionIds, section.sectionId]);
      } else {
        overlapByKey.set(key, {
          question: normalizedQuestion,
          targetSectionIds: [section.sectionId]
        });
      }
    }
  }

  for (const [key, entry] of overlapByKey.entries()) {
    if ((entry.targetSectionIds || []).length < 2) continue;
    const existing = commonByKey.get(key);
    if (existing) {
      existing.targetSectionIds = uniqueSections([...(existing.targetSectionIds || []), ...(entry.targetSectionIds || [])]);
    } else {
      commonByKey.set(key, {
        question: entry.question,
        targetSectionIds: uniqueSections(entry.targetSectionIds || [])
      });
    }
  }

  const promotedKeys = new Set(
    Array.from(commonByKey.entries())
      .filter(([, item]) => (item.targetSectionIds || []).length >= 2)
      .map(([key]) => key)
  );

  const sectionQuestions = (result.sectionQuestions || []).map((section) => ({
    ...section,
    questions: uniqueStrings(
      (section.questions || [])
        .map((item) => normalizeQuestionText(item, inferQuestionCategoryFromText(item)))
        .filter((item) => item && !promotedKeys.has(normalizeQuestionComparisonKey(item)))
    )
  }));

  return {
    commonQuestions: Array.from(commonByKey.values())
      .filter((item) => (item.targetSectionIds || []).length >= 2)
      .slice(0, 3),
    sectionQuestions
  };
}

export function synthesizeCommonQuestionsFromMissing(commonMissing: CommonMissingItem[]): CommonQuestionSet[] {
  return (commonMissing || [])
    .filter((item) => isEligibleCommonMissing(item))
    .map((item) => {
      const category = inferCommonMissingCategory(item);
      return {
        question:
          COMMON_QUESTION_FALLBACK_TEMPLATES[category] ||
          '관련 변화와 배경을 구체적으로 설명해 주세요.',
        targetSectionIds: uniqueSections(item.relatedSectionIds || []),
        category
      };
    })
    .slice(0, 3);
}

function buildCompactRubricSummary(sectionIds: string[]): string {
  return buildCareRubricSummary(sectionIds);
}

function buildRubricSummaryForDrafts(sectionDrafts: Array<{ sectionId: string }>): string {
  const ids = sectionDrafts
    .map((draft) => draft.sectionId)
    .filter((sectionId): sectionId is SupportedCareSectionId => sectionId in careSectionRubricMap);
  return buildCareRubricSummary(ids);
}

function buildQnaSummary(qnaHistoryBySection: Record<string, Array<{ question: string; answer: string }>>): string {
  const sections = Object.entries(qnaHistoryBySection || {});
  if (sections.length === 0) return '(none)';

  return sections
    .map(([sectionId, history]) => {
      const items =
        history.length > 0
          ? history.map((item) => `- Q: ${item.question}\n  A: ${item.answer}`).join('\n')
          : '- (none)';
      // 공통 질문 답변은 여러 섹션에 해당한다. 어느 섹션에 쓸지는 질문 내용으로 판단한다.
      const heading = sectionId === '__COMMON__' ? '공통 질문(여러 섹션에 해당)' : sectionId;
      return `[${heading}]\n${items}`;
    })
    .join('\n\n');
}

function normalizeSectionDrafts(
  sectionDrafts: Array<{
    sectionId: SectionDraft['sectionId'];
    evidenceCardIdsUsed: string[];
    timelineEventIdsUsed?: string[];
    draftText: string;
    openIssues: string[];
    evidenceLinks?: Array<{ sentence: string; evidenceCardIds: string[] }>;
    unsupportedClaims?: Array<{ sentence: string; reason: string }>;
    postFilter?: SectionDraft['postFilter'];
    verification?: SectionDraft['verification'];
  }>,
  evidenceCards: EvidenceCard[]
): SectionDraft[] {
  const validIds = new Set(evidenceCards.map((card) => card.id));
  return sectionDrafts.map((draft) => ({
    ...draft,
    evidenceCardIdsUsed: uniqueStrings((draft.evidenceCardIdsUsed || []).filter((id) => validIds.has(id))),
    timelineEventIdsUsed: draft.timelineEventIdsUsed || [],
    ...buildDraftTraceability({
      draftText: draft.draftText || '',
      evidenceCards,
      preferredEvidenceIds: uniqueStrings((draft.evidenceCardIdsUsed || []).filter((id) => validIds.has(id)))
    })
  }));
}

function isGroundedInVisitText(snippet: string, visitText: string): boolean {
  const normalizedSnippet = normalizeForGrounding(snippet);
  const normalizedVisit = normalizeForGrounding(visitText);
  if (!normalizedSnippet || !normalizedVisit) return false;
  if (normalizedVisit.includes(normalizedSnippet)) return true;
  return textSimilarity(snippet, visitText) >= 0.45;
}

/**
 * CHAIN1 output grows with the record, and generation time grows with output,
 * so one call for the whole case was the second slowest stage. Visits are
 * independent for extraction, so each visit gets its own call and they run
 * concurrently.
 */
export async function runEvidenceSplit(
  preparedVisits: PreparedVisit[],
  runtimeMeta?: ChainRuntimeMeta
): Promise<EvidenceCard[]> {
  const needsSplit =
    preparedVisits.length > 1 ||
    preparedVisits.some((visit) => visit.clauses.length > CHAIN1_CLAUSES_PER_CALL);
  if (!needsSplit) {
    return runEvidenceSplitForVisits(preparedVisits, runtimeMeta);
  }

  // A long visit is further split into clause chunks: it keeps each call's
  // output short, and no clause has to be dropped to fit a prompt cap.
  const visitChunks = preparedVisits.flatMap((visit) => {
    const chunks: PreparedVisit[] = [];
    for (let start = 0; start < visit.clauses.length; start += CHAIN1_CLAUSES_PER_CALL) {
      chunks.push({ ...visit, clauses: visit.clauses.slice(start, start + CHAIN1_CLAUSES_PER_CALL) });
    }
    return chunks.length > 0 ? chunks : [visit];
  });

  const usages: Array<LLMUsageMetrics | null> = [];
  const cardsByVisit = await mapInOrderWithConcurrency(
    visitChunks,
    CHAIN1_VISIT_CONCURRENCY,
    (visit) =>
      runEvidenceSplitForVisits([visit], {
        promptSet: runtimeMeta?.promptSet,
        onUsage: (usage) => {
          usages.push(usage);
        }
      })
  );

  const reported = usages.filter((usage): usage is LLMUsageMetrics => Boolean(usage));
  runtimeMeta?.onUsage?.(
    reported.length > 0
      ? {
          promptTokens: reported.reduce((sum, usage) => sum + (usage.promptTokens || 0), 0),
          completionTokens: reported.reduce((sum, usage) => sum + (usage.completionTokens || 0), 0),
          totalTokens: reported.reduce((sum, usage) => sum + (usage.totalTokens || 0), 0)
        }
      : null
  );

  return cardsByVisit.flat();
}

async function runEvidenceSplitForVisits(
  preparedVisits: PreparedVisit[],
  runtimeMeta?: ChainRuntimeMeta
): Promise<EvidenceCard[]> {
  const deidentifiedVisits: DeidentifiedVisitInput[] = preparedVisits.map((visit) => ({
    index: visit.index,
    date: visit.date,
    text: visit.text,
    riskLevel: 'LOW'
  }));
  const structuredVisitsText = buildNarrativeVisitPromptText(preparedVisits);

  const prompts = chainPrompts(runtimeMeta?.promptSet).chain1;
  const result = await callLLMWithSchema(
    Chain1OutputSchema,
    prompts.system,
    prompts.user(structuredVisitsText),
    {
      model: getModelForChain('chain1'),
      label: chainLabel('CHAIN1 extraction', runtimeMeta?.promptSet),
      onUsage: runtimeMeta?.onUsage
    }
  );

  const normalizedCards: EvidenceCard[] = [];

  for (const card of result.evidenceCards || []) {
    const visitIndex = card.visitIndex || 1;
    const visit = preparedVisits.find((item) => item.index === visitIndex);
    const baseText = (card.sourceText || card.normalizedText || '').trim();
    const matchedClause = findBestClauseMatch(baseText, visit);
    const sourceText = matchedClause?.sourceText || card.sourceText || card.normalizedText || '';
    // 카드 본문은 기록 표기를 그대로 둔다(rewriteText:false, 사용자 결정 2026-10-11). 이전에는 여기서
    // 사전 치환을 다시 돌려 "두근거림"이 "심계"로 바뀌었고, 사용자가 전문용어 확인에서 고른 결과도 덮였다.
    // 절과 맞으면 그 절의 용어(의미 검색·판정기·사용자 결정이 반영된 것)를 쓰고, 맞는 절이 없을 때만 사전으로 용어를 찾는다.
    const localTerms = matchedClause
      ? null
      : (await normalizeTextWithTerms(sourceText, { rewriteText: false })).terms;
    const terms = matchedClause ? matchedClause.terms : localTerms || [];
    const typeSection = EVIDENCE_TYPE_SECTION[String(card.evidenceType || '').toLowerCase()];
    const modelTags = uniqueSections([...(typeSection ? [typeSection] : []), ...((card.tags || []) as string[])]);
    const sectionHints = uniqueSections([
      ...modelTags,
      ...(card.sectionHints || []),
      ...(matchedClause?.sectionHints || []),
      ...buildSectionHintsFromTerms(terms)
    ]);
    // 절의 normalizedText 는 원문에 사용자가 확정한 용어만 반영한 것이다. 맞는 절이 없으면 원문 그대로.
    const normalizedText = matchedClause?.normalizedText || sourceText;

    const groundedVisit = deidentifiedVisits.find((item) => item.index === visitIndex);
    if (!groundedVisit || !sourceText.trim() || !isGroundedInVisitText(sourceText, groundedVisit.text || '')) {
      continue;
    }

    normalizedCards.push({
      id: UUID_PATTERN.test(card.id || '') ? card.id : randomUUID(),
      visitIndex,
      visitDateTime: card.visitDateTime || groundedVisit.date || '',
      sourceText,
      normalizedText,
      evidenceType: card.evidenceType && card.evidenceType !== 'other'
        ? card.evidenceType
        : inferEvidenceType(sectionHints),
      tags: modelTags.length > 0 ? modelTags : sectionHints,
      sectionHints,
      terms,
      sourceRef: card.sourceRef,
      confidence: clampConfidence(card.confidence)
    });
  }

  return repairSplitClinicalEvidenceCards(normalizedCards, preparedVisits).cards as EvidenceCard[];
}

export async function runSectionAssessment(
  evidenceCards: EvidenceCard[],
  runtimeMeta?: ChainRuntimeMeta
): Promise<SectionAssessment[]> {
  const heuristicAssessments = (CareSectionEnum.options as CareSection[]).map((sectionId) =>
    buildHeuristicAssessment(sectionId, evidenceCards)
  );

  const llmTargetSectionIds = heuristicAssessments
    .filter((item) => shouldRefineAssessmentWithLLM(item.sectionId, item, evidenceCards))
    .map((item) => item.sectionId);

  if (llmTargetSectionIds.length === 0) {
    runtimeMeta?.onUsage?.(null);
    return heuristicAssessments;
  }

  const chain2Prompts = chainPrompts(runtimeMeta?.promptSet).chain2;
  const result = await callLLMWithSchema(
    Chain2OutputSchema,
    chain2Prompts.system,
    chain2Prompts.user({
      evidenceSummary: buildSectionAssessmentSummary(evidenceCards, llmTargetSectionIds),
      targetSectionIds: llmTargetSectionIds
    }),
    {
      model: getModelForChain('chain2'),
      label: chainLabel('CHAIN2 assessment', runtimeMeta?.promptSet),
      onUsage: runtimeMeta?.onUsage
    }
  );

  const llmBySection = new Map((result.sectionAssessments || []).map((item) => [item.sectionId, item]));

  return heuristicAssessments.map((item) => llmBySection.get(item.sectionId) || item);
}

/**
 * CHAIN3 사용자 프롬프트의 세 입력. 프롬프트 평가 스크립트(scripts/evalScaffoldPrompt.ts)도 같은 입력을 쓰도록 내보낸다.
 * includeVisitDates: 근거 줄에 방문 날짜를 붙인다(기본 false = 지금까지와 같은 입력).
 * sectionIds: 섹션별 생성. 섹션 상태·루브릭을 이 섹션으로 줄인다(기본: 7개 전체).
 * evidenceSectionIds: 근거 목록에 넣을 섹션(기본: sectionIds, 없으면 7개 전체). 다른 섹션 근거까지 보여 주려면 전체를 준다.
 */
export function buildChain3Inputs(
  evidenceCards: EvidenceCard[],
  sectionAssessments: SectionAssessment[],
  options: {
    includeVisitDates?: boolean;
    sectionIds?: readonly string[];
    evidenceSectionIds?: readonly string[];
    /** 일반 Write: 여러 방문에 같은 내용으로 되풀이된 근거를 한 줄로 묶는다 */
    collapseRepeats?: boolean;
    /** 일반 Write: 근거 맨 위에 방문 번호별 날짜 표를 붙인다 */
    visitDateTable?: boolean;
  } = {}
) {
  const sections = options.sectionIds ? CORE_AI_SECTIONS.filter((id) => options.sectionIds!.includes(id)) : CORE_AI_SECTIONS;
  return {
    evidenceText: buildTaggedEvidenceSummary(evidenceCards, {
      includeVisitDates: options.includeVisitDates,
      sectionIds: options.evidenceSectionIds || options.sectionIds,
      collapseRepeats: options.collapseRepeats,
      visitDateTable: options.visitDateTable
    }),
    statusSummary: (sectionAssessments || [])
      .filter((item) => !options.sectionIds || options.sectionIds.includes(item.sectionId))
      .map((item) => `[${item.sectionId}] status=${item.status}\nrationale=${item.rationaleText}`)
      .join('\n\n'),
    rubricSummary: buildCompactRubricSummary(sections)
  };
}

/** 모델 출력(CHAIN3)을 저장 형태로 정리한다: 근거 id 검증, 휴리스틱 근거 연결. 평가 스크립트도 쓴다. */
export function normalizeChain3Output(
  sectionDrafts: Parameters<typeof normalizeSectionDrafts>[0],
  evidenceCards: EvidenceCard[]
): SectionDraft[] {
  return normalizeSectionDrafts(sectionDrafts, evidenceCards);
}

/** CHAIN3V: 일반 Write 초안 검증. WRITE_DRAFT_VERIFY=0 이면 끈다. */
export const WRITE_DRAFT_VERIFY_VERSION = 'CHAIN3V:v2';
const DRAFT_VERIFY_CONCURRENCY = 4;

function isWriteDraftVerifyEnabled(): boolean {
  return process.env.WRITE_DRAFT_VERIFY !== '0';
}

/** 사례 전체 근거를 한 줄씩(같은 내용은 한 줄로, 방문 번호와 함께). 맨 위에 방문 번호별 날짜 표를 붙인다. */
function buildFlatEvidenceList(evidenceCards: EvidenceCard[]): string {
  const dateTable = buildVisitDateTable(evidenceCards);
  const lines = collapseRepeatedEvidence(evidenceCards).map(({ card, visits }) => {
    const sortedVisits = [...visits].sort((a, b) => a - b);
    const label = sortedVisits.length > 1 ? `visit ${sortedVisits.join(', ')} 에 같은 내용` : `visit ${sortedVisits[0]}`;
    return `- [${label}] ${card.normalizedText || card.sourceText || ''}`;
  });
  const body = lines.length > 0 ? lines.join('\n') : '- (none)';
  return dateTable ? `${dateTable}\n\n${body}` : body;
}

/**
 * 초안 한 섹션을 문장 단위로 근거와 대조해 고친다. 실패하면 원래 초안을 그대로 돌려준다(검증은 덧붙이는 단계라
 * 이것 때문에 초안 생성이 실패하면 안 된다).
 */
export async function runSectionDraftVerification(
  params: { sectionId: string; draftText: string; evidenceCards: EvidenceCard[] },
  runtimeMeta?: ChainRuntimeMeta
): Promise<{ draftText: string; verification?: DraftVerification }> {
  const paragraphs = String(params.draftText || '')
    .split(/\n+/)
    .map((paragraph) => splitDraftSentences(paragraph))
    .filter((sentences) => sentences.length > 0);
  const flat = paragraphs.flat();
  if (flat.length === 0) return { draftText: params.draftText };

  // 방문 날짜 표에도 근거 본문에도 없는 날짜가 든 문장. 모델이 "5일 전"을 계산해 날짜로 바꿔 쓴 경우를 검증이 놓치지 않게
  // 번호를 알려 준다(2026-11-26 실행: "5일 전 이삿짐을 옮긴 뒤" → "2026년 8월 27일경 이삿짐을 옮긴 뒤").
  // 근거 본문에 "4/8"로 적힌 날짜를 "4월 8일"로 쓴 것은 표기만 다른 것이라 짚지 않는다(짚었더니 맞는 날짜를 고쳤다).
  const visitDates = collectVisitDates(params.evidenceCards);
  const offTableDates = new Map<number, string[]>();
  if (visitDates.length > 0) {
    const evidenceDateKeys = monthDayKeysInText(
      params.evidenceCards.map((card) => `${card.sourceText || ''}\n${card.normalizedText || ''}`).join('\n')
    );
    flat.forEach((sentence, index) => {
      const found = findNonVisitDates(sentence, visitDates)
        .filter((date) => !evidenceDateKeys.has(`${date.month}-${date.day}`))
        .map((date) => date.text);
      if (found.length > 0) offTableDates.set(index + 1, found);
    });
  }

  let corrections: Array<{ index: number; verdict: 'fix' | 'remove'; rule: string; revised: string; reason: string }> = [];
  try {
    const result = await callLLMWithSchema(
      Chain3VerifyOutputSchema,
      chain3VerifySystemPrompt,
      buildChain3VerifyUserPrompt({
        sectionId: params.sectionId,
        numberedSentences: flat.map((sentence, index) => `${index + 1}. ${sentence}`).join('\n'),
        evidenceText: buildFlatEvidenceList(params.evidenceCards),
        offTableDateNote: Array.from(offTableDates.entries())
          .map(([index, found]) => `- ${index}번 문장: ${found.join(', ')}`)
          .join('\n')
      }),
      {
        model: getModelForChain('chain3'),
        label: `CHAIN3V verify ${params.sectionId}`,
        onUsage: runtimeMeta?.onUsage
      }
    );
    corrections = result.corrections || [];
  } catch (error) {
    console.warn(`[CHAIN3V verify ${params.sectionId}] skipped: ${summarizeError(error)}`);
    return { draftText: params.draftText };
  }

  // 안전 기준: 절반 넘게 지우라는 결과는 통째로 쓰지 않는다. 고친 문장이 원문보다 지나치게 길면 그 수정만 건너뛴다.
  const byIndex = new Map<number, (typeof corrections)[number]>();
  for (const item of corrections) {
    if (item.index >= 1 && item.index <= flat.length && !byIndex.has(item.index)) byIndex.set(item.index, item);
  }
  const removeCount = Array.from(byIndex.values()).filter((item) => item.verdict === 'remove').length;
  if (removeCount > flat.length / 2) {
    console.warn(`[CHAIN3V verify ${params.sectionId}] ignored: asked to remove ${removeCount}/${flat.length} sentences`);
    return {
      draftText: params.draftText,
      verification: { version: WRITE_DRAFT_VERIFY_VERSION, checkedSentences: flat.length, changes: [], skipped: byIndex.size }
    };
  }

  // 문장별 안전 기준. 모델이 낸 수정이라도 아래에 걸리면 원래 문장을 둔다.
  const pooledEvidence = new Set<string>();
  for (const card of params.evidenceCards) {
    characterBigrams(card.sourceText || '').forEach((bigram) => pooledEvidence.add(bigram));
    characterBigrams(card.normalizedText || '').forEach((bigram) => pooledEvidence.add(bigram));
  }
  const evidenceCoverage = (sentence: string) => {
    const bigrams = characterBigrams(sentence);
    const covered = Array.from(bigrams).filter((bigram) => pooledEvidence.has(bigram)).length;
    return covered / Math.max(bigrams.size, 1);
  };
  const numbersIn = (sentence: string): string[] => sentence.match(/\d+(?:\.\d+)?/g) || [];
  /** 적용하지 않을 이유. 없으면 null. */
  const unsafeFixReason = (before: string, revised: string, droppedDates: string[] = []): string | null => {
    if (!revised || revised === before) return 'no_change';
    // 지나치게 길어짐(새 내용을 보탬)
    if (revised.length > before.length * 1.6 + 30) return 'too_long';
    // 기록 말투·내부 표기
    if (/visit\s*\d/i.test(revised) || /(?:함|음|됨)\.?$/.test(revised)) return 'note_style';
    // 원래 문장의 수치(용량, 점수, 날짜)를 둘 이상 잃음: 맞는 사실을 문장에서 빼 버린 수정
    // 표에 없는 날짜를 근거 표현으로 되돌린 수정은 그 날짜의 숫자를 잃는 것이 맞으므로 세지 않는다.
    const revisedNumbers = numbersIn(revised);
    const allowedLoss = droppedDates.flatMap((date) => numbersIn(date));
    const lost = numbersIn(before).filter((value) => !revisedNumbers.includes(value) && !allowedLoss.includes(value)).length;
    return lost >= 2 ? 'lost_numbers' : null;
  };
  const logSkip = (cause: string, correction: { verdict: string; rule: string }, sentence: string) => {
    console.log(
      `[CHAIN3V verify ${params.sectionId}] not applied (${cause}) ${correction.verdict} ${correction.rule}: ${sentence.slice(0, 60)}`
    );
  };

  const changes: DraftVerification['changes'] = [];
  let skipped = 0;
  let cursor = 0;
  const rebuilt = paragraphs
    .map((sentences) =>
      sentences
        .map((sentence) => {
          cursor += 1;
          const correction = byIndex.get(cursor);
          if (!correction) return sentence;
          if (correction.verdict === 'remove') {
            // 낱말이 근거와 많이 겹치는 문장은 근거가 있는 문장이다. 지우지 않는다.
            if (evidenceCoverage(sentence) >= 0.6) {
              skipped += 1;
              logSkip('supported_by_evidence', correction, sentence);
              return sentence;
            }
            changes.push({ verdict: 'remove', rule: correction.rule, before: sentence, after: '', reason: correction.reason });
            return '';
          }
          const revised = String(correction.revised || '').trim();
          const unsafe = unsafeFixReason(sentence, revised, offTableDates.get(cursor) || []);
          if (unsafe) {
            skipped += 1;
            if (unsafe !== 'no_change') logSkip(unsafe, correction, sentence);
            return sentence;
          }
          changes.push({ verdict: 'fix', rule: correction.rule, before: sentence, after: revised, reason: correction.reason });
          return revised;
        })
        .filter(Boolean)
        .join(' ')
    )
    .filter(Boolean)
    .join('\n\n');

  return {
    draftText: changes.length > 0 ? rebuilt : params.draftText,
    verification: { version: WRITE_DRAFT_VERIFY_VERSION, checkedSentences: flat.length, changes, skipped }
  };
}

export async function runInitialSectionDrafts(
  evidenceCards: EvidenceCard[],
  sectionAssessments: SectionAssessment[],
  runtimeMeta?: ChainRuntimeMeta
): Promise<SectionDraft[]> {
  const sectionIds = runtimeMeta?.sectionIds?.length ? runtimeMeta.sectionIds : undefined;
  if (sectionIds && runtimeMeta?.promptSet !== 'scaffold') {
    throw new Error('CHAIN3 섹션별 생성은 Scaffold 프롬프트 세트에서만 쓴다');
  }
  const isGeneralWrite = (runtimeMeta?.promptSet || 'write') === 'write';
  const inputs = buildChain3Inputs(evidenceCards, sectionAssessments, {
    sectionIds,
    collapseRepeats: isGeneralWrite,
    visitDateTable: isGeneralWrite
  });

  const chain3Usages: Array<LLMUsageMetrics | null> = [];
  const chain3Prompts = chainPrompts(runtimeMeta?.promptSet).chain3;
  const systemPrompt = sectionIds
    ? buildScaffoldChain3SystemPrompt(sectionIds.filter(isScaffoldChain3Section))
    : chain3Prompts.system;
  const result = await callLLMWithSchema(
    Chain3ModelOutputSchema,
    systemPrompt,
    chain3Prompts.user(inputs.evidenceText, inputs.statusSummary, inputs.rubricSummary),
    {
      model: getModelForChain('chain3'),
      label: chainLabel('CHAIN3 draft', runtimeMeta?.promptSet),
      onUsage: (usage) => {
        chain3Usages.push(usage);
      }
    }
  );

  let drafts = sectionIds
    ? (result.sectionDrafts || []).filter((draft) => sectionIds.includes(draft.sectionId))
    : result.sectionDrafts || [];

  // 일반 Write: 쓴 초안을 섹션별로 한 번 더 근거와 대조해 고친다(CHAIN3V). 고친 내용은 draft.verification 에 남긴다.
  if (isGeneralWrite && isWriteDraftVerifyEnabled()) {
    drafts = await mapInOrderWithConcurrency(drafts, DRAFT_VERIFY_CONCURRENCY, async (draft) => {
      if (!String(draft.draftText || '').trim()) return draft;
      const verified = await runSectionDraftVerification(
        { sectionId: draft.sectionId, draftText: draft.draftText, evidenceCards },
        {
          onUsage: (usage) => {
            chain3Usages.push(usage);
          }
        }
      );
      return verified.verification
        ? { ...draft, draftText: verified.draftText, verification: verified.verification }
        : draft;
    });
  }

  // 사용량은 CHAIN3 와 검증 호출을 합쳐 한 번 알린다(호출부는 마지막 값을 CHAIN3 사용량으로 기록한다).
  const reportedUsages = chain3Usages.filter((usage): usage is LLMUsageMetrics => Boolean(usage));
  runtimeMeta?.onUsage?.(
    reportedUsages.length > 0
      ? {
          promptTokens: reportedUsages.reduce((sum, usage) => sum + (usage.promptTokens || 0), 0),
          completionTokens: reportedUsages.reduce((sum, usage) => sum + (usage.completionTokens || 0), 0),
          totalTokens: reportedUsages.reduce((sum, usage) => sum + (usage.totalTokens || 0), 0)
        }
      : null
  );
  // Scaffold 초안은 생성 뒤 한 번 더 거른다(llm/postFilters/scaffoldDraftFilter.ts). 고친 내용은 postFilter 에 남긴다.
  // 근거 연결(휴리스틱)은 거른 본문으로 계산되도록 normalize 전에 한다.
  const filtered =
    runtimeMeta?.promptSet === 'scaffold'
      ? drafts.map((draft) => {
          const { text, report } = filterScaffoldDraftText(draft.draftText || '', evidenceCards);
          return isFilterReportEmpty(report) ? draft : { ...draft, draftText: text, postFilter: report };
        })
      : drafts;
  return normalizeSectionDrafts(filtered, evidenceCards);
}

export async function runSectionMissingDetection(params: {
  sectionDrafts: SectionDraft[];
  evidenceCards: EvidenceCard[];
  caseTitle?: string;
  /** 일반 Write: 이미 묻고 답한 질문 요약. 다른 세트의 프롬프트는 이 값을 쓰지 않는다. */
  askedQnaSummary?: string;
},
runtimeMeta?: ChainRuntimeMeta): Promise<{ sectionMissing: SectionMissing[]; commonMissing: CommonMissingItem[] }> {
  const chain4Prompts = chainPrompts(runtimeMeta?.promptSet).chain4;
  const chain4UserParams: Parameters<typeof chain4Prompts.user>[0] & { askedQnaSummary?: string } = {
    caseTitle: params.caseTitle,
    draftSummary: buildDraftSummary(params.sectionDrafts),
    evidenceSummary: buildTaggedEvidenceSummary(params.evidenceCards, {
      collapseRepeats: (runtimeMeta?.promptSet || 'write') === 'write',
      visitDateTable: (runtimeMeta?.promptSet || 'write') === 'write'
    }),
    rubricSummary: buildRubricSummaryForDrafts(params.sectionDrafts),
    askedQnaSummary: params.askedQnaSummary
  };
  const result = await callLLMWithSchema(
    Chain4MissingOutputSchema,
    chain4Prompts.system,
    chain4Prompts.user(chain4UserParams),
    {
      model: getModelForChain('chain4'),
      label: chainLabel('CHAIN4 missing', runtimeMeta?.promptSet),
      onUsage: runtimeMeta?.onUsage
    }
  );

  return mergeCommonMissingWithOverlaps({
    sectionMissing: result.sectionMissing || [],
    commonMissing: result.commonMissing || []
  });
}

export async function runQuestionGeneration(params: {
  sectionDrafts: SectionDraft[];
  sectionMissing: SectionMissing[];
  commonMissing: CommonMissingItem[];
  caseTitle?: string;
  /** 일반 Write: 이미 묻고 답한 질문 요약. 다른 세트의 프롬프트는 이 값을 쓰지 않는다. */
  askedQnaSummary?: string;
},
runtimeMeta?: ChainRuntimeMeta): Promise<{ commonQuestions: CommonQuestionSet[]; sectionQuestions: SectionQuestionSet[] }> {
  const chain5Prompts = chainPrompts(runtimeMeta?.promptSet).chain5;
  const chain5UserParams: Parameters<typeof chain5Prompts.user>[0] & { askedQnaSummary?: string } = {
    caseTitle: params.caseTitle,
    draftSummary: buildDraftSummary(params.sectionDrafts),
    sectionMissingSummary: buildSectionMissingSummary(params.sectionMissing),
    commonMissingSummary: buildCommonMissingSummary(params.commonMissing),
    rubricSummary: buildRubricSummaryForDrafts(params.sectionDrafts),
    askedQnaSummary: params.askedQnaSummary
  };
  const result = await callLLMWithSchema(
    Chain5QuestionOutputSchema,
    chain5Prompts.system,
    chain5Prompts.user(chain5UserParams),
    {
      model: getModelForChain('chain5'),
      label: chainLabel('CHAIN5 questions', runtimeMeta?.promptSet),
      onUsage: runtimeMeta?.onUsage
    }
  );

  const sanitized = sanitizeGeneratedQuestionSets({
    commonQuestions: result.commonQuestions || [],
    sectionQuestions: result.sectionQuestions || []
  });
  const merged = mergeCommonQuestionsWithOverlaps({
    commonQuestions: sanitized.commonQuestions,
    sectionQuestions: sanitized.sectionQuestions
  });
  // The template fallback only fills categories the model left uncovered;
  // otherwise it re-asks the same thing in different words.
  const coveredCategories = new Set(merged.commonQuestions.map((item) => item.category).filter(Boolean));
  const fallbackCommonQuestions = synthesizeCommonQuestionsFromMissing(params.commonMissing).filter(
    (item) => !coveredCategories.has(item.category)
  );
  const finalCommonQuestions = mergeCommonQuestionsWithOverlaps({
    commonQuestions: [...merged.commonQuestions, ...fallbackCommonQuestions],
    sectionQuestions: merged.sectionQuestions
  });

  return finalCommonQuestions;
}

export async function runSectionDraftUpdate(params: {
  sectionId: string;
  currentDraft: string;
  evidenceCards: EvidenceCard[];
  qnaHistory: Array<{ question: string; answer: string }>;
  pendingItems: string[];
  question: string;
  answer: string;
},
runtimeMeta?: ChainRuntimeMeta): Promise<Chain6SectionUpdateOutput> {
  const evidenceText =
    params.evidenceCards.length > 0
      ? params.evidenceCards
          .map((card) => `- ${card.normalizedText || card.sourceText || ''}`)
          .join('\n')
      : '(none)';

  const qnaHistoryText =
    params.qnaHistory.length > 0
      ? params.qnaHistory.map((item) => `- Q: ${item.question}\n  A: ${item.answer}`).join('\n')
      : '(none)';

  const chain6Prompts = chainPrompts(runtimeMeta?.promptSet).chain6;
  const result = await callLLMWithSchema(
    Chain6ModelOutputSchema,
    chain6Prompts.system,
    chain6Prompts.user({
      sectionId: params.sectionId,
      currentDraft: params.currentDraft,
      evidenceText,
      qnaHistoryText,
      pendingItems: params.pendingItems,
      question: params.question,
      answer: params.answer
    }),
    {
      model: getModelForChain('chain6'),
      label: 'CHAIN6 update',
      onUsage: runtimeMeta?.onUsage
    }
  );

  const traceability = buildDraftTraceability({
    draftText: result.updatedDraftText || params.currentDraft || '',
    evidenceCards: params.evidenceCards,
    // User answers are legitimate support for an updated draft.
    supplementalTexts: [params.answer, ...params.qnaHistory.map((item) => item.answer)]
  });

  return {
    updatedDraftText: result.updatedDraftText,
    evidenceLinks: traceability.evidenceLinks,
    unsupportedClaims: traceability.unsupportedClaims
  };
}

export async function runSectionAdequacyReview(params: {
  sectionId: string;
  currentDraft: string;
  evidenceCards: EvidenceCard[];
  qnaHistory: Array<{ question: string; answer: string }>;
},
runtimeMeta?: ChainRuntimeMeta): Promise<SectionAdequacyReviewOutput> {
  const evidenceSummary =
    params.evidenceCards.length > 0
      ? params.evidenceCards
          .map((card) => `- ${card.normalizedText || card.sourceText || ''}`)
          .join('\n')
      : '(none)';
  const qnaSummary =
    params.qnaHistory.length > 0
      ? params.qnaHistory.map((item) => `- Q: ${item.question}\n  A: ${item.answer}`).join('\n')
      : '(none)';

  const reviewPrompts = chainPrompts(runtimeMeta?.promptSet).review;
  return callLLMWithSchema<SectionAdequacyReviewOutput>(
    SectionAdequacyReviewOutputSchema as any,
    reviewPrompts.system,
    reviewPrompts.user({
      sectionId: params.sectionId,
      currentDraft: params.currentDraft,
      evidenceSummary,
      qnaSummary,
      rubricSummary: buildCareRubricSummary([params.sectionId])
    }),
    {
      model: getModelForChain('review'),
      label: chainLabel('SECTION review', runtimeMeta?.promptSet),
      onUsage: runtimeMeta?.onUsage
    }
  );
}

/**
 * 최종 원고(CHAIN7)의 날짜 안전장치 (일반 Write, 2026-11-26).
 *
 * CHAIN7 은 초안 검증(CHAIN3V)을 거치지 않는다. 2026-11-26 실행에서 검증이 "초진 5일 전"으로 되돌린 문장을 CHAIN7 이 다시
 * "2026년 8월 27일경"으로 계산해 썼다. 방문 날짜 표, 근거 본문, 섹션 초안, 질의응답 어디에도 없는 날짜는 만들어 낸 것이므로
 * 그 문장을 섹션 초안에서 가장 가까운 문장으로 바꾼다. 가까운 문장이 없으면 섹션 전체를 초안으로 되돌린다.
 * 초안이 없는 섹션(초록 등)은 고칠 기준이 없어 그대로 두고 기록만 남긴다.
 */
export function revertInventedDatesInFinalText(
  fullTextBySection: Record<string, string>,
  params: {
    sectionDrafts: Array<{ sectionId: string; draftText?: string }>;
    evidenceCards: EvidenceCard[];
    qnaHistoryBySection?: Record<string, Array<{ question: string; answer: string }>>;
    contributionAnswers?: Array<{ question: string; answer: string }>;
  }
): Record<string, string> {
  const visitDates = collectVisitDates(params.evidenceCards);
  if (visitDates.length === 0) return fullTextBySection;

  const knownText = [
    ...params.evidenceCards.map((card) => `${card.sourceText || ''}\n${card.normalizedText || ''}`),
    ...params.sectionDrafts.map((draft) => draft.draftText || ''),
    ...Object.values(params.qnaHistoryBySection || {}).flatMap((history) => (history || []).map((item) => item.answer || '')),
    ...(params.contributionAnswers || []).map((item) => item.answer || '')
  ].join('\n');
  const knownDateKeys = monthDayKeysInText(knownText);
  const inventedIn = (sentence: string) =>
    findNonVisitDates(sentence, visitDates).filter((date) => !knownDateKeys.has(`${date.month}-${date.day}`));

  const output: Record<string, string> = { ...fullTextBySection };
  for (const [sectionId, text] of Object.entries(fullTextBySection || {})) {
    if (typeof text !== 'string' || inventedIn(text).length === 0) continue;
    const draftText = String(params.sectionDrafts.find((draft) => draft.sectionId === sectionId)?.draftText || '').trim();
    if (!draftText) {
      console.warn(`[CHAIN7 date guard ${sectionId}] invented date left as is (no section draft to fall back to)`);
      continue;
    }
    const draftSentences = splitDraftSentences(draftText);
    let wholeSectionFallback = false;
    const rebuilt = text
      .split(/\n+/)
      .map((paragraph) =>
        splitDraftSentences(paragraph)
          .map((sentence) => {
            if (inventedIn(sentence).length === 0) return sentence;
            const sentenceBigrams = characterBigrams(sentence);
            let best = '';
            let bestScore = 0;
            for (const candidate of draftSentences) {
              const candidateBigrams = characterBigrams(candidate);
              const shared = Array.from(candidateBigrams).filter((bigram) => sentenceBigrams.has(bigram)).length;
              const score = shared / Math.max(Math.min(candidateBigrams.size, sentenceBigrams.size), 1);
              if (score > bestScore) {
                bestScore = score;
                best = candidate;
              }
            }
            if (bestScore >= 0.5) {
              console.log(`[CHAIN7 date guard ${sectionId}] reverted: ${sentence.slice(0, 60)} => ${best.slice(0, 60)}`);
              return best;
            }
            wholeSectionFallback = true;
            return sentence;
          })
          .join(' ')
      )
      .join('\n');
    if (wholeSectionFallback) {
      console.log(`[CHAIN7 date guard ${sectionId}] section reverted to its draft`);
      output[sectionId] = draftText;
    } else {
      output[sectionId] = rebuilt;
    }
  }
  return output;
}

/**
 * 핵심어 줄을 CARE 2번 항목에 맞춘다(일반 Write): 겹치는 것을 빼고, "증례보고"가 없으면 더하고, 5개를 넘으면 앞에서부터 남긴다.
 * 핵심어가 하나도 없으면 그대로 빈 줄이다(만들어 넣지 않는다).
 */
export function normalizeCareKeywordLine(line: string): string {
  const keywords = uniqueStrings(
    String(line || '')
      .replace(/^(?:핵심\s*단어|핵심어|키워드|keywords?)\s*[:：]\s*/i, '')
      .split(/[,，;；]/)
      .map((keyword) => keyword.trim())
  );
  if (keywords.length === 0) return '';
  const isCaseReport = (keyword: string) => /증례\s*보고|case\s*report/i.test(keyword);
  const caseReport = keywords.find(isCaseReport) || '증례보고';
  const others = keywords.filter((keyword) => !isCaseReport(keyword)).slice(0, 4);
  return [...others, caseReport].join(', ');
}

export async function runFinalManuscriptCompose(params: {
  sectionDrafts: SectionDraft[];
  evidenceCards: EvidenceCard[];
  qnaHistoryBySection: Record<string, Array<{ question: string; answer: string }>>;
  contributionAnswers?: Array<{ question: string; answer: string }>;
},
runtimeMeta?: ChainRuntimeMeta): Promise<FinalDraft> {
  const contributionAnswersText =
    params.contributionAnswers && params.contributionAnswers.length > 0
      ? params.contributionAnswers.map((item) => `- ${item.question}: ${item.answer}`).join('\n')
      : '(none)';

  const chain7Prompts = chainPrompts(runtimeMeta?.promptSet).chain7;
  const result = await callLLMWithSchema(
    FinalDraftModelOutputSchema,
    chain7Prompts.system,
    chain7Prompts.user({
      sectionDraftSummary: buildDraftSummary(params.sectionDrafts),
      evidenceSummary: buildTaggedEvidenceSummary(params.evidenceCards, {
        collapseRepeats: (runtimeMeta?.promptSet || 'write') === 'write',
        visitDateTable: (runtimeMeta?.promptSet || 'write') === 'write'
      }),
      qnaSummary: buildQnaSummary(params.qnaHistoryBySection),
      contributionAnswersText,
      rubricSummary: buildCareRubricSummary()
    }),
    {
      model: getModelForChain('chain7'),
      label: 'CHAIN7 final',
      onUsage: runtimeMeta?.onUsage
    }
  );

  // 일반 Write: 최종 원고가 입력 어디에도 없는 날짜를 새로 쓴 문장은 섹션 초안의 문장으로 되돌린다.
  const guardedFullText =
    (runtimeMeta?.promptSet || 'write') === 'write'
      ? revertInventedDatesInFinalText(result.fullTextBySection as Record<string, string>, params)
      : (result.fullTextBySection as Record<string, string>);

  const sectionTraceability = params.sectionDrafts.reduce<Record<string, { evidenceLinks: any[]; unsupportedClaims: any[] }>>(
    (acc, draft) => {
      acc[draft.sectionId] = {
        evidenceLinks: draft.evidenceLinks || [],
        unsupportedClaims: draft.unsupportedClaims || []
      };
      return acc;
    },
    {}
  );

  const isGeneralWriteSet = (runtimeMeta?.promptSet || 'write') === 'write';
  const modelKeywordSuggestions = uniqueStrings(
    (result.keywordSuggestions || []).map((item) => String(item || '').trim())
  );
  const modelKeywordLine =
    String(result.fullTextBySection.KEYWORDS || '').trim() ||
    modelKeywordSuggestions.join(', ');
  // 일반 Write: 핵심어를 CARE 2번 항목(2~5개, "증례보고" 포함)에 맞춘다. 프롬프트에 적어도 6개를 내는 실행이 있었다(2026-11-29).
  const normalizedKeywordLine = isGeneralWriteSet ? normalizeCareKeywordLine(modelKeywordLine) : modelKeywordLine;
  const keywordSuggestions = isGeneralWriteSet
    ? uniqueStrings(normalizedKeywordLine.split(',').map((item) => item.trim()))
    : modelKeywordSuggestions;
  // 제목 후보를 하나도 내지 않았으면 본문 TITLE 을 후보로 쓴다(내보내기·화면이 첫 후보를 제목 대체로 쓴다).
  const titleSuggestions =
    result.titleSuggestions.length > 0
      ? result.titleSuggestions
      : [String(result.fullTextBySection.TITLE || '').trim()].filter(Boolean);

  // The model sometimes skips sections it left empty; an empty section is
  // MISSING by definition, so that much can be filled in without guessing.
  const careChecklistEvaluation = { ...result.careChecklistEvaluation };
  for (const sectionId of CareSectionEnum.options as CareSection[]) {
    if (careChecklistEvaluation[sectionId]) continue;
    if (String(result.fullTextBySection[sectionId] || '').trim()) continue;
    careChecklistEvaluation[sectionId] = {
      status: 'MISSING',
      rationale: '해당 섹션 본문이 작성되지 않았습니다.'
    };
  }

  return {
    ...result,
    titleSuggestions,
    careChecklistEvaluation,
    fullTextBySection: {
      ...result.fullTextBySection,
      ...guardedFullText,
      KEYWORDS: normalizedKeywordLine
    },
    keywordSuggestions:
      keywordSuggestions.length > 0
        ? keywordSuggestions
        : uniqueStrings(normalizedKeywordLine.split(',').map((item) => item.trim())).slice(0, 7),
    sectionTraceability
  };
}

