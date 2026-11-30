/**
 * 일반 Write 초안 다듬기(2026-11-26) 검증: 초안 검증 단계(CHAIN3V), 괄호 덧말 붙이기, 세트별 적용 범위.
 * 가짜 클라이언트를 쓰며 네트워크·DB 를 쓰지 않는다.
 */
import assert from 'node:assert/strict';
import { __setOpenAIClientForTests } from '../../src/llm/client';
import { runInitialSectionDrafts, runSectionDraftVerification, splitIntoClauses } from '../../src/llm/chains';

const cards: any[] = [
  { id: 'c1', visitIndex: 1, sourceText: '다리 저림이나 힘 빠짐은 없다고 함.', normalizedText: '다리 저림이나 힘 빠짐은 없다고 함.', tags: ['CLINICAL_FINDINGS'], sectionHints: [], terms: [], evidenceType: 'clinical_finding', confidence: 0.9, visitDateTime: '' },
  { id: 'c2', visitIndex: 3, sourceText: '정신과, 신경과 f/u은 지속하도록 안내.', normalizedText: '정신과, 신경과 f/u은 지속하도록 안내.', tags: ['FOLLOW_UP_OUTCOMES'], sectionHints: [], terms: [], evidenceType: 'follow_up_outcome', confidence: 0.9, visitDateTime: '' },
  { id: 'c3', visitIndex: 1, sourceText: '도네페질정 5mg qd (저녁 식후), 글리아티린 연질캡슐 400mg 1C tid', normalizedText: '도네페질정 5mg qd (저녁 식후), 글리아티린 연질캡슐 400mg 1C tid', tags: ['THERAPEUTIC_INTERVENTIONS'], sectionHints: [], terms: [], evidenceType: 'therapeutic_intervention', confidence: 0.9, visitDateTime: '' },
  { id: 'c4', visitIndex: 1, sourceText: '• 화병(火病)', normalizedText: '• 화병(火病)', tags: ['DIAGNOSTIC_ASSESSMENT'], sectionHints: [], terms: [], evidenceType: 'diagnostic_assessment', confidence: 0.9, visitDateTime: '' },
  { id: 'c5', visitIndex: 2, sourceText: '• 화병(火病)', normalizedText: '• 화병(火病)', tags: ['DIAGNOSTIC_ASSESSMENT'], sectionHints: [], terms: [], evidenceType: 'diagnostic_assessment', confidence: 0.9, visitDateTime: '' }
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
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  console.log = () => undefined;
  console.warn = () => undefined;
  console.error = () => undefined;
  try {
    // ------------------------------------------------------------ 검증 결과 적용과 안전 기준
    const draft = [
      '다리 저림이나 힘 빠짐은 없었다.',
      '정신과 및 신경과 추적 관찰은 지속되고 있다.',
      '신경과에서는 도네페질정 5mg qd, 글리아티린 연질캡슐 400mg 1C tid를 복용하였다.',
      '본 증례는 한의 치료의 유용성을 보여 준다.'
    ].join(' ');
    let verifyBody: any = null;
    fakeClient((body) => {
      verifyBody = body;
      return {
        corrections: [
          // 근거에 있는 문장을 지우라는 판정 → 낱말이 근거와 겹치므로 적용하지 않는다
          { index: 1, verdict: 'remove', rule: 'UNSUPPORTED', revised: '', reason: 'x' },
          // 계획을 결과로 쓴 문장 → 고친다
          { index: 2, verdict: 'fix', rule: 'F1', revised: '정신과 및 신경과 추적 관찰은 지속하도록 안내하였다.', reason: '안내로 적혀 있다' },
          // 용량 수치를 잃는 수정 → 적용하지 않는다
          { index: 3, verdict: 'fix', rule: 'F2', revised: '신경과 약을 복용 중이라고 하였다.', reason: 'x' },
          // 근거 없는 마무리 문장 → 지운다
          { index: 4, verdict: 'remove', rule: 'F7', revised: '', reason: '근거 없는 마무리 문장' },
          // 범위를 벗어난 번호 → 무시
          { index: 9, verdict: 'remove', rule: 'F7', revised: '', reason: 'x' }
        ]
      };
    });
    const verified = await runSectionDraftVerification({ sectionId: 'FOLLOW_UP_OUTCOMES', draftText: draft, evidenceCards: cards });
    assert.ok(verified.draftText.includes('다리 저림이나 힘 빠짐은 없었다.'), '근거 있는 문장은 남는다');
    assert.ok(verified.draftText.includes('지속하도록 안내하였다.'));
    assert.ok(!verified.draftText.includes('지속되고 있다'));
    assert.ok(verified.draftText.includes('도네페질정 5mg qd'), '수치를 잃는 수정은 적용하지 않는다');
    assert.ok(!verified.draftText.includes('유용성'), '근거 없는 마무리 문장은 지운다');
    assert.equal(verified.verification?.changes.length, 2);
    assert.equal(verified.verification?.skipped, 2);
    assert.equal(verified.verification?.checkedSentences, 4);
    // 입력: 번호 붙은 문장, 같은 내용은 한 줄로("visit 1, 2 에 같은 내용")
    const userPrompt = verifyBody.messages[1].content as string;
    assert.match(userPrompt, /1\. 다리 저림이나 힘 빠짐은 없었다\./);
    assert.match(userPrompt, /\[visit 1, 2 에 같은 내용\] • 화병/);

    // 기록 말투·내부 표기로 고친 문장은 적용하지 않는다
    fakeClient(() => ({
      corrections: [
        { index: 1, verdict: 'fix', rule: 'F3', revised: 'visit 1에서 다리 저림은 없었다.', reason: 'x' },
        { index: 2, verdict: 'fix', rule: 'F1', revised: '추적 관찰은 지속하도록 안내함.', reason: 'x' }
      ]
    }));
    const noteStyle = await runSectionDraftVerification({ sectionId: 'FOLLOW_UP_OUTCOMES', draftText: draft, evidenceCards: cards });
    assert.equal(noteStyle.draftText, draft);
    assert.equal(noteStyle.verification?.skipped, 2);

    // 절반 넘게 지우라는 결과는 통째로 쓰지 않는다
    fakeClient(() => ({
      corrections: [2, 3, 4].map((index) => ({ index, verdict: 'remove', rule: 'UNSUPPORTED', revised: '', reason: 'x' }))
    }));
    const tooMany = await runSectionDraftVerification({ sectionId: 'FOLLOW_UP_OUTCOMES', draftText: draft, evidenceCards: cards });
    assert.equal(tooMany.draftText, draft);

    // 모델 출력이 형식에 맞지 않으면 원래 초안을 그대로 둔다(검증 때문에 초안 생성이 실패하지 않는다)
    fakeClient(() => ({ corrections: [{ index: 'x', verdict: 'rewrite' }] }));
    const broken = await runSectionDraftVerification({ sectionId: 'FOLLOW_UP_OUTCOMES', draftText: draft, evidenceCards: cards });
    assert.equal(broken.draftText, draft);
    assert.equal(broken.verification, undefined);

    // ------------------------------------------------------------ 세트별 적용 범위
    // 일반 Write 만 검증 호출을 한다. Scaffold·실험용 Write 는 CHAIN3 한 번만 부른다.
    const chain3Response = {
      sectionDrafts: [{ sectionId: 'FOLLOW_UP_OUTCOMES', evidenceCardIdsUsed: ['c2'], draftText: '추적 관찰은 지속되고 있다.', openIssues: [] }]
    };
    for (const [promptSet, expectedCalls] of [['write', 2], ['studyWrite', 1], ['scaffold', 1]] as const) {
      const systems: string[] = [];
      fakeClient((body) => {
        systems.push(String(body.messages[0].content));
        return systems.length === 1
          ? chain3Response
          : { corrections: [{ index: 1, verdict: 'fix', rule: 'F1', revised: '추적 관찰은 지속하도록 안내하였다.', reason: '안내' }] };
      });
      const drafts = await runInitialSectionDrafts(cards, [], { promptSet });
      assert.equal(systems.length, expectedCalls, `${promptSet}: LLM 호출 수`);
      const followUp = drafts.find((item) => item.sectionId === 'FOLLOW_UP_OUTCOMES')!;
      if (promptSet === 'write') {
        assert.equal(followUp.draftText, '추적 관찰은 지속하도록 안내하였다.');
        assert.equal(followUp.verification?.changes.length, 1);
        assert.match(systems[0], /사실 보존 규칙/);
      } else {
        assert.equal(followUp.draftText, '추적 관찰은 지속되고 있다.');
        assert.equal(followUp.verification, undefined);
        assert.ok(!systems[0].includes('사실 보존 규칙'), `${promptSet}: 일반 Write 규칙이 들어가면 안 된다`);
      }
    }
    // 끄기
    process.env.WRITE_DRAFT_VERIFY = '0';
    let calls = 0;
    fakeClient(() => {
      calls += 1;
      return chain3Response;
    });
    await runInitialSectionDrafts(cards, [], { promptSet: 'write' });
    assert.equal(calls, 1, 'WRITE_DRAFT_VERIFY=0 이면 검증을 부르지 않는다');
    delete process.env.WRITE_DRAFT_VERIFY;
  } finally {
    __setOpenAIClientForTests(null);
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
  }

  // ------------------------------------------------------------ 괄호 덧말 붙이기
  const text = '남편 의심은 작년 가을부터 심해짐. (배우자 진술)\n자꾸 나가고 그런다. (노인복지관 봉사 모임)\n(배우자 진술) 상상하고 다닌다.';
  assert.equal(splitIntoClauses(text).length, 5, '기본 동작은 그대로다(Scaffold·실험용 Write)');
  const merged = splitIntoClauses(text, { attachParentheticals: true });
  assert.deepEqual(
    merged.map((clause) => clause.text),
    ['남편 의심은 작년 가을부터 심해짐. (배우자 진술)', '자꾸 나가고 그런다. (노인복지관 봉사 모임)', '(배우자 진술) 상상하고 다닌다.']
  );
  assert.ok(merged.every((clause) => text.slice(clause.start, clause.end) === clause.text), '위치가 원문과 맞는다');

  console.log('write draft verify tests passed');
}

run()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
