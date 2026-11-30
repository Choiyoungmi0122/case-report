import express, { Request, Response } from 'express';
import { hashPassword, newEmailCode, newId, sha256, verifyPassword } from '../auth/crypto';
import {
  MailNotConfiguredError,
  buildApprovalRequestMail,
  buildCodeMail,
  sendMail
} from '../auth/mailer';
import { EmailCodeModel, EmailCodePurpose, UserModel } from '../auth/models';
import { tooManyAttempts } from '../auth/rateLimit';
import { endAllSessionsOf, endSession, getAuthUser, startSession, toAuthUser } from '../auth/session';

/**
 * 회원가입·로그인 (2026-11-30).
 *
 * 가입 흐름: 가입 정보 입력 → 이메일로 6자리 코드 → 코드 확인(이메일 인증) → 관리자 승인 → 로그인.
 * 승인 전에는 로그인되지 않는다.
 */
const router = express.Router();

const CODE_MINUTES = 10;
const CODE_MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60_000;
const FIFTEEN_MINUTES = 15 * 60_000;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function normalizeEmail(value: unknown): string {
  return String(value || '').trim().toLowerCase();
}

function cleanText(value: unknown, max: number): string {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function validatePassword(password: unknown): string | null {
  const text = typeof password === 'string' ? password : '';
  if (text.length < 8) return '비밀번호는 8자 이상이어야 합니다.';
  if (text.length > 200) return '비밀번호가 너무 깁니다.';
  return null;
}

function validateSignup(body: any): { error: string } | { value: {
  name: string; phone: string; affiliation: string; email: string; password: string;
} } {
  const name = cleanText(body?.name, 50);
  const phone = cleanText(body?.phone, 30);
  const affiliation = cleanText(body?.affiliation, 100);
  const email = normalizeEmail(body?.email);
  const password = typeof body?.password === 'string' ? body.password : '';

  if (!name) return { error: '이름을 입력해 주세요.' };
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 13 || !/^[\d\-+() ]+$/.test(phone)) {
    return { error: '전화번호를 확인해 주세요. (예: 010-1234-5678)' };
  }
  if (!affiliation) return { error: '소속(대학)을 입력해 주세요.' };
  if (!EMAIL_PATTERN.test(email) || email.length > 200) return { error: '이메일 주소를 확인해 주세요.' };
  const passwordError = validatePassword(password);
  if (passwordError) return { error: passwordError };
  if (body?.consent !== true) {
    return { error: '관리자 열람 안내에 동의해야 가입할 수 있습니다.' };
  }
  return { value: { name, phone, affiliation, email, password } };
}

/** 코드를 새로 만들어 저장하고 메일로 보낸다. 직전 발송 후 1분이 안 됐으면 남은 초를 돌려준다. */
async function issueCode(email: string, purpose: EmailCodePurpose): Promise<{ waitSeconds: number } | null> {
  const existing: any = await EmailCodeModel.findOne({ email, purpose }).lean().exec();
  if (existing) {
    const elapsed = Date.now() - new Date(existing.lastSentAt).getTime();
    if (elapsed < RESEND_COOLDOWN_MS) return { waitSeconds: Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000) };
  }
  const code = newEmailCode();
  await EmailCodeModel.findOneAndUpdate(
    { email, purpose },
    {
      $set: {
        codeHash: sha256(`${purpose}:${email}:${code}`),
        attempts: 0,
        lastSentAt: new Date(),
        expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000)
      }
    },
    { upsert: true }
  ).exec();
  await sendMail({ to: email, ...buildCodeMail(purpose, code, CODE_MINUTES) });
  return null;
}

type CodeCheck = 'ok' | 'missing' | 'expired' | 'locked' | 'wrong';

async function checkCode(email: string, purpose: EmailCodePurpose, code: unknown): Promise<CodeCheck> {
  const record: any = await EmailCodeModel.findOne({ email, purpose }).lean().exec();
  if (!record) return 'missing';
  if (new Date(record.expiresAt).getTime() < Date.now()) return 'expired';
  if (record.attempts >= CODE_MAX_ATTEMPTS) return 'locked';
  const normalized = String(code || '').replace(/\D/g, '');
  if (normalized.length !== 6 || sha256(`${purpose}:${email}:${normalized}`) !== record.codeHash) {
    await EmailCodeModel.updateOne({ email, purpose }, { $inc: { attempts: 1 } }).exec();
    return 'wrong';
  }
  await EmailCodeModel.deleteOne({ email, purpose }).exec();
  return 'ok';
}

