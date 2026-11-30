import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import './AccountBar.css';

/** 화면 위쪽의 계정 줄: 로그인 전에는 로그인·회원가입, 뒤에는 이름·내 사례·(관리자)·로그아웃. */
export default function AccountBar() {
  const navigate = useNavigate();
  const { user, loading, logout } = useAuth();

  if (loading) return <div className="account-bar" aria-hidden="true" />;

  if (!user) {
    return (
      <div className="account-bar">
        <button type="button" className="account-bar-link" onClick={() => navigate('/login')}>
          로그인
        </button>
        <button type="button" className="account-bar-primary" onClick={() => navigate('/signup')}>
          회원가입
        </button>
      </div>
    );
  }

  return (
    <div className="account-bar">
      <span className="account-bar-name">
        {user.name}
        {user.role === 'admin' ? <span className="account-bar-badge">관리자</span> : null}
      </span>
      <button type="button" className="account-bar-link" onClick={() => navigate('/cases')}>
        내 사례
      </button>
      {user.role === 'admin' ? (
        <button type="button" className="account-bar-link" onClick={() => navigate('/admin')}>
          회원 관리
        </button>
      ) : null}
      <button
        type="button"
        className="account-bar-link"
        onClick={async () => {
          await logout();
          navigate('/');
        }}
      >
        로그아웃
      </button>
    </div>
  );
}
