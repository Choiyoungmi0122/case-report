import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { WriteActivityModel } from '../db/schema';
import { isGeneralWriteFlow } from './flowVariant';

/**
 * Write 작업 내역 (2026-11-30).
 *
 * 질의응답 흐름(일반 Write, 실험용 Write)에서 사용자가 한 일과 AI 가 만든 결과를 시간순으로 한 줄씩 남긴다.
 * 컬렉션 `write_activity_logs`. 사례 문서와 따로 두고, 한 번 쓴 줄은 고치지 않는다.
 *
 * 사례 문서(writeFlow / studyWrite)에도 지금 상태가 있다: 초안의 버전별 본문(sections[].history),
 * 섹션 채팅(sections[].chat), 질의응답과 답 수정 이력(rounds[].questions[].editHistory).
 * 이 기록은 거기에 남지 않는 것까지 담는다: AI 원고 검사 결과, CARE 점검을 다시 돌린 결과, 묻고 답하지 않은 CARE 질문,
 * 표·그림 올리기·제목 고치기·지우기, 실패한 요청, Word 내려받기.
 *
 * 기록에 실패해도 요청은 그대로 진행한다. 화면에 보이는 것과 사례 상태는 바뀌지 않는다.
 */
const MAX_TEXT = 30000;

function clip(value: unknown): unknown {
  if (typeof value === 'string') return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)} …(잘림)` : value;
  if (Array.isArray(value)) return value.map(clip);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, clip(item)]));
  }
  return value;
}

export interface WriteActivity {
  caseId: string;
  type: string;
  sectionId?: string | null;
  /** 사용자가 보낸 것(답, 지시, 고친 본문 등) */
  request?: unknown;
  /** 결과(AI 가 만든 본문·질문·판정 등) */
  result?: unknown;
  ok?: boolean;
  status?: number;
  error?: string | null;
}

export async function recordWriteActivity(activity: WriteActivity): Promise<void> {
  try {
    await WriteActivityModel.create({
      id: `wact-${randomUUID()}`,
      caseId: activity.caseId,
      flow: isGeneralWriteFlow() ? 'general' : 'study',
      at: new Date(),
      type: activity.type,
      sectionId: activity.sectionId || null,
      ok: activity.ok !== false,
      status: activity.status ?? null,
      error: activity.error || null,
      request: clip(activity.request ?? null),
      result: clip(activity.result ?? null)
    });
  } catch (error) {
    console.error(`[write-activity] not saved (${activity.type}, ${activity.caseId})`, error);
  }
}

export async function listWriteActivity(caseId: string, limit = 1000) {
  return WriteActivityModel.find({ caseId }, { _id: 0, __v: 0 }).sort({ at: 1 }).limit(limit).lean().exec();
}

type Extracted = { type: string; sectionId?: string; request?: unknown; result?: unknown };

function sectionOf(body: any, sectionId: string) {
  return (Array.isArray(body?.sections) ? body.sections : []).find((item: any) => item?.sectionId === sectionId) || null;
}

/** CARE 점검 결과를 판정 위주로 줄인다(항목 설명은 코드에 있다). */
function careSummary(careCheck: any) {
  if (!careCheck) return null;
  return {
    checkedAt: careCheck.checkedAt,
    promptVersion: careCheck.promptVersion,
    checklistVersion: careCheck.checklistVersion,
    items: (careCheck.items || []).map((item: any) => ({
      code: item.code,
      status: item.status,
      hint: item.hint,
      disagreed: item.disagreed || undefined,
      subItems: (item.subItems || []).map((sub: any) => ({ id: sub.id, status: sub.status, hint: sub.hint }))
    }))
  };
}

/** 요청과 응답에서 남길 것을 고른다. 여기서 알아보지 못한 요청도 "METHOD 경로"로 남는다. */
function extract(method: string, path: string, reqBody: any, file: any, resBody: any): Extracted {
  const parts = path.split('/').filter(Boolean);
  const tail = parts.join('/');
  const allQuestions = (resBody?.interview?.rounds || []).flatMap((round: any) => round.questions || []);

  if (tail === 'interview/start') {
    return { type: 'interview_start', request: { inputSource: reqBody?.inputSource, processingRequested: reqBody?.processingRequested } };
  }
  if (tail === 'interview/answer') {
    const question = allQuestions.find((item: any) => item.id === reqBody?.questionId);
    return {
      type: 'interview_answer',
      request: {
        questionId: reqBody?.questionId,
        question: question?.text,
        answer: reqBody?.answer,
        skipped: reqBody?.skipped,
        skipReason: reqBody?.skipReason,
        deferred: reqBody?.deferred
      },
      result: question ? { status: question.status, edits: (question.editHistory || []).length } : undefined
    };
  }
  if (tail === 'interview/next-round') {
    const rounds = resBody?.interview?.rounds || [];
    const last = rounds[rounds.length - 1];
    return {
      type: 'interview_next_round',
      result: {
        roundNo: last?.roundNo,
        questions: (last?.questions || []).map((item: any) => ({ id: item.id, text: item.text, careItem: item.careItem })),
        stopReason: resBody?.stopReason,
        finished: Boolean(resBody?.interview?.interviewCompletedAt)
      }
    };
  }
  if (tail === 'interview/finish') return { type: 'interview_finish', request: { reason: reqBody?.reason } };
  if (tail === 'manuscript-check/ai') return { type: 'ai_manuscript_check', result: resBody };
  if (tail === 'drafts/generate') {
    return { type: 'drafts_generate_requested', request: { sectionIds: reqBody?.sectionIds || 'all' }, result: resBody?.generation };
  }
  if (tail === 'date-anchor') return { type: 'date_anchor', request: reqBody, result: resBody?.dateAnchor };
  if (tail === 'lock-answers') return { type: 'answers_locked', result: { answersLockedAt: resBody?.answersLockedAt } };
  if (tail === 'submit') return { type: 'submitted', result: { submittedAt: resBody?.submittedAt } };

  if (parts[0] === 'attachments' && parts[1]) {
    if (method === 'DELETE') return { type: 'attachment_delete', request: { attachmentId: parts[1] } };
    return { type: 'attachment_caption', request: { attachmentId: parts[1], caption: reqBody?.caption }, result: { caption: resBody?.caption } };
  }

  if (parts[0] === 'sections' && parts[1]) {
    const sectionId = parts[1];
    const action = parts.slice(2).join('/');
    const section = sectionOf(resBody, sectionId);
    const lastChat = (section?.chat || []).slice(-2);
    const draft = section ? { version: section.version, draftText: section.draftText } : undefined;

    if (action === 'revise') {
      const type = reqBody?.reviewAfterEdit
        ? 'review_after_edit'
        : reqBody?.regeneratePart === 'title'
          ? 'regenerate_title'
          : reqBody?.regeneratePart === 'keywords'
            ? 'regenerate_keywords'
            : reqBody?.chatAnswer
              ? 'chat_answer'
              : 'revise';
      const latest = (section?.history || [])[(section?.history || []).length - 1];
      return {
        type,
        sectionId,
        request: { instruction: reqBody?.instruction, selectedText: reqBody?.selectedText, chatAnswer: reqBody?.chatAnswer },
        result: {
          ...draft,
          // 본문이 바뀌었으면 마지막 채팅의 resultVersion 이 새 버전이다
          changed: lastChat.some((entry: any) => entry?.resultVersion === section?.version),
          reply: lastChat.find((entry: any) => entry?.role === 'assistant')?.text,
          model: latest?.model,
          promptVersion: latest?.promptVersion,
          outOfRecordClaims: latest?.outOfRecordClaims
        }
      };
    }
    if (action === 'draft') {
      return { type: 'manual_edit', sectionId, request: { draftText: reqBody?.draftText, recheckCare: reqBody?.recheckCare }, result: { version: section?.version } };
    }
    if (action === 'care-check') return { type: 'care_check', sectionId, result: careSummary(section?.careCheck) };
    if (action === 'attachments') {
      return {
        type: 'attachment_upload',
        sectionId,
        request: { fileName: file?.originalname, mimeType: file?.mimetype, size: file?.size, caption: reqBody?.caption },
        result: { attachmentId: resBody?.id, kind: resBody?.kind }
      };
    }
    if (action === 'chat-question') {
      const asked = lastChat.filter((entry: any) => entry?.kind === 'question').pop();
      // 물을 것이 없으면 질문 대신 안내 문장이 온다. 그 문장을 남긴다.
      const reply = lastChat.filter((entry: any) => entry?.role === 'assistant').pop();
      return {
        type: 'chat_question',
        sectionId,
        result: asked
          ? { entryId: asked.id, question: asked.text, targetCode: asked.targetCode, hint: asked.hint }
          : { reply: reply?.text }
      };
    }
    if (/^chat-question\/[^/]+\/skip$/.test(action)) return { type: 'chat_question_skip', sectionId, request: { entryId: parts[3] } };
    if (action === 'care-question') return { type: 'care_question', sectionId, request: { code: reqBody?.code }, result: resBody };
    if (action === 'care-info') return { type: 'care_info', sectionId, request: { code: reqBody?.code, question: reqBody?.question, answer: reqBody?.answer } };
    return { type: `${method} sections/${action}`, sectionId, request: reqBody };
  }

  return { type: `${method} ${tail}`, request: reqBody };
}

/**
 * 질의응답 흐름 라우터의 /cases/:caseId 아래에 건다. 바꾸는 요청(GET 이 아닌 것)이 끝날 때 한 줄을 남긴다.
 * 응답을 보내는 순간의 본문을 보고 결과를 고르므로 라우트 코드는 고치지 않는다.
 */
export function writeActivityRecorder(req: Request, res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    next();
    return;
  }
  const caseId = String(req.params.caseId || '');
  // router.use('/cases/:caseId') 안에서는 req.path 가 그 뒤의 경로다
  const path = req.path;
  const originalJson = res.json.bind(res);
  res.json = ((body: any) => {
    try {
      const ok = res.statusCode < 400;
      const picked = extract(req.method, path, req.body || {}, (req as any).file, ok ? body : null);
      void recordWriteActivity({
        caseId,
        type: picked.type,
        sectionId: picked.sectionId,
        request: picked.request,
        result: picked.result,
        ok,
        status: res.statusCode,
        error: ok ? null : String(body?.error || '')
      });
    } catch (error) {
      console.error('[write-activity] recorder failed', error);
    }
    return originalJson(body);
  }) as Response['json'];
  next();
}
