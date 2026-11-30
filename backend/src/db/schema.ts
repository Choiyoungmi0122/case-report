import mongoose from 'mongoose';
import dotenv from 'dotenv';

dotenv.config();

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/care';

if (!process.env.MONGODB_URI) {
  console.warn('MONGODB_URI environment variable is not set. Falling back to localhost.');
} else {
  console.log('Using configured MONGODB_URI');
}

const CaseSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true },
    experiment_code: { type: String, required: true },
    createdAt: { type: Date, required: true, default: Date.now },
    mode: {
      type: String,
      enum: ['write', 'scaffold'],
      default: 'write',
      required: true
    },
    // 이 사례를 만든 회원(auth/models.ts 의 users.id). 로그인 도입(2026-11-30) 전에 만든 사례와
    // 실험번호로 만든 실험 사례에는 없다. 있는 사례는 주인과 관리자만 연다(auth/caseAccess.ts).
    ownerId: { type: String, default: null },
    title: { type: String, default: null },
    studyMetadata: { type: Object, default: null },
    versionMetadata: { type: Object, default: null },
    caseInputValidation: { type: Object, default: null },
    sessionOutcome: { type: Object, default: null },
    researcherAssistance: { type: Array, default: [] },
    technicalIssues: { type: Array, default: [] },
    visits: { type: Array, required: true },
    timelineEvents: { type: Array, default: [] },
    deidentifiedEMRs: { type: Array, default: [] },
    pendingTermConfirmations: { type: Array, default: [] },
    reviewRequired: { type: Object, default: null },
    staleState: { type: Object, default: null },
    processingCache: { type: Object, default: null },
    chainCache: { type: Object, default: {} },
    chainProgress: { type: Object, default: null },
    chainPerformanceLogs: { type: Array, default: [] },
    exportLogs: { type: Array, default: [] },
    finalComposeStatus: { type: Object, default: null },
    sectionEvidenceMap: { type: Object, default: {} },
    sectionStatusMap: { type: Object, default: {} },
    draftsBySection: { type: Object, default: {} },
    evidenceCards: { type: Array, default: [] },
    sectionStates: { type: Array, default: [] },
    commonMissingItems: { type: Array, default: [] },
    commonQuestionSets: { type: Array, default: [] },
    answerUndoStack: { type: Array, default: [] },
    sectionDrafts: { type: Array, default: [] },
    sectionAdequacyReviews: { type: Object, default: {} },
    scaffoldState: { type: Object, default: null },
    // 실험용 Write 상태 (질의응답, 제출). Scaffold 상태와 별개.
    studyWrite: { type: Object, default: null },
    // 일반 Write 의 질의응답 흐름 상태(2026-11-30). 모양은 studyWrite 와 같지만 칸을 따로 둔다:
    // studyWrite 가 있으면 그 사례가 실험용 Write 로 취급되어 고정 프롬프트·실험용 비식별 규칙을 쓰게 되기 때문이다
    // (studyWrite/flowVariant.ts).
    writeFlow: { type: Object, default: null },
    researchState: { type: Object, default: null },
    studyConfig: { type: Object, default: null },
    finalDraft: { type: Object, default: null }
  },
  {
    collection: 'cases'
  }
);

const ExperimentCounterSchema = new mongoose.Schema(
  {
    type: { type: String, required: true, enum: ['write', 'scaffold'], unique: true },
    lastNumber: { type: Number, required: true, default: 0 },
    updatedAt: { type: Date, required: true, default: Date.now }
  },
  {
    collection: 'experiment_counters'
  }
);

const SectionInteractionSchema = new mongoose.Schema(
  {
    caseId: { type: String, required: true },
    sectionId: { type: String, required: true },
    qnaHistory: { type: Array, required: true, default: [] }
  },
  {
    collection: 'section_interactions'
  }
);

const ManuscriptReviewSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true },
    createdAt: { type: Date, required: true, default: Date.now },
    updatedAt: { type: Date, required: true, default: Date.now },
    // 올린 회원. 주인과 관리자만 연다. 로그인 도입 전에 올린 것에는 없다(관리자만 열 수 있다).
    ownerId: { type: String, default: null },
    sourceType: { type: String, required: true },
    fileName: { type: String, required: true },
    parseStatus: { type: String, required: true },
    rawText: { type: String, required: true },
    rawHtml: { type: String, default: '' },
    blocks: { type: Array, default: [] },
    sectionCandidates: { type: Array, default: [] },
    // 섹션을 어떻게 나눴는지 (내용 기반 / 소제목 기반). manuscriptReview/contentMapper.ts
    sectionMapping: { type: Object, default: null },
    sectionTextsBySection: { type: Object, default: {} },
    reviewResults: { type: Object, default: null },
    manualConfirmationRequired: { type: Boolean, default: false },
    errorMessage: { type: String, default: null }
  },
  {
    collection: 'manuscript_reviews'
  }
);

