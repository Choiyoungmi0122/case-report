import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { authApi, AuthUser } from '../services/api';

/**
 * 로그인 상태. 세션은 서버가 준 httpOnly 쿠키에 있고, 화면은 /auth/me 로 누구인지만 묻는다.
 * 실험 화면(/study/*, /research/history)은 관리자만 연다(App.tsx).
 */
interface AuthState {
  user: AuthUser | null;
  /** 처음 /auth/me 를 기다리는 동안 true */
  loading: boolean;
  setUser: (user: AuthUser | null) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState>({
  user: null,
  loading: true,
  setUser: () => undefined,
  logout: async () => undefined
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    authApi
      .me()
      .then((nextUser) => {
        if (!cancelled) setUser(nextUser);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo(() => ({ user, loading, setUser, logout }), [user, loading, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}

/** 로그인한 회원만 볼 수 있는 화면을 감싼다. adminOnly 면 관리자만. */
export function RequireAuth({ children, adminOnly = false }: { children: ReactNode; adminOnly?: boolean }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return <div style={{ padding: 40, textAlign: 'center', color: '#4b5563' }}>확인하는 중…</div>;
  }
  if (!user) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  if (adminOnly && user.role !== 'admin') {
    return (
      <div style={{ padding: 40, textAlign: 'center', color: '#4b5563' }}>
        관리자만 볼 수 있는 화면입니다. <a href="/">첫 화면으로</a>
      </div>
    );
  }
  return <>{children}</>;
}
