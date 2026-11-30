/**
 * 일반 Write 투고용 CARE 체크리스트(2026-11-29)와 AI 초안 안내 상자.
 * 가짜 클라이언트를 쓰며 네트워크·DB 를 쓰지 않는다.
 */
import assert from 'node:assert/strict';
import mammoth from 'mammoth';
import { __setOpenAIClientForTests } from '../../src/llm/client';
import {
  buildChecklistItemsText,
  finalizeCareItemChecklist,
  judgeKeywordItem,
  locateQuote,
  runCareItemChecklist
} from '../../src/llm/careItemChecklist';
import { CARE_CHECKLIST_ITEMS, CARE_CHECKLIST_SECTION_ORDER } from '../../src/config/careChecklistItems';
import { exportCaseToDocx } from '../../src/export/docxExporter';
import { normalizeCareKeywordLine, runFinalManuscriptCompose } from '../../src/llm/chains';
import { promptVersionLabel } from '../../src/llm/promptRegistry';
import { resolveChainLimits } from '../../src/llm/client';

const manuscript: Record<string, string> = {
  TITLE: '요통 환자에 대한 침 치료 1례: 증례보고',
  KEYWORDS: '요통, 침 치료, 증례보고',
  ABSTRACT: '52세 남성이 이삿짐을 옮긴 뒤 생긴 요통으로 내원하였다. 침 치료를 3회 시행하였고 NRS는 7에서 2로 감소하였다.',
  INTRODUCTION: '',
  PATIENT_INFORMATION: '환자는 52세 남성으로 초진 5일 전 이삿짐을 옮긴 뒤 허리 통증이 발생하였다. 과거력은 없다고 하였다.',
  CLINICAL_FINDINGS: '요추 굴곡 시 통증이 심해졌고 하지 직거상 검사는 음성이었다.',
  TIMELINE: '2026년 9월 1일 초진 시 NRS 7의 요통을 호소하였다. 2026년 9월 4일 2차 방문에서는 NRS 5로 감소하였다.',
  DIAGNOSTIC_ASSESSMENT: '요추 염좌로 진단하였다.',
  THERAPEUTIC_INTERVENTIONS: '신수(BL23), 대장수(BL25)에 0.25×40 mm 침으로 15분간 유침하였다.',
  FOLLOW_UP_OUTCOMES: '3차 방문에서 NRS는 2로 감소하였다. 이상반응은 보고되지 않았다.',
  DISCUSSION_CONCLUSION: '단일 증례이므로 치료 효과를 자연 경과와 구분할 수 없다.',
  PATIENT_PERSPECTIVE: '',
  INFORMED_CONSENT: ''
};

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

async function docxText(buffer: Buffer) {
  const result = await mammoth.extractRawText({ buffer });
  return result.value.replace(/\s+/g, ' ').trim();
}

