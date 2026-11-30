/**
 * AI 사용 안내와 책임 고지 (일반 Write, 2026-11-29).
 *
 * 2026-08 학회지 도입 검토 자료의 검토 사항 "AI 신뢰성": AI 가 만든 초안·평가 결과를 그대로 받아들이지 않도록 하고,
 * 최종 판단과 책임이 저자에게 있음을 분명히 알린다. 같은 문구가 화면에도 있다(frontend/src/utils/aiUseNotice.ts). 고칠 때 함께 고친다.
 *
 * 고지 예시 문구는 저자가 원고에 옮겨 쓸 수 있게 주는 것이다. 어디에 어떻게 밝힐지는 투고할 학술지의 규정을 따른다.
 */
export const AI_DRAFT_NOTICE_TITLE = 'AI가 만든 초안입니다 (투고 전에 이 안내 상자를 지우십시오)';

export const AI_DRAFT_NOTICE_LINES = [
  '이 문서는 입력한 진료기록을 바탕으로 AI(대규모 언어 모델)가 작성한 초안입니다. 기록과 다르게 쓴 문장이나 빠진 내용이 있을 수 있습니다.',
  '투고하기 전에 모든 문장을 원래의 진료기록과 대조해 확인하고 고쳐 쓰십시오. 원고의 최종 판단과 책임은 저자에게 있습니다.'
];

export const AI_CHECKLIST_NOTICE_LINE =
  'CARE 체크리스트의 판정도 AI가 한 것입니다. 저자가 원고에서 직접 확인한 뒤 제출하십시오.';

export const AI_DISCLOSURE_GUIDE_LINE =
  'AI를 쓴 사실은 투고할 학술지의 규정에 따라 원고에 밝히십시오. 아래는 예시이며, 실제로 한 일에 맞게 고쳐 씁니다.';

/** 모델 이름이 기록되어 있지 않으면 일반적인 표현을 쓴다. */
export function buildAiUseDisclosure(model?: string | null): { ko: string; en: string } {
  const name = String(model || '').trim();
  const koModel = name ? `OpenAI ${name}` : 'OpenAI의 대규모 언어 모델';
  const enModel = name ? `OpenAI ${name}` : 'an OpenAI large language model';
  return {
    ko: `본 원고의 초안은 진료기록에서 CARE 가이드라인에 따른 증례보고 초안을 생성하는 AI 기반 작성 지원 시스템(${koModel})으로 작성하였다. 저자는 생성된 내용을 원래의 진료기록과 대조하여 검토하고 수정하였으며, 원고의 내용에 대한 책임은 저자에게 있다.`,
    en: `The initial draft of this manuscript was generated with an AI-based case report writing support system (${enModel}) that drafts case reports from clinical records according to the CARE guidelines. The authors reviewed and revised the generated content against the original clinical records and take full responsibility for the content of the manuscript.`
  };
}
