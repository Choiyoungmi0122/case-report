import { randomUUID } from 'crypto';
import { ManuscriptReviewLogModel } from '../db/schema';
import {
  ManuscriptReviewRunResult,
  ManuscriptReviewSectionId,
  ManuscriptSectionCandidate,
  ManuscriptSectionMapping
} from './types';

/**
 * 원고 리뷰 변경 이력 (2026-11-30).
 *
 * 리뷰 문서(manuscript_reviews)에는 섹션 지정과 평가의 지금 상태만 있다. 섹션을 바꾸거나 평가를 다시 돌리면 앞의 것이 덮어쓰인다.
 * 그래서 일어난 일을 `manuscript_review_logs` 컬렉션에 한 줄씩 남긴다. 한 번 쓴 줄은 고치지 않는다.
 *
 *  - import         : 원고를 올림. 그때의 섹션 지정 전체를 함께 둔다.
 *  - remap          : 문장 내용으로 다시 나눔. 새 섹션 지정 전체를 함께 둔다(손으로 고친 지정은 여기서 사라진다).
 *  - section_change : 조각 하나의 섹션을 바꿈. 바꾸기 전과 후.
 *  - review_run     : 섹션별 평가를 돌림. 평가 결과 전체를 함께 둔다(다음 평가가 덮어써도 여기에 남는다).
 *
 * 기록에 실패해도 요청은 그대로 진행한다.
 */
export type ManuscriptReviewEventType = 'import' | 'remap' | 'section_change' | 'review_run';

export interface ManuscriptReviewEvent {
  reviewId: string;
  type: ManuscriptReviewEventType;
  /** 한 사람(회원 또는 관리자)의 users.id */
  actorId?: string | null;
  ok?: boolean;
  error?: string | null;
  detail?: Record<string, unknown>;
}

export async function recordReviewEvent(event: ManuscriptReviewEvent): Promise<void> {
  try {
    await ManuscriptReviewLogModel.create({
      id: `mrlog-${randomUUID()}`,
      reviewId: event.reviewId,
      at: new Date(),
      type: event.type,
      actorId: event.actorId || null,
      ok: event.ok !== false,
      error: event.error || null,
      detail: event.detail ?? null
    });
  } catch (error) {
    console.error(`[manuscript-review] history not saved (${event.type}, ${event.reviewId})`, error);
  }
}

/** 조각이 지금 어느 섹션으로 잡혀 있는지. CARE 본문이 아니면 'NOT_CARE', 아직 못 정했으면 'PENDING' */
export function candidateAssignment(candidate: ManuscriptSectionCandidate): ManuscriptReviewSectionId | 'NOT_CARE' | 'PENDING' {
  if (candidate.status === 'CONFIRMED') return candidate.confirmedSection || candidate.matchedSection || 'PENDING';
  return candidate.status === 'REJECTED' ? 'NOT_CARE' : 'PENDING';
}

/** 이력에 싣는 섹션 지정 전체 (올림·다시 나눔) */
export function snapshotCandidates(candidates: ManuscriptSectionCandidate[]) {
  return candidates.map((candidate) => ({
    candidateId: candidate.candidateId,
    order: candidate.order ?? null,
    assignment: candidateAssignment(candidate),
    confidence: candidate.confidence,
    alternativeSection: candidate.alternativeSection || null,
    needsUserConfirmation: candidate.needsUserConfirmation,
    matchBasis: candidate.matchBasis,
    headingText: candidate.headingText || null,
    text: candidate.detectedText
  }));
}

export function countAssignments(candidates: ManuscriptSectionCandidate[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const candidate of candidates) {
    const key = candidateAssignment(candidate);
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

export function mappingEventDetail(params: {
  fileName?: string;
  sectionMapping: ManuscriptSectionMapping | null | undefined;
  candidates: ManuscriptSectionCandidate[];
}) {
  return {
    fileName: params.fileName,
    mapping: params.sectionMapping || null,
    candidateCount: params.candidates.length,
    sectionCounts: countAssignments(params.candidates),
    candidates: snapshotCandidates(params.candidates)
  };
}

export function reviewRunDetail(trigger: string, results: ManuscriptReviewRunResult) {
  return {
    trigger,
    adequacyBySection: Object.fromEntries((results.sectionResults || []).map((item) => [item.sectionId, item.adequacy])),
    missingCountBySection: Object.fromEntries((results.sectionResults || []).map((item) => [item.sectionId, (item.missingItems || []).length])),
    results
  };
}

/**
 * 화면용 목록. 섹션 지정 전체와 평가 결과 전체는 크므로 빼고 요약만 돌려준다(전체는 DB 에 있다).
 */
export async function listReviewEvents(reviewId: string, limit = 500) {
  const rows: any[] = await ManuscriptReviewLogModel.find({ reviewId }, { _id: 0, __v: 0 }).sort({ at: 1 }).limit(limit).lean().exec();
  return rows.map((row) => {
    const { candidates: _candidates, results: _results, ...detail } = (row.detail || {}) as Record<string, unknown>;
    return {
      id: row.id,
      at: row.at ? new Date(row.at).toISOString() : null,
      type: row.type as ManuscriptReviewEventType,
      actorId: row.actorId || null,
      ok: row.ok !== false,
      error: row.error || null,
      detail
    };
  });
}
