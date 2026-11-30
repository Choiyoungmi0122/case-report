/**
 * AI 사용 안내와 책임 고지 (일반 Write, 2026-11-29).
 * Word 파일에 싣는 문구와 같다(backend/src/config/aiUseNotice.ts). 고칠 때 함께 고친다.
 */
export const AI_DRAFT_NOTICE_TITLE = 'AI가 만든 초안입니다';

export const AI_DRAFT_NOTICE_LINES = [
  '이 원고는 입력한 진료기록을 바탕으로 AI(대규모 언어 모델)가 작성한 초안입니다. 기록과 다르게 쓴 문장이나 빠진 내용이 있을 수 있습니다.',
  '투고하기 전에 모든 문장을 원래의 진료기록과 대조해 확인하고 고쳐 쓰십시오. 원고의 최종 판단과 책임은 저자에게 있습니다.'
];

export const AI_CHECKLIST_NOTICE_LINE =
  'CARE 체크리스트의 판정도 AI가 한 것입니다. 저자가 원고에서 직접 확인한 뒤 제출하십시오.';

export const AI_DISCLOSURE_GUIDE_LINE =
  'AI를 쓴 사실은 투고할 학술지의 규정에 따라 원고에 밝히십시오. 아래는 예시이며, 실제로 한 일에 맞게 고쳐 씁니다.';

export function buildAiUseDisclosure(model?: string | null): { ko: string; en: string } {
  const name = String(model || '').trim();
  const koModel = name ? `OpenAI ${name}` : 'OpenAI의 대규모 언어 모델';
  const enModel = name ? `OpenAI ${name}` : 'an OpenAI large language model';
  return {
    ko: `본 원고의 초안은 진료기록에서 CARE 가이드라인에 따른 증례보고 초안을 생성하는 AI 기반 작성 지원 시스템(${koModel})으로 작성하였다. 저자는 생성된 내용을 원래의 진료기록과 대조하여 검토하고 수정하였으며, 원고의 내용에 대한 책임은 저자에게 있다.`,
    en: `The initial draft of this manuscript was generated with an AI-based case report writing support system (${enModel}) that drafts case reports from clinical records according to the CARE guidelines. The authors reviewed and revised the generated content against the original clinical records and take full responsibility for the content of the manuscript.`
  };
}
