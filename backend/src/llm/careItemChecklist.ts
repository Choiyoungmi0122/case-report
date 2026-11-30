/**
 * 투고용 CARE 체크리스트 (일반 Write, 2026-11-29).
 *
 * 최종 원고(CHAIN7 결과)를 CARE 세부 항목 30개에 비추어 "보고됨 / 일부 보고 / 없음"과 원고에서의 위치를 낸다.
 * 모델(CHAIN7C)이 항목별로 판정하고, 이 파일의 코드가 두 가지를 확인한다.
 *  - 위치: 모델이 옮긴 문장이 원고에 실제로 있는지 찾는다. 찾지 못하면 "보고됨"을 그대로 믿지 않고 "확인 필요"로 둔다.
 *  - 핵심어(2번): 개수와 "증례보고" 포함 여부는 세면 되는 것이라 모델에 묻지 않는다.
 * 판정은 최종 원고를 만든 시점의 본문 기준이다. 저자가 그 뒤에 고친 내용은 반영되지 않는다.
 */
import { callLLMWithSchema, LLMUsageMetrics } from './client';
import { promptModel, promptVersionLabel } from './promptRegistry';
import { buildChain7ChecklistUserPrompt, chain7ChecklistSystemPrompt } from './prompts/chain7_checklist';
import { CareItemChecklistModelOutputSchema } from './schemas/chain7_checklist';
import {
  CARE_CHECKLIST_ITEMS,
  CARE_CHECKLIST_SECTION_NAMES,
  CARE_CHECKLIST_SECTION_ORDER,
  CareChecklistItem,
  CareItemChecklist,
  CareItemChecklistEntry
} from '../config/careChecklistItems';

/** `WRITE_CARE_ITEM_CHECKLIST=0` 으로 끈다. */
export function isCareItemChecklistEnabled(): boolean {
  return process.env.WRITE_CARE_ITEM_CHECKLIST !== '0';
}

const QUOTE_MIN_LENGTH = 6;
const QUOTE_MAX_LENGTH = 60;
/** 초록·제목 항목은 그 섹션 안에서만 찾는다(본문에 있는 내용이 초록에 있다고 판정되지 않게). */
const SECTION_BOUND_CODES = new Set(['1', '3a', '3b', '3c', '3d']);

function collapse(text: unknown): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanQuote(quote: string): string {
  return collapse(quote)
    .replace(/^["'“”‘’「『]+/, '')
    .replace(/["'“”‘’」』]+$/, '')
    .replace(/(?:\.{3}|…)+$/, '')
    .trim();
}

function bigrams(text: string): Set<string> {
  const compact = text.replace(/\s+/g, '');
  const grams = new Set<string>();
  for (let index = 0; index < compact.length - 1; index += 1) grams.add(compact.slice(index, index + 2));
  return grams;
}

function splitSentences(text: string): string[] {
  return String(text || '')
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?。])\s+/))
    .map((sentence) => collapse(sentence))
    .filter(Boolean);
}

/** 원고에서 인용을 찾는다. 그대로 있으면 그 자리, 없으면 낱말이 가장 많이 겹치는 문장(70% 이상). */
export function locateQuote(
  quote: string,
  textBySection: Record<string, string>,
  sectionOrder: string[]
): { sectionId: string; quote: string } | null {
  const whole = cleanQuote(quote);
  if (whole.length < QUOTE_MIN_LENGTH) return null;
  // 모델이 떨어져 있는 문장 여러 개를 이어 붙여 옮기는 일이 있다(2026-11-29 실행의 5c). 통째로 없으면 첫 문장으로 찾는다.
  const firstSentence = splitSentences(whole)[0] || whole;
  const candidates = Array.from(new Set([whole, firstSentence])).filter((candidate) => candidate.length >= QUOTE_MIN_LENGTH);

  for (const candidate of candidates) {
    for (const sectionId of sectionOrder) {
      const text = collapse(textBySection[sectionId]);
      if (text && text.includes(candidate)) return { sectionId, quote: candidate.slice(0, QUOTE_MAX_LENGTH) };
    }
  }

  const cleaned = firstSentence.length >= QUOTE_MIN_LENGTH ? firstSentence : whole;
  const quoteBigrams = bigrams(cleaned);
  if (quoteBigrams.size === 0) return null;
  let best: { sectionId: string; quote: string } | null = null;
  let bestScore = 0;
  for (const sectionId of sectionOrder) {
    for (const sentence of splitSentences(textBySection[sectionId])) {
      const sentenceBigrams = bigrams(sentence);
      const shared = Array.from(quoteBigrams).filter((gram) => sentenceBigrams.has(gram)).length;
      const score = shared / quoteBigrams.size;
      if (score > bestScore) {
        bestScore = score;
        best = { sectionId, quote: sentence.slice(0, 40) };
      }
    }
  }
  return bestScore >= 0.7 ? best : null;
}

