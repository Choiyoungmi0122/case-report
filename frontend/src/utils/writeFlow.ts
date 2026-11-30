/**
 * 질의응답 흐름(질의응답 → 전체 초안 → 섹션별 채팅 수정 → 최종 원고)을 두 곳에서 쓴다 (2026-11-30).
 *
 *  - 실험용 Write: 화면 /study/write/...,  API /api/study-write/... (관리자만)
 *  - 일반 Write  : 화면 /write, /write/cases/..., API /api/write-flow/... (로그인한 회원)
 *
 * 화면 파일은 같은 것을 쓰고, 어느 쪽인지는 지금 주소로 정한다. 실험용 화면의 동작은 그대로다.
 * 서버 쪽 설명: backend/src/studyWrite/flowVariant.ts
 */
export type WriteFlowStage = 'interview' | 'draft' | 'final';

/** 지금 화면이 일반 Write 흐름인가. 그 밖(실험 화면, 실험번호 조회 등)은 실험용 경로를 쓴다. */
export function isGeneralWriteFlowPath(pathname: string = window.location.pathname): boolean {
  return pathname === '/write' || pathname.startsWith('/write/');
}

/** axios 기준 경로(…/api 뒤). 예: `${writeFlowApiBase()}/cases/${caseId}/interview` */
export function writeFlowApiBase(): string {
  return isGeneralWriteFlowPath() ? '/write-flow' : '/study-write';
}

/** 화면 주소. 일반 Write 는 /write/cases/:id/..., 실험용은 /study/write/cases/:id/... */
export function writeFlowPagePath(caseId: string | undefined, stage: WriteFlowStage, general: boolean = isGeneralWriteFlowPath()): string {
  return `${general ? '/write' : '/study/write'}/cases/${caseId}/${stage}`;
}

/** 화면 머리글의 이름 */
export function writeFlowLabel(): string {
  return isGeneralWriteFlowPath() ? 'Write' : '실험용 Write';
}

/** 회원 사례가 질의응답 흐름으로 만든 것이면 어느 단계까지 갔는지, 아니면 null (옛 일반 Write 화면으로 연다). */
export function getWriteFlowStage(caseData: { writeFlow?: any } | null | undefined): WriteFlowStage | null {
  const flow = caseData?.writeFlow;
  if (!flow) return null;
  if (flow.submittedAt || flow.answersLockedAt) return 'final';
  if (flow.sections && Object.keys(flow.sections).length > 0) return 'draft';
  return 'interview';
}
