import type { Express, NextFunction, Request, Response } from 'express';
import { CaseModel as CaseMongoModel, StudyWriteCaseModel } from '../db/schema';
import { getAuthUser, requireLogin, sendAuthRequired } from './session';

/**
 * 사례 접근 관문 (2026-11-30).
 *
 * 규칙은 둘이다.
 *  1. **주인(ownerId)이 있는 사례는 주인과 관리자만** 연다.
 *     - 주인: 전부 가능.
 *     - 관리자(주인이 아닌 경우): 조회(GET)만. 회원의 기록을 관리자가 바꾸지 못하게 서버에서 막는다.
 *     - 그 밖: 로그인 안 했으면 401, 했으면 403.
 *  2. **주인이 없는 사례와 실험 경로는 관리자만** 쓴다(조회·수정 모두).
 *     주인이 없는 사례 = 실험번호로 만든 실험 사례, 실험용 Write 컬렉션(study_write_cases), 로그인 도입 전 사례.
 *     실험 경로 = /api/research, /api/study-write, /api/cases/study, 주인 없는 사례 목록, 연구 세션 사례 만들기.
 *     실험은 연구자가 관리자로 로그인해 둔 브라우저에서 진행한다(참가자는 계정을 만들지 않는다).
 *
 * 거는 곳은 mountAccessGates 하나다. 라우터 안에는 넣지 않았다. 사전 준비 스크립트와 다른 통합 테스트가
 * 라우터만 따로 올려 쓰기 때문이다.
 */

/** 연구 세션에서 만드는 사례인가(모드와 상관없이): 실험번호 화면이 세션 id 를 달아 보낸다. */
export function isResearchSessionCreate(body: any): boolean {
  const sessionId = body?.metadata?.sessionId;
  return (typeof sessionId === 'string' && sessionId.trim().length > 0) || body?.metadata?.studyConfig?.studyMode === true;
}

/** 실험 화면·실험 사례용: 관리자만 지나간다. */
export function requireStudyAdmin(req: Request, res: Response, next: NextFunction) {
  const user = getAuthUser(req);
  if (!user) {
    sendAuthRequired(res);
    return;
  }
  if (user.role !== 'admin') {
    res.status(403).json({ error: '실험 화면과 실험 사례는 관리자만 열 수 있습니다.' });
    return;
  }
  next();
}

type CaseOwnership = { exists: false } | { exists: true; ownerId: string | null };

async function findCaseOwnership(caseId: string): Promise<CaseOwnership> {
  const doc: any = await CaseMongoModel.findOne({ id: caseId }, { ownerId: 1 }).lean().exec();
  if (doc) return { exists: true, ownerId: doc.ownerId ? String(doc.ownerId) : null };
  if (await StudyWriteCaseModel.exists({ id: caseId })) return { exists: true, ownerId: null };
  return { exists: false };
}

export async function caseAccessGate(req: Request, res: Response, next: NextFunction) {
  try {
    const first = req.path.split('/').filter(Boolean)[0];

    // 사례 id 가 없는 경로: 목록, 만들기
    if (!first) {
      if (req.method === 'GET' && req.query.scope !== 'mine') {
        // 주인 없는 사례 목록(실험 화면용)
        requireStudyAdmin(req, res, next);
        return;
      }
      if (req.method === 'POST' && isResearchSessionCreate(req.body)) {
        requireStudyAdmin(req, res, next);
        return;
      }
      // 내 사례 목록, 일반 사례 만들기: 라우트가 로그인을 확인한다.
      next();
      return;
    }

    // /api/cases/study/*: 실험 사례 본문, 실험 세션 시작
    if (first === 'study') {
      requireStudyAdmin(req, res, next);
      return;
    }

    let caseId = first;
    try {
      caseId = decodeURIComponent(first);
    } catch {
      // 그대로 둔다. 없는 id 면 라우트가 404 를 낸다.
    }

    const ownership = await findCaseOwnership(caseId);
    if (!ownership.exists) {
      next();
      return;
    }
    if (!ownership.ownerId) {
      requireStudyAdmin(req, res, next);
      return;
    }

    const user = getAuthUser(req);
    if (!user) {
      sendAuthRequired(res);
      return;
    }
    if (user.id === ownership.ownerId) {
      next();
      return;
    }
    if (user.role === 'admin') {
      if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        next();
        return;
      }
      res.status(403).json({ error: '관리자는 다른 회원의 사례를 볼 수만 있습니다. 내용은 바뀌지 않았습니다.' });
      return;
    }
    res.status(403).json({ error: '이 사례를 볼 권한이 없습니다.' });
  } catch (error) {
    next(error);
  }
}

/**
 * 관문을 한곳에서 건다. attachAuth 뒤, 라우터 앞에서 부른다.
 * 서버(index.ts)와 로그인 테스트가 같은 함수를 써서, 거는 자리가 서로 달라지지 않게 한다.
 */
export function mountAccessGates(app: Express) {
  app.use('/api/research', requireStudyAdmin);
  app.use('/api/study-write', requireStudyAdmin);
  app.use('/api/cases', caseAccessGate);
  app.use('/api/study-write/cases', caseAccessGate);
  // 일반 Write 의 질의응답 흐름(routes/writeFlow.ts): 로그인한 회원이 자기 사례에만 쓴다.
  app.use('/api/write-flow', requireLogin);
  app.use('/api/write-flow/cases', caseAccessGate);
}