/** 2번(핵심어): CARE 는 "증례보고"를 포함한 2~5개를 요구한다. */
export function judgeKeywordItem(keywordLine: unknown): Omit<CareItemChecklistEntry, 'topic' | 'label'> {
  const line = collapse(keywordLine).replace(/^(?:핵심\s*단어|핵심어|키워드|keywords?)\s*[:：]\s*/i, '');
  const keywords = line
    .split(/[,，;；·ㆍ]/)
    .map((keyword) => keyword.trim())
    .filter(Boolean);
  if (keywords.length === 0) {
    return { code: '2', status: 'NOT_REPORTED', sectionId: '', quote: '', note: '핵심어가 없습니다.' };
  }
  const hasCaseReport = keywords.some((keyword) => /증례\s*보고|case\s*report/i.test(keyword));
  const countOk = keywords.length >= 2 && keywords.length <= 5;
  const problems: string[] = [];
  if (!countOk) problems.push(`핵심어가 ${keywords.length}개입니다(CARE 가이드라인은 2~5개).`);
  if (!hasCaseReport) problems.push('핵심어에 "증례보고"가 없습니다.');
  return {
    code: '2',
    status: problems.length === 0 ? 'REPORTED' : 'PARTIAL',
    sectionId: 'KEYWORDS',
    quote: line.slice(0, QUOTE_MAX_LENGTH),
    note: problems.join(' ')
  };
}

function searchOrder(item: CareChecklistItem, statedSectionId: string): string[] {
  if (SECTION_BOUND_CODES.has(item.code)) return [item.sectionId];
  const stated = String(statedSectionId || '')
    .trim()
    .toUpperCase();
  const preferred = [stated, item.sectionId].filter((sectionId) => CARE_CHECKLIST_SECTION_ORDER.includes(sectionId));
  // 제목과 핵심어 줄은 본문 항목의 위치로 쓰지 않는다.
  const rest = CARE_CHECKLIST_SECTION_ORDER.filter((sectionId) => sectionId !== 'TITLE' && sectionId !== 'KEYWORDS');
  return Array.from(new Set([...preferred, ...rest]));
}

