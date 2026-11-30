import express, { Request, Response } from 'express';
import multer from 'multer';
import {
  assertOutboundTextIsSafe,
  createOutboundDeidContext,
  deidentifyOutboundField
} from '../deid/outbound';
import { ManuscriptReviewModel } from '../models/manuscriptReviewModel';
import { extractDocxContent } from '../manuscriptReview/parser';
import { buildSectionTextsBySection, mapBlocksToSectionCandidates } from '../manuscriptReview/sectionMapper';
import { mapBlocksByContent } from '../manuscriptReview/contentMapper';
import {
  candidateAssignment,
  listReviewEvents,
  mappingEventDetail,
  recordReviewEvent,
  reviewRunDetail
} from '../manuscriptReview/history';
import {
  ImportedDocumentBlock,
  ManuscriptReviewDocument,
  ManuscriptReviewSectionId,
  ManuscriptSectionCandidate,
  ManuscriptSectionMapping,
  MANUSCRIPT_REVIEW_SECTION_IDS
} from '../manuscriptReview/types';
import { runImportedManuscriptReview } from '../manuscriptReview/adapters';
import { getAuthUser, requireLogin } from '../auth/session';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage() });
const manuscriptReviewModel = new ManuscriptReviewModel();

// 원고 리뷰는 로그인한 회원만 쓴다. 올린 원고는 올린 회원과 관리자만 연다(2026-11-30).
router.use(requireLogin);

