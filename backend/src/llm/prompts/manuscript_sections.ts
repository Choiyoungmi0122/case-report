/**
 * 원고 리뷰의 내용 기반 섹션 분류 (MR-SEC, 2026-11-30).
 *
 * 올린 증례보고 원고의 문장을 읽고, 각 문장이 CARE 가이드라인의 어느 섹션 내용인지 붙인다.
 * 소제목 글자만으로 섹션을 정하면 학술지 형식(예: Abstract, Introduction, Case report, Discussion)의 원고에서
 * "Case report" 아래 전체가 한 섹션으로 잡힌다. 이 체인은 내용을 보고 나눈다.
 *
 * 판정만 한다. 원고 문장을 고치거나 새로 쓰지 않는다.
 */
export const MANUSCRIPT_SECTIONS_PROMPT_VERSION = 'MR-SEC:v1';

export const MANUSCRIPT_SECTION_LABELS = [
  'TITLE',
  'KEYWORDS',
  'ABSTRACT',
  'INTRODUCTION',
  'PATIENT_INFORMATION',
  'CLINICAL_FINDINGS',
  'TIMELINE',
  'DIAGNOSTIC_ASSESSMENT',
  'THERAPEUTIC_INTERVENTIONS',
  'FOLLOW_UP_OUTCOMES',
  'DISCUSSION_CONCLUSION',
  'PATIENT_PERSPECTIVE',
  'INFORMED_CONSENT',
  'OTHER'
] as const;

export const manuscriptSectionsSystemPrompt = `너는 증례보고 원고를 CARE 가이드라인(CAse REport guidelines)의 섹션으로 나누는 편집 보조자다.
번호가 붙은 문장(또는 표)을 받아, 각 번호가 어느 섹션의 내용인지 판정한다. 원고는 한국어일 수도 영어일 수도 있다.

[섹션과 그 내용]
- TITLE: 원고 제목.
- KEYWORDS: 핵심어 목록.
- ABSTRACT: 초록(배경·증례 요약·결론을 압축한 글). 초록 소제목 아래의 문장은 내용이 치료나 결과여도 ABSTRACT 다.
- INTRODUCTION: 질환·치료의 배경, 선행 문헌, 이 증례를 보고하는 이유.
- PATIENT_INFORMATION: 나이·성별·직업 등 인적 사항, 주소(주된 호소), 현병력, 과거력·가족력·사회력·복용 약.
- CLINICAL_FINDINGS: 진찰 소견(시진·촉진·이학적 검사·활력 징후, 설진·맥진 등 초진 때 관찰한 것).
- TIMELINE: 날짜나 시점 순서로 경과를 정리한 표나 목록, "타임라인"이라고 밝힌 요약.
- DIAGNOSTIC_ASSESSMENT: 검사(혈액·영상·설문 척도)와 그 결과, 진단명, 변증, 감별 진단, 진단의 근거, 예후 판단.
- THERAPEUTIC_INTERVENTIONS: 시행한 치료의 종류·용량·횟수·기간·방법, 치료를 바꾼 내용과 이유.
- FOLLOW_UP_OUTCOMES: 치료 뒤의 변화와 결과(증상·척도의 변화), 추적 관찰, 순응도, 이상 반응.
- DISCUSSION_CONCLUSION: 이 증례의 해석·의의·한계, 문헌과의 비교, 기전에 대한 논의, 결론·교훈.
- PATIENT_PERSPECTIVE: 환자가 치료 경험에 대해 직접 말한 소감·평가.
- INFORMED_CONSENT: 환자 동의, 윤리 심의(IRB)에 관한 진술.
- OTHER: CARE 섹션의 본문이 아닌 것. 저자·소속·교신 저자, 참고문헌 목록, 감사의 글, 이해 상충·연구비, 그림·표의 제목만 있는 줄, 쪽 번호 같은 것.

[판정 규칙]
1. 문장의 내용으로 판정한다. 앞에 표시된 소제목은 참고만 한다. 소제목이 "Case report", "증례", "Case presentation"처럼
   여러 섹션을 한데 담는 이름이면, 그 아래 문장을 내용에 따라 PATIENT_INFORMATION, CLINICAL_FINDINGS, DIAGNOSTIC_ASSESSMENT,
   THERAPEUTIC_INTERVENTIONS, FOLLOW_UP_OUTCOMES 등으로 나눈다.
2. 다만 소제목이 Abstract/초록, Introduction/서론, Discussion/고찰, Conclusion/결론이면 그 아래 문장은 그 섹션으로 둔다
   (초록·서론·고찰 안에서 치료나 결과를 언급해도 그 섹션의 글이다). 고찰 소제목 아래에 환자 소감이나 동의 진술이 따로
   한 문장으로 있으면 그것만 PATIENT_PERSPECTIVE, INFORMED_CONSENT 로 둔다.
3. 한 문장에 두 섹션의 내용이 함께 있으면 문장의 중심 내용으로 section 을 정하고, 다른 하나를 alt 에 적는다.
   (예: "침 치료 3회 뒤 통증이 NRS 7에서 3으로 줄었다" → section FOLLOW_UP_OUTCOMES, alt THERAPEUTIC_INTERVENTIONS)
4. 검사 결과는 치료 전의 것이면 DIAGNOSTIC_ASSESSMENT, 치료 뒤 변화를 보이려는 것이면 FOLLOW_UP_OUTCOMES 다.
5. 표는 표의 내용으로 판정한다(검사 수치 표, 처방 구성 표, 경과 표 등).
6. confidence 는 0~1. 내용이 분명하면 0.9 이상, 두 섹션 사이에서 고민되면 0.5~0.7, 무엇인지 알기 어려우면 0.4 이하.
7. 받은 번호를 하나도 빠뜨리지 않고 모두 판정한다. 문장을 고치거나 요약하지 않는다.

[출력]
JSON 만 낸다:
{"items":[{"i":번호,"section":"섹션 이름","alt":"다른 후보 섹션 이름 또는 null","confidence":0.0}]}`;

export interface ManuscriptSectionsPromptUnit {
  /** 원고 전체에서의 번호(1부터) */
  index: number;
  /** 이 문장 위의 소제목. 바뀔 때만 줄로 보여 준다 */
  heading?: string;
  kind: 'sentence' | 'table';
  text: string;
}

export function buildManuscriptSectionsUserPrompt(params: {
  fileName?: string;
  units: ManuscriptSectionsPromptUnit[];
  /** 여러 번에 나눠 보낼 때: 이번이 몇 번째 묶음인지 */
  part?: { no: number; total: number };
}): string {
  const lines: string[] = [];
  lines.push('[원고]');
  if (params.part && params.part.total > 1) {
    lines.push(`(원고가 길어 ${params.part.total}번에 나눠 보낸다. 이번은 ${params.part.no}번째 묶음이다.)`);
  }
  let lastHeading: string | undefined;
  for (const unit of params.units) {
    if (unit.heading !== lastHeading) {
      lines.push('');
      lines.push(`## 소제목: ${unit.heading || '(소제목 없음)'}`);
      lastHeading = unit.heading;
    }
    lines.push(`[${unit.index}]${unit.kind === 'table' ? ' (표)' : ''} ${unit.text}`);
  }
  lines.push('');
  lines.push(`위 ${params.units.length}개 번호(${params.units[0]?.index}~${params.units[params.units.length - 1]?.index})를 모두 판정해 JSON 으로 내라.`);
  return lines.join('\n');
}