/** 모델 판정을 항목 순서대로 정리하고, 위치를 원고에서 다시 찾아 확인한다. */
export function finalizeCareItemChecklist(
  modelItems: Array<{ code: string; status: 'REPORTED' | 'PARTIAL' | 'NOT_REPORTED'; sectionId?: string; quote?: string; note?: string }>,
  fullTextBySection: Record<string, string>
): CareItemChecklistEntry[] {
  const byCode = new Map<string, (typeof modelItems)[number]>();
  for (const entry of modelItems || []) {
    const code = String(entry?.code || '')
      .trim()
      .toLowerCase();
    if (code && !byCode.has(code)) byCode.set(code, entry);
  }

  const entries = CARE_CHECKLIST_ITEMS.map((item) => ({ ...judgeItem(item), topic: item.topic, label: item.label }));
  // 초록의 결론 문장이 "소개(3a)"의 근거로도 잡히는 일이 실제 실행에서 되풀이됐다(2026-11-29: 한계 문장 하나로 3a·3d 모두 "보고됨").
  // 같은 문장이 두 항목의 근거이면 3a 는 그대로 믿지 않는다.
  const intro = entries.find((entry) => entry.code === '3a');
  const conclusion = entries.find((entry) => entry.code === '3d');
  if (intro && conclusion && intro.quote && intro.quote === conclusion.quote && intro.status !== 'CHECK') {
    intro.status = 'CHECK';
    intro.note = '초록의 결론 문장과 같은 문장이 근거로 잡혔습니다. 이 증례를 보고하는 이유가 초록에 있는지 직접 확인하십시오.';
  }
  return entries;

  function judgeItem(item: CareChecklistItem): Omit<CareItemChecklistEntry, 'topic' | 'label'> {
    if (item.code === '2') return judgeKeywordItem(fullTextBySection.KEYWORDS);

    const judged = byCode.get(item.code);
    if (!judged) {
      return { code: item.code, status: 'CHECK', sectionId: '', quote: '', note: '자동 판정 결과가 없습니다. 원고에서 직접 확인하십시오.' };
    }
    const note = collapse(judged.note);
    if (judged.status === 'NOT_REPORTED') {
      return { code: item.code, status: 'NOT_REPORTED', sectionId: '', quote: '', note };
    }

    const located = locateQuote(judged.quote || '', fullTextBySection, searchOrder(item, judged.sectionId || ''));
    if (!located) {
      // 적혀 있다고 판정했지만 그 문장이 원고에 없다. 판정을 그대로 내보내지 않는다.
      return {
        code: item.code,
        status: 'CHECK',
        sectionId: '',
        quote: '',
        note: ['원고에서 해당 문장을 찾지 못했습니다. 직접 확인하십시오.', note].filter(Boolean).join(' ')
      };
    }
    return {
      code: item.code,
      status: judged.status,
      sectionId: located.sectionId,
      quote: located.quote,
      note: judged.status === 'PARTIAL' ? note : ''
    };
  }
}

export function buildChecklistItemsText(): string {
  return CARE_CHECKLIST_ITEMS.filter((item) => item.code !== '2')
    .map((item) => `${item.code} | ${item.sectionId} | ${item.label} (${item.source})`)
    .join('\n');
}

export function buildChecklistManuscriptText(fullTextBySection: Record<string, string>): string {
  return CARE_CHECKLIST_SECTION_ORDER.map((sectionId) => {
    const text = String(fullTextBySection[sectionId] || '').trim();
    return `[${sectionId} ${CARE_CHECKLIST_SECTION_NAMES[sectionId]}]\n${text || '(비어 있음)'}`;
  }).join('\n\n');
}

export async function runCareItemChecklist(
  fullTextBySection: Record<string, string>,
  options: {
    onUsage?: (usage: LLMUsageMetrics | null) => void;
    /**
     * 화면과 Word 에 실리는 본문. `fullTextBySection` 이 외부 전송용으로 가린 본문일 때 넘긴다.
     * 위치 문구를 가린 표기("[DATE_1]")가 아니라 원고에 실제로 적힌 글자로 바꿔 둔다.
     */
    displayTextBySection?: Record<string, string>;
  } = {}
): Promise<CareItemChecklist> {
  const model = promptModel('CHAIN7C');
  const result = await callLLMWithSchema(
    CareItemChecklistModelOutputSchema,
    chain7ChecklistSystemPrompt,
    buildChain7ChecklistUserPrompt({
      itemsText: buildChecklistItemsText(),
      manuscriptText: buildChecklistManuscriptText(fullTextBySection)
    }),
    { model, label: 'CHAIN7C checklist', onUsage: options.onUsage }
  );
  const displayText = options.displayTextBySection;
  const items = finalizeCareItemChecklist(result.items, fullTextBySection).map((entry) => {
    if (!displayText || !entry.quote || !entry.sectionId) return entry;
    // 가린 표기는 원고에 없는 글자라 빼고 맞춘 뒤, 그 글자가 든 문장의 첫 부분을 보여 준다.
    const shown = locateQuote(entry.quote.replace(/\[[A-Z_]+_\d+\]/g, ' '), displayText, [entry.sectionId]);
    if (!shown) return entry;
    const sentence = splitSentences(displayText[entry.sectionId]).find((candidate) => candidate.includes(shown.quote));
    return { ...entry, quote: (sentence || shown.quote).slice(0, QUOTE_MAX_LENGTH) };
  });
  return {
    items,
    generatedAt: new Date().toISOString(),
    promptVersion: promptVersionLabel('CHAIN7C'),
    model
  };
}
