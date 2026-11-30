/**
 * 일반 Write 의 보완 질문 다듬기 (2026-11-26). CHAIN4·CHAIN5 결과를 화면에 내기 전에 코드로 한 번 더 거른다.
 * 일반 Write 세트('write')에서만 쓴다. Scaffold 와 실험용 Write 의 질문은 건드리지 않는다.
 *
 * 왜: 전문가 실험 로그(exports/expert_write_2026-10, 3절)와 2026-11-26 기준선 실행에서 같은 문제가 되풀이됐다.
 *  - 이미 묻고 답한(또는 "모름"이라 답한) 질문이 다음 회차에 다시 나온다.
 *  - 비식별 표기([DATE_1] 등)가 질문에 그대로 나온다.
 *  - 공통 질문과 같은 내용이 섹션 질문으로 또 나온다.
 *  - 한 섹션에 질문이 여러 개 쌓인다.
 */
export interface AskedQna {
  /** CARE 섹션 id 또는 공통 질문 키('__COMMON__') */
  sectionId: string;
  question: string;
  answer: string;
}

export const COMMON_ASKED_KEY = '__COMMON__';

/** 비식별 표기: [DATE_1], [PATIENT_NAME_2], [HOSPITAL_1] ... */
export const PLACEHOLDER_PATTERN = /\[[A-Z][A-Z_]*_\d+\]/;

/** 섹션마다 한 번에 보여 주는 질문 수 상한. 근거: docs/question_budget_basis_v1.md (한 번에 3개 이하, 전체 10개 미만). */
export const MAX_SECTION_QUESTIONS = 2;
export const MAX_COMMON_QUESTIONS = 3;

const STOPWORDS = new Set([
  '환자',
  '대해',
  '대한',
  '관련',
  '관련된',
  '구체적',
  '구체적인',
  '구체적으로',
  '자세히',
  '상세히',
  '상세',
  '있다면',
  '있었다면',
  '있습니까',
  '있었습니까',
  '있나요',
  '있는지',
  '어떤',
  '어떻게',
  '무엇',
  '무엇입니까',
  '알려',
  '알려주',
  '알려주십시오',
  '알려주세요',
  '알려주시겠습니까',
  '알려주실',
  '주십시오',
  '주세요',
  '주시겠습니까',
  '주실',
  '수',
  '설명해',
  '설명',
  '기술해',
  '기술',
  '말씀해',
  '확인',
  '확인된',
  '내용',
  '여부',
  '경우',
  '등',
  '및',
  '또는',
  '그',
  '이',
  '위해',
  '통해',
  '사용하였습니까',
  '하였습니까',
  '했습니까',
  '되었습니까',
  '이루어졌는지',
  '시행한',
  '시행된',
  '시행'
]);

const PARTICLE_SUFFIXES = [
  '으로부터',
  '에서는',
  '에게서',
  '으로는',
  '이라는',
  '에서',
  '에게',
  '으로',
  '까지',
  '부터',
  '이나',
  '이란',
  '에는',
  '와의',
  '과의',
  '은',
  '는',
  '이',
  '가',
  '을',
  '를',
  '의',
  '에',
  '로',
  '와',
  '과',
  '도',
  '나',
  '만'
];

function stripParticle(token: string): string {
  for (const suffix of PARTICLE_SUFFIXES) {
    if (token.length > suffix.length + 1 && token.endsWith(suffix)) {
      return token.slice(0, token.length - suffix.length);
    }
  }
  return token;
}

/** 질문에서 주제어만 남긴다(조사·의문 어미·상투 표현 제외). */
export function contentTokens(text: string): string[] {
  const tokens = String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^0-9a-z가-힣\s]/g, ' ')
    .split(/\s+/)
    .map((token) => stripParticle(token.trim()))
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));
  return Array.from(new Set(tokens));
}

/**
 * 후보 질문이 이미 물은 질문과 같은 주제인가.
 * 후보의 주제어 가운데 이미 물은 질문에 들어 있는 비율(포함도)로 본다. 표현만 바꾼 재질문("가족력에 대해 알려주십시오" →
 * "가족력을 알려주실 수 있습니까")과, 앞 질문을 쪼갠 재질문("실험실 검사나 영상 검사" → "영상 검사 결과")을 함께 잡는다.
 */
export function isSameQuestionTopic(candidate: string, asked: string): boolean {
  const candidateTokens = contentTokens(candidate);
  const askedTokens = contentTokens(asked);
  if (candidateTokens.length === 0 || askedTokens.length === 0) return false;

  const overlaps = (token: string, others: string[]) =>
    others.some((other) => other === token || (token.length >= 3 && other.includes(token)) || (other.length >= 3 && token.includes(other)));

  const shared = candidateTokens.filter((token) => overlaps(token, askedTokens)).length;
  const containment = shared / candidateTokens.length;
  if (candidateTokens.length === 1) return containment === 1 && askedTokens.length <= 2;
  return shared >= 2 && containment >= 0.6;
}

