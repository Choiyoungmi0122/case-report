import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { authApi } from '../services/api';
import './AuthPages.css';

type Step = 'form' | 'code' | 'done';

const STEP_LABELS: Array<{ id: Step; label: string }> = [
  { id: 'form', label: '1. 정보 입력' },
  { id: 'code', label: '2. 이메일 인증' },
  { id: 'done', label: '3. 승인 대기' }
];

/**
 * 회원가입: 정보 입력 → 이메일로 받은 6자리 코드 입력 → 관리자 승인 대기.
 * /signup?verify=<이메일> 로 들어오면 코드 입력 단계부터 연다(가입만 하고 인증을 안 끝낸 경우).
 */
export default function SignupPage() {
  const [searchParams] = useSearchParams();
  const verifyEmail = searchParams.get('verify') || '';
  const [step, setStep] = useState<Step>(verifyEmail ? 'code' : 'form');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [affiliation, setAffiliation] = useState('');
  const [email, setEmail] = useState(verifyEmail);
  const [password, setPassword] = useState('');
  const [passwordAgain, setPasswordAgain] = useState('');
  const [consent, setConsent] = useState(false);
  const [code, setCode] = useState('');
  const [codeMinutes, setCodeMinutes] = useState(10);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resendWait, setResendWait] = useState(0);

  useEffect(() => {
    if (resendWait <= 0) return undefined;
    const timer = window.setTimeout(() => setResendWait((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendWait]);

  const handleSignup = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (password !== passwordAgain) {
      setError('두 비밀번호가 다릅니다.');
      return;
    }
    setSubmitting(true);
    try {
      const result = await authApi.signup({
        name: name.trim(),
        phone: phone.trim(),
        affiliation: affiliation.trim(),
        email: email.trim(),
        password,
        consent
      });
      setEmail(result.email);
      setCodeMinutes(result.codeMinutes);
      setResendWait(result.waitSeconds || 60);
      setNotice(
        result.waitSeconds
          ? '조금 전에 보낸 인증 코드가 있습니다. 그 메일의 코드를 입력해 주세요.'
          : `${result.email} 로 인증 코드를 보냈습니다.`
      );
      setStep('code');
    } catch (nextError: any) {
      setError(nextError.message || '가입하지 못했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerify = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await authApi.verifyEmail(email.trim(), code.trim());
      setStep('done');
    } catch (nextError: any) {
      setError(nextError.message || '인증하지 못했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    setError(null);
    setNotice(null);
    try {
      const result = await authApi.resendCode(email.trim());
      setCodeMinutes(result.codeMinutes);
      setResendWait(60);
      setCode('');
      setNotice('인증 코드를 다시 보냈습니다. 가장 최근에 받은 코드를 입력해 주세요.');
    } catch (nextError: any) {
      setError(nextError.message || '코드를 다시 보내지 못했습니다.');
    }
  };

  const currentIndex = STEP_LABELS.findIndex((item) => item.id === step);

  return (
    <div className="auth-page">
      <div className="auth-card">
        <h1>회원가입</h1>
        <ol className="auth-steps">
          {STEP_LABELS.map((item, index) => (
            <li key={item.id} className={index === currentIndex ? 'is-current' : index < currentIndex ? 'is-done' : ''}>
              {item.label}
            </li>
          ))}
        </ol>

        {step === 'form' ? (
          <form className="auth-form" onSubmit={handleSignup}>
            <label className="auth-field">
              이름
              <input value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" required maxLength={50} />
            </label>
            <label className="auth-field">
              전화번호
              <input
                type="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                autoComplete="tel"
                placeholder="010-1234-5678"
                required
              />
            </label>
            <label className="auth-field">
              소속(대학)
              <input
                value={affiliation}
                onChange={(event) => setAffiliation(event.target.value)}
                autoComplete="organization"
                placeholder="예: ○○대학교 한의과대학"
                required
                maxLength={100}
              />
            </label>
            <label className="auth-field">
              이메일
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
                required
              />
              <span className="auth-hint">이 주소로 인증 코드를 보냅니다. 로그인할 때도 씁니다.</span>
            </label>
            <label className="auth-field">
              비밀번호
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password"
                minLength={8}
                required
              />
              <span className="auth-hint">8자 이상</span>
            </label>
            <label className="auth-field">
              비밀번호 다시 입력
              <input
                type="password"
                value={passwordAgain}
                onChange={(event) => setPasswordAgain(event.target.value)}
                autoComplete="new-password"
                minLength={8}
                required
              />
            </label>
            <label className="auth-consent">
              <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
              <span>
                운영·연구 관리를 위해 <strong>관리자가 내가 입력한 방문 기록, 질의응답, 원고(Word)를 열람할 수 있음</strong>을
                확인했고 이에 동의합니다. 환자를 알아볼 수 있는 정보는 입력하기 전에 지워 주세요.
              </span>
            </label>
            {error ? (
              <div className="auth-error" role="alert">
                {error}
              </div>
            ) : null}
            <button type="submit" className="auth-submit" disabled={submitting || !consent}>
              {submitting ? '보내는 중…' : '인증 코드 받기'}
            </button>
          </form>
        ) : null}

        {step === 'code' ? (
          <form className="auth-form" onSubmit={handleVerify}>
            <p className="auth-lead" style={{ margin: 0 }}>
              <strong>{email}</strong> 로 보낸 6자리 코드를 입력해 주세요. 코드는 {codeMinutes}분 동안 쓸 수 있습니다.
            </p>
            <div className="auth-spam-tip">
              <strong>메일이 보이지 않으면 스팸함을 확인해 주세요.</strong>
              <span>
                제목은 "[증례보고 작성 도구] 회원가입 이메일 인증 코드"로 시작합니다. 스팸함에 있으면 "스팸 아님"으로
                표시해 두면 다음 메일(승인 안내)은 받은편지함으로 옵니다.
              </span>
            </div>
            <label className="auth-field">
              인증 코드
              <input
                className="auth-code-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
                required
              />
            </label>
            {notice ? <div className="auth-notice">{notice}</div> : null}
            {error ? (
              <div className="auth-error" role="alert">
                {error}
              </div>
            ) : null}
            <button type="submit" className="auth-submit" disabled={submitting || code.length !== 6}>
              {submitting ? '확인하는 중…' : '이메일 인증'}
            </button>
            <button type="button" className="auth-secondary" onClick={handleResend} disabled={resendWait > 0}>
              {resendWait > 0 ? `코드 다시 받기 (${resendWait}초 뒤)` : '코드 다시 받기'}
            </button>
          </form>
        ) : null}

        {step === 'done' ? (
          <div className="auth-form">
            <div className="auth-notice">
              이메일 인증이 끝났습니다. <strong>관리자가 가입을 승인하면</strong> 로그인할 수 있습니다. 승인되면 {email} 로
              알려 드립니다.
            </div>
            <Link to="/login" className="auth-secondary" style={{ textAlign: 'center', textDecoration: 'none' }}>
              로그인 화면으로
            </Link>
          </div>
        ) : null}

        <div className="auth-links">
          <Link to="/login">이미 가입했습니다</Link>
          <Link to="/">첫 화면으로</Link>
        </div>
      </div>
    </div>
  );
}
