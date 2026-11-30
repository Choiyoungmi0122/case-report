import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { caseApi, Case } from '../services/api';
import AccountBar from '../components/AccountBar';
import './CaseListPage.css';

function CaseListPage() {
  const navigate = useNavigate();
  const [cases, setCases] = useState<Case[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadCases();
  }, []);

  const loadCases = async () => {
    try {
      setLoading(true);
      setError(null);
      // 로그인한 회원 자신의 사례만
      const data = await caseApi.getAllCases(undefined, 'mine');
      setCases(data.cases);
    } catch (err: any) {
      setError(err.message || '케이스를 불러오는 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleString('ko-KR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const handleCaseClick = (case_: Case) => {
    navigate(case_.mode === 'scaffold' ? `/scaffold/cases/${case_.id}` : `/cases/${case_.id}`);
  };

  if (loading) {
    return (
      <div className="case-list-page">
        <div className="container">
          <div className="loading">로딩 중...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="case-list-page">
      <div className="container">
        <AccountBar />
        <div className="header">
          <h1>내 사례</h1>
          <button onClick={() => navigate('/')} className="btn-back">
            ← 첫 페이지로
          </button>
        </div>

        {error && <div className="error-message">{error}</div>}

        {cases.length === 0 ? (
          <div className="empty-state">
            <p>아직 만든 사례가 없습니다.</p>
            <button onClick={() => navigate('/write')} className="btn-primary">
              Write 시작
            </button>
          </div>
        ) : (
          <div className="cases-list">
            {cases.map((case_) => (
              <div
                key={case_.id}
                className="case-card"
                onClick={() => handleCaseClick(case_)}
              >
                <div className="case-header">
                  <h3>{case_.title || '제목 없음'}</h3>
                  <span className="case-date">{formatDate(case_.createdAt)}</span>
                </div>
                <div className="case-info">
                  <span className="info-item">{case_.mode === 'scaffold' ? 'Scaffold' : 'Write'}</span>
                  <span className="info-item">
                    방문 횟수: {case_.visits.length}회
                  </span>
                  <span className="info-item">
                    {(case_ as any).finalDraft
                      ? '최종 원고 있음'
                      : (case_ as any).sectionStates?.length || (case_ as any).sectionDrafts?.length
                        ? '분석됨'
                        : '분석 전'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default CaseListPage;
