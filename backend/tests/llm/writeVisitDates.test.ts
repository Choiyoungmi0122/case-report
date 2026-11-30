/**
 * 일반 Write 타임라인의 방문 날짜 (2026-11-26). 가짜 클라이언트를 쓰며 네트워크·DB 를 쓰지 않는다.
 *  1. 근거 맨 위에 방문 번호별 날짜 표가 붙는다(일반 Write 만).
 *  2. 초안을 다시 내보낼 때 방문 날짜만 가리지 않는다. 다른 날짜는 지금처럼 가린다.
 */
import assert from 'node:assert/strict';
import { __setOpenAIClientForTests } from '../../src/llm/client';
import {
  runFinalManuscriptCompose,
  revertInventedDatesInFinalText,
  runInitialSectionDrafts,
  runSectionDraftVerification,
  runSectionMissingDetection
} from '../../src/llm/chains';
import { createOutboundDeidContext, deidentifyDraftsForOutbound } from '../../src/deid/outbound';
import { buildVisitDateTable, collectVisitDates, parseVisitDate } from '../../src/utils/visitDates';

const card = (id: string, visitIndex: number, visitDateTime: string, text: string, tag: string): any => ({
  id,
  visitIndex,
  visitDateTime,
  sourceText: text,
  normalizedText: text,
  tags: [tag],
  sectionHints: [],
  terms: [],
  evidenceType: 'other',
  confidence: 0.9
});

const cards = [
  card('c1', 1, '2026-09-01T10:00', '허리 통증 NRS 7.', 'CLINICAL_FINDINGS'),
  card('c2', 1, '2026-09-01T10:00', '침 치료 시행.', 'THERAPEUTIC_INTERVENTIONS'),
  // 한 장이 어긋난 날짜를 달고 있어도 그 방문의 날짜는 많이 나온 값으로 정한다
  card('c3', 1, '2026-09-02T10:00', '이삿짐을 옮긴 뒤 발생.', 'TIMELINE'),
  card('c4', 2, '2026.9.4', 'NRS 5.', 'FOLLOW_UP_OUTCOMES'),
  card('c5', 3, '날짜 모름', 'NRS 2.', 'FOLLOW_UP_OUTCOMES')
];

function fakeClient(respond: (body: any) => any) {
  __setOpenAIClientForTests({
    chat: {
      completions: {
        create: async (body: any) => ({
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(respond(body)) } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
        })
      }
    }
  } as any);
}

