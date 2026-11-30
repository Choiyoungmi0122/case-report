/**
 * 방문 날짜 다루기 (일반 Write, 2026-11-26).
 *
 * 타임라인 초안에 방문 날짜를 쓰기 위해 두 곳에서 쓴다.
 *  - `llm/chains.ts`: 근거 목록 맨 위에 방문 번호별 날짜 표를 붙인다.
 *  - `deid/outbound.ts`: 초안을 다시 외부로 보낼 때 그 방문 날짜만 가리지 않는다.
 *
 * 여기서 다루는 것은 입력 화면의 방문 날짜 칸에 넣은 값뿐이다. 기록 본문에 적힌 날짜는 전처리에서 가린 그대로다.
 */
export type VisitDate = { year: number; month: number; day: number };

/** "2026-09-01T10:00", "2026.9.1", "2026/09/01", "2026년 9월 1일" → 날짜. 날짜로 읽히지 않으면 null. */
export function parseVisitDate(value: unknown): VisitDate | null {
  const source = String(value ?? '').trim();
  const match =
    source.match(/^((?:19|20)\d{2})[-./](\d{1,2})[-./](\d{1,2})(?!\d)/) ||
    source.match(/^((?:19|20)\d{2})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/** 원고에 쓰는 표기: "2026년 9월 1일". */
export function formatVisitDate(date: VisitDate): string {
  return `${date.year}년 ${date.month}월 ${date.day}일`;
}

/**
 * 방문 번호 → 날짜. 카드마다 적힌 방문 날짜 가운데 그 방문에서 가장 많이 나온 값을 쓴다
 * (카드의 날짜는 CHAIN1 이 방문 날짜를 옮겨 적은 것이라, 한두 장이 어긋나도 방문 전체의 날짜가 흔들리지 않게 한다).
 */
export function visitDatesByIndex(
  cards: Array<{ visitIndex?: number; visitDateTime?: string }>
): Map<number, VisitDate> {
  const counts = new Map<number, Map<string, { date: VisitDate; count: number }>>();
  for (const card of cards || []) {
    const date = parseVisitDate(card?.visitDateTime);
    const visitIndex = Number(card?.visitIndex);
    if (!date || !Number.isFinite(visitIndex)) continue;
    const key = `${date.year}-${date.month}-${date.day}`;
    const byDate = counts.get(visitIndex) || new Map<string, { date: VisitDate; count: number }>();
    const entry = byDate.get(key) || { date, count: 0 };
    entry.count += 1;
    byDate.set(key, entry);
    counts.set(visitIndex, byDate);
  }
  const result = new Map<number, VisitDate>();
  for (const visitIndex of Array.from(counts.keys()).sort((a, b) => a - b)) {
    const best = Array.from(counts.get(visitIndex)!.values()).sort((a, b) => b.count - a.count)[0];
    result.set(visitIndex, best.date);
  }
  return result;
}

/** 사례의 방문 날짜 목록(겹치는 날짜는 한 번). */
export function collectVisitDates(cards: Array<{ visitIndex?: number; visitDateTime?: string }>): VisitDate[] {
  const seen = new Set<string>();
  const dates: VisitDate[] = [];
  for (const date of visitDatesByIndex(cards).values()) {
    const key = `${date.year}-${date.month}-${date.day}`;
    if (seen.has(key)) continue;
    seen.add(key);
    dates.push(date);
  }
  return dates;
}

/** 글에 적힌 날짜 하나. 연도가 없으면 year 는 null. */
export type WrittenDate = { text: string; year: number | null; month: number; day: number };

const WRITTEN_DATE_PATTERN =
  /(?<!\d)(?:((?:19|20)\d{2})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일|((?:19|20)\d{2})[./-](\d{1,2})[./-](\d{1,2})(?!\d)|(\d{1,2})\s*월\s*(\d{1,2})\s*일)/g;

/** "2026년 9월 1일", "2026-09-01", "9월 1일" 형식으로 적힌 날짜. */
export function findWrittenDates(text: string): WrittenDate[] {
  const found: WrittenDate[] = [];
  for (const match of String(text || '').matchAll(WRITTEN_DATE_PATTERN)) {
    const year = match[1] || match[4] ? Number(match[1] || match[4]) : null;
    const month = Number(match[2] || match[5] || match[7]);
    const day = Number(match[3] || match[6] || match[8]);
    if (month < 1 || month > 12 || day < 1 || day > 31) continue;
    found.push({ text: match[0], year, month, day });
  }
  return found;
}

/**
 * 기록 본문에 적힌 날짜의 "월-일" 모음. 위 형식에 더해 기록에서 흔한 "4/8", "4/8경" 형식도 읽는다.
 * "NRS 7/10" 같은 수치도 날짜로 읽힐 수 있다. 이 모음은 "초안의 날짜가 근거에 있는가"를 너그럽게 판단하는 데만 쓴다
 * (비식별 판단에는 쓰지 않는다).
 */
export function monthDayKeysInText(text: string): Set<string> {
  const source = String(text || '');
  const keys = new Set<string>();
  for (const date of findWrittenDates(source)) keys.add(`${date.month}-${date.day}`);
  for (const match of source.matchAll(/(?<![\d/.])(\d{1,2})\/(\d{1,2})(?![\d/])/g)) {
    const month = Number(match[1]);
    const day = Number(match[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) keys.add(`${month}-${day}`);
  }
  return keys;
}

/**
 * 글에 적힌 날짜 가운데 방문 날짜가 아닌 것. 연도가 붙은 날짜는 연·월·일이 모두 같아야 방문 날짜로 본다.
 * 연도 없는 "9월 1일"은 월·일이 같으면 방문 날짜로 본다.
 */
export function findNonVisitDates(text: string, dates: VisitDate[]): WrittenDate[] {
  return findWrittenDates(text).filter(
    (written) =>
      !dates.some(
        (date) => date.month === written.month && date.day === written.day && (written.year === null || date.year === written.year)
      )
  );
}

/** 근거 목록 맨 위에 붙이는 표. 읽을 수 있는 날짜가 하나도 없으면 ''. */
export function buildVisitDateTable(cards: Array<{ visitIndex?: number; visitDateTime?: string }>): string {
  const byIndex = visitDatesByIndex(cards);
  if (byIndex.size === 0) return '';
  const lines = Array.from(byIndex.entries()).map(([visitIndex, date]) => `- visit ${visitIndex}: ${formatVisitDate(date)}`);
  return `[방문 날짜]\n${lines.join('\n')}`;
}
