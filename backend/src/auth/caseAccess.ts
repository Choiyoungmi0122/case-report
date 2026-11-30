import type { NextFunction, Request, Response } from 'express';
import { CaseModel as CaseMongoModel } from '../db/schema';
import { getAuthUser, sendAuthRequired } from './session';

/**
 * 사례 접근 관문 (2026-11-30).
 *
 * 규칙은 하나다: **주인(ownerId)이 있는 사례는 주인과 관리자만** 연다.
 *  - 주인: 전부 가능.
 *  - 관리자(주인이 아닌 경우): 조회(GET)만. 회원의 기록을 관리자가 바꾸지 못하게 서버에서 막는다.
 *  - 그 밖: 로그인 안 했으면 401, 했으면 403.
 *
 * 주인이 없는 사례(로그인 도입 전에 만든 사례, 실험번호로 들어오는 실험 사례)는 전과 똑같이 지나간다.
 * 실험 참가자는 계정이 없고, 실험 화면·조건을 바꾸지 않기 위해서다. 실험용 Write 컬렉션(study_write_cases)에는
 * ownerId 가 없으므로 항상 지나간다.
 *
 * /api/cases 와 /api/study-write/cases 앞에 건다. 뒤쪽에도 거는 이유: 그 경로들은 사례 id 만 받으므로,
 * 회원 사례의 id 를 넣어 Word 를 받아 가는 길을 막아야 한다.
 */
const RESERVED_FIRST_SEGMENTS = new Set(['study']);

export async function findCaseOwnerId(caseId: string): Promise<string | null> {
  const doc: any = await CaseMongoModel.findOne({ id: caseId }, { ownerId: 1 }).lean().exec();
  return doc?.ownerId ? String(doc.ownerId) : null;
}

export async function caseAccessGate(req: Request, res: Response, next: NextFunction) {
  try {
    const first = req.path.split('/').filter(Boolean)[0];
    if (!first || RESERVED_FIRST_SEGMENTS.has(first)) {
      next();
      return;
    }

    let caseId = first;
    try {
      caseId = decodeURIComponent(first);
    } catch {
      // 그대로 둔다. 없는 id 면 라우트가 404 를 낸다.
    }

    const ownerId = await findCaseOwnerId(caseId);
    if (!ownerId) {
      next();
      return;
    }

    const user = getAuthUser(req);
    if (!user) {
      sendAuthRequired(res);
      return;
    }
    if (user.id === ownerId) {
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