const CODE_ERRORS: Record<Exclude<CodeCheck, 'ok'>, string> = {
  missing: '인증 코드를 먼저 요청해 주세요.',
  expired: '인증 코드가 만료되었습니다. 코드를 다시 받아 주세요.',
  locked: '코드를 여러 번 잘못 입력했습니다. 코드를 다시 받아 주세요.',
  wrong: '인증 코드가 맞지 않습니다.'
};

function handleMailError(error: any, res: Response): boolean {
  if (error instanceof MailNotConfiguredError) {
    res.status(503).json({ error: error.message });
    return true;
  }
  // nodemailer 가 내는 발송 실패(로그인 실패, 연결 실패, 받는 주소 거부)
  if (['EAUTH', 'ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'EENVELOPE', 'EDNS'].includes(String(error?.code || ''))) {
    console.error('[auth] 메일 발송 실패:', error?.code, error?.message);
    res.status(502).json({ error: '인증 메일을 보내지 못했습니다. 이메일 주소를 확인하고 잠시 뒤에 다시 시도해 주세요.' });
    return true;
  }
  return false;
}

async function notifyAdminsOfPendingUser(user: { name: string; affiliation: string; email: string }) {
  try {
    const admins: any[] = await UserModel.find({ role: 'admin', status: 'approved' }, { email: 1 }).lean().exec();
    await Promise.all(
      admins.map((admin) => sendMail({ to: admin.email, ...buildApprovalRequestMail(user) }))
    );
  } catch (error) {
    // 알림이 실패해도 가입 절차는 끝난 것이다. 관리자 화면에는 그대로 보인다.
    console.warn('[auth] 관리자 알림 메일 실패:', (error as Error).message);
  }
}

router.get('/me', (req: Request, res: Response) => {
  res.json({ user: getAuthUser(req) });
});

router.post('/signup', async (req: Request, res: Response) => {
  try {
    const checked = validateSignup(req.body);
    if ('error' in checked) return res.status(400).json({ error: checked.error });
    const { name, phone, affiliation, email, password } = checked.value;

    if (tooManyAttempts(`signup:${email}`, 5, FIFTEEN_MINUTES)) {
      return res.status(429).json({ error: '요청이 너무 많습니다. 잠시 뒤에 다시 시도해 주세요.' });
    }

    const existing: any = await UserModel.findOne({ email }).lean().exec();
    if (existing && existing.status !== 'pending_email') {
      return res.status(409).json({ error: '이미 가입된 이메일입니다. 로그인해 주세요.' });
    }

    const passwordHash = await hashPassword(password);
    if (existing) {
      // 이메일 인증을 끝내지 않은 가입은 새 정보로 덮어쓴다.
      await UserModel.updateOne(
        { email },
        { $set: { name, phone, affiliation, passwordHash, consentAt: new Date(), createdAt: new Date() } }
      ).exec();
    } else {
      await UserModel.create({
        id: newId('user'),
        email,
        name,
        phone,
        affiliation,
        passwordHash,
        status: 'pending_email',
        role: 'user',
        consentAt: new Date(),
        createdAt: new Date()
      });
    }

    const wait = await issueCode(email, 'signup');
    res.json({ email, codeMinutes: CODE_MINUTES, waitSeconds: wait?.waitSeconds || 0 });
  } catch (error: any) {
    if (handleMailError(error, res)) return;
    console.error('Error in signup:', error);
    res.status(500).json({ error: '가입 처리 중 오류가 발생했습니다.' });
  }
});

router.post('/resend-code', async (req: Request, res: Response) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const user: any = await UserModel.findOne({ email }).lean().exec();
    if (!user || user.status !== 'pending_email') {
      return res.status(400).json({ error: '인증을 기다리는 가입 정보가 없습니다. 가입부터 다시 해 주세요.' });
    }
    const wait = await issueCode(email, 'signup');
    if (wait) return res.status(429).json({ error: `${wait.waitSeconds}초 뒤에 다시 받을 수 있습니다.`, waitSeconds: wait.waitSeconds });
    res.json({ email, codeMinutes: CODE_MINUTES });
  } catch (error: any) {
    if (handleMailError(error, res)) return;
    console.error('Error in resend-code:', error);
    res.status(500).json({ error: '코드를 다시 보내지 못했습니다.' });
  }
});