router.param('id', async (req: Request, res: Response, next, id: string) => {
  try {
    const review: any = await manuscriptReviewModel.getById(id);
    if (!review) {
      res.status(404).json({ error: 'Manuscript review not found.' });
      return;
    }
    const user = getAuthUser(req)!;
    if (user.role !== 'admin' && review.ownerId !== user.id) {
      res.status(403).json({ error: '이 원고 리뷰를 볼 권한이 없습니다.' });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
});

function isManuscriptReviewSectionId(value: string): value is ManuscriptReviewSectionId {
  return MANUSCRIPT_REVIEW_SECTION_IDS.includes(value as ManuscriptReviewSectionId);
}

/**
 * An uploaded manuscript never passed through the EMR de-identification
 * pipeline, so its extracted text is de-identified here - after local parsing,
 * before anything is sent to an external model. The .docx file itself is never
 * forwarded to a provider; only extracted, de-identified text is.
 *
 * A HIGH residual risk blocks the review outright, matching the EMR policy:
 * no outbound call is made for a document that still carries a phone number,
 * resident registration number, or e-mail address.
 */
async function buildOutboundManuscriptDocument(document: ManuscriptReviewDocument) {
  const sharedContext = createOutboundDeidContext();
  const outboundCandidates = [];

  for (const candidate of document.sectionCandidates || []) {
    outboundCandidates.push({
      ...candidate,
      detectedText: await deidentifyOutboundField(candidate.detectedText, sharedContext)
    });
  }

  const sectionTextsBySection = buildSectionTextsBySection(outboundCandidates as any);

  for (const text of Object.values(sectionTextsBySection)) {
    assertOutboundTextIsSafe(String(text || ''), 'MANUSCRIPT review');
  }

  return {
    ...document,
    sectionCandidates: outboundCandidates as any,
    sectionTextsBySection
  };
}

/**
 * 원고 블록을 CARE 섹션으로 나눈다. 문장 내용으로 판정하고(MR-SEC), 실패하면 소제목 글자만 보던 예전 방식으로 나눈다.
 */
async function mapSections(
  blocks: ImportedDocumentBlock[],
  fileName?: string
): Promise<{ sectionCandidates: ManuscriptSectionCandidate[]; sectionMapping: ManuscriptSectionMapping }> {
  try {
    return await mapBlocksByContent(blocks, { fileName });
  } catch (error: any) {
    console.error('[manuscript-review] content mapping failed, falling back to headings', error);
    return {
      sectionCandidates: mapBlocksToSectionCandidates(blocks),
      sectionMapping: { mode: 'heading', mappedAt: new Date().toISOString(), error: String(error?.message || error).slice(0, 300) }
    };
  }
}

/** 조각 하나의 섹션을 바꾼 것을 이력에 남긴다(바꾸기 전과 후). 지정이 그대로면 남기지 않는다. */
async function recordSectionChange(
  reviewId: string,
  actorId: string,
  before: ManuscriptSectionCandidate[],
  after: ManuscriptSectionCandidate[],
  candidateId: string
) {
  const previous = before.find((candidate) => candidate.candidateId === candidateId);
  const next = after.find((candidate) => candidate.candidateId === candidateId);
  if (!previous || !next) return;
  const from = candidateAssignment(previous);
  const to = candidateAssignment(next);
  if (from === to) return;
  await recordReviewEvent({
    reviewId,
    type: 'section_change',
    actorId,
    detail: {
      candidateId,
      order: previous.order ?? null,
      headingText: previous.headingText || null,
      text: previous.detectedText,
      from,
      to,
      // AI 가 붙였던 것을 사람이 바꾼 것인지, 사람이 바꾼 것을 다시 바꾼 것인지
      previousBasis: previous.matchBasis,
      previousConfidence: previous.confidence
    }
  });
}

/**
 * 섹션 지정만 바꾸고 평가는 다시 돌리지 않는다. 평가가 지금 지정과 맞지 않게 되므로 REVIEW_READY 로 둔다
 * (화면이 "CARE 검토 다시 실행"을 안내한다). 조각이 많아 하나 바꿀 때마다 전체 평가를 돌리면 느리고 비용이 든다.
 */
async function saveCandidatesWithoutReview(id: string, sectionCandidates: ManuscriptSectionCandidate[]) {
  await manuscriptReviewModel.update(id, {
    sectionCandidates,
    sectionTextsBySection: buildSectionTextsBySection(sectionCandidates),
    manualConfirmationRequired: sectionCandidates.some((candidate) => candidate.status === 'PENDING'),
    parseStatus: 'REVIEW_READY'
  });
  return manuscriptReviewModel.getById(id);
}

/**
 * 섹션별 평가를 돌리고 결과를 저장한다. 결과 전체를 변경 이력에도 남긴다(다음 평가가 덮어써도 남도록).
 * trigger: 무엇 때문에 돌렸는지(import, manual, section_change, remap).
 */
async function rerunReview(document: ManuscriptReviewDocument, context: { trigger: string; actorId?: string | null }) {
  // Stored (raw) section text keeps the document readable for the user; the
  // de-identified projection is what the review chains receive.
  const sectionTextsBySection = buildSectionTextsBySection(document.sectionCandidates || []);
  const manualConfirmationRequired = (document.sectionCandidates || []).some(
    (candidate) => candidate.status === 'PENDING'
  );
  let reviewResults;
  try {
    reviewResults = await runImportedManuscriptReview(await buildOutboundManuscriptDocument(document));
  } catch (error: any) {
    await recordReviewEvent({
      reviewId: document.id,
      type: 'review_run',
      actorId: context.actorId,
      ok: false,
      error: String(error?.message || error).slice(0, 500),
      detail: { trigger: context.trigger }
    });
    throw error;
  }
  await recordReviewEvent({
    reviewId: document.id,
    type: 'review_run',
    actorId: context.actorId,
    detail: reviewRunDetail(context.trigger, reviewResults)
  });

  const parseStatus = manualConfirmationRequired ? 'NEEDS_SECTION_CONFIRMATION' : 'REVIEWED';

  await manuscriptReviewModel.update(document.id, {
    sectionTextsBySection,
    manualConfirmationRequired,
    reviewResults,
    parseStatus,
    errorMessage: null
  });

  return manuscriptReviewModel.getById(document.id);
}

router.post('/import', upload.single('file'), async (req: Request, res: Response) => {
  try {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'No .docx file was uploaded.' });
    }

    if (!/\.docx$/i.test(file.originalname || '')) {
      return res.status(400).json({ error: 'Only .docx files are supported.' });
    }

    const parsed = await extractDocxContent(file.buffer);
    const { sectionCandidates, sectionMapping } = await mapSections(parsed.blocks, file.originalname);
    const sectionTextsBySection = buildSectionTextsBySection(sectionCandidates);
    const manualConfirmationRequired = sectionCandidates.some((candidate) => candidate.status === 'PENDING');

    const id = await manuscriptReviewModel.create({
      ownerId: getAuthUser(req)!.id,
      sourceType: 'imported_manuscript',
      fileName: file.originalname,
      parseStatus: manualConfirmationRequired ? 'NEEDS_SECTION_CONFIRMATION' : 'PARSED',
      rawText: parsed.rawText,
      rawHtml: parsed.rawHtml,
      blocks: parsed.blocks,
      sectionCandidates,
      sectionMapping,
      sectionTextsBySection,
      reviewResults: null,
      manualConfirmationRequired,
      errorMessage: null
    });

    const created = await manuscriptReviewModel.getById(id);
    if (!created) {
      return res.status(500).json({ error: 'Imported manuscript could not be loaded after creation.' });
    }
    const actorId = getAuthUser(req)!.id;
    await recordReviewEvent({
      reviewId: id,
      type: 'import',
      actorId,
      detail: mappingEventDetail({ fileName: file.originalname, sectionMapping, candidates: sectionCandidates })
    });

    const reviewed = await rerunReview(created, { trigger: 'import', actorId });
    return res.status(201).json({
      reviewId: id,
      review: reviewed
    });
  } catch (error: any) {
    console.error('Error importing manuscript review docx:', error);
    return res.status(500).json({ error: error.message });
  }
});

