import mongoose from 'mongoose';

/**
 * 회원·로그인 세션·이메일 인증 코드 (2026-11-30).
 *
 * 사례(cases)와 따로 둔다. 사례에는 ownerId 하나만 붙는다(db/schema.ts).
 * 비밀번호·세션 토큰·인증 코드는 원문을 저장하지 않고 해시만 둔다.
 */

export type UserStatus = 'pending_email' | 'pending_approval' | 'approved' | 'rejected';
export type UserRole = 'user' | 'admin';
export type EmailCodePurpose = 'signup' | 'reset';

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  phone: string;
  affiliation: string;
  passwordHash: string;
  status: UserStatus;
  role: UserRole;
  consentAt?: Date | null;
  createdAt: Date;
  emailVerifiedAt?: Date | null;
  approvedAt?: Date | null;
  approvedBy?: string | null;
  rejectedAt?: Date | null;
  lastLoginAt?: Date | null;
}

const UserSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true },
    email: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    phone: { type: String, required: true },
    affiliation: { type: String, required: true },
    passwordHash: { type: String, required: true },
    status: {
      type: String,
      enum: ['pending_email', 'pending_approval', 'approved', 'rejected'],
      required: true,
      default: 'pending_email'
    },
    role: { type: String, enum: ['user', 'admin'], required: true, default: 'user' },
    // 가입할 때 "관리자가 내 기록·원고·질의응답을 볼 수 있다"에 동의한 시각
    consentAt: { type: Date, default: null },
    createdAt: { type: Date, required: true, default: Date.now },
    emailVerifiedAt: { type: Date, default: null },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: String, default: null },
    rejectedAt: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null }
  },
  { collection: 'users' }
);

const AuthSessionSchema = new mongoose.Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    userId: { type: String, required: true, index: true },
    createdAt: { type: Date, required: true, default: Date.now },
    // 만료된 세션은 MongoDB 가 지운다
    expiresAt: { type: Date, required: true, index: { expires: 0 } }
  },
  { collection: 'auth_sessions' }
);

const EmailCodeSchema = new mongoose.Schema(
  {
    email: { type: String, required: true },
    purpose: { type: String, enum: ['signup', 'reset'], required: true },
    codeHash: { type: String, required: true },
    attempts: { type: Number, required: true, default: 0 },
    lastSentAt: { type: Date, required: true, default: Date.now },
    expiresAt: { type: Date, required: true, index: { expires: 0 } }
  },
  { collection: 'auth_email_codes' }
);
EmailCodeSchema.index({ email: 1, purpose: 1 }, { unique: true });

export const UserModel = mongoose.model('User', UserSchema);
export const AuthSessionModel = mongoose.model('AuthSession', AuthSessionSchema);
export const EmailCodeModel = mongoose.model('EmailCode', EmailCodeSchema);