router.post('/verify-email', async (req: Request, res: Response) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const user: any = await UserModel.findOne({ email }).lean().exec();
    if (!user || user.status !== 'pending_email') {
      return res.status(400).json({ error: '인증을 기다리는 가입 정보가 없습니다.' });
    }
    const result = await checkCode(email, 'signup', req.body?.code);
    if (result !== 'ok') return res.status(400).json({ error: CODE_ERRORS[result] });

    await UserModel.updateOne(
      { email },
      { $set: { status: 'pending_approval', emailVerifiedAt: new Date() } }
    ).exec();
    void notifyAdminsOfPendingUser(user);
    res.json({ status: 'pending_approval' });
  } catch (error: any) {
    console.error('Error in verify-email:', error);
    res.status(500).json({ error: '이메일 인증 중 오류가 발생했습니다.' });
  }
});

router.post('/login', async (req: Request, res: Response) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) return res.status(400).json({ error: '이메일과 비밀번호를 입력해 주세요.' });

    if (tooManyAttempts(`login:${email}`, 10, FIFTEEN_MINUTES)) {
      return res.status(429).json({ error: '로그인 시도가 너무 많습니다. 15분 뒤에 다시 시도해 주세요.' });
    }

    const user: any = await UserModel.findOne({ email }).lean().exec();
    const passwordOk = user ? await verifyPassword(password, user.passwordHash) : false;
    if (!user || !passwordOk) {
      return res.status(401).json({ error: '이메일 또는 비밀번호가 맞지 않습니다.', code: 'BAD_CREDENTIALS' });
    }
    if (user.status === 'pending_email') {
      return res.status(403).json({ error: '이메일 인증을 먼저 마쳐 주세요.', code: 'EMAIL_NOT_VERIFIED', email });
    }
    if (user.status === 'pending_approval') {
      return res.status(403).json({ error: '관리자 승인을 기다리고 있습니다. 승인되면 로그인할 수 있습니다.', code: 'PENDING_APPROVAL' });
    }
    if (user.status !== 'approved') {
      return res.status(403).json({ error: '사용이 승인되지 않은 계정입니다. 관리자에게 문의해 주세요.', code: 'REJECTED' });
    }

    await startSession(req, res, user.id);
    await UserModel.updateOne({ id: user.id }, { $set: { lastLoginAt: new Date() } }).exec();
    res.json({ user: toAuthUser(user) });
  } catch (error: any) {
    console.error('Error in login:', error);
    res.status(500).json({ error: '로그인 중 오류가 발생했습니다.' });
  }
});

router.post('/logout', async (req: Request, res: Response) => {
  try {
    await endSession(req, res);
    res.json({ success: true });
  } catch (error: any) {
    console.error('Error in logout:', error);
    res.status(500).json({ error: '로그아웃 중 오류가 발생했습니다.' });
  }
});

// 비밀번호 재설정: 가입한 이메일로 코드를 보내고, 코드와 새 비밀번호를 받는다.
// 가입 여부를 드러내지 않도록, 없는 이메일에도 같은 응답을 준다.
router.post('/password-reset/request', async (req: Request, res: Response) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (!EMAIL_PATTERN.test(email)) return res.status(400).json({ error: '이메일 주소를 확인해 주세요.' });
    if (tooManyAttempts(`reset:${email}`, 5, FIFTEEN_MINUTES)) {
      return res.status(429).json({ error: '요청이 너무 많습니다. 잠시 뒤에 다시 시도해 주세요.' });
    }
    const user: any = await UserModel.findOne({ email }).lean().exec();
    if (user && user.status !== 'pending_email') await issueCode(email, 'reset');
    res.json({ email, codeMinutes: CODE_MINUTES });
  } catch (error: any) {
    if (handleMailError(error, res)) return;
    console.error('Error in password-reset request:', error);
    res.status(500).json({ error: '재설정 코드를 보내지 못했습니다.' });
  }
});

router.post('/password-reset/confirm', async (req: Request, res: Response) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const passwordError = validatePassword(req.body?.password);
    if (passwordError) return res.status(400).json({ error: passwordError });

    const user: any = await UserModel.findOne({ email }).lean().exec();
    const result = user ? await checkCode(email, 'reset', req.body?.code) : 'missing';
    if (result !== 'ok') return res.status(400).json({ error: CODE_ERRORS[result] });

    await UserModel.updateOne({ email }, { $set: { passwordHash: await hashPassword(req.body.password) } }).exec();
    await endAllSessionsOf(user.id);
    res.json({ success: true });
  } catch (error: any) {
    console.error('Error in password-reset confirm:', error);
    res.status(500).json({ error: '비밀번호를 바꾸지 못했습니다.' });
  }
});

export default router;
