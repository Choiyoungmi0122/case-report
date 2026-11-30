import express, { NextFunction, Request, Response } from 'express';
import { CaseModel as CaseMongoModel } from '../db/schema';
import { generalWriteFlowContext } from '../studyWrite/flowVariant';
import { getStudyWritePreset } from '../studyWrite/presets';
import studyWriteRouter from './studyWrite';

/**
 * 일반 Write 의 질의응답 흐름 (2026-11-30): 질의응답(채팅) → 전체 초안 → 섹션별 채팅 수정(표·그림) → 최종 원고.
 *
 * 실험용 Write 라우터(routes/studyWrite.ts)를 그대로 쓰되, 요청을 "일반 Write 흐름"으로 표시한다
 * (studyWrite/flowVariant.ts). 그러면 상태가 사례의 `writeFlow` 칸에 저장되고, 분석 단계는 일반 Write 프롬프트로 돈다.
 *
 * 접근: 로그인한 회원이 자기 사례에만 쓴다. 관문은 auth/caseAccess.ts 의 mountAccessGates 가 건다
 * (/api/write-flow 로그인, /api/write-flow/cases 주인·관리자). 관리자는 회원 사례를 볼 수만 있다.
 */
const router = express.Router();

router.use(generalWriteFlowContext);

/**
 * 예시 사례: 가상환자 한 건만. 실험용 Write 의 "실험 사례" 목록에는 전문가가 준 실제 환자의 익명 기록이
 * 들어 있어(studyWrite/presets.ts) 회원에게 내주지 않는다.
 */
const SAMPLE_PRESET_ID = 'virtual-68f-neuropsychiatry';

router.get('/presets', (_req: Request, res: Response) => {
  const preset = getStudyWritePreset(SAMPLE_PRESET_ID);
  if (!preset) return res.json({ presets: [] });
  const { visits: _visits, ...summary } = preset;
  return res.json({ presets: [summary] });
});

router.get('/presets/:presetId', (req: Request, res: Response) => {
  const preset = req.params.presetId === SAMPLE_PRESET_ID ? getStudyWritePreset(SAMPLE_PRESET_ID) : null;
  if (!preset) return res.status(404).json({ error: '사례를 찾지 못했습니다.' });
  return res.json(preset);
});

/**
 * 회원이 만든 사례(주인 있음)만 이 경로로 다룬다. 주인 없는 사례(실험 사례, 로그인 도입 전 사례)는
 * 실험용 경로의 것이므로 여기서 받지 않는다: 받으면 같은 사례에 상태가 두 벌 생긴다.
 */
async function ownedCaseOnly(req: Request, res: Response, next: NextFunction) {
  try {
    const doc: any = await CaseMongoModel.findOne({ id: req.params.caseId }, { ownerId: 1 }).lean().exec();
    if (!doc) return res.status(404).json({ error: 'Case not found' });
    if (!doc.ownerId) return res.status(404).json({ error: '일반 Write 사례가 아닙니다.' });
    return next();
  } catch (error) {
    return next(error);
  }
}

router.use('/cases/:caseId', ownedCaseOnly);
router.use(studyWriteRouter);

export default router;
