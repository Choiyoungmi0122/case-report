import express, { Request, Response } from 'express';
import { buildApprovedMail, sendMail } from '../auth/mailer';
import { UserModel } from '../auth/models';
import { endAllSessionsOf, getAuthUser, requireAdmin } from '../auth/session';
import { CaseModel as CaseMongoModel } from '../db/schema';
import { deidentifyOutboundField } from '../deid/outbound';
import { exportCaseToDocx } from '../export/docxExporter';
import { ExportLayout, ExportMode } from '../export/types';
import { CaseModel } from '../models/caseModel';
import { buildContentDispositionHeader } from '../utils/unicode';
import { normalizeStudyWriteState } from '../studyWrite/interview';
import { listAttachments } from '../studyWrite/attachments';
import { buildStudyWriteManuscriptDocx } from '../studyWrite/manuscriptDocx';
import { CARE_SECTION_ORDER } from '../studyWrite/careItems';
import { listWriteActivity } from '../studyWrite/activityLog';

/**
 * 관리자 화면용 API (2026-11-30). 전부 관리자만 부를 수 있다.
 *
 *  - 회원 목록, 가입 승인·거절
 *  - 회원별 사례 목록
 *  - 사례 열람: 방문 기록, 질의응답(섹션별·공통), Word
 *
 * 열람은 읽기만 한다. Word 를 받아도 회원의 내보내기 기록(exportLogs)에 남기지 않는다.
 */
const router = express.Router();
const caseModel = new CaseModel();

router.use(requireAdmin);

function toMember(user: any, caseCount: number) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    phone: user.phone,
    affiliation: user.affiliation,
    status: user.status,
    role: user.role === 'admin' ? 'admin' : 'user',
    createdAt: user.createdAt ? new Date(user.createdAt).toISOString() : null,
    emailVerifiedAt: user.emailVerifiedAt ? new Date(user.emailVerifiedAt).toISOString() : null,
    approvedAt: user.approvedAt ? new Date(user.approvedAt).toISOString() : null,
    lastLoginAt: user.lastLoginAt ? new Date(user.lastLoginAt).toISOString() : null,
    caseCount
  };
}

/** 질의응답 흐름(일반 Write, 2026-11-30)으로 만든 사례가 어느 단계인지. 그 흐름이 아니면 null */
function writeFlowStageOf(doc: any): 'interview' | 'draft' | 'final' | null {
  const flow = doc?.writeFlow;
  if (!flow) return null;
  if (flow.submittedAt || flow.answersLockedAt) return 'final';
  if (flow.sections && Object.keys(flow.sections).length > 0) return 'draft';
  return 'interview';
}

function toCaseSummary(doc: any) {
  const flowStage = writeFlowStageOf(doc);
  return {
    id: doc.id,
    title: doc.title || null,
    mode: doc.mode || 'write',
    createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
    visitCount: Array.isArray(doc.visits) ? doc.visits.length : 0,
    processed: Boolean((doc.sectionStates || []).length || (doc.sectionDrafts || []).length),
    hasFinalDraft: Boolean(doc.finalDraft),
    // 질의응답 흐름 사례: 단계와, 받을 초안이 있는지
    flowStage,
    flowHasDrafts: flowStage === 'draft' || flowStage === 'final'
  };
}

const SKIP_LABELS: Record<string, string> = {
  not_in_record: '(기록 없음)',
  cannot_confirm: '(확인할 수 없음)',
  needs_follow_up: '(추후 확인 필요)'
};

/** 질의응답 흐름의 질문·답과 섹션별 채팅을 관리자 화면용으로 편다. */
function toFlowDetail(doc: any) {
  if (!doc?.writeFlow) return null;
  const state = normalizeStudyWriteState(doc.writeFlow);
  return {
    stage: writeFlowStageOf(doc),
    submittedAt: state.submittedAt || null,
    interview: (state.rounds || []).flatMap((round) =>
      (round.questions || []).map((question) => ({
        roundNo: round.roundNo,
        question: question.text,
        answer:
          question.status === 'answered'
            ? question.answer
            : question.status === 'deferred'
              ? '(보류)'
              : question.status === 'skipped'
                ? SKIP_LABELS[String(question.skipReason || '')] || '(답하지 않음)'
                : '(아직 답하지 않음)',
        answeredAt: question.answeredAt || null
      }))
    ),
    // 초안의 버전별 본문: 질의응답 반영(answers), 답 수정 뒤 재작성(answers_edited), 채팅 지시(revise), 직접 편집(manual)
    draftHistory: CARE_SECTION_ORDER.map((sectionId) => ({
      sectionId: String(sectionId),
      versions: (state.sections?.[sectionId]?.history || []).map((entry) => ({
        version: entry.version,
        source: entry.source,
        at: entry.at || null,
        model: entry.model || null,
        instruction: entry.instruction || null,
        changeSummary: entry.changeSummary || null,
        text: entry.text
      }))
    })).filter((item) => item.versions.length > 0),
    sectionChats: CARE_SECTION_ORDER.map((sectionId) => ({
      sectionId: String(sectionId),
      entries: (state.sections?.[sectionId]?.chat || []).map((entry) => ({
        role: entry.role,
        text: entry.text,
        at: entry.at || null
      }))
    })).filter((item) => item.entries.length > 0)
  };
}

