/**
 * 원고 리뷰의 내용 기반 섹션 분류: 문장 나누기와, 판정 결과로 섹션 조각을 만드는 부분(LLM 호출 없음).
 */
import assert from 'node:assert/strict';
import {
  buildCandidatesFromLabels,
  buildContentUnits,
  splitSentences,
  UnitLabel
} from '../../src/manuscriptReview/contentMapper';
import { buildSectionTextsBySection } from '../../src/manuscriptReview/sectionMapper';
import { ImportedDocumentBlock } from '../../src/manuscriptReview/types';
import { buildManuscriptSectionsUserPrompt } from '../../src/llm/prompts/manuscript_sections';

function run() {
  // ---------------------------------------------------------------- 문장 나누기
  assert.deepEqual(splitSentences('A 52-year-old man presented with low back pain. The pain started 3 days earlier.'), [
    'A 52-year-old man presented with low back pain.',
    'The pain started 3 days earlier.'
  ]);
  // 소수점, 약어, 머리글자에서는 자르지 않는다
  assert.equal(splitSentences('The NRS score decreased from 7.5 to 2.0 after treatment.').length, 1);
  assert.equal(splitSentences('Similar findings were reported by Kim et al. in 2020. We agree.').length, 2);
  assert.equal(splitSentences('The lesion is shown in Fig. 1 and was confirmed by Dr. Lee. It resolved.').length, 2);
  // 한국어
  assert.deepEqual(splitSentences('환자는 52세 남성이다. 3일 전부터 요통이 있었다.'), ['환자는 52세 남성이다.', '3일 전부터 요통이 있었다.']);
  // 목록 번호 뒤에서는 자르지 않는다
  assert.equal(splitSentences('1. Kim A, Lee B: Acupuncture for low back pain, J Pharmacopuncture 2020;23(1):1-5.').length, 1);
  assert.deepEqual(splitSentences('   '), []);

  // ---------------------------------------------------------------- 문장 단위 만들기
  const blocks: ImportedDocumentBlock[] = [
    { blockId: 'block_1', blockType: 'paragraph', text: 'Acupuncture for acute low back pain: a case report', order: 0 },
    { blockId: 'block_2', blockType: 'heading', text: 'Case report', order: 1 },
    {
      blockId: 'block_3',
      blockType: 'paragraph',
      text: 'A 52-year-old man presented with low back pain. Tenderness was noted at L4-5. He received acupuncture three times. The pain decreased from NRS 7 to 1.',
      order: 2
    },
    { blockId: 'block_4', blockType: 'table', text: 'Visit | NRS\n1 | 7\n3 | 1', order: 3 },
    { blockId: 'block_5', blockType: 'heading', text: 'References', order: 4 },
    { blockId: 'block_6', blockType: 'paragraph', text: '1. Kim A, Lee B: Acupuncture for low back pain, J Pharmacopuncture 2020;23(1):1-5.', order: 5 }
  ];
  const { units, titleBlock } = buildContentUnits(blocks);
  assert.equal(titleBlock?.blockId, 'block_1');
  assert.deepEqual(units.map((unit) => [unit.index, unit.blockId, unit.kind]), [
    [1, 'block_3', 'sentence'],
    [2, 'block_3', 'sentence'],
    [3, 'block_3', 'sentence'],
    [4, 'block_3', 'sentence'],
    [5, 'block_4', 'table'],
    [6, 'block_6', 'sentence']
  ]);
  assert.equal(units[0].heading, 'Case report');
  assert.equal(units[5].heading, 'References');

  // 프롬프트: 소제목은 바뀔 때만 줄로 나오고, 번호가 그대로 붙는다
  const prompt = buildManuscriptSectionsUserPrompt({ units });
  assert.equal((prompt.match(/## 소제목: Case report/g) || []).length, 1);
  assert.match(prompt, /\[5\] \(표\) Visit \| NRS/);
  assert.match(prompt, /위 6개 번호\(1~6\)/);

  // ---------------------------------------------------------------- 판정 → 섹션 조각
  const labels = new Map<number, UnitLabel>([
    [1, { section: 'PATIENT_INFORMATION', alt: null, confidence: 0.95 }],
    [2, { section: 'CLINICAL_FINDINGS', alt: null, confidence: 0.9 }],
    [3, { section: 'THERAPEUTIC_INTERVENTIONS', alt: null, confidence: 0.9 }],
    [4, { section: 'FOLLOW_UP_OUTCOMES', alt: 'THERAPEUTIC_INTERVENTIONS', confidence: 0.6 }],
    [5, { section: 'FOLLOW_UP_OUTCOMES', alt: null, confidence: 0.9 }],
    [6, { section: 'OTHER', alt: null, confidence: 0.99 }]
  ]);
  const candidates = buildCandidatesFromLabels({ units, labels, titleBlock });
  // "Case report" 한 문단이 네 섹션으로 갈린다
  assert.deepEqual(
    candidates.map((candidate) => [candidate.matchedSection, candidate.status]),
    [
      ['TITLE', 'CONFIRMED'],
      ['PATIENT_INFORMATION', 'CONFIRMED'],
      ['CLINICAL_FINDINGS', 'CONFIRMED'],
      ['THERAPEUTIC_INTERVENTIONS', 'CONFIRMED'],
      ['FOLLOW_UP_OUTCOMES', 'CONFIRMED'],
      ['FOLLOW_UP_OUTCOMES', 'CONFIRMED'],
      [null, 'REJECTED']
    ]
  );
  assert.deepEqual(candidates.map((candidate) => candidate.order), [0, 1, 2, 3, 4, 5, 6]);
  // 확신이 낮으면 표시만 하고 리뷰에는 넣는다. 다른 후보를 함께 남긴다.
  const outcome = candidates[4];
  assert.equal(outcome.needsUserConfirmation, true);
  assert.equal(outcome.alternativeSection, 'THERAPEUTIC_INTERVENTIONS');
  assert.deepEqual(outcome.candidateSections, ['FOLLOW_UP_OUTCOMES', 'THERAPEUTIC_INTERVENTIONS']);
  // 표는 문장과 묶지 않는다(다른 블록)
  assert.equal(candidates[5].blockIds[0], 'block_4');
  // 참고문헌은 CARE 본문이 아니다
  assert.equal(candidates[6].rejectedReason, 'NOT_CARE_CONTENT');

  const texts = buildSectionTextsBySection(candidates);
  assert.equal(texts.PATIENT_INFORMATION, 'A 52-year-old man presented with low back pain.');
  assert.equal(texts.THERAPEUTIC_INTERVENTIONS, 'He received acupuncture three times.');
  assert.match(String(texts.FOLLOW_UP_OUTCOMES), /NRS 7 to 1\.\n\nVisit \| NRS/);
  assert.equal(Object.values(texts).some((text) => String(text).includes('Kim A,')), false);

  // 같은 문단에서 섹션이 같은 이웃 문장은 한 조각으로 묶인다
  const merged = buildCandidatesFromLabels({
    units,
    labels: new Map<number, UnitLabel>([
      [1, { section: 'PATIENT_INFORMATION', alt: null, confidence: 0.95 }],
      [2, { section: 'PATIENT_INFORMATION', alt: null, confidence: 0.7 }],
      [3, { section: 'THERAPEUTIC_INTERVENTIONS', alt: null, confidence: 0.9 }],
      [4, { section: 'THERAPEUTIC_INTERVENTIONS', alt: null, confidence: 0.9 }],
      [5, { section: 'FOLLOW_UP_OUTCOMES', alt: null, confidence: 0.9 }],
      [6, { section: 'OTHER', alt: null, confidence: 0.99 }]
    ]),
    titleBlock
  });
  assert.equal(merged.length, 5);
  assert.equal(merged[1].detectedText, 'A 52-year-old man presented with low back pain. Tenderness was noted at L4-5.');
  assert.equal(merged[1].confidence, 0.7, '묶음의 확신은 가장 낮은 문장을 따른다');

  // 판정을 받지 못한 문장은 사용자가 고르게 둔다(리뷰에는 들어가지 않는다)
  const partial = buildCandidatesFromLabels({
    units,
    labels: new Map<number, UnitLabel>([[1, { section: 'PATIENT_INFORMATION', alt: null, confidence: 0.95 }]]),
    titleBlock
  });
  assert.equal(partial.filter((candidate) => candidate.status === 'PENDING').length >= 1, true);
  assert.equal(buildSectionTextsBySection(partial).CLINICAL_FINDINGS, undefined);

  console.log('manuscript content mapper tests passed');
}

run();
