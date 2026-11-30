import { z } from 'zod';
import { callLLMWithSchema } from '../llm/client';
import { getModelForChain } from '../llm/models';
import {
  buildManuscriptSectionsUserPrompt,
  MANUSCRIPT_SECTION_LABELS,
  MANUSCRIPT_SECTIONS_PROMPT_VERSION,
  manuscriptSectionsSystemPrompt
} from '../llm/prompts/manuscript_sections';
import { createOutboundDeidContext, deidentifyOutboundField } from '../deid/outbound';
import {
  ImportedDocumentBlock,
  ManuscriptReviewSectionId,
  ManuscriptSectionCandidate,
  ManuscriptSectionMapping,
  MANUSCRIPT_REVIEW_SECTION_IDS
} from './types';

/**
 * 내용 기반 섹션 분류 (2026-11-30).
 *
 * 원고의 문단을 문장으로 나누고, 문장마다 CARE 섹션을 판정한 뒤(MR-SEC), 같은 문단 안에서 섹션이 같은 이웃 문장을
 * 한 조각으로 묶어 섹션 후보(sectionCandidates)를 만든다. 그래서 "Case report" 소제목 아래 한 문단에 환자 정보·진단·치료·경과가
 * 섞여 있어도 섹션별로 나뉜다.
 *
 * 소제목만으로 나누던 방식(sectionMapper.ts 의 mapBlocksToSectionCandidates)은 판정에 실패했을 때의 대체 경로로 남긴다.
 */
type SectionLabel = (typeof MANUSCRIPT_SECTION_LABELS)[number];

const LOW_CONFIDENCE = 0.65;
/** 한 번에 보내는 문장 수와 글자 수의 상한 */
const MAX_UNITS_PER_CALL = 120;
const MAX_CHARS_PER_CALL = 24000;
/** 표는 앞부분만 보낸다(무슨 표인지 알면 된다) */
const MAX_TABLE_CHARS = 700;
const MAX_SENTENCE_CHARS = 1200;

export interface ContentUnit {
  /** 원고 전체에서의 번호(1부터) */
  index: number;
  blockId: string;
  heading?: string;
  kind: 'sentence' | 'table';
  text: string;
}

export interface UnitLabel {
  section: SectionLabel;
  alt: SectionLabel | null;
  confidence: number;
}

const LabelSchema = z.enum(MANUSCRIPT_SECTION_LABELS);
const OutputSchema = z.object({
  items: z.array(
    z.object({
      i: z.coerce.number().int(),
      section: LabelSchema.catch('OTHER'),
      alt: LabelSchema.nullable().optional().catch(null),
      confidence: z.coerce.number().min(0).max(1).catch(0.5)
    })
  )
});

/**
 * 문장 나누기. 마침표·물음표·느낌표 뒤의 공백에서 자른다. 약어("et al.", "Fig.", "Dr.")와 소수점에서는 자르지 않는다.
 * 잘못 잘려도 같은 섹션이면 다시 묶이므로 결과에는 영향이 작다.
 */
