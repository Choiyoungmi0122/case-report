import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import AccountBar from '../components/AccountBar';
import { adminApi, AdminCaseDetail, AdminCaseSummary, AdminMember, MemberStatus } from '../services/api';
import { SECTION_NAMES } from '../utils/uiLabels';
import './AdminPage.css';

const STATUS_LABELS: Record<MemberStatus, string> = {
  pending_email: '이메일 미인증',
  pending_approval: '승인 대기',
  approved: '승인됨',
  rejected: '거절·중지'
};

function formatDate(value: string | null | undefined) {
  if (!value) return '-';
  return new Date(value).toLocaleString('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function sectionLabel(sectionId: string) {
  if (sectionId === '__COMMON__') return '공통 질문';
  return SECTION_NAMES[sectionId] || sectionId;
}

const ACTIVITY_LABELS: Record<string, string> = {
  interview_start: '질의응답 시작',
  interview_answer: '질의응답 답변',
  interview_next_round: '다음 회차 질문 생성 (AI)',
  interview_finish: '질의응답 마침',
  drafts_generate_requested: '초안 생성 요청',
  draft_generated: '초안 생성 (AI)',
  revise: '채팅 수정 (AI)',
  review_after_edit: '직접 수정 후 전체 점검 (AI)',
  regenerate_title: '제목 다시 만들기 (AI)',
  regenerate_keywords: '핵심 단어 다시 고르기 (AI)',
  chat_answer: '채팅 질문에 답변 (AI 반영)',
  chat_question: '채팅 질문 받기 (AI)',
  chat_question_skip: '채팅 질문 건너뜀',
  manual_edit: '직접 편집',
  care_check: 'CARE 점검 다시 (AI)',
  care_question: 'CARE 항목 질문 (AI)',
  care_info: 'CARE 항목 답변',
  ai_manuscript_check: 'AI 원고 검사',
  attachment_upload: '표·그림 올리기',
  attachment_caption: '표·그림 제목 고침',
  attachment_delete: '표·그림 지움',
  date_anchor: '첫 기록일 설정',
  answers_locked: '답 수정 잠금',
  submitted: '작성 마침',
  export_docx: 'Word 내려받기'
};

const DRAFT_SOURCE_LABELS: Record<string, string> = {
  answers: '질의응답 반영 (AI)',
  answers_edited: '답 수정 뒤 다시 씀 (AI)',
  revise: '채팅 지시로 고침 (AI)',
  manual: '직접 편집'
};

/** 작업 내역 한 줄의 요약: 사용자가 보낸 것과 AI 가 돌려준 것 */
function activitySummary(item: { type: string; request: any; result: any; error: string | null }): string[] {
  const lines: string[] = [];
  const request = item.request || {};
  const result = item.result || {};
  if (item.error) lines.push(`오류: ${item.error}`);
  if (request.question) lines.push(`질문: ${request.question}`);
  if (request.answer) lines.push(`답: ${request.answer}`);
  if (request.skipped || request.deferred) {
    const reasons: Record<string, string> = { not_in_record: '기록 없음', cannot_confirm: '확인할 수 없음', needs_follow_up: '추후 확인 필요' };
    lines.push(`답하지 않음 (${request.deferred ? '보류' : reasons[String(request.skipReason || '')] || '건너뜀'})`);
  }
  if (request.selectedText) lines.push(`고른 부분: ${request.selectedText}`);
  if (request.instruction) lines.push(`지시: ${request.instruction}`);
  if (request.chatAnswer?.answer) lines.push(`답: ${request.chatAnswer.answer}`);
  if (request.fileName) lines.push(`파일: ${request.fileName}${request.caption ? ` · 제목: ${request.caption}` : ''}`);
  if (item.type === 'attachment_caption' && request.caption) lines.push(`제목: ${request.caption}`);
  if (request.code) lines.push(`CARE 항목: ${request.code}`);
  if (Array.isArray(result.questions)) result.questions.forEach((q: any) => lines.push(`새 질문: ${q.text}`));
  if (result.question) lines.push(`AI 질문: ${result.question}`);
  if (result.reply) lines.push(`AI: ${result.reply}`);
  if (typeof result.changed === 'boolean') lines.push(result.changed ? `본문 바뀜 → 버전 ${result.version}` : '본문 그대로');
  if (item.type === 'manual_edit' || item.type === 'draft_generated') {
    if (result.version) lines.push(`버전 ${result.version}`);
  }
  if (item.type === 'ai_manuscript_check') {
    const count = Array.isArray(result.findings) ? result.findings.length : null;
    if (count !== null) lines.push(`찾은 것 ${count}건`);
  }
  if (item.type === 'care_check' && Array.isArray(result.items)) {
    lines.push(`항목 ${result.items.length}개: ${result.items.map((entry: any) => `${entry.code} ${entry.status}`).join(', ')}`);
  }
  return lines;
}

/** 작업 내역에 실린 본문(직접 편집한 글, AI 가 쓴 글) */
function activityText(item: { request: any; result: any }): string {
  return String(item.result?.draftText || item.request?.draftText || '');
}

function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * 관리자 화면: 가입 승인, 회원 목록, 회원별 사례 열람(방문 기록·질의응답·Word).
 * 열람은 읽기만 한다. 사례 화면을 그대로 열 때도 읽기 전용으로 연다.
 */
export default function AdminPage() {
  const navigate = useNavigate();
  const [members, setMembers] = useState<AdminMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [memberCases, setMemberCases] = useState<AdminCaseSummary[] | null>(null);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [caseDetail, setCaseDetail] = useState<AdminCaseDetail | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const loadMembers = useCallback(async () => {
    try {
      setError(null);
      setMembers(await adminApi.listMembers());
    } catch (nextError: any) {
      setError(nextError.message || '회원 목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  const pendingMembers = useMemo(() => members.filter((member) => member.status === 'pending_approval'), [members]);
  const selectedMember = members.find((member) => member.id === selectedMemberId) || null;

  const changeStatus = async (member: AdminMember, action: 'approve' | 'reject') => {
    if (action === 'reject') {
      const message =
        member.status === 'approved'
          ? `${member.name}님의 이용을 중지할까요? 로그인이 바로 끊깁니다. 사례는 지워지지 않습니다.`
          : `${member.name}님의 가입을 거절할까요?`;
      if (!window.confirm(message)) return;
    }
    setBusyUserId(member.id);
    try {
      if (action === 'approve') await adminApi.approveMember(member.id);
      else await adminApi.rejectMember(member.id);
      await loadMembers();
    } catch (nextError: any) {
      setError(nextError.message || '처리하지 못했습니다.');
    } finally {
      setBusyUserId(null);
    }
  };

  const openMember = async (member: AdminMember) => {
    setSelectedMemberId(member.id);
    setMemberCases(null);
    setSelectedCaseId(null);
    setCaseDetail(null);
    setPanelError(null);
    try {
      setMemberCases(await adminApi.listMemberCases(member.id));
    } catch (nextError: any) {
      setPanelError(nextError.message || '사례 목록을 불러오지 못했습니다.');
    }
  };

  const openCase = async (caseId: string) => {
    setSelectedCaseId(caseId);
    setCaseDetail(null);
    setPanelError(null);
    try {
      setCaseDetail(await adminApi.getCase(caseId));
    } catch (nextError: any) {
      setPanelError(nextError.message || '사례를 불러오지 못했습니다.');
    }
  };

  const downloadDocx = async (caseId: string, mode?: 'current_section_drafts') => {
    setDownloading(true);
    setPanelError(null);
    try {
      const { blob, fileName } = await adminApi.downloadCaseDocx(caseId, mode);
      saveBlob(blob, fileName);
    } catch (nextError: any) {
      setPanelError(nextError.message || 'Word 파일을 받지 못했습니다.');
    } finally {
      setDownloading(false);
    }
  };

  const renderActions = (member: AdminMember) => {
    const busy = busyUserId === member.id;
    return (
      <div className="admin-actions">
        {member.status === 'pending_approval' || member.status === 'rejected' ? (
          <button type="button" className="admin-btn admin-btn-approve" disabled={busy} onClick={() => changeStatus(member, 'approve')}>
            승인
          </button>
        ) : null}
        {member.role !== 'admin' && (member.status === 'pending_approval' || member.status === 'approved') ? (
          <button type="button" className="admin-btn admin-btn-reject" disabled={busy} onClick={() => changeStatus(member, 'reject')}>
            {member.status === 'approved' ? '중지' : '거절'}
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <div className="admin-page">
      <div className="admin-container">
        <AccountBar />
        <div className="admin-header">
          <h1>회원 관리</h1>
          <button type="button" className="admin-btn" onClick={() => navigate('/')}>
            ← 첫 화면으로
          </button>
        </div>

        {error ? <div className="admin-error">{error}</div> : null}

        <section className="admin-section">
          <h2>
            승인 대기 <span className="admin-count">{pendingMembers.length}</span>
          </h2>
          {pendingMembers.length === 0 ? (
            <p className="admin-empty">승인을 기다리는 가입이 없습니다.</p>
          ) : (
            <div className="admin-pending-list">
              {pendingMembers.map((member) => (
                <div key={member.id} className="admin-pending-card">
                  <div>
                    <strong>{member.name}</strong> · {member.affiliation}
                    <div className="admin-sub">
                      {member.email} · {member.phone} · 가입 {formatDate(member.createdAt)}
                    </div>
                  </div>
                  {renderActions(member)}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="admin-section">
          <h2>
            전체 회원 <span className="admin-count">{members.length}</span>
          </h2>
          {loading ? (
            <p className="admin-empty">불러오는 중…</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>이름</th>
                    <th>소속(대학)</th>
                    <th>이메일</th>
                    <th>전화번호</th>
                    <th>상태</th>
                    <th>가입</th>
                    <th>최근 로그인</th>
                    <th>사례</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => (
                    <tr key={member.id} className={member.id === selectedMemberId ? 'is-selected' : ''}>
                      <td>
                        {member.name}
                        {member.role === 'admin' ? <span className="admin-pill admin-pill-admin">관리자</span> : null}
                      </td>
                      <td>{member.affiliation}</td>
                      <td>{member.email}</td>
                      <td>{member.phone}</td>
                      <td>
                        <span className={`admin-pill admin-pill-${member.status}`}>{STATUS_LABELS[member.status]}</span>
                      </td>
                      <td>{formatDate(member.createdAt)}</td>
                      <td>{formatDate(member.lastLoginAt)}</td>
                      <td>
                        <button type="button" className="admin-link" onClick={() => openMember(member)}>
                          {member.caseCount}건 보기
                        </button>
                      </td>
                      <td>{renderActions(member)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {selectedMember ? (
          <section className="admin-section" id="admin-member-cases">
            <h2>
              {selectedMember.name}님의 사례 <span className="admin-count">{memberCases?.length ?? '…'}</span>
            </h2>
            {panelError ? <div className="admin-error">{panelError}</div> : null}
            {memberCases && memberCases.length === 0 ? <p className="admin-empty">아직 만든 사례가 없습니다.</p> : null}
            {memberCases && memberCases.length > 0 ? (
              <div className="admin-case-list">
                {memberCases.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    className={`admin-case-card${item.id === selectedCaseId ? ' is-selected' : ''}`}
                    onClick={() => openCase(item.id)}
                  >
                    <strong>{item.title || '제목 없음'}</strong>
                    <span className="admin-sub">
                      {item.mode === 'scaffold' ? 'Scaffold' : 'Write'} · 방문 {item.visitCount}회 · {formatDate(item.createdAt)}
                      {item.hasFinalDraft ? ' · 최종 원고 있음' : item.processed ? ' · 분석됨' : ' · 분석 전'}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}

            {caseDetail ? (
              <div className="admin-case-detail">
                <div className="admin-case-detail-header">
                  <h3>{caseDetail.case.title || '제목 없음'}</h3>
                  <div className="admin-actions">
                    {caseDetail.case.flowStage && caseDetail.case.flowHasDrafts ? (
                      <button type="button" className="admin-btn admin-btn-approve" disabled={downloading} onClick={() => downloadDocx(caseDetail.case.id)}>
                        원고 Word (표·그림 포함)
                      </button>
                    ) : null}
                    {!caseDetail.case.flowStage && caseDetail.case.hasFinalDraft ? (
                      <button type="button" className="admin-btn admin-btn-approve" disabled={downloading} onClick={() => downloadDocx(caseDetail.case.id)}>
                        최종 원고 Word
                      </button>
                    ) : null}
                    {!caseDetail.case.flowStage && caseDetail.case.processed ? (
                      <button
                        type="button"
                        className="admin-btn"
                        disabled={downloading}
                        onClick={() =>
                          downloadDocx(caseDetail.case.id, caseDetail.case.mode === 'scaffold' ? undefined : 'current_section_drafts')
                        }
                      >
                        {caseDetail.case.mode === 'scaffold' ? '검토 기록 Word' : '현재 초안 Word'}
                      </button>
                    ) : null}
                    <a
                      className="admin-btn"
                      href={
                        caseDetail.case.flowStage
                          ? `/write/cases/${caseDetail.case.id}/${caseDetail.case.flowHasDrafts ? 'draft' : 'interview'}?readonly=1&from=admin`
                          : `${caseDetail.case.mode === 'scaffold' ? '/scaffold' : ''}/cases/${caseDetail.case.id}?readonly=1&from=admin`
                      }
                      target="_blank"
                      rel="noreferrer"
                    >
                      화면 그대로 보기 (읽기 전용)
                    </a>
                  </div>
                </div>
                {caseDetail.case.flowStage ? (
                  !caseDetail.case.flowHasDrafts ? (
                    <p className="admin-sub">질의응답 중인 사례라 아직 받을 Word 가 없습니다.</p>
                  ) : null
                ) : !caseDetail.case.processed ? (
                  <p className="admin-sub">아직 분석을 시작하지 않은 사례라 받을 Word 가 없습니다.</p>
                ) : null}

                <h4>환자 방문 기록 ({caseDetail.visits.length}회)</h4>
                {caseDetail.visits.map((visit) => (
                  <div key={visit.index} className="admin-visit">
                    <div className="admin-visit-title">
                      방문 {visit.index} · {visit.type}
                      {visit.date ? ` · ${visit.date}` : ''}
                    </div>
                    <pre>{visit.soapText}</pre>
                  </div>
                ))}

                {caseDetail.flow ? (
                  <>
                    <h4>질의응답 (채팅)</h4>
                    {caseDetail.flow.interview.length === 0 ? (
                      <p className="admin-empty">아직 주고받은 질의응답이 없습니다.</p>
                    ) : (
                      <div className="admin-qna-group">
                        {caseDetail.flow.interview.map((item, index) => (
                          <div key={index} className="admin-qna">
                            <div className="admin-qna-q">
                              <span>질문</span>
                              {item.question}
                            </div>
                            <div className="admin-qna-a">
                              <span>답변</span>
                              {item.answer || '(답변 없음)'}
                            </div>
                            <div className="admin-sub">
                              {item.roundNo}회차{item.answeredAt ? ` · ${formatDate(item.answeredAt)}` : ''}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    <h4>섹션별 채팅 수정</h4>
                    {caseDetail.flow.sectionChats.length === 0 ? (
                      <p className="admin-empty">아직 섹션 채팅이 없습니다.</p>
                    ) : (
                      caseDetail.flow.sectionChats.map((chat) => (
                        <div key={chat.sectionId} className="admin-qna-group">
                          <div className="admin-visit-title">{sectionLabel(chat.sectionId)}</div>
                          {chat.entries.map((entry, index) => (
                            <div key={index} className="admin-qna">
                              <div className={entry.role === 'user' ? 'admin-qna-q' : 'admin-qna-a'}>
                                <span>{entry.role === 'user' ? '회원' : 'AI'}</span>
                                {entry.text}
                              </div>
                              {entry.at ? <div className="admin-sub">{formatDate(entry.at)}</div> : null}
                            </div>
                          ))}
                        </div>
                      ))
                    )}
                  </>
                ) : null}

                {caseDetail.flow && caseDetail.flow.draftHistory.length > 0 ? (
                  <>
                    <h4>초안 버전 (수정·AI 재생성 내역)</h4>
                    {caseDetail.flow.draftHistory.map((entry) => (
                      <div key={entry.sectionId} className="admin-qna-group">
                        <div className="admin-visit-title">
                          {sectionLabel(entry.sectionId)} · {entry.versions.length}개 버전
                        </div>
                        {entry.versions.map((version) => (
                          <details key={version.version} className="admin-qna admin-version">
                            <summary>
                              버전 {version.version} · {DRAFT_SOURCE_LABELS[version.source] || version.source}
                              {version.at ? ` · ${formatDate(version.at)}` : ''}
                              {version.instruction ? ` · 지시: ${version.instruction}` : ''}
                            </summary>
                            {version.changeSummary ? <div className="admin-sub">AI 설명: {version.changeSummary}</div> : null}
                            <pre>{version.text}</pre>
                          </details>
                        ))}
                      </div>
                    ))}
                  </>
                ) : null}

                {caseDetail.activity && caseDetail.activity.length > 0 ? (
                  <>
                    <h4>작업 내역 (시간순, {caseDetail.activity.length}건)</h4>
                    <div className="admin-qna-group">
                      {caseDetail.activity.map((item, index) => (
                        <div key={index} className="admin-qna">
                          <div className="admin-qna-q">
                            <span>{item.at ? formatDate(item.at) : ''}</span>
                            <strong>{ACTIVITY_LABELS[item.type] || item.type}</strong>
                            {item.sectionId ? ` · ${sectionLabel(item.sectionId)}` : ''}
                            {!item.ok ? ' · 실패' : ''}
                          </div>
                          {activitySummary(item).map((line, lineIndex) => (
                            <div key={lineIndex} className="admin-qna-a">
                              {line}
                            </div>
                          ))}
                          {activityText(item) ? (
                            <details className="admin-version">
                              <summary>본문 보기</summary>
                              <pre>{activityText(item)}</pre>
                            </details>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </>
                ) : null}

                {caseDetail.flow && caseDetail.interactions.length === 0 ? null : <h4>질의응답</h4>}
                {caseDetail.flow && caseDetail.interactions.length === 0 ? null : caseDetail.interactions.length === 0 ? (
                  <p className="admin-empty">아직 주고받은 질의응답이 없습니다.</p>
                ) : (
                  caseDetail.interactions.map((interaction) => (
                    <div key={interaction.sectionId} className="admin-qna-group">
                      <div className="admin-visit-title">{sectionLabel(interaction.sectionId)}</div>
                      {interaction.qnaHistory.map((pair, index) => (
                        <div key={index} className="admin-qna">
                          <div className="admin-qna-q">
                            <span>질문</span>
                            {pair.question}
                          </div>
                          <div className="admin-qna-a">
                            <span>답변</span>
                            {pair.answer || '(답변 없음)'}
                          </div>
                          {pair.timestamp ? <div className="admin-sub">{formatDate(pair.timestamp)}</div> : null}
                        </div>
                      ))}
                    </div>
                  ))
                )}
              </div>
            ) : selectedCaseId && !panelError ? (
              <p className="admin-empty">사례를 불러오는 중…</p>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}