export interface WriteQuestionFilterInput {
  sectionMissing: Array<{ sectionId: string; missingItems: string[] }>;
  commonMissing: Array<{ item: string; relatedSectionIds: string[]; category?: any }>;
  sectionQuestions: Array<{ sectionId: string; questions: string[] }>;
  commonQuestions: Array<{ question: string; targetSectionIds: string[]; category?: any }>;
  askedQna?: AskedQna[];
}

export interface DroppedQuestion {
  where: string;
  text: string;
  reason: 'placeholder' | 'already_asked' | 'same_as_common' | 'over_limit' | 'duplicate';
}

export function filterWriteQuestionResults<T extends WriteQuestionFilterInput>(input: T): T & { dropped: DroppedQuestion[] } {
  const dropped: DroppedQuestion[] = [];
  const asked = input.askedQna || [];
  const askedTexts = asked.map((item) => item.question).filter(Boolean);

  // 1) 공통 질문
  const commonQuestions: T['commonQuestions'] = [];
  for (const item of input.commonQuestions || []) {
    const text = String(item.question || '').trim();
    if (!text) continue;
    if (PLACEHOLDER_PATTERN.test(text)) {
      dropped.push({ where: 'common', text, reason: 'placeholder' });
    } else if (askedTexts.some((previous) => isSameQuestionTopic(text, previous))) {
      dropped.push({ where: 'common', text, reason: 'already_asked' });
    } else if (commonQuestions.some((kept) => isSameQuestionTopic(text, kept.question))) {
      dropped.push({ where: 'common', text, reason: 'duplicate' });
    } else if (commonQuestions.length >= MAX_COMMON_QUESTIONS) {
      dropped.push({ where: 'common', text, reason: 'over_limit' });
    } else {
      commonQuestions.push(item);
    }
  }

  // 2) 섹션 질문
  const sectionQuestions = (input.sectionQuestions || []).map((entry) => {
    const kept: string[] = [];
    const commonForSection = commonQuestions.filter((item) => (item.targetSectionIds || []).includes(entry.sectionId));
    for (const raw of entry.questions || []) {
      const text = String(raw || '').trim();
      if (!text) continue;
      if (PLACEHOLDER_PATTERN.test(text)) {
        dropped.push({ where: entry.sectionId, text, reason: 'placeholder' });
      } else if (askedTexts.some((previous) => isSameQuestionTopic(text, previous))) {
        dropped.push({ where: entry.sectionId, text, reason: 'already_asked' });
      } else if (commonForSection.some((item) => isSameQuestionTopic(text, item.question))) {
        dropped.push({ where: entry.sectionId, text, reason: 'same_as_common' });
      } else if (kept.some((previous) => isSameQuestionTopic(text, previous))) {
        dropped.push({ where: entry.sectionId, text, reason: 'duplicate' });
      } else if (kept.length >= MAX_SECTION_QUESTIONS) {
        dropped.push({ where: entry.sectionId, text, reason: 'over_limit' });
      } else {
        kept.push(text);
      }
    }
    return { ...entry, questions: kept };
  });

  // 3) 누락 항목: 비식별 표기를 "빠진 정보"로 본 항목은 뺀다(가린 값이지 없는 값이 아니다).
  const sectionMissing = (input.sectionMissing || []).map((entry) => ({
    ...entry,
    missingItems: (entry.missingItems || []).filter((item) => {
      if (!PLACEHOLDER_PATTERN.test(String(item || ''))) return true;
      dropped.push({ where: `${entry.sectionId}:missing`, text: String(item), reason: 'placeholder' });
      return false;
    })
  }));
  const commonMissing = (input.commonMissing || []).filter((item) => {
    if (!PLACEHOLDER_PATTERN.test(String(item.item || ''))) return true;
    dropped.push({ where: 'common:missing', text: String(item.item), reason: 'placeholder' });
    return false;
  });

  return { ...input, sectionMissing, commonMissing, sectionQuestions, commonQuestions, dropped };
}

/** 저장된 질의응답(섹션별·공통)을 CHAIN4·CHAIN5 입력과 거르기에 쓰는 목록으로 편다. */
export function collectAskedQna(
  interactions: Array<{ sectionId: string; qnaHistory?: Array<{ question?: string; answer?: string }> }>
): AskedQna[] {
  const seen = new Set<string>();
  const result: AskedQna[] = [];
  for (const interaction of interactions || []) {
    for (const item of interaction.qnaHistory || []) {
      const question = String(item?.question || '').trim();
      if (!question) continue;
      const key = `${interaction.sectionId}::${question}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ sectionId: interaction.sectionId, question, answer: String(item?.answer || '').trim() });
    }
  }
  return result;
}

export function buildAskedQnaSummary(asked: AskedQna[] | undefined): string {
  if (!asked || asked.length === 0) return '(없음)';
  return asked
    .map((item) => `- [${item.sectionId === COMMON_ASKED_KEY ? '공통' : item.sectionId}] Q: ${item.question}\n  A: ${item.answer || '(답 없음)'}`)
    .join('\n');
}
