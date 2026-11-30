/**
 * 이름 뒤에 성별/나이를 줄여 적은 형식의 비식별 (2026-11-26). 네트워크·DB 를 쓰지 않는다.
 * 전문가 실험 S04 의 입원 요약 머리줄("번호 이름 M/92")에서 이름이 통과한 형식을 일반 프로필에서 잡는다.
 */
import assert from 'node:assert/strict';
import { deidentifyCaseEMRs } from '../../src/deid';

async function mask(text: string, options?: any): Promise<string> {
  const [result] = await deidentifyCaseEMRs([{ text }], options);
  return result.deidentifiedText;
}

async function run() {
  // 이름 + 성별/나이, 그 앞의 차트 번호
  const header = await mask('12345678 홍길동 M/92\nS: 요통으로 내원.');
  assert.ok(!header.includes('홍길동'), header);
  assert.ok(!header.includes('12345678'), header);
  assert.ok(header.includes('M/92'), '성별/나이는 임상 정보라 남긴다');
  assert.ok(header.includes('요통으로 내원'), header);

  for (const text of ['박민수(M/45) 요통으로 내원하였다.', '김영희 (62/F) 재진.', '이철수 남/58 초진.', '(성명) 최서연 f/33']) {
    const masked = await mask(text);
    const name = text.match(/[가-힣]{3}(?=\s*\(?\s*(?:[MFf남여]|\d))/)![0];
    assert.ok(!masked.includes(name), `${text} -> ${masked}`);
    assert.match(masked, /\[PATIENT_NAME_\d+\]/);
  }

  // 임상 표현은 그대로: 이름 자리에 임상 용어·일반 단어가 오는 경우
  for (const text of ['요통 M/45 환자군에서 흔하다.', 'NRS 7/10, ODI 38%', '혈압 138/84, 맥박 78회/분', '환자 M/45']) {
    assert.equal(await mask(text), text, text);
  }

  // 숫자만 있는 줄, 이름이 뒤따르지 않는 숫자는 건드리지 않는다
  assert.equal(await mask('20260311 초진 기록'), '20260311 초진 기록');

  console.log('name sex/age form deid tests passed');
}

run()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