router.get('/:id', async (req: Request, res: Response) => {
  try {
    const review = await manuscriptReviewModel.getById(req.params.id);
    if (!review) {
      return res.status(404).json({ error: 'Manuscript review not found.' });
    }

    return res.json(review);
  } catch (error: any) {
    console.error('Error getting manuscript review:', error);
    return res.status(500).json({ error: error.message });
  }
});

/** 변경 이력: 올림, 다시 나눔, 섹션 바꿈, 평가 실행 (manuscriptReview/history.ts) */
router.get('/:id/history', async (req: Request, res: Response) => {
  try {
    return res.json({ events: await listReviewEvents(req.params.id) });
  } catch (error: any) {
    console.error('Error getting manuscript review history:', error);
    return res.status(500).json({ error: error.message });
  }
});

router.post('/:id/run-review', async (req: Request, res: Response) => {
  try {
    const review = await manuscriptReviewModel.getById(req.params.id);
    if (!review) {
      return res.status(404).json({ error: 'Manuscript review not found.' });
    }

    const rerun = await rerunReview(review, { trigger: 'manual', actorId: getAuthUser(req)!.id });
    return res.json({
      reviewId: req.params.id,
      review: rerun
    });
  } catch (error: any) {
    console.error('Error rerunning manuscript review:', error);
    return res.status(500).json({ error: error.message });
  }
});

/** 저장된 원고를 내용으로 다시 나누고 평가도 다시 돌린다 (예전 방식으로 나눈 리뷰, 분류가 실패했던 리뷰용). 손으로 고친 지정은 지워진다. */
router.post('/:id/remap', async (req: Request, res: Response) => {
  try {
    const review = await manuscriptReviewModel.getById(req.params.id);
    if (!review) {
      return res.status(404).json({ error: 'Manuscript review not found.' });
    }
    const actorId = getAuthUser(req)!.id;
    const { sectionCandidates, sectionMapping } = await mapSections(review.blocks || [], review.fileName);
    await manuscriptReviewModel.update(review.id, { sectionCandidates, sectionMapping });
    await recordReviewEvent({
      reviewId: review.id,
      type: 'remap',
      actorId,
      detail: mappingEventDetail({ fileName: review.fileName, sectionMapping, candidates: sectionCandidates })
    });
    const updated = await manuscriptReviewModel.getById(review.id);
    const rerun = await rerunReview(updated!, { trigger: 'remap', actorId });
    return res.json({ reviewId: review.id, review: rerun });
  } catch (error: any) {
    console.error('Error remapping manuscript review:', error);
    return res.status(500).json({ error: error.message });
  }
});

