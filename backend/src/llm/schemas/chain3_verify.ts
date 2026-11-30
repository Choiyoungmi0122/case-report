import { z } from 'zod';

/** CHAIN3V(일반 Write 초안 검증)의 모델 출력. 문제가 없는 문장은 나오지 않는다. */
export const Chain3VerifyCorrectionSchema = z.object({
  index: z.coerce.number().int().min(1),
  verdict: z
    .string()
    .transform((value) => value.trim().toLowerCase())
    .pipe(z.enum(['fix', 'remove'])),
  rule: z.string().default(''),
  revised: z.string().default(''),
  reason: z.string().default('')
});

export const Chain3VerifyOutputSchema = z.object({
  corrections: z.array(Chain3VerifyCorrectionSchema).default([])
});

/** 초안에 남기는 검증 기록. 무엇을 왜 고쳤는지 나중에 볼 수 있게 한다. */
export const DraftVerificationSchema = z.object({
  version: z.string(),
  checkedSentences: z.number(),
  changes: z.array(
    z.object({
      verdict: z.enum(['fix', 'remove']),
      rule: z.string(),
      before: z.string(),
      after: z.string(),
      reason: z.string()
    })
  ),
  /** 모델이 냈지만 안전 기준(너무 많이 지움, 너무 길게 고침 등)에 걸려 적용하지 않은 수 */
  skipped: z.number().default(0)
});

export type DraftVerification = z.infer<typeof DraftVerificationSchema>;