async function run() {
  const originalLog = console.log;
  const originalWarn = console.warn;
  console.log = () => undefined;
  console.warn = () => undefined;
  try {
    // ------------------------------------------------------------ 항목 표
    assert.equal(CARE_CHECKLIST_ITEMS.length, 30, 'CARE 2013: 13개 주제의 세부 항목은 30개');
    assert.equal(new Set(CARE_CHECKLIST_ITEMS.map((item) => item.code)).size, 30);
    assert.deepEqual(
      Array.from(new Set(CARE_CHECKLIST_ITEMS.map((item) => item.code.replace(/[a-d]$/, '')))),
      Array.from({ length: 13 }, (_, index) => String(index + 1))
    );
    for (const item of CARE_CHECKLIST_ITEMS) assert.ok(CARE_CHECKLIST_SECTION_ORDER.includes(item.sectionId), item.code);
    assert.ok(!/^2 \|/m.test(buildChecklistItemsText()), '핵심어 항목은 코드가 판정하므로 모델 입력에서 뺀다');
    assert.equal(promptVersionLabel('CHAIN7C'), 'CHAIN7C:v1');
    assert.equal(resolveChainLimits('CHAIN7C checklist').maxOutputTokens, 6_000);

    // ------------------------------------------------------------ 핵심어(2번)는 센다
    assert.equal(judgeKeywordItem('요통, 침 치료, 증례보고').status, 'REPORTED');
    assert.equal(judgeKeywordItem('핵심 단어: 요통, 침 치료, case report').status, 'REPORTED');
    const noCaseReport = judgeKeywordItem('요통, 침 치료');
    assert.equal(noCaseReport.status, 'PARTIAL');
    assert.match(noCaseReport.note, /증례보고/);
    const tooMany = judgeKeywordItem('요통, 침, 전침, 부항, 뜸, 증례보고');
    assert.equal(tooMany.status, 'PARTIAL');
    assert.match(tooMany.note, /6개/);
    assert.equal(judgeKeywordItem('').status, 'NOT_REPORTED');

    // 최종 원고의 핵심어 줄을 CARE 2번 항목에 맞춘다(일반 Write)
    assert.equal(normalizeCareKeywordLine('요통, 침, 전침, 부항, 한약, 증례보고'), '요통, 침, 전침, 부항, 증례보고');
    assert.equal(normalizeCareKeywordLine('요통, 침 치료, 요통'), '요통, 침 치료, 증례보고');
    assert.equal(normalizeCareKeywordLine('핵심어: 요통; case report'), '요통, case report');
    assert.equal(normalizeCareKeywordLine(''), '');
    assert.equal(judgeKeywordItem(normalizeCareKeywordLine('요통, 침, 전침, 부항, 한약, 뜸, 증례보고')).status, 'REPORTED');

    // ------------------------------------------------------------ 위치 찾기
    assert.deepEqual(locateQuote('이상반응은 보고되지 않았다', manuscript, ['FOLLOW_UP_OUTCOMES']), {
      sectionId: 'FOLLOW_UP_OUTCOMES',
      quote: '이상반응은 보고되지 않았다'
    });
    // 섹션을 틀리게 적어도 다른 섹션에서 찾는다
    assert.equal(
      locateQuote('요추 염좌로 진단하였다', manuscript, ['CLINICAL_FINDINGS', 'DIAGNOSTIC_ASSESSMENT'])?.sectionId,
      'DIAGNOSTIC_ASSESSMENT'
    );
    // 조금 바꿔 옮긴 인용은 가장 가까운 문장으로 맞춘다
    assert.equal(
      locateQuote('3차 방문에서 NRS가 2로 감소하였다', manuscript, CARE_CHECKLIST_SECTION_ORDER)?.sectionId,
      'FOLLOW_UP_OUTCOMES'
    );
    // 떨어져 있는 문장을 이어 붙인 인용은 첫 문장으로 찾는다
    assert.deepEqual(
      locateQuote('환자는 52세 남성으로 초진 5일 전 이삿짐을 옮긴 뒤 허리 통증이 발생하였다. 요추 염좌로 진단하였다.', manuscript, CARE_CHECKLIST_SECTION_ORDER),
      { sectionId: 'PATIENT_INFORMATION', quote: '환자는 52세 남성으로 초진 5일 전 이삿짐을 옮긴 뒤 허리 통증이 발생하였다.' }
    );
    // 원고에 없는 문장, 너무 짧은 인용은 찾지 못한 것으로 둔다
    assert.equal(locateQuote('환자는 서면 동의서에 서명하였다', manuscript, CARE_CHECKLIST_SECTION_ORDER), null);
    assert.equal(locateQuote('요통', manuscript, CARE_CHECKLIST_SECTION_ORDER), null);

    // ------------------------------------------------------------ 모델 판정 정리
    const finalized = finalizeCareItemChecklist(
      [
        { code: '1', status: 'REPORTED', sectionId: 'TITLE', quote: '요통 환자에 대한 침 치료 1례: 증례보고', note: '' },
        // 본문에만 있는 문장을 초록 항목의 근거로 댐 → 초록 안에서만 찾으므로 확인 필요
        { code: '3d', status: 'REPORTED', sectionId: 'ABSTRACT', quote: '단일 증례이므로 치료 효과를 자연 경과와 구분할 수 없다', note: '' },
        { code: '5a', status: 'REPORTED', sectionId: 'PATIENT_INFORMATION', quote: '환자는 52세 남성으로', note: '지워져야 하는 비고' },
        { code: '8c', status: 'PARTIAL', sectionId: 'DIAGNOSTIC_ASSESSMENT', quote: '요추 염좌로 진단하였다', note: '고려한 다른 진단이 없습니다.' },
        // 다른 섹션에 적혀 있는 내용: 실제로 적힌 섹션으로 바로잡는다
        { code: '10d', status: 'REPORTED', sectionId: 'THERAPEUTIC_INTERVENTIONS', quote: '이상반응은 보고되지 않았다', note: '' },
        // 원고에 없는 문장으로 "보고됨" → 믿지 않는다
        { code: '13', status: 'REPORTED', sectionId: 'INFORMED_CONSENT', quote: '환자에게 서면 동의를 받았다', note: '' },
        { code: '12', status: 'NOT_REPORTED', sectionId: 'PATIENT_PERSPECTIVE', quote: '지워져야 하는 인용', note: '환자의 관점이 없습니다.' },
        // 핵심어 항목은 모델이 내도 쓰지 않는다
        { code: '2', status: 'NOT_REPORTED', sectionId: '', quote: '', note: '' },
        // 모르는 번호는 버린다
        { code: '99', status: 'REPORTED', sectionId: 'TITLE', quote: '요통 환자에 대한 침 치료', note: '' }
      ],
      manuscript
    );
    const byCode = new Map(finalized.map((entry) => [entry.code, entry]));
    assert.deepEqual(finalized.map((entry) => entry.code), CARE_CHECKLIST_ITEMS.map((item) => item.code), '항목 순서는 체크리스트 순서');
    assert.equal(byCode.get('1')!.status, 'REPORTED');
    assert.equal(byCode.get('2')!.status, 'REPORTED');
    assert.equal(byCode.get('2')!.sectionId, 'KEYWORDS');
    assert.equal(byCode.get('3d')!.status, 'CHECK');
    assert.equal(byCode.get('5a')!.note, '');
    assert.equal(byCode.get('8c')!.status, 'PARTIAL');
    assert.equal(byCode.get('8c')!.note, '고려한 다른 진단이 없습니다.');
    assert.equal(byCode.get('10d')!.sectionId, 'FOLLOW_UP_OUTCOMES');
    assert.equal(byCode.get('13')!.status, 'CHECK');
    assert.equal(byCode.get('13')!.quote, '');
    assert.deepEqual(
      { status: byCode.get('12')!.status, quote: byCode.get('12')!.quote, sectionId: byCode.get('12')!.sectionId },
      { status: 'NOT_REPORTED', quote: '', sectionId: '' }
    );
    // 모델이 내지 않은 항목은 "없음"으로 단정하지 않는다
    assert.equal(byCode.get('9b')!.status, 'CHECK');
    assert.match(byCode.get('9b')!.note, /직접 확인/);

    // 초록의 결론 문장 하나가 3a 와 3d 의 근거로 함께 잡히면 3a 는 확인 필요로 둔다
    const sameQuote = finalizeCareItemChecklist(
      [
        { code: '3a', status: 'REPORTED', sectionId: 'ABSTRACT', quote: '침 치료를 3회 시행하였고 NRS는 7에서 2로 감소하였다', note: '' },
        { code: '3d', status: 'PARTIAL', sectionId: 'ABSTRACT', quote: '침 치료를 3회 시행하였고 NRS는 7에서 2로 감소하였다', note: '교훈이 없습니다.' }
      ],
      manuscript
    );
    assert.equal(sameQuote.find((entry) => entry.code === '3a')!.status, 'CHECK');
    assert.equal(sameQuote.find((entry) => entry.code === '3d')!.status, 'PARTIAL');
    assert.ok(sameQuote.every((entry) => entry.topic && entry.label), '항목마다 주제와 문구를 함께 저장한다');

    // ------------------------------------------------------------ 체인 호출
    let body: any = null;
    fakeClient((request) => {
      body = request;
      return {
        items: [
          { code: '7', status: 'reported', sectionId: 'timeline', quote: '[DATE_1] 초진 시 NRS 7의 요통을 호소하였다', note: null },
          { code: '10D', status: 'Reported', sectionId: 'FOLLOW_UP_OUTCOMES', quote: '이상반응은 보고되지 않았다', note: '' }
        ]
      };
    });
    const masked = { ...manuscript, TIMELINE: manuscript.TIMELINE.replace('2026년 9월 1일', '[DATE_1]') };
    const checklist = await runCareItemChecklist(masked, { displayTextBySection: manuscript });
    const system = String(body.messages[0].content);
    const user = String(body.messages[1].content);
    assert.match(system, /CARE 체크리스트의 각 항목을 보고했는지/);
    assert.match(system, /JSON/, 'response_format json_object 는 메시지에 JSON 이라는 말이 있어야 한다');
    assert.match(user, /\[TIMELINE 타임라인\]\n\[DATE_1\] 초진 시/);
    assert.match(user, /\[INTRODUCTION 서론\]\n\(비어 있음\)/);
    assert.match(user, /10d \| FOLLOW_UP_OUTCOMES \|/);
    assert.equal(checklist.promptVersion, 'CHAIN7C:v1');
    assert.equal(checklist.items.length, 30);
    const timeline = checklist.items.find((entry) => entry.code === '7')!;
    assert.equal(timeline.status, 'REPORTED');
    // 가린 표기가 아니라 원고에 실제로 적힌 글자로 위치를 보여 준다
    assert.match(timeline.quote, /^2026년 9월 1일 초진 시/);
    assert.equal(checklist.items.find((entry) => entry.code === '10d')!.status, 'REPORTED');

    // ------------------------------------------------------------ 최종 원고의 핵심어: 일반 Write 만 맞춘다
    const composeOutput = {
      fullTextBySection: { TITLE: '요통 환자 1례: 증례보고', KEYWORDS: '요통, 침, 전침, 부항, 한약, 뜸' },
      titleSuggestions: ['요통 환자 1례: 증례보고'],
      keywordSuggestions: ['요통', '침', '전침', '부항', '한약', '뜸'],
      abstractSuggestion: '',
      careChecklistEvaluation: {}
    };
    const composeParams = { sectionDrafts: [], evidenceCards: [], qnaHistoryBySection: {} };
    fakeClient(() => composeOutput);
    const writeFinal = await runFinalManuscriptCompose(composeParams, { promptSet: 'write' } as any);
    assert.equal(writeFinal.fullTextBySection.KEYWORDS, '요통, 침, 전침, 부항, 증례보고');
    assert.deepEqual(writeFinal.keywordSuggestions, ['요통', '침', '전침', '부항', '증례보고']);
    fakeClient(() => composeOutput);
    const studyFinal = await runFinalManuscriptCompose(composeParams, { promptSet: 'studyWrite' } as any);
    assert.equal(studyFinal.fullTextBySection.KEYWORDS, '요통, 침, 전침, 부항, 한약, 뜸', '실험용 Write 의 핵심어는 그대로');

    // ------------------------------------------------------------ Word: 일반 Write 에만 안내 상자와 항목별 표
    const baseCase: any = {
      id: 'case_checklist_test',
      createdAt: new Date().toISOString(),
      title: manuscript.TITLE,
      mode: 'write',
      visits: [],
      draftsBySection: {},
      sectionDrafts: [],
      evidenceCards: [],
      finalDraft: {
        fullTextBySection: manuscript,
        titleSuggestions: [manuscript.TITLE],
        keywordSuggestions: [],
        abstractSuggestion: manuscript.ABSTRACT,
        careChecklistEvaluation: { TITLE: { status: 'FULFILLED', rationale: '제목 있음' } },
        careItemChecklist: { items: finalized, generatedAt: '2026-11-29T01:00:00.000Z', promptVersion: 'CHAIN7C:v1', model: 'gpt-4.1' },
        generationMetadata: { model: 'gpt-4.1' }
      }
    };
    const withChecklist = await docxText((await exportCaseToDocx(baseCase, 'final_manuscript_with_checklist', 'two_paragraph')).buffer);
    assert.match(withChecklist, /AI가 만든 초안입니다/);
    assert.match(withChecklist, /최종 판단과 책임은 저자에게 있습니다/);
    assert.match(withChecklist, /OpenAI gpt-4\.1/);
    assert.match(withChecklist, /CARE 체크리스트의 판정도 AI가 한 것입니다/);
    assert.match(withChecklist, /세부 항목 30개 가운데 보고됨 \d+개, 일부 보고 \d+개, 없음 \d+개, 확인 필요 \d+개/);
    assert.match(withChecklist, /10d.*이상반응과 예상하지 못한 사건.*보고됨.*Follow-up and Outcomes: "이상반응은 보고되지 않았다"/);
    assert.match(withChecklist, /고려한 다른 진단이 없습니다/);
    assert.ok(!withChecklist.includes('FULFILLED'), '항목별 표가 있으면 섹션별 영문 상태 표는 싣지 않는다');

    const plain = await docxText((await exportCaseToDocx(baseCase, 'final_manuscript', 'one_paragraph')).buffer);
    assert.match(plain, /AI가 만든 초안입니다/);
    assert.ok(!plain.includes('CARE 체크리스트의 판정도'), '체크리스트를 싣지 않는 내보내기에는 체크리스트 안내가 없다');
    assert.ok(!plain.includes('세부 항목 30개'));

    // 항목별 판정이 없는 예전 최종 원고: 섹션별 표 그대로
    const legacy = { ...baseCase, finalDraft: { ...baseCase.finalDraft, careItemChecklist: undefined } };
    const legacyText = await docxText((await exportCaseToDocx(legacy, 'final_manuscript_with_checklist', 'one_paragraph')).buffer);
    assert.match(legacyText, /FULFILLED/);

    // 실험용 Write(연구 세션이 달린 사례)·Scaffold 의 출력은 바뀌지 않는다
    const studyWriteCase = { ...baseCase, researchState: { sessionId: 'S01' } };
    const studyText = await docxText((await exportCaseToDocx(studyWriteCase, 'final_manuscript_with_checklist', 'one_paragraph')).buffer);
    assert.ok(!studyText.includes('AI가 만든 초안입니다'));
    assert.ok(!studyText.includes('세부 항목 30개'));
    assert.match(studyText, /FULFILLED/);
    const scaffoldCase = { ...baseCase, mode: 'scaffold' };
    const scaffoldText = await docxText((await exportCaseToDocx(scaffoldCase, 'final_manuscript', 'one_paragraph')).buffer);
    assert.ok(!scaffoldText.includes('AI가 만든 초안입니다'));
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
    __setOpenAIClientForTests(null as any);
  }
  console.log('writeCareItemChecklist.test.ts: ok');
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
