/**
 * 일반 Write 보완 질문 거르기(2026-11-26) 검증. 네트워크·DB 를 쓰지 않는다.
 * 예시는 2026-11-26 기준선 실행(요통 시연 사례, 6회 방문 가상환자 사례)에서 실제로 나온 질문이다.
 */
import assert from 'node:assert/strict';
import {
  buildAskedQnaSummary,
  collectAskedQna,
  COMMON_ASKED_KEY,
  filterWriteQuestionResults,
  isSameQuestionTopic,
  MAX_SECTION_QUESTIONS
} from '../../src/questions/writeQuestionFilters';
import { buildQuestionStateInputHash } from '../../src/questions/questionState';

function run() {
  // ------------------------------------------------------------ 같은 주제 판정
  // 표현만 바꾼 재질문
  assert.ok(isSameQuestionTopic('환자의 가족력에 대해 알려주실 수 있습니까?', '환자의 가족력에 대해 알려주십시오.'));
  assert.ok(
    isSameQuestionTopic(
      '환자의 주요 증상이나 주호소를 간결하게 요약해 주시겠습니까?',
      '환자의 주요 증상이나 주호소를 한 문장으로 요약해 주시겠습니까?'
    )
  );
  // 앞 질문을 둘로 쪼갠 재질문
  const askedLab = '진단을 위해 시행한 실험실 검사나 영상 검사가 있었습니까?';
  assert.ok(isSameQuestionTopic('진단을 위해 시행한 영상 검사 결과가 있습니까?', askedLab));
  assert.ok(isSameQuestionTopic('실험실 검사 결과가 있다면 알려주십시오.', askedLab));
  // 다른 주제는 남긴다
  assert.ok(!isSameQuestionTopic('다른 감별진단과 구별하기 위해 어떤 근거를 사용하였습니까?', askedLab));
  assert.ok(!isSameQuestionTopic('환자의 직업은 무엇입니까?', '환자의 가족력에 대해 알려주십시오.'));
  assert.ok(!isSameQuestionTopic('침 치료는 총 몇 회 시행하였습니까?', '한약은 며칠 동안 복용하였습니까?'));

  // ------------------------------------------------------------ 거르기
  const asked = collectAskedQna([
    { sectionId: 'PATIENT_INFORMATION', qnaHistory: [{ question: '환자의 가족력에 대해 알려주십시오.', answer: '모름' }] },
    { sectionId: 'DIAGNOSTIC_ASSESSMENT', qnaHistory: [{ question: askedLab, answer: '기록 외에 확인된 내용 없음' }] },
    { sectionId: COMMON_ASKED_KEY, qnaHistory: [{ question: '', answer: 'x' }] }
  ]);
  assert.equal(asked.length, 2, '빈 질문은 세지 않는다');
  assert.match(buildAskedQnaSummary(asked), /\[PATIENT_INFORMATION\] Q: 환자의 가족력/);
  assert.equal(buildAskedQnaSummary([]), '(없음)');

  const result = filterWriteQuestionResults({
    sectionMissing: [
      { sectionId: 'TIMELINE', missingItems: ['구체적인 날짜([DATE_1], [DATE_2])가 실제 날짜로 제시되지 않음', '초진 이전 치료력'] }
    ],
    commonMissing: [{ item: '[HOSPITAL_1]에서 받은 검사 결과', relatedSectionIds: ['DIAGNOSTIC_ASSESSMENT', 'TIMELINE'] }],
    commonQuestions: [
      { question: '뇌 MRI에서 관찰된 경도 뇌위축의 위치와 정도를 알려주실 수 있나요?', targetSectionIds: ['DIAGNOSTIC_ASSESSMENT', 'FOLLOW_UP_OUTCOMES'] }
    ],
    sectionQuestions: [
      { sectionId: 'PATIENT_INFORMATION', questions: ['환자의 가족력에 대해 알려주실 수 있습니까?', '환자의 직업은 무엇입니까?'] },
      {
        sectionId: 'DIAGNOSTIC_ASSESSMENT',
        questions: [
          '진단을 위해 시행한 영상 검사 결과가 있습니까?',
          '실험실 검사 결과가 있다면 알려주십시오.',
          '뇌 MRI에서 관찰된 경도 뇌위축의 위치와 정도를 상세히 기술해 주시겠습니까?',
          '다른 감별 진단과 구별하기 위해 어떤 근거를 사용하였습니까?'
        ]
      },
      { sectionId: 'TIMELINE', questions: ['[DATE_1], [DATE_2], [DATE_3]에 해당하는 구체적인 날짜를 알려주시겠습니까?'] },
      {
        sectionId: 'THERAPEUTIC_INTERVENTIONS',
        questions: ['침 치료는 총 몇 회 시행하였습니까?', '한약은 며칠 동안 복용하였습니까?', '부항은 어느 부위에 시행하였습니까?']
      }
    ],
    askedQna: asked
  });

  const bySection = Object.fromEntries(result.sectionQuestions.map((entry) => [entry.sectionId, entry.questions]));
  assert.deepEqual(bySection.PATIENT_INFORMATION, ['환자의 직업은 무엇입니까?'], '이미 물은 가족력 질문은 뺀다');
  assert.deepEqual(
    bySection.DIAGNOSTIC_ASSESSMENT,
    ['다른 감별 진단과 구별하기 위해 어떤 근거를 사용하였습니까?'],
    '이미 물은 검사 질문(쪼갠 것 포함)과 공통 질문과 같은 MRI 질문은 뺀다'
  );
  assert.deepEqual(bySection.TIMELINE, [], '비식별 표기가 든 질문은 뺀다');
  assert.equal(bySection.THERAPEUTIC_INTERVENTIONS.length, MAX_SECTION_QUESTIONS, '섹션당 상한');
  assert.equal(result.commonQuestions.length, 1);
  assert.deepEqual(result.sectionMissing[0].missingItems, ['초진 이전 치료력'], '가린 값을 누락으로 본 항목은 뺀다');
  assert.equal(result.commonMissing.length, 0);
  const reasons = result.dropped.map((item) => item.reason).sort();
  assert.ok(reasons.includes('already_asked') && reasons.includes('same_as_common') && reasons.includes('placeholder') && reasons.includes('over_limit'));

  // 답변 이력이 없으면 아무것도 빼지 않는다(상한·표기 제외)
  const untouched = filterWriteQuestionResults({
    sectionMissing: [],
    commonMissing: [],
    commonQuestions: [],
    sectionQuestions: [{ sectionId: 'PATIENT_INFORMATION', questions: ['환자의 가족력에 대해 알려주십시오.'] }]
  });
  assert.deepEqual(untouched.sectionQuestions[0].questions, ['환자의 가족력에 대해 알려주십시오.']);

  // ------------------------------------------------------------ 캐시 해시
  // 답변 이력이 없으면 이전과 같은 해시(기존 캐시가 그대로 맞는다), 있으면 달라진다
  const base = { sectionDrafts: [], sectionStates: [], evidenceCards: [], caseTitle: 't' };
  assert.equal(buildQuestionStateInputHash(base), buildQuestionStateInputHash({ ...base, askedQna: [] }));
  assert.notEqual(buildQuestionStateInputHash(base), buildQuestionStateInputHash({ ...base, askedQna: asked }));

  console.log('write question filter tests passed');
}

run();
