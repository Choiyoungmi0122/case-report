import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { CaseModel } from '../models/caseModel';

/**
 * 질의응답 흐름(질의응답 → 전체 초안 → 섹션별 채팅 수정 → 최종 원고)을 두 곳에서 쓴다 (2026-11-30).
 *
 *  - 실험용 Write: /api/study-write (관리자만). 상태는 사례의 `studyWrite` 칸. 전문가 실험 때 그대로다.
 *  - 일반 Write  : /api/write-flow (로그인한 회원, 자기 사례). 상태는 사례의 `writeFlow` 칸.
 *
 * 라우터와 화면은 같은 것을 쓰고, 다른 점만 여기서 가른다.
 *
 * 칸을 따로 두는 이유: 사례에 `studyWrite` 가 있으면 그 사례는 실험용 Write 로 취급된다
 * (llm/promptSets.ts 의 isStudyWriteCaseData, routes/cases.ts 의 keepDates·anonymizedRecord).
 * 그러면 분석 단계가 실험 때 고정한 프롬프트로 돌고, "이름을 지우고 올린 기록"에 맞춘 가벼운 이름 규칙이 쓰인다.
 * 회원은 원래 기록을 그대로 넣으므로 그 규칙을 쓰면 안 된다. 일반 사례의 DB 문서에는 `studyWrite` 를 만들지 않는다.
 *
 * 라우터 코드는 `caseData.studyWrite` 를 읽고 `{ studyWrite: state }` 를 쓴다. 일반 Write 요청에서는
 * 아래 flowCaseModel 이 읽을 때 `writeFlow` 를 `studyWrite` 자리에 올려 주고(메모리에서만), 쓸 때 `writeFlow` 로 바꿔 저장한다.
 * 요청이 어느 쪽인지는 AsyncLocalStorage 로 전달한다(초안 생성처럼 응답 뒤에 이어지는 작업에도 그대로 따라간다).
 */
const storage = new AsyncLocalStorage<{ variant: 'general' }>();

/** 일반 Write 흐름 경로(/api/write-flow) 맨 앞에 건다. */
export function generalWriteFlowContext(_req: Request, _res: Response, next: NextFunction) {
  storage.run({ variant: 'general' }, () => next());
}

/** 지금 처리 중인 요청이 일반 Write 흐름인가. 실험용 Write 요청과 스크립트·테스트에서는 false. */
export function isGeneralWriteFlow(): boolean {
  return storage.getStore()?.variant === 'general';
}

/** 테스트에서 일반 Write 흐름으로 감싸 돌린다. */
export function runAsGeneralWriteFlow<T>(task: () => T): T {
  return storage.run({ variant: 'general' }, task);
}

const realCaseModel = new CaseModel();

/**
 * 질의응답 흐름 라우터가 쓰는 사례 저장소. 실험용 Write 요청에서는 CaseModel 그대로다.
 */
export const flowCaseModel = {
  async getCase(caseId: string): Promise<any> {
    const caseData: any = await realCaseModel.getCase(caseId);
    if (!caseData || !isGeneralWriteFlow()) return caseData;
    return { ...caseData, studyWrite: caseData.writeFlow || null };
  },

  async updateCase(caseId: string, updates: any): Promise<void> {
    if (!isGeneralWriteFlow() || !updates || !('studyWrite' in updates)) {
      await realCaseModel.updateCase(caseId, updates);
      return;
    }
    const { studyWrite, ...rest } = updates;
    await realCaseModel.updateCase(caseId, { ...rest, writeFlow: studyWrite } as any);
  }
};
