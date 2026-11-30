import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { renderClinicalAnonymizedText } from '../utils/publicationRenderer';
import {
  ManuscriptReviewDocument,
  ManuscriptReviewEvent,
  ManuscriptSectionCandidate,
  ManuscriptReviewSectionId,
  manuscriptReviewApi
} from '../services/api';
import './ManuscriptReviewResultPage.css';

const SECTION_LABELS: Record<ManuscriptReviewSectionId, string> = {
  TITLE: '제목',
  KEYWORDS: '키워드',
  ABSTRACT: '초록',
  INTRODUCTION: '서론',
  PATIENT_INFORMATION: '환자 정보',
  CLINICAL_FINDINGS: '임상 소견',
  TIMELINE: '타임라인',
  DIAGNOSTIC_ASSESSMENT: '진단 평가',
  THERAPEUTIC_INTERVENTIONS: '치료 개입',
  FOLLOW_UP_OUTCOMES: '추적 결과',
  DISCUSSION_CONCLUSION: '논의 및 결론',
  PATIENT_PERSPECTIVE: '환자 관점',
  INFORMED_CONSENT: '사전 동의'
};

const SECTION_ORDER = Object.keys(SECTION_LABELS) as ManuscriptReviewSectionId[];

/** 본문 옆 섹션 표시의 색 (배경, 글자) */
const SECTION_COLORS: Record<ManuscriptReviewSectionId, [string, string]> = {
  TITLE: ['#e5e7eb', '#1f2937'],
  KEYWORDS: ['#e5e7eb', '#1f2937'],
  ABSTRACT: ['#ede9fe', '#4c1d95'],
  INTRODUCTION: ['#dbeafe', '#1e3a8a'],
  PATIENT_INFORMATION: ['#dcfce7', '#14532d'],
  CLINICAL_FINDINGS: ['#ccfbf1', '#134e4a'],
  TIMELINE: ['#fef9c3', '#713f12'],
  DIAGNOSTIC_ASSESSMENT: ['#ffedd5', '#7c2d12'],
  THERAPEUTIC_INTERVENTIONS: ['#fee2e2', '#7f1d1d'],
  FOLLOW_UP_OUTCOMES: ['#fce7f3', '#831843'],
  DISCUSSION_CONCLUSION: ['#e0e7ff', '#312e81'],
  PATIENT_PERSPECTIVE: ['#cffafe', '#164e63'],
  INFORMED_CONSENT: ['#f3e8ff', '#581c87']
};

const NOT_CARE = 'NOT_CARE';

/** 이력에 적힌 섹션 값(섹션 id, NOT_CARE, PENDING)을 화면 이름으로 */
function assignmentLabel(value: string | undefined) {
  if (!value || value === 'PENDING') return '미정';
  if (value === NOT_CARE) return 'CARE 본문 아님';
  return SECTION_LABELS[value as ManuscriptReviewSectionId] || value;
}

const REVIEW_TRIGGER_LABELS: Record<string, string> = {
  import: '원고를 올린 직후',
  manual: '"CARE 검토 다시 실행"',
  section_change: '섹션을 바꾼 직후',
  remap: '내용으로 다시 나눈 직후'
};