CaseSchema.index(
  { experiment_code: 1 },
  {
    unique: true,
    partialFilterExpression: { experiment_code: { $type: 'string' } }
  }
);
SectionInteractionSchema.index({ caseId: 1, sectionId: 1 }, { unique: true });

/**
 * 실험용 Write 사례 전용 컬렉션 (2026-10-13). 학생 Scaffold 기록과 코드 공간을 나눈다:
 * 같은 참가자 코드(S2 등)를 두 실험이 따로 쓸 수 있다. Write 전용이라 mode 는 'write' 만,
 * scaffoldState 는 두지 않는다. 사례 id 는 cases 컬렉션과 겹치지 않는다(같은 생성 규칙).
 */
const StudyWriteCaseSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true },
    experiment_code: { type: String, required: true },
    createdAt: { type: Date, required: true, default: Date.now },
    mode: { type: String, enum: ['write'], default: 'write', required: true },
    title: { type: String, default: null },
    studyMetadata: { type: Object, default: null },
    versionMetadata: { type: Object, default: null },
    caseInputValidation: { type: Object, default: null },
    sessionOutcome: { type: Object, default: null },
    researcherAssistance: { type: Array, default: [] },
    technicalIssues: { type: Array, default: [] },
    visits: { type: Array, required: true },
    timelineEvents: { type: Array, default: [] },
    deidentifiedEMRs: { type: Array, default: [] },
    pendingTermConfirmations: { type: Array, default: [] },
    reviewRequired: { type: Object, default: null },
    staleState: { type: Object, default: null },
    processingCache: { type: Object, default: null },
    chainCache: { type: Object, default: {} },
    chainProgress: { type: Object, default: null },
    chainPerformanceLogs: { type: Array, default: [] },
    exportLogs: { type: Array, default: [] },
    finalComposeStatus: { type: Object, default: null },
    sectionEvidenceMap: { type: Object, default: {} },
    sectionStatusMap: { type: Object, default: {} },
    draftsBySection: { type: Object, default: {} },
    evidenceCards: { type: Array, default: [] },
    sectionStates: { type: Array, default: [] },
    commonMissingItems: { type: Array, default: [] },
    commonQuestionSets: { type: Array, default: [] },
    answerUndoStack: { type: Array, default: [] },
    sectionDrafts: { type: Array, default: [] },
    sectionAdequacyReviews: { type: Object, default: {} },
    studyWrite: { type: Object, default: null },
    researchState: { type: Object, default: null },
    studyConfig: { type: Object, default: null },
    finalDraft: { type: Object, default: null }
  },
  {
    collection: 'study_write_cases'
  }
);

StudyWriteCaseSchema.index(
  { experiment_code: 1 },
  {
    unique: true,
    partialFilterExpression: { experiment_code: { $type: 'string' } }
  }
);

export const CaseModel = mongoose.model('Case', CaseSchema);
export const StudyWriteCaseModel = mongoose.model('StudyWriteCase', StudyWriteCaseSchema);
export const ExperimentCounterModel = mongoose.model('ExperimentCounter', ExperimentCounterSchema);
export const SectionInteractionModel = mongoose.model('SectionInteraction', SectionInteractionSchema);
export const ManuscriptReviewModel = mongoose.model('ManuscriptReview', ManuscriptReviewSchema);

// 실험용 Write 의 표·그림 첨부. 파일 하나가 문서 하나 (그림 5MB 이하).
const StudyWriteAttachmentSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true },
    caseId: { type: String, required: true, index: true },
    sectionId: { type: String, required: true },
    kind: { type: String, required: true, enum: ['image', 'table'] },
    fileName: { type: String, required: true },
    mimeType: { type: String, required: true },
    caption: { type: String, default: '' },
    /** 그림: 원본 바이트. 표: 쓰지 않음 */
    data: { type: Buffer, default: null },
    /** 표: xlsx 첫 시트를 문자열 행렬로 */
    tableRows: { type: Array, default: null },
    size: { type: Number, default: 0 },
    createdAt: { type: Date, required: true, default: Date.now }
  },
  { collection: 'study_write_attachments' }
);

export const StudyWriteAttachmentModel = mongoose.model('StudyWriteAttachment', StudyWriteAttachmentSchema);

// Write 작업 내역 (2026-11-30): 질의응답 흐름에서 한 일과 AI 결과를 시간순으로 한 줄씩. studyWrite/activityLog.ts
const WriteActivitySchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true },
    caseId: { type: String, required: true },
    /** general: 일반 Write, study: 실험용 Write */
    flow: { type: String, required: true, enum: ['general', 'study'] },
    at: { type: Date, required: true, default: Date.now },
    type: { type: String, required: true },
    sectionId: { type: String, default: null },
    ok: { type: Boolean, default: true },
    status: { type: Number, default: null },
    error: { type: String, default: null },
    request: { type: mongoose.Schema.Types.Mixed, default: null },
    result: { type: mongoose.Schema.Types.Mixed, default: null }
  },
  { collection: 'write_activity_logs', minimize: false }
);
WriteActivitySchema.index({ caseId: 1, at: 1 });

