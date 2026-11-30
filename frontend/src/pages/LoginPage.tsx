import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { authApi } from '../services/api';
import './AuthPages.css';

/** 로그인 뒤 돌아갈 곳. 이 사이트 안의 경로만 받는다(다른 사이트로 보내는 주소는 버린다). */
function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/login')) return '/';
  return value;
}

export default function LoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { setUser } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [needsVerification, setNeedsVerification] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const next = safeNext(searchParams.get('next'));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setNeedsVerification(false);
    setSubmitting(true);
    try {
      const user = await authApi.login(email.trim(), password);
      setUser(user);
      navigate(next, { replace: true });
    } catch (nextError: any) {
      setError(nextError.message || '로그인하지 못했습니다.');
      setNeedsVerification(nextError.code === 'EMAIL_NOT_VERIFIED');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <h1>로그인</h1>
        <p className="auth-lead">증례보고 작성 도구는 가입이 승인된 회원만 쓸 수 있습니다.</p>
        <form className="auth-form" onSubmit={handleSubmit}>
          <label className="auth-field">
            이메일
            <input
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <label className="auth-field">
            비밀번호
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          {error ? (
            <div className="auth-error" role="alert">
              {error}
              {needsVerification ? (
                <>
                  {' '}
                  <Link to={`/signup?verify=${encodeURIComponent(email.trim())}`}>인증 코드 입력하러 가기</Link>
                </>
              ) : null}
            </div>
          ) : null}
          <button type="submit" className="auth-submit" disabled={submitting}>
            {submitting ? '로그인하는 중…' : '로그인'}
          </button>
        </form>
        <div className="auth-links">
          <Link to="/signup">회원가입</Link>
          <Link to="/reset-password">비밀번호를 잊었습니다</Link>
          <Link to="/">첫 화면으로</Link>
        </div>
      </div>
    </div>
  );
}
