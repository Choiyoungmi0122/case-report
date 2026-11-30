import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { authApi } from '../services/api';
import './AuthPages.css';

/** 비밀번호 재설정: 가입한 이메일로 코드를 받고, 코드와 새 비밀번호를 입력한다. */
export default function PasswordResetPage() {
  const [step, setStep] = useState<'email' | 'code' | 'done'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [passwordAgain, setPasswordAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleRequest = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await authApi.requestPasswordReset(email.trim());
      setStep('code');
    } catch (nextError: any) {
      setError(nextError.message || '코드를 보내지 못했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirm = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (password !== passwordAgain) {
      setError('두 비밀번호가 다릅니다.');
      return;
    }
    setSubmitting(true);
    try {
      await authApi.confirmPasswordReset(email.trim(), code.trim(), password);
      setStep('done');
    } catch (nextError: any) {
      setError(nextError.message || '비밀번호를 바꾸지 못했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <h1>비밀번호 재설정</h1>

        {step === 'email' ? (
          <form className="auth-form" onSubmit={handleRequest}>
            <p className="auth-lead" style={{ margin: 0 }}>가입한 이메일로 재설정 코드를 보냅니다.</p>
            <label className="auth-field">
              이메일
              <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required />
            </label>
            {error ? (
              <div className="auth-error" role="alert">
                {error}
              </div>
            ) : null}
            <button type="submit" className="auth-submit" disabled={submitting}>
              {submitting ? '보내는 중…' : '재설정 코드 받기'}
            </button>
          </form>
        ) : null}

        {step === 'code' ? (
          <form className="auth-form" onSubmit={handleConfirm}>
            <p className="auth-lead" style={{ margin: 0 }}>
              <strong>{email}</strong> 이 가입된 주소라면 6자리 코드를 보냈습니다. 코드와 새 비밀번호를 입력해 주세요.
            </p>
            <div className="auth-spam-tip">
              <strong>메일이 보이지 않으면 스팸함을 확인해 주세요.</strong>
              <span>제목은 "[증례보고 작성 도구] 비밀번호 재설정 코드"로 시작합니다.</span>
            </div>
            <label className="auth-field">
              재설정 코드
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
            <label className="auth-field">
              새 비밀번호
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
              새 비밀번호 다시 입력
              <input
                type="password"
                value={passwordAgain}
                onChange={(event) => setPasswordAgain(event.target.value)}
                autoComplete="new-password"
                minLength={8}
                required
              />
            </label>
            {error ? (
              <div className="auth-error" role="alert">
                {error}
              </div>
            ) : null}
            <button type="submit" className="auth-submit" disabled={submitting || code.length !== 6}>
              {submitting ? '바꾸는 중…' : '비밀번호 바꾸기'}
            </button>
          </form>
        ) : null}

        {step === 'done' ? (
          <div className="auth-form">
            <div className="auth-notice">비밀번호를 바꿨습니다. 새 비밀번호로 로그인해 주세요.</div>
            <Link to="/login" className="auth-secondary" style={{ textAlign: 'center', textDecoration: 'none' }}>
              로그인 화면으로
            </Link>
          </div>
        ) : null}

        <div className="auth-links">
          <Link to="/login">로그인</Link>
          <Link to="/">첫 화면으로</Link>
        </div>
      </div>
    </div>
  );
}
