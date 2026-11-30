import { z } from 'zod';

/**
 * CHAIN7C(일반 Write 전용, 2026-11-29): 최종 원고를 CARE 체크리스트 세부 항목별로 판정한 결과.
 * 모델은 REPORTED / PARTIAL / NOT_REPORTED 만 낸다. 위치를 확인하지 못한 항목의 "확인 필요"는 코드가 붙인다(llm/careItemChecklist.ts).
 */
const ModelStatus = z.preprocess(
  (value) => String(value ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_'),
  z.enum(['REPORTED', 'PARTIAL', 'NOT_REPORTED'])
);

const text = z.preprocess((value) => (value === null || value === undefined ? '' : String(value)), z.string());

export const CareItemChecklistModelOutputSchema = z.object({
  items: z
    .array(
      z.object({
        code: z.preprocess((value) => String(value ?? '').trim().toLowerCase(), z.string()),
        status: ModelStatus,
        sectionId: text.default(''),
        quote: text.default(''),
        note: text.default('')
      })
    )
    .default([])
});

export type CareItemChecklistModelOutput = z.infer<typeof CareItemChecklistModelOutputSchema>;