async function run() {
  // ------------------------------------------------------------ 날짜 읽기와 표
  assert.deepEqual(parseVisitDate('2026-09-01T10:00'), { year: 2026, month: 9, day: 1 });
  assert.deepEqual(parseVisitDate('2026년 9월 1일'), { year: 2026, month: 9, day: 1 });
  assert.equal(parseVisitDate('visit 1'), null);
  assert.equal(parseVisitDate('2026-13-01'), null);
  assert.equal(buildVisitDateTable(cards), '[방문 날짜]\n- visit 1: 2026년 9월 1일\n- visit 2: 2026년 9월 4일');
  assert.equal(buildVisitDateTable([card('x', 1, '', 'a', 'TIMELINE')]), '', '날짜가 없으면 표를 붙이지 않는다');

  const originalLog = console.log;
  const originalWarn = console.warn;
  console.log = () => undefined;
  console.warn = () => undefined;
  try {
    // ------------------------------------------------------------ 세트별 입력
    const chain3Response = {
      sectionDrafts: [{ sectionId: 'TIMELINE', evidenceCardIdsUsed: ['c3'], draftText: '2026년 9월 1일 초진 시 NRS 7이었다.', openIssues: [] }]
    };
    for (const promptSet of ['write', 'studyWrite', 'scaffold'] as const) {
      const prompts: string[] = [];
      fakeClient((body) => {
        prompts.push(String(body.messages[1].content));
        return prompts.length === 1 ? chain3Response : { corrections: [] };
      });
      await runInitialSectionDrafts(cards, [], { promptSet });
      if (promptSet === 'write') {
        assert.match(prompts[0], /\[방문 날짜\]\n- visit 1: 2026년 9월 1일\n- visit 2: 2026년 9월 4일/, 'CHAIN3 입력에 날짜 표');
        assert.ok(prompts.slice(1).every((prompt) => prompt.includes('- visit 2: 2026년 9월 4일')), '검증 입력에도 날짜 표');
      } else {
        assert.ok(prompts.every((prompt) => !prompt.includes('[방문 날짜]')), `${promptSet}: 날짜 표가 들어가면 안 된다`);
        assert.ok(prompts.every((prompt) => !prompt.includes('2026')), `${promptSet}: 근거에 날짜가 들어가면 안 된다`);
      }
    }
    // ------------------------------------------------------------ 만들어 낸 날짜 짚기 (CHAIN3V 입력 4)
    // 표에도 근거 본문에도 없는 날짜만 짚는다. 방문 날짜, 근거에 "8/30"으로 적힌 날짜는 짚지 않는다.
    const dateCards = [...cards, card('c6', 1, '2026-09-01T10:00', '8/30 타 의원에서 물리치료 받음. NRS 7/10.', 'PATIENT_INFORMATION')];
    let verifyPrompt = '';
    fakeClient((body) => {
      verifyPrompt = String(body.messages[1].content);
      return {
        corrections: [
          { index: 1, verdict: 'fix', rule: 'F6', revised: '초진 5일 전 이삿짐을 옮긴 뒤 허리 통증이 시작되었다.', reason: '계산한 날짜' }
        ]
      };
    });
    const verified = await runSectionDraftVerification({
      sectionId: 'TIMELINE',
      draftText:
        '2026년 8월 27일경 이삿짐을 옮긴 뒤 허리 통증이 시작되었다. 8월 30일 타 의원에서 물리치료를 받았다. 2026년 9월 1일 초진 시 NRS 7이었다.',
      evidenceCards: dateCards
    });
    assert.match(verifyPrompt, /입력 4\.[^\n]*\n- 1번 문장: 2026년 8월 27일\n$/, verifyPrompt.slice(-200));
    // 날짜의 숫자를 잃는 수정이지만 만들어 낸 날짜를 되돌린 것이므로 적용한다
    assert.ok(verified.draftText.startsWith('초진 5일 전 이삿짐을 옮긴 뒤'), verified.draftText);
    assert.ok(verified.draftText.includes('8월 30일 타 의원') && verified.draftText.includes('2026년 9월 1일 초진'));
    // 짚을 날짜가 없으면 "(없음)"
    await runSectionDraftVerification({ sectionId: 'TIMELINE', draftText: '2026년 9월 4일 2차 방문에서는 NRS 5였다.', evidenceCards: dateCards });
    assert.match(verifyPrompt, /입력 4\.[^\n]*\n\(없음\)\n$/);

    // CHAIN4·CHAIN7 입력
    for (const promptSet of ['write', 'studyWrite'] as const) {
      let chain4Prompt = '';
      fakeClient((body) => {
        chain4Prompt = String(body.messages[1].content);
        return { sectionMissing: [], commonMissing: [] };
      });
      await runSectionMissingDetection({ sectionDrafts: [], evidenceCards: cards }, { promptSet });
      assert.equal(chain4Prompt.includes('[방문 날짜]'), promptSet === 'write', `CHAIN4 ${promptSet}`);

      let chain7Prompt = '';
      fakeClient((body) => {
        chain7Prompt = String(body.messages[1].content);
        return { fullTextBySection: {}, titleSuggestions: [], keywordSuggestions: [], abstractSuggestion: '', careChecklistEvaluation: {} };
      });
      await runFinalManuscriptCompose({ sectionDrafts: [], evidenceCards: cards, qnaHistoryBySection: {} }, { promptSet }).catch(
        () => undefined
      );
      assert.equal(chain7Prompt.includes('[방문 날짜]'), promptSet === 'write', `CHAIN7 ${promptSet}`);
    }
    // ------------------------------------------------------------ 최종 원고의 날짜 안전장치
    const guardDrafts = [
      {
        sectionId: 'TIMELINE',
        draftText: '초진 5일 전, 환자는 이삿짐을 옮긴 뒤 허리 통증이 발생하였다. 2026년 9월 1일 초진 시 NRS 7이었다.'
      },
      { sectionId: 'FOLLOW_UP_OUTCOMES', draftText: '2차 방문에서는 NRS 5였다.' }
    ];
    const guardInput = {
      sectionDrafts: guardDrafts,
      evidenceCards: dateCards,
      qnaHistoryBySection: { TIMELINE: [{ question: '재진 예정일은?', answer: '9월 18일로 잡았습니다.' }] }
    };
    const modelFullText = {
      // 계산해 만든 날짜 → 초안 문장으로 되돌린다. 방문 날짜·답변의 날짜·근거의 "8/30"은 그대로.
      TIMELINE:
        '2026년 8월 27일경, 환자는 이삿짐을 옮긴 뒤 허리 통증이 발생하였다. 8월 30일 타 의원에서 물리치료를 받았다. 2026년 9월 1일 초진 시 NRS 7, ODI 38%이었다. 9월 18일 재진이 예정되었다.',
      // 초안에 비슷한 문장이 없으면 섹션 전체를 초안으로
      FOLLOW_UP_OUTCOMES: '2차 방문에서는 NRS 5였다. 10월 2일 전화 추적에서 재발은 없었다.',
      // 초안이 없는 섹션은 그대로 둔다
      ABSTRACT: '2026년 8월 27일 발병한 요통 환자 1례를 보고한다.'
    };
    const guarded = revertInventedDatesInFinalText(modelFullText, guardInput);
    assert.equal(
      guarded.TIMELINE,
      '초진 5일 전, 환자는 이삿짐을 옮긴 뒤 허리 통증이 발생하였다. 8월 30일 타 의원에서 물리치료를 받았다. 2026년 9월 1일 초진 시 NRS 7, ODI 38%이었다. 9월 18일 재진이 예정되었다.'
    );
    assert.equal(guarded.FOLLOW_UP_OUTCOMES, '2차 방문에서는 NRS 5였다.');
    assert.equal(guarded.ABSTRACT, modelFullText.ABSTRACT);
    // 체인에서: 일반 Write 만 적용한다
    for (const promptSet of ['write', 'studyWrite'] as const) {
      fakeClient(() => ({
        fullTextBySection: { ...modelFullText, TITLE: '요통 환자 1례', KEYWORDS: '요통' },
        titleSuggestions: ['요통 환자 1례'],
        keywordSuggestions: ['요통'],
        abstractSuggestion: '',
        careChecklistEvaluation: {}
      }));
      const composed = await runFinalManuscriptCompose(guardInput as any, { promptSet });
      assert.equal(
        composed.fullTextBySection.TIMELINE.includes('8월 27일'),
        promptSet !== 'write',
        `CHAIN7 날짜 안전장치 ${promptSet}`
      );
      // 일반 Write 는 핵심어를 CARE 2번 항목에 맞춰 "증례보고"를 더한다(2026-11-29). 다른 세트는 그대로.
      assert.equal(composed.fullTextBySection.KEYWORDS, promptSet === 'write' ? '요통, 증례보고' : '요통');
    }

  } finally {
    __setOpenAIClientForTests(null);
    console.log = originalLog;
    console.warn = originalWarn;
  }

  // ------------------------------------------------------------ 초안을 다시 내보낼 때
  const visitDates = collectVisitDates(cards);
  assert.deepEqual(visitDates, [
    { year: 2026, month: 9, day: 1 },
    { year: 2026, month: 9, day: 4 }
  ]);
  const draftText = [
    '2026년 9월 1일 초진 시 NRS 7이었다.',
    '같은 해 9월 4일 2차 방문에서는 NRS 5였다.',
    '2026-09-04 기록과 2026.9.1 기록을 대조하였다.',
    // 방문 날짜가 아닌 날짜: 가린다
    '환자는 2026년 8월 27일 이삿짐을 옮겼다고 하였다.',
    '2025년 9월 1일에도 비슷한 통증이 있었다.',
    '2026년 9월 11일 재진 예정이었다.',
    '9월 14일 전화로 확인하였다.'
  ].join(' ');
  const drafts = [{ sectionId: 'TIMELINE', draftText }];

  // 기본 동작(Scaffold·실험용 Write, 옵션 없음): 날짜를 모두 가린다
  const [masked] = await deidentifyDraftsForOutbound(drafts, createOutboundDeidContext());
  assert.ok(!/\d{4}\s*년|\d월\s*\d+일|2026[-.]/.test(masked.draftText), masked.draftText);
  const [maskedEmpty] = await deidentifyDraftsForOutbound(drafts, createOutboundDeidContext(), { keepVisitDates: [] });
  assert.equal(maskedEmpty.draftText, masked.draftText);

  // 일반 Write: 방문 날짜만 남는다
  const [kept] = await deidentifyDraftsForOutbound(drafts, createOutboundDeidContext(), { keepVisitDates: visitDates });
  assert.ok(kept.draftText.includes('2026년 9월 1일 초진 시'), kept.draftText);
  assert.ok(kept.draftText.includes('같은 해 9월 4일 2차 방문'), kept.draftText);
  assert.ok(kept.draftText.includes('2026-09-04 기록과 2026.9.1 기록'), kept.draftText);
  for (const leaked of ['8월 27일', '2025년', '9월 11일', '9월 14일']) {
    assert.ok(!kept.draftText.includes(leaked), `방문 날짜가 아닌 날짜는 가린다: ${leaked} in ${kept.draftText}`);
  }
  assert.ok(!kept.draftText.includes('VISITDATE'), '안에서만 쓰는 표기는 남지 않는다');
  assert.equal((kept.draftText.match(/\[DATE_\d+\]/g) || []).length, 4);
  // 이름 등 다른 식별 정보는 그대로 가린다
  const [withName] = await deidentifyDraftsForOutbound(
    [{ sectionId: 'TIMELINE', draftText: '환자명: 홍길동. 2026년 9월 1일 초진. 연락처 010-1234-5678.' }],
    createOutboundDeidContext(),
    { keepVisitDates: visitDates }
  );
  assert.ok(!withName.draftText.includes('홍길동') && !withName.draftText.includes('010-1234-5678'), withName.draftText);
  assert.ok(withName.draftText.includes('2026년 9월 1일 초진'), withName.draftText);

  console.log('write visit date tests passed');
}

run()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