const CASE_SUMMARY_FIELDS = {
  id: 1,
  title: 1,
  mode: 1,
  createdAt: 1,
  ownerId: 1,
  'visits.date': 1,
  'sectionStates.sectionId': 1,
  'sectionDrafts.sectionId': 1,
  'finalDraft.generatedAt': 1,
  'writeFlow.submittedAt': 1,
  'writeFlow.answersLockedAt': 1,
  'writeFlow.sections.TITLE.sectionId': 1,
  'writeFlow.updatedAt': 1
};

router.get('/users', async (_req: Request, res: Response) => {
  try {
    const [users, counts] = await Promise.all([
      UserModel.find({}).sort({ createdAt: -1 }).lean().exec(),
      CaseMongoModel.aggregate([
        { $match: { ownerId: { $type: 'string' } } },
        { $group: { _id: '$ownerId', count: { $sum: 1 } } }
      ]).exec()
    ]);
    const countByOwner = new Map<string, number>(counts.map((row: any) => [String(row._id), Number(row.count)]));
    res.json({ users: users.map((user: any) => toMember(user, countByOwner.get(user.id) || 0)) });
  } catch (error: any) {
    console.error('Error listing users:', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/users/:userId/approve', async (req: Request, res: Response) => {
  try {
    const user: any = await UserModel.findOne({ id: req.params.userId }).lean().exec();
    if (!user) return res.status(404).json({ error: '회원을 찾지 못했습니다.' });
    if (user.status === 'pending_email') {
      return res.status(400).json({ error: '아직 이메일 인증을 마치지 않은 가입입니다.' });
    }
    const wasApproved = user.status === 'approved';
    await UserModel.updateOne(
      { id: user.id },
      { $set: { status: 'approved', approvedAt: new Date(), approvedBy: getAuthUser(req)?.id || null, rejectedAt: null } }
    ).exec();
    if (!wasApproved) {
      // 알림이 실패해도 승인은 된 것이다.
      sendMail({ to: user.email, ...buildApprovedMail(user.name) }).catch((error) =>
        console.warn('[admin] 승인 알림 메일 실패:', (error as Error).message)
      );
    }
    res.json({ success: true, status: 'approved' });
  } catch (error: any) {
    console.error('Error approving user:', error);
    res.status(500).json({ error: error.message });
  }
});

// 거절(가입 대기 중) 또는 이용 중지(승인된 회원). 사례는 지우지 않는다.
router.post('/users/:userId/reject', async (req: Request, res: Response) => {
  try {
    const user: any = await UserModel.findOne({ id: req.params.userId }).lean().exec();
    if (!user) return res.status(404).json({ error: '회원을 찾지 못했습니다.' });
    if (user.id === getAuthUser(req)?.id) {
      return res.status(400).json({ error: '자기 계정은 중지할 수 없습니다.' });
    }
    if (user.role === 'admin') {
      return res.status(400).json({ error: '관리자 계정은 여기서 중지할 수 없습니다.' });
    }
    await UserModel.updateOne({ id: user.id }, { $set: { status: 'rejected', rejectedAt: new Date() } }).exec();
    await endAllSessionsOf(user.id);
    res.json({ success: true, status: 'rejected' });
  } catch (error: any) {
    console.error('Error rejecting user:', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/users/:userId/cases', async (req: Request, res: Response) => {
  try {
    const docs = await CaseMongoModel.find({ ownerId: req.params.userId }, CASE_SUMMARY_FIELDS)
      .sort({ createdAt: -1 })
      .lean()
      .exec();
    res.json({ cases: docs.map(toCaseSummary) });
  } catch (error: any) {
    console.error('Error listing user cases:', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/cases/:caseId', async (req: Request, res: Response) => {
  try {
    const caseData: any = await caseModel.getCase(req.params.caseId);
    if (!caseData) return res.status(404).json({ error: '사례를 찾지 못했습니다.' });

    const owner: any = caseData.ownerId
      ? await UserModel.findOne({ id: caseData.ownerId }, { id: 1, name: 1, email: 1, affiliation: 1 }).lean().exec()
      : null;
    const interactions = await caseModel.getAllInteractions(caseData.id);

    res.json({
      case: {
        ...toCaseSummary(caseData),
        experimentCode: caseData.experiment_code || null
      },
      owner: owner ? { id: owner.id, name: owner.name, email: owner.email, affiliation: owner.affiliation } : null,
      visits: (caseData.visits || []).map((visit: any, index: number) => ({
        index: index + 1,
        type: visit?.type || (index === 0 ? '초진' : '재진'),
        date: visit?.date || '',
        soapText: visit?.soapText || ''
      })),
      // 질의응답 흐름(2026-11-30부터의 일반 Write): 질의응답, 섹션별 채팅, 초안 버전
      flow: toFlowDetail(caseData),
      // 작업 내역: 한 일과 AI 결과를 시간순으로 (studyWrite/activityLog.ts)
      activity: (await listWriteActivity(caseData.id)).map((item: any) => ({
        at: item.at ? new Date(item.at).toISOString() : null,
        type: item.type,
        sectionId: item.sectionId || null,
        ok: item.ok !== false,
        error: item.error || null,
        request: item.request ?? null,
        result: item.result ?? null
      })),
      // 질의응답: 섹션 id 별(공통 질문은 __COMMON__)로, 묻고 답한 순서대로 (그 전의 일반 Write, Scaffold)
      interactions: interactions
        .filter((item) => (item.qnaHistory || []).length > 0)
        .map((item) => ({
          sectionId: item.sectionId,
          qnaHistory: (item.qnaHistory || []).map((pair: any) => ({
            question: String(pair?.question || ''),
            answer: String(pair?.answer || ''),
            timestamp: pair?.timestamp || null
          }))
        }))
    });
  } catch (error: any) {
    console.error('Error getting case for admin:', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/cases/:caseId/docx', async (req: Request, res: Response) => {
  try {
    const caseData: any = await caseModel.getCase(req.params.caseId);
    if (!caseData) return res.status(404).json({ error: '사례를 찾지 못했습니다.' });

    // 질의응답 흐름 사례: 회원이 받는 것과 같은 Word(표·그림, AI 안내 상자, CARE 체크리스트 포함).
    // 회원의 내보내기 기록에는 남기지 않는다.
    if (caseData.mode !== 'scaffold' && writeFlowStageOf(caseData)) {
      const state = normalizeStudyWriteState(caseData.writeFlow);
      if (!state.sections || Object.keys(state.sections).length === 0) {
        return res.status(409).json({ error: '아직 초안을 만들지 않은 사례입니다.' });
      }
      const flowBuffer = await buildStudyWriteManuscriptDocx({
        caseId: caseData.id,
        experimentCode: caseData.experiment_code,
        state,
        attachments: await listAttachments(caseData.id),
        generalWrite: true
      });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', buildContentDispositionHeader(`증례보고_초안_${caseData.experiment_code || caseData.id}.docx`));
      return res.send(flowBuffer);
    }

    const requested = String(req.query.mode || '');
    const mode: ExportMode =
      caseData.mode === 'scaffold'
        ? 'scaffold_review'
        : requested === 'current_section_drafts' || !caseData.finalDraft
          ? 'current_section_drafts'
          : 'final_manuscript_with_checklist';
    const layout: ExportLayout = 'one_paragraph';

    // 제목은 회원이 직접 적은 글이라 가려지지 않은 채 저장된다. 내보낼 때와 같은 방식으로 가린다.
    const { buffer, fileName } = await exportCaseToDocx(
      { ...caseData, title: await deidentifyOutboundField(caseData.title) },
      mode,
      layout
    );

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', buildContentDispositionHeader(fileName));
    res.send(buffer);
  } catch (error: any) {
    console.error('Error exporting case for admin:', error);
    res.status(500).json({ error: error.message || 'Word 파일을 만들지 못했습니다.' });
  }
});

export default router;