router.post('/:id/sections/:candidateId/confirm', async (req: Request, res: Response) => {
  try {
    const { id, candidateId } = req.params;
    const { sectionId } = req.body as { sectionId?: string };
    // rerun: false 면 섹션 지정만 바꾼다(평가는 사용자가 한꺼번에 다시 돌린다)
    const rerunNow = req.body?.rerun !== false;
    const review = await manuscriptReviewModel.getById(id);
    if (!review) {
      return res.status(404).json({ error: 'Manuscript review not found.' });
    }

    if (!sectionId || !isManuscriptReviewSectionId(sectionId)) {
      return res.status(400).json({ error: 'A valid sectionId is required.' });
    }

    const nextCandidates = (review.sectionCandidates || []).map((candidate) => {
      if (candidate.candidateId !== candidateId) return candidate;
      return {
        ...candidate,
        matchedSection: sectionId,
        confirmedSection: sectionId,
        status: 'CONFIRMED' as const,
        needsUserConfirmation: false,
        confidence: Math.max(candidate.confidence || 0, 0.82),
        matchBasis: 'manual' as const,
        rejectedReason: undefined
      };
    });
    const actorId = getAuthUser(req)!.id;
    await recordSectionChange(id, actorId, review.sectionCandidates || [], nextCandidates, candidateId);

    if (!rerunNow) {
      return res.json({ reviewId: id, review: await saveCandidatesWithoutReview(id, nextCandidates) });
    }

    await manuscriptReviewModel.update(id, {
      sectionCandidates: nextCandidates
    });

    const updated = await manuscriptReviewModel.getById(id);
    if (!updated) {
      return res.status(404).json({ error: 'Updated manuscript review not found.' });
    }

    const rerun = await rerunReview(updated, { trigger: 'section_change', actorId });
    return res.json({
      reviewId: id,
      review: rerun
    });
  } catch (error: any) {
    console.error('Error confirming manuscript section candidate:', error);
    return res.status(500).json({ error: error.message });
  }
});

router.post('/:id/sections/:candidateId/reject', async (req: Request, res: Response) => {
  try {
    const { id, candidateId } = req.params;
    const rerunNow = req.body?.rerun !== false;
    const review = await manuscriptReviewModel.getById(id);
    if (!review) {
      return res.status(404).json({ error: 'Manuscript review not found.' });
    }

    const nextCandidates = (review.sectionCandidates || []).map((candidate) => {
      if (candidate.candidateId !== candidateId) return candidate;
      return {
        ...candidate,
        matchedSection: null,
        confirmedSection: undefined,
        status: 'REJECTED' as const,
        needsUserConfirmation: false,
        rejectedReason: 'USER_REJECTED'
      };
    });
    const actorId = getAuthUser(req)!.id;
    await recordSectionChange(id, actorId, review.sectionCandidates || [], nextCandidates, candidateId);

    if (!rerunNow) {
      return res.json({ reviewId: id, review: await saveCandidatesWithoutReview(id, nextCandidates) });
    }

    await manuscriptReviewModel.update(id, {
      sectionCandidates: nextCandidates
    });

    const updated = await manuscriptReviewModel.getById(id);
    if (!updated) {
      return res.status(404).json({ error: 'Updated manuscript review not found.' });
    }

    const rerun = await rerunReview(updated, { trigger: 'section_change', actorId });
    return res.json({
      reviewId: id,
      review: rerun
    });
  } catch (error: any) {
    console.error('Error rejecting manuscript section candidate:', error);
    return res.status(500).json({ error: error.message });
  }
});

export default router;