export function splitSentences(text: string): string[] {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const pieces: string[] = [];
  let start = 0;
  const boundary = /[.!?。]["')\]]*\s+/g;
  let match: RegExpExecArray | null;
  while ((match = boundary.exec(normalized)) !== null) {
    const end = match.index + match[0].length;
    const before = normalized.slice(start, match.index + 1);
    const next = normalized.slice(end, end + 1);
    // 약어 뒤, 다음 글자가 소문자인 곳, 한 글자짜리 머리글자("A. B.") 뒤에서는 자르지 않는다.
    if (/(?:\b(?:et al|Fig|Figs|Dr|Mr|Mrs|Ms|vs|No|e\.g|i\.e|cf|approx|Tab|Ref)\.|\b[A-Z]\.)$/.test(before)) continue;
    // 목록 번호("1. ", "(2) 3. ") 뒤에서도 자르지 않는다.
    if (/(?:^|\s)\d{1,3}\.$/.test(before)) continue;
    if (/[a-z]/.test(next)) continue;
    pieces.push(normalized.slice(start, end).trim());
    start = end;
  }
  const rest = normalized.slice(start).trim();
  if (rest) pieces.push(rest);
  return pieces.filter(Boolean);
}

/** 표에서 뽑은 글을 한 줄에 한 행, 칸은 " | " 로 정리한다(칸 안의 문단 때문에 줄이 잘게 끊겨 있다). */
function tidyTableText(text: string): string {
  // 파서는 칸마다 "글\n | " 를, 행 끝에 "\n" 을 낸다: "A\n | B\n | \n 1\n | 2\n | "
  return String(text || '')
    .replace(/\s*\n\s*\|/g, ' |')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').replace(/\s*\|\s*$/, '').trim())
    .filter(Boolean)
    .join('\n');
}

/** 제목으로 볼 첫 블록(짧은 첫 줄). 내용 판정에서 빼고 TITLE 로 둔다. */
function findTitleBlock(blocks: ImportedDocumentBlock[]): ImportedDocumentBlock | null {
  const first = blocks.find((block) => block.text.trim().length > 0);
  if (!first || first.text.length > 240) return null;
  return first;
}

export function buildContentUnits(blocks: ImportedDocumentBlock[]): { units: ContentUnit[]; titleBlock: ImportedDocumentBlock | null } {
  const titleBlock = findTitleBlock(blocks);
  const units: ContentUnit[] = [];
  let heading: string | undefined;
  let index = 0;
  for (const block of [...blocks].sort((a, b) => a.order - b.order)) {
    if (titleBlock && block.blockId === titleBlock.blockId) continue;
    const text = block.text.trim();
    if (!text) continue;
    if (block.blockType === 'heading') {
      // "Keywords: a, b, c" 처럼 이름 뒤에 내용이 붙은 줄은 소제목이 아니라 내용이다(파서가 첫 단어만 보고 소제목으로 올린다).
      if (!/^[^:：]{1,40}[:：]\s*\S{2,}/.test(text)) {
        heading = text;
        continue;
      }
      index += 1;
      units.push({ index, blockId: block.blockId, heading, kind: 'sentence', text });
      continue;
    }
    if (block.blockType === 'table') {
      index += 1;
      units.push({ index, blockId: block.blockId, heading, kind: 'table', text: tidyTableText(text) });
      continue;
    }
    for (const sentence of splitSentences(text)) {
      index += 1;
      units.push({ index, blockId: block.blockId, heading, kind: 'sentence', text: sentence });
    }
  }
  return { units, titleBlock };
}

function chunkUnits(units: ContentUnit[]): ContentUnit[][] {
  const chunks: ContentUnit[][] = [];
  let current: ContentUnit[] = [];
  let chars = 0;
  for (const unit of units) {
    const size = Math.min(unit.text.length, unit.kind === 'table' ? MAX_TABLE_CHARS : MAX_SENTENCE_CHARS);
    if (current.length > 0 && (current.length >= MAX_UNITS_PER_CALL || chars + size > MAX_CHARS_PER_CALL)) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(unit);
    chars += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * 문장마다 섹션을 판정한다. 문장은 외부로 나가기 전에 비식별 처리한다(전화번호 등 고위험 식별자가 남아 있으면
 * LLM 호출 단계에서 막힌다. 기록 입력과 같은 정책이다).
 */
export async function classifyContentUnits(
  units: ContentUnit[],
  options: { fileName?: string } = {}
): Promise<{ labels: Map<number, UnitLabel>; model: string; missing: number }> {
  const model = getModelForChain('review');
  const labels = new Map<number, UnitLabel>();
  if (units.length === 0) return { labels, model, missing: 0 };

  const context = createOutboundDeidContext();
  const chunks = chunkUnits(units);
  for (const [chunkIndex, chunk] of chunks.entries()) {
    const promptUnits = [];
    for (const unit of chunk) {
      const limit = unit.kind === 'table' ? MAX_TABLE_CHARS : MAX_SENTENCE_CHARS;
      const clipped = unit.text.length > limit ? `${unit.text.slice(0, limit)} …` : unit.text;
      promptUnits.push({
        index: unit.index,
        heading: unit.heading ? await deidentifyOutboundField(unit.heading, context) : undefined,
        kind: unit.kind,
        text: await deidentifyOutboundField(clipped, context)
      });
    }
    const output = await callLLMWithSchema(
      OutputSchema,
      manuscriptSectionsSystemPrompt,
      buildManuscriptSectionsUserPrompt({
        fileName: options.fileName,
        units: promptUnits,
        part: { no: chunkIndex + 1, total: chunks.length }
      }),
      { model, label: `MR-SEC ${chunkIndex + 1}/${chunks.length}` }
    );
    const valid = new Set(chunk.map((unit) => unit.index));
    for (const item of output.items) {
      if (!valid.has(item.i) || labels.has(item.i)) continue;
      labels.set(item.i, {
        section: item.section,
        alt: item.alt && item.alt !== item.section ? item.alt : null,
        confidence: item.confidence
      });
    }
  }
  return { labels, model, missing: units.filter((unit) => !labels.has(unit.index)).length };
}

function toSectionId(label: SectionLabel | null | undefined): ManuscriptReviewSectionId | null {
  if (!label || label === 'OTHER') return null;
  return MANUSCRIPT_REVIEW_SECTION_IDS.includes(label as ManuscriptReviewSectionId) ? (label as ManuscriptReviewSectionId) : null;
}

/**
 * 판정 결과로 섹션 후보를 만든다. 같은 문단 안에서 섹션이 같은 이웃 문장은 한 조각으로 묶는다.
 *  - CARE 섹션으로 판정한 조각: CONFIRMED (확신이 낮으면 needsUserConfirmation 으로 표시만 한다. 리뷰에는 포함된다)
 *  - CARE 본문이 아닌 조각(저자·참고문헌 등): REJECTED, rejectedReason 'NOT_CARE_CONTENT'
 *  - 판정을 못 받은 문장: PENDING (사용자가 고른다)
 */
export function buildCandidatesFromLabels(params: {
  units: ContentUnit[];
  labels: Map<number, UnitLabel>;
  titleBlock: ImportedDocumentBlock | null;
}): ManuscriptSectionCandidate[] {
  const candidates: ManuscriptSectionCandidate[] = [];
  let order = 0;

  if (params.titleBlock) {
    candidates.push({
      candidateId: 'cand_title_1',
      blockIds: [params.titleBlock.blockId],
      headingText: params.titleBlock.blockType === 'heading' ? params.titleBlock.text : undefined,
      detectedText: params.titleBlock.text,
      matchedSection: 'TITLE',
      confidence: 0.99,
      matchBasis: 'fallback',
      needsUserConfirmation: false,
      candidateSections: ['TITLE'],
      status: 'CONFIRMED',
      confirmedSection: 'TITLE',
      order: order++
    });
  }

  type Run = { units: ContentUnit[]; label: UnitLabel | null };
  const runs: Run[] = [];
  for (const unit of params.units) {
    const label = params.labels.get(unit.index) || null;
    const last = runs[runs.length - 1];
    const sameRun =
      last &&
      last.units[0].blockId === unit.blockId &&
      unit.kind === 'sentence' &&
      (last.label?.section || null) === (label?.section || null);
    if (sameRun) {
      last.units.push(unit);
      if (label && last.label) {
        // 묶음의 확신은 가장 낮은 문장을 따른다. 다른 후보는 처음 나온 것을 둔다.
        last.label = {
          section: last.label.section,
          alt: last.label.alt || label.alt,
          confidence: Math.min(last.label.confidence, label.confidence)
        };
      }
    } else {
      runs.push({ units: [unit], label });
    }
  }

  runs.forEach((run, index) => {
    const first = run.units[0];
    const text = run.units.map((unit) => unit.text).join(' ');
    const sectionId = toSectionId(run.label?.section);
    const altId = toSectionId(run.label?.alt);
    const confidence = Number((run.label?.confidence ?? 0).toFixed(2));
    const base = {
      candidateId: `cand_${index + 1}`,
      blockIds: [first.blockId],
      headingText: first.heading,
      detectedText: text,
      confidence,
      matchBasis: 'semantic' as const,
      order: order++,
      alternativeSection: altId && altId !== sectionId ? altId : undefined,
      unitRange: [first.index, run.units[run.units.length - 1].index] as [number, number]
    };
    if (!run.label) {
      candidates.push({
        ...base,
        matchedSection: null,
        needsUserConfirmation: true,
        candidateSections: [],
        status: 'PENDING'
      });
      return;
    }
    if (!sectionId) {
      candidates.push({
        ...base,
        matchedSection: null,
        needsUserConfirmation: false,
        candidateSections: altId ? [altId] : [],
        status: 'REJECTED',
        rejectedReason: 'NOT_CARE_CONTENT'
      });
      return;
    }
    candidates.push({
      ...base,
      matchedSection: sectionId,
      confirmedSection: sectionId,
      needsUserConfirmation: confidence < LOW_CONFIDENCE,
      candidateSections: [sectionId, ...(altId && altId !== sectionId ? [altId] : [])],
      status: 'CONFIRMED'
    });
  });

  return candidates;
}

/** 원고 블록을 내용으로 분류해 섹션 후보와 분류 기록을 만든다. */
export async function mapBlocksByContent(
  blocks: ImportedDocumentBlock[],
  options: { fileName?: string } = {}
): Promise<{ sectionCandidates: ManuscriptSectionCandidate[]; sectionMapping: ManuscriptSectionMapping }> {
  const { units, titleBlock } = buildContentUnits(blocks);
  const { labels, model, missing } = await classifyContentUnits(units, options);
  const sectionCandidates = buildCandidatesFromLabels({ units, labels, titleBlock });
  return {
    sectionCandidates,
    sectionMapping: {
      mode: 'content',
      promptVersion: MANUSCRIPT_SECTIONS_PROMPT_VERSION,
      model,
      unitCount: units.length,
      unlabeledCount: missing,
      mappedAt: new Date().toISOString()
    }
  };
}
