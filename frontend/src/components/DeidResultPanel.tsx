import { useState } from 'react';
import { caseApi, DeidentifiedVisitRecord } from '../services/api';
// 패널의 모양은 옛 일반 Write 개요 화면의 것을 그대로 쓴다.
import '../pages/CaseOverviewPage.css';
import './DeidResultPanel.css';

/**
 * 개인정보 비식별 결과 (일반 Write, 2026-11-29).
 * 가린 항목의 유형별 개수, 가린 내용(원래 값 → 표기), 외부 AI 로 보낸 기록(방문별)을 보여 준다.
 * 옛 개요 화면(CaseOverviewPage)과 질의응답 흐름 화면(버튼으로 여는 창)이 함께 쓴다.
 */
const PHI_TYPE_LABELS: Record<string, string> = {
  // 규칙이 의료진 이름도 PATIENT_NAME 으로 잡는 일이 있어 '이름'으로만 적는다.
  PATIENT_NAME: '이름',
  DOCTOR_NAME: '의료진 이름',
  HOSPITAL: '의료기관명',
  PHONE: '연락처',
  ADDRESS: '주소',
  PATIENT_ID: '환자등록번호',
  RESIDENT_ID: '주민등록번호',
  DATE: '날짜',
  EMAIL: '이메일',
  OTHER: '기타'
};

/** 방문별 치환 목록을 유형별로 모은다: 서로 다른 값의 수와 가린 횟수. */
export function summarizeDeidentification(records: DeidentifiedVisitRecord[] | undefined | null) {
  const list = records || [];
  const byType = new Map<string, { values: Set<string>; occurrences: number }>();
  for (const record of list) {
    for (const item of record.replacementMap || []) {
      const entry = byType.get(item.type) || { values: new Set<string>(), occurrences: 0 };
      entry.values.add(item.originalText);
      entry.occurrences += item.occurrences || 1;
      byType.set(item.type, entry);
    }
  }
  const rows = Object.keys(PHI_TYPE_LABELS)
    .filter((type) => byType.has(type))
    .map((type) => ({
      type,
      label: PHI_TYPE_LABELS[type],
      distinct: byType.get(type)!.values.size,
      occurrences: byType.get(type)!.occurrences
    }));
  return {
    records: list,
    rows,
    total: rows.reduce((sum, row) => sum + row.occurrences, 0)
  };
}

export default function DeidResultPanel({ records }: { records: DeidentifiedVisitRecord[] | undefined | null }) {
  const deidSummary = summarizeDeidentification(records);
  return (
    <div className="status-panel deid-result-panel">
      <div className="status-panel-header">
        <div>
          <h3>개인정보 비식별 결과</h3>
          <p>
            외부 AI(OpenAI)에는 아래 항목을 가린 기록만 보냅니다. 방문 날짜 칸에 넣은 날짜는 타임라인을 쓰기 위해
            그대로 보냅니다.
          </p>
        </div>
        <span className="risk-pill risk-pill-neutral">가린 곳 {deidSummary.total}건</span>
      </div>

      {deidSummary.rows.length > 0 ? (
        <div className="deid-type-list">
          {deidSummary.rows.map((row) => (
            <span key={row.type} className="deid-type-chip">
              {row.label} {row.distinct}개
              {row.occurrences > row.distinct ? ` (${row.occurrences}곳)` : ''}
            </span>
          ))}
        </div>
      ) : (
        <div className="empty-sections-state">
          가린 항목이 없습니다. 기록에 식별정보가 없었거나, 자동 규칙이 잡지 못했을 수 있습니다.
        </div>
      )}

      <div className="status-panel-footer">
        자동 비식별은 모든 식별정보를 잡지 못합니다. 표지 없이 적힌 이름, &ldquo;3/28&rdquo;처럼 적힌 날짜, 90세 이상의
        나이, 드문 직업이나 지명은 남을 수 있습니다. 아래에서 실제로 보낸 기록을 확인하고, 남은 식별정보가 있으면 입력한
        기록을 고친 뒤 다시 분석하십시오.
      </div>

      {deidSummary.rows.length > 0 ? (
        <details className="deid-details">
          <summary>가린 내용 보기</summary>
          <div className="deid-replacement-list">
            {deidSummary.records.flatMap((record) =>
              (record.replacementMap || []).map((item, index) => (
                <div key={`${record.emrId}-${item.replacement}-${index}`} className="deid-replacement-item">
                  <span className="deid-replacement-visit">방문 {record.visitIndex}</span>
                  <strong>{PHI_TYPE_LABELS[item.type] || item.type}</strong>
                  <span>{item.originalText}</span>
                  <span className="phi-arrow">→</span>
                  <span>{item.replacement}</span>
                  {item.occurrences > 1 ? <span className="deid-replacement-count">{item.occurrences}곳</span> : null}
                </div>
              ))
            )}
          </div>
        </details>
      ) : null}

      <details className="deid-details">
        <summary>외부로 보낸 기록 보기 (방문 {deidSummary.records.length}회)</summary>
        {deidSummary.records.map((record) => (
          <div key={record.emrId} className="deid-record">
            <div className="deid-record-title">
              방문 {record.visitIndex}
              {record.visitDate ? ` · ${record.visitDate}` : ''}
            </div>
            <pre className="deid-record-text">{record.deidentifiedText}</pre>
          </div>
        ))}
      </details>
    </div>
  );
}

/**
 * 질의응답 흐름 화면용: 버튼을 누르면 비식별 결과를 창으로 보여 준다. 분석이 끝나기 전에는 결과가 없다.
 */
export function DeidResultButton({ caseId, className }: { caseId: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [records, setRecords] = useState<DeidentifiedVisitRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = async () => {
    setOpen(true);
    setError(null);
    try {
      const summary = await caseApi.getCaseSummary(caseId, {
        includeDeidentifiedEMRs: true,
        includePerformanceLogs: false,
        includePendingTerms: false
      });
      setRecords(summary.deidentifiedEMRs || []);
    } catch (nextError: any) {
      setError(nextError?.response?.data?.error || nextError?.message || '불러오지 못했습니다.');
    }
  };

  return (
    <>
      <button type="button" className={className} onClick={() => void show()}>
        <span>비식별 결과 보기</span>
      </button>
      {open ? (
        <div className="deid-result-modal" role="dialog" aria-label="개인정보 비식별 결과" onClick={() => setOpen(false)}>
          <div className="deid-result-modal__body" onClick={(event) => event.stopPropagation()}>
            <button type="button" className="deid-result-modal__close" onClick={() => setOpen(false)}>
              닫기 ✕
            </button>
            {error ? (
              <p className="deid-result-modal__message">{error}</p>
            ) : records === null ? (
              <p className="deid-result-modal__message">불러오는 중…</p>
            ) : records.length === 0 ? (
              <p className="deid-result-modal__message">
                아직 기록 분석이 끝나지 않았습니다. 분석이 끝나면 가린 항목과 외부로 보낸 기록을 볼 수 있습니다.
              </p>
            ) : (
              <DeidResultPanel records={records} />
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