export const WriteActivityModel = mongoose.model('WriteActivity', WriteActivitySchema);

// 원고 리뷰 변경 이력 (2026-11-30): 올림, 다시 나눔, 섹션 바꿈, 평가 실행을 시간순으로 한 줄씩. manuscriptReview/history.ts
const ManuscriptReviewLogSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true },
    reviewId: { type: String, required: true },
    at: { type: Date, required: true, default: Date.now },
    type: { type: String, required: true },
    /** 한 사람: 회원 또는 관리자의 users.id */
    actorId: { type: String, default: null },
    ok: { type: Boolean, default: true },
    error: { type: String, default: null },
    detail: { type: mongoose.Schema.Types.Mixed, default: null }
  },
  { collection: 'manuscript_review_logs', minimize: false }
);
ManuscriptReviewLogSchema.index({ reviewId: 1, at: 1 });

export const ManuscriptReviewLogModel = mongoose.model('ManuscriptReviewLog', ManuscriptReviewLogSchema);

function formatExperimentCode(mode: 'write' | 'scaffold', number: number): string {
  const prefix = mode === 'scaffold' ? 'SQ' : 'EQ';
  return `${prefix}${String(number).padStart(3, '0')}`;
}

function parseExperimentNumber(code: unknown, mode: 'write' | 'scaffold'): number {
  const prefix = mode === 'scaffold' ? 'SQ' : 'EQ';
  const match = String(code || '').match(new RegExp(`^${prefix}(\\d+)$`));
  return match ? Number(match[1]) : 0;
}

async function migrateExperimentCodesForMode(mode: 'write' | 'scaffold'): Promise<void> {
  const modeFilter = mode === 'write' ? { $or: [{ mode: 'write' }, { mode: { $exists: false } }] } : { mode };
  const existingCases = await CaseModel.find(modeFilter).sort({ createdAt: 1, id: 1 }).exec();
  const lastNumber = existingCases.reduce(
    (max, doc) => Math.max(max, parseExperimentNumber((doc as any).experiment_code, mode)),
    0
  );

  await ExperimentCounterModel.findOneAndUpdate(
    { type: mode },
    { $max: { lastNumber }, $set: { updatedAt: new Date() } },
    { upsert: true, new: true }
  ).exec();

  for (const doc of existingCases) {
    if ((doc as any).experiment_code) continue;

    const experimentCode = await reserveExperimentCode(mode);
    await CaseModel.updateOne(
      {
        _id: doc._id,
        $or: [{ experiment_code: { $exists: false } }, { experiment_code: null }, { experiment_code: '' }]
      },
      { $set: { experiment_code: experimentCode } }
    ).exec();
  }
}

export async function reserveExperimentCode(mode: 'write' | 'scaffold'): Promise<string> {
  const counter = await ExperimentCounterModel.findOneAndUpdate(
    { type: mode },
    {
      $inc: { lastNumber: 1 },
      $set: { updatedAt: new Date() }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).exec();

  if (!counter) {
    throw new Error('Failed to reserve experiment code.');
  }

  return formatExperimentCode(mode, counter.lastNumber);
}

export async function advanceExperimentCounterForCode(
  mode: 'write' | 'scaffold',
  experimentCode: string
): Promise<void> {
  const number = parseExperimentNumber(experimentCode, mode);
  if (number <= 0) return;

  await ExperimentCounterModel.findOneAndUpdate(
    { type: mode },
    {
      $max: { lastNumber: number },
      $set: { updatedAt: new Date() }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).exec();
}

async function migrateExperimentCodes(): Promise<void> {
  await migrateExperimentCodesForMode('write');
  await migrateExperimentCodesForMode('scaffold');
  await CaseModel.syncIndexes();
  await StudyWriteCaseModel.syncIndexes();
  await ExperimentCounterModel.syncIndexes();
}

export async function initDatabase(): Promise<void> {
  try {
    await mongoose.connect(MONGODB_URI);
    // 배포용 설정(.env.deploy)은 EXPECT_DB_NAME 을 준다. 설정 파일이 잘못 읽혀 연구 DB 에 붙으면 여기서 멈춘다.
    const databaseName = mongoose.connection.db?.databaseName || '';
    const expected = String(process.env.EXPECT_DB_NAME || '').trim();
    if (expected && databaseName !== expected) {
      await mongoose.disconnect();
      throw new Error(`EXPECT_DB_NAME 은 "${expected}" 인데 "${databaseName}" 데이터베이스에 연결됐습니다. MONGODB_URI 를 확인하세요.`);
    }
    await migrateExperimentCodes();
    console.log(`MongoDB connected successfully (database: ${databaseName})`);
  } catch (error) {
    console.error('MongoDB connection error:', error);
    throw error;
  }
}

export async function getDatabase(): Promise<typeof mongoose> {
  if (mongoose.connection.readyState === 1) {
    return mongoose;
  }
  await initDatabase();
  return mongoose;
}