function formatEventTime(value: string | null) {
  if (!value) return '';
  return new Date(value).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** 변경 이력 한 줄의 제목과 설명 */
function describeEvent(event: ManuscriptReviewEvent): { title: string; lines: string[] } {
  const detail = event.detail || {};
  if (event.type === 'import' || event.type === 'remap') {
    const counts = detail.sectionCounts || {};
    const found = SECTION_ORDER.filter((sectionId) => counts[sectionId]).length;
    return {
      title: event.type === 'import' ? '원고 올림' : '문장 내용으로 다시 나눔',
      lines: [
        `${detail.mapping?.mode === 'content' ? '문장 내용으로' : '소제목 글자로'} 나눔 · 조각 ${detail.candidateCount ?? 0}개 · 섹션 ${found}개에서 내용을 찾음`,
        ...(detail.mapping?.error ? [`내용 분류 실패: ${detail.mapping.error}`] : [])
      ]
    };
  }
  if (event.type === 'section_change') {
    const text = String(detail.text || '');
    return {
      title: `섹션 바꿈: ${assignmentLabel(detail.from)} → ${assignmentLabel(detail.to)}`,
      lines: [text.length > 160 ? `${text.slice(0, 160)}…` : text]
    };
  }
  const adequacy = detail.adequacyBySection || {};
  const count = (value: string) => Object.values(adequacy).filter((item) => item === value).length;
  return {
    title: `섹션별 평가 실행 (${REVIEW_TRIGGER_LABELS[String(detail.trigger || '')] || detail.trigger || ''})`,
    lines: event.ok
      ? [`충분 ${count('ADEQUATE')} · 보완 권장 ${count('BORDERLINE')} · 부족 ${count('INSUFFICIENT')}`]
      : []
  };
}

function getAdequacyLabel(value: string) {
  switch (value) {
    case 'ADEQUATE':
      return '충분';
    case 'BORDERLINE':
      return '보완 권장';
    default:
      return '부족';
  }
}

function getStatusLabel(value: string) {
  switch (value) {
    case 'READY':
      return '원고에 있음';
    case 'INCOMPLETE':
      return '불확실';
    default:
      return '원고에서 못 찾음';
  }
}

/** 조각이 지금 어느 섹션으로 잡혀 있는지. CARE 본문이 아니면 null */
function currentSection(candidate: ManuscriptSectionCandidate): ManuscriptReviewSectionId | null {
  if (candidate.status !== 'CONFIRMED') return null;
  return candidate.confirmedSection || candidate.matchedSection || null;
}

export default function ManuscriptReviewResultPage() {
  const { reviewId } = useParams<{ reviewId: string }>();
  const navigate = useNavigate();
  const [review, setReview] = useState<ManuscriptReviewDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isSubmittingCandidate, setIsSubmittingCandidate] = useState<string | null>(null);
  const [isRerunning, setIsRerunning] = useState(false);
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [history, setHistory] = useState<ManuscriptReviewEvent[]>([]);

  // 변경 이력은 리뷰가 바뀔 때마다 다시 읽는다(섹션 바꿈, 평가 실행이 한 줄씩 늘어난다).
  useEffect(() => {
    if (!reviewId || !review) return;
    manuscriptReviewApi
      .getHistory(reviewId)
      .then(setHistory)
      .catch(() => undefined);
  }, [reviewId, review]);

  const loadReview = async (showLoader = false) => {
    if (!reviewId) return;
    if (showLoader) setLoading(true);

    try {
      const nextReview = await manuscriptReviewApi.getReview(reviewId);
      setReview(nextReview);
      setError(null);
    } catch (nextError: any) {
      setError(nextError?.message || '원고 검토 결과를 불러오지 못했습니다.');
    } finally {
      if (showLoader) setLoading(false);
    }
  };

  useEffect(() => {
    if (!reviewId) return;
    void loadReview(true);
  }, [reviewId]);

  const candidates = review?.sectionCandidates || [];
  // 문장 내용으로 나눈 리뷰인가. 예전 리뷰(소제목 글자로만 나눔)는 아래의 "확인 필요" 목록을 쓴다.
  const contentMapped = review?.sectionMapping?.mode === 'content';

  const pendingCandidates = useMemo(() => candidates.filter((candidate) => candidate.status === 'PENDING'), [candidates]);

  /** 원고 순서대로: 소제목 줄과, 그 아래 조각들 */
  const bodyRows = useMemo(() => {
    if (!review || !contentMapped) return [];
    const byBlock = new Map<string, ManuscriptSectionCandidate[]>();
    for (const candidate of candidates) {
      const blockId = candidate.blockIds[0];
      byBlock.set(blockId, [...(byBlock.get(blockId) || []), candidate]);
    }
    const rows: Array<{ kind: 'heading'; key: string; text: string } | { kind: 'segment'; key: string; candidate: ManuscriptSectionCandidate }> = [];
    for (const block of [...review.blocks].sort((a, b) => a.order - b.order)) {
      const own = (byBlock.get(block.blockId) || []).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      if (block.blockType === 'heading' && own.length === 0) {
        rows.push({ kind: 'heading', key: block.blockId, text: block.text });
        continue;
      }
      for (const candidate of own) rows.push({ kind: 'segment', key: candidate.candidateId, candidate });
    }
    return rows;
  }, [review, candidates, contentMapped]);

  const coverage = useMemo(() => {
    const counts = new Map<ManuscriptReviewSectionId, number>();
    for (const candidate of candidates) {
      const sectionId = currentSection(candidate);
      if (sectionId) counts.set(sectionId, (counts.get(sectionId) || 0) + 1);
    }
    return counts;
  }, [candidates]);

  const flaggedCount = candidates.filter((candidate) => candidate.needsUserConfirmation).length;
  const reviewOutdated = review?.parseStatus === 'REVIEW_READY';

  /** 섹션 지정만 바꾼다. 평가는 "CARE 검토 다시 실행"으로 한꺼번에 다시 돌린다. */
  const handleAssign = async (candidate: ManuscriptSectionCandidate, value: string) => {
    if (!reviewId) return;
    setIsSubmittingCandidate(candidate.candidateId);
    setFeedback(null);
    try {
      const result =
        value === NOT_CARE
          ? await manuscriptReviewApi.rejectSectionCandidate(reviewId, candidate.candidateId, false)
          : await manuscriptReviewApi.confirmSectionCandidate(reviewId, candidate.candidateId, value as ManuscriptReviewSectionId, false);
      setReview(result.review);
    } catch (nextError: any) {
      setError(nextError?.message || '섹션을 바꾸지 못했습니다.');
    } finally {
      setIsSubmittingCandidate(null);
    }
  };

  const handleConfirm = async (candidate: ManuscriptSectionCandidate, sectionId: ManuscriptReviewSectionId) => {
    if (!reviewId) return;
    setIsSubmittingCandidate(candidate.candidateId);
    setFeedback(null);

    try {
      const result = await manuscriptReviewApi.confirmSectionCandidate(reviewId, candidate.candidateId, sectionId);
      setReview(result.review);
      setFeedback('섹션을 확정하고 평가를 다시 계산했습니다.');
    } catch (nextError: any) {
      setError(nextError?.message || '섹션 후보를 확정하지 못했습니다.');
    } finally {
      setIsSubmittingCandidate(null);
    }
  };

  const handleReject = async (candidate: ManuscriptSectionCandidate) => {
    if (!reviewId) return;
    setIsSubmittingCandidate(candidate.candidateId);
    setFeedback(null);

    try {
      const result = await manuscriptReviewApi.rejectSectionCandidate(reviewId, candidate.candidateId);
      setReview(result.review);
      setFeedback('해당 부분을 빼고 평가를 다시 계산했습니다.');
    } catch (nextError: any) {
      setError(nextError?.message || '섹션 후보를 제외하지 못했습니다.');
    } finally {
      setIsSubmittingCandidate(null);
    }
  };

  const handleRerun = async () => {
    if (!reviewId) return;
    setIsRerunning(true);
    setFeedback(null);

    try {
      const result = await manuscriptReviewApi.runReview(reviewId);
      setReview(result.review);
      setFeedback('지금의 섹션 지정으로 평가를 다시 했습니다.');
    } catch (nextError: any) {
      setError(nextError?.message || '문서 검토를 다시 실행하지 못했습니다.');
    } finally {
      setIsRerunning(false);
    }
  };

  const handleRemap = async () => {
    if (!reviewId) return;
    if (!window.confirm('원고를 문장 내용으로 다시 나누고 평가도 다시 합니다. 손으로 바꾼 섹션 지정은 지워집니다. 계속할까요?')) return;
    setIsRerunning(true);
    setFeedback(null);
    try {
      const result = await manuscriptReviewApi.remapSections(reviewId);
      setReview(result.review);
      setFeedback('원고를 내용으로 다시 나누고 평가했습니다.');
    } catch (nextError: any) {
      setError(nextError?.message || '다시 나누지 못했습니다.');
    } finally {
      setIsRerunning(false);
    }
  };

  if (loading) {
    return <div className="manuscript-review-result-page manuscript-review-loading">Word 원고를 분석하는 중입니다...</div>;
  }

  if (!review) {
    return <div className="manuscript-review-result-page manuscript-review-loading">{error || '검토 결과를 찾을 수 없습니다.'}</div>;
  }

  const visibleRows = onlyFlagged
    ? bodyRows.filter((row) => row.kind === 'segment' && row.candidate.needsUserConfirmation)
    : bodyRows;

  return (
    <div className="manuscript-review-result-page">
      <div className="manuscript-review-result-container">
        <div className="manuscript-review-result-header">
          <div>
            <button type="button" className="manuscript-review-link" onClick={() => navigate('/manuscript-review')}>
              다른 Word 원고 업로드
            </button>
            <h1>{review.fileName}</h1>
            <p>
              올린 원고의 내용을 CARE 가이드라인의 섹션으로 나누고, 섹션별로 빠진 것을 점검합니다. 섹션 지정과 평가는 AI가 한
              것이므로 최종 판단은 검토자가 합니다.
            </p>
          </div>
          <button
            type="button"
            className="manuscript-review-primary"
            onClick={() => void handleRerun()}
            disabled={isRerunning}
          >
            {isRerunning ? '다시 평가하는 중...' : 'CARE 검토 다시 실행'}
          </button>
        </div>

        {feedback ? <div className="manuscript-review-feedback">{feedback}</div> : null}
        {error ? <div className="manuscript-review-error">{error}</div> : null}

        <div className="manuscript-review-meta-grid">
          <div className="manuscript-review-meta-card">
            <strong>섹션을 나눈 방식</strong>
            <span>{contentMapped ? '문장 내용으로' : '소제목 글자로 (예전 방식)'}</span>
          </div>
          <div className="manuscript-review-meta-card">
            <strong>판정한 문장·표</strong>
            <span>{contentMapped ? `${review.sectionMapping?.unitCount ?? 0}개` : `${review.blocks.length}개 블록`}</span>
          </div>
          <div className="manuscript-review-meta-card">
            <strong>확인을 권하는 부분</strong>
            <span>{contentMapped ? `${flaggedCount}곳` : review.manualConfirmationRequired ? '있음' : '없음'}</span>
          </div>
          <div className="manuscript-review-meta-card">
            <strong>원고에서 못 찾은 섹션</strong>
            <span>{SECTION_ORDER.filter((sectionId) => !coverage.get(sectionId)).length}개</span>
          </div>
        </div>

        {!contentMapped ? (
          <section className="manuscript-review-panel">
            <div className="manuscript-review-panel-header">
              <div>
                <h2>이 리뷰는 소제목 글자만 보고 섹션을 나눴습니다</h2>
                <p>
                  {review.sectionMapping?.error
                    ? `문장 내용으로 나누는 단계가 실패해 예전 방식으로 나눴습니다. (${review.sectionMapping.error})`
                    : '"Case report"처럼 여러 섹션을 한데 담은 소제목 아래 내용은 한 섹션으로만 잡힙니다.'}{' '}
                  문장 내용으로 다시 나누면 섹션별로 갈라집니다.
                </p>
              </div>
              <button type="button" className="manuscript-review-secondary" disabled={isRerunning} onClick={() => void handleRemap()}>
                내용으로 다시 나누기
              </button>
            </div>
          </section>
        ) : null}

        {contentMapped ? (
          <section className="manuscript-review-panel">
            <div className="manuscript-review-panel-header">
              <div>
                <h2>원고 내용별 CARE 섹션</h2>
                <p>
                  원고를 문장 단위로 읽어 어느 섹션의 내용인지 붙였습니다. 틀린 곳은 왼쪽 선택 상자에서 바꿀 수 있습니다. 바꾼
                  뒤에는 "CARE 검토 다시 실행"을 눌러야 아래 평가에 반영됩니다.
                </p>
              </div>
              <label className="manuscript-review-toggle">
                <input type="checkbox" checked={onlyFlagged} onChange={(event) => setOnlyFlagged(event.target.checked)} />
                확인을 권하는 부분만 ({flaggedCount})
              </label>
            </div>

            <div className="manuscript-review-coverage">
              {SECTION_ORDER.map((sectionId) => {
                const count = coverage.get(sectionId) || 0;
                const [background, color] = SECTION_COLORS[sectionId];
                return (
                  <span
                    key={sectionId}
                    className={`manuscript-review-coverage-chip${count === 0 ? ' is-missing' : ''}`}
                    style={count === 0 ? undefined : { background, color }}
                  >
                    {SECTION_LABELS[sectionId]} {count === 0 ? '없음' : `${count}곳`}
                  </span>
                );
              })}
            </div>

            {reviewOutdated ? (
              <div className="manuscript-review-outdated">
                섹션 지정을 바꿨습니다. 아래 섹션별 평가는 바꾸기 전 기준입니다. 다 바꾼 뒤 "CARE 검토 다시 실행"을 눌러 주세요.
              </div>
            ) : null}

            <div className="manuscript-review-body">
              {visibleRows.length === 0 ? <p className="manuscript-review-empty">보여 줄 부분이 없습니다.</p> : null}
              {visibleRows.map((row) => {
                if (row.kind === 'heading') {
                  return (
                    <div key={row.key} className="manuscript-review-body-heading">
                      {row.text}
                    </div>
                  );
                }
                const candidate = row.candidate;
                const sectionId = currentSection(candidate);
                const colors = sectionId ? SECTION_COLORS[sectionId] : null;
                const value = sectionId || (candidate.status === 'PENDING' ? '' : NOT_CARE);
                return (
                  <div
                    key={row.key}
                    className={`manuscript-review-segment${candidate.needsUserConfirmation ? ' is-flagged' : ''}${
                      !sectionId ? ' is-other' : ''
                    }`}
                  >
                    <div className="manuscript-review-segment-side">
                      <select
                        value={value}
                        disabled={isSubmittingCandidate === candidate.candidateId}
                        onChange={(event) => void handleAssign(candidate, event.target.value)}
                        style={colors ? { background: colors[0], color: colors[1], borderColor: colors[0] } : undefined}
                        aria-label="이 부분의 CARE 섹션"
                      >
                        {candidate.status === 'PENDING' ? <option value="">섹션 고르기</option> : null}
                        {SECTION_ORDER.map((id) => (
                          <option key={id} value={id}>
                            {SECTION_LABELS[id]}
                          </option>
                        ))}
                        <option value={NOT_CARE}>CARE 본문 아님</option>
                      </select>
                      {candidate.needsUserConfirmation ? <span className="manuscript-review-flag">확인 권장</span> : null}
                      {candidate.matchBasis === 'manual' ? <span className="manuscript-review-manual">직접 지정</span> : null}
                      {candidate.alternativeSection && candidate.alternativeSection !== sectionId ? (
                        <button
                          type="button"
                          className="manuscript-review-alt"
                          disabled={isSubmittingCandidate === candidate.candidateId}
                          onClick={() => void handleAssign(candidate, candidate.alternativeSection as string)}
                          title="이 섹션으로 바꾸기"
                        >
                          또는 {SECTION_LABELS[candidate.alternativeSection]}
                        </button>
                      ) : null}
                    </div>
                    <div className="manuscript-review-segment-text">{candidate.detectedText}</div>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {!contentMapped && pendingCandidates.length > 0 ? (
          <section className="manuscript-review-panel">
            <div className="manuscript-review-panel-header">
              <div>
                <h2>자동 섹션 분리 확인 필요</h2>
                <p>아래 문단은 어떤 CARE 섹션으로 볼지 애매해서 사용자 확인이 필요합니다.</p>
              </div>
            </div>

            <div className="manuscript-review-candidate-list">
              {pendingCandidates.map((candidate) => (
                <div key={candidate.candidateId} className="manuscript-review-candidate-card">
                  <div className="manuscript-review-candidate-top">
                    <strong>{candidate.headingText || `문단 후보 ${candidate.candidateId}`}</strong>
                    <span className="manuscript-review-confidence">확신도 {candidate.confidence.toFixed(2)}</span>
                  </div>
                  <pre className="manuscript-review-detected-text">{candidate.detectedText}</pre>
                  <div className="manuscript-review-chip-row">
                    {candidate.candidateSections.map((sectionId) => (
                      <button
                        key={`${candidate.candidateId}-${sectionId}`}
                        type="button"
                        className="manuscript-review-chip"
                        disabled={isSubmittingCandidate === candidate.candidateId}
                        onClick={() => void handleConfirm(candidate, sectionId)}
                      >
                        {SECTION_LABELS[sectionId]}
                      </button>
                    ))}
                  </div>
                  <div className="manuscript-review-candidate-actions">
                    <button
                      type="button"
                      className="manuscript-review-secondary"
                      disabled={isSubmittingCandidate === candidate.candidateId}
                      onClick={() => void handleReject(candidate)}
                    >
                      이 후보 제외
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <section className="manuscript-review-panel">
          <div className="manuscript-review-panel-header">
            <div>
              <h2>CARE 섹션별 점검</h2>
              <p>섹션마다 원고에서 찾은 내용, 충분한지에 대한 판정, 빠진 항목, 보완용 질문을 보여 줍니다.</p>
            </div>
          </div>

          <div className="manuscript-review-section-grid">
            {(review.reviewResults?.sectionResults || []).map((section) => (
              <article key={section.sectionId} className="manuscript-review-section-card">
                <div className="manuscript-review-section-top">
                  <div>
                    <h3>{SECTION_LABELS[section.sectionId]}</h3>
                    <div className="manuscript-review-inline-meta">
                      <span>{getStatusLabel(section.assessmentStatus)}</span>
                      <span>{getAdequacyLabel(section.adequacy)}</span>
                    </div>
                  </div>
                </div>

                <div className="manuscript-review-field">
                  <strong>원고에서 찾은 내용</strong>
                  <pre>{renderClinicalAnonymizedText(section.detectedText) || '원고에서 이 섹션의 내용을 찾지 못했습니다.'}</pre>
                </div>

                <div className="manuscript-review-field">
                  <strong>평가 요약</strong>
                  <p>{renderClinicalAnonymizedText(section.summary)}</p>
                </div>

                <div className="manuscript-review-field">
                  <strong>빠진 항목</strong>
                  {section.missingItems.length > 0 ? (
                    <ul>
                      {section.missingItems.map((item, index) => (
                        <li key={`${section.sectionId}-missing-${index}`}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <p>빠진 항목 없음</p>
                  )}
                </div>

                <div className="manuscript-review-field">
                  <strong>깊이가 부족한 부분</strong>
                  {section.depthIssues.length > 0 ? (
                    <ul>
                      {section.depthIssues.map((item, index) => (
                        <li key={`${section.sectionId}-depth-${index}`}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <p>없음</p>
                  )}
                </div>

                <div className="manuscript-review-field">
                  <strong>보완용 질문</strong>
                  {section.suggestedQuestions.length > 0 ? (
                    <ul>
                      {section.suggestedQuestions.map((item, index) => (
                        <li key={`${section.sectionId}-question-${index}`}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <p>없음</p>
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="manuscript-review-panel">
          <div className="manuscript-review-panel-header">
            <div>
              <h2>변경 이력</h2>
              <p>원고를 올린 것, 섹션을 바꾼 것, 평가를 다시 한 것이 시간순으로 남습니다. 앞선 평가 결과도 지워지지 않고 저장됩니다.</p>
            </div>
          </div>
          {history.length === 0 ? (
            <p className="manuscript-review-empty">이 리뷰는 이력을 남기기 전에 만든 것입니다. 지금부터 하는 변경은 기록됩니다.</p>
          ) : (
            <ol className="manuscript-review-history">
              {history.map((event) => {
                const described = describeEvent(event);
                return (
                  <li key={event.id} className={event.ok ? '' : 'is-failed'}>
                    <span className="manuscript-review-history-time">{formatEventTime(event.at)}</span>
                    <div>
                      <strong>
                        {described.title}
                        {event.ok ? '' : ' · 실패'}
                      </strong>
                      {described.lines.filter(Boolean).map((line, index) => (
                        <p key={index}>{line}</p>
                      ))}
                      {event.error ? <p>{event.error}</p> : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
