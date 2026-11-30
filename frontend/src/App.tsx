import type { ReactElement } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import CaseInputPage from './pages/CaseInputPage';
import CaseOverviewPage from './pages/CaseOverviewPage';
import SectionDetailPage from './pages/SectionDetailPage';
import ManuscriptPage from './pages/ManuscriptPage';
import ManuscriptReviewImportPage from './pages/ManuscriptReviewImportPage';
import ManuscriptReviewResultPage from './pages/ManuscriptReviewResultPage';
import ModeSelectPage from './pages/ModeSelectPage';
import ScaffoldEntryPage from './pages/ScaffoldEntryPage';
import ScaffoldOverviewPage from './pages/ScaffoldOverviewPage';
import ScaffoldSectionPage from './pages/ScaffoldSectionPage';
import ScaffoldSummaryPage from './pages/ScaffoldSummaryPage';
import StudyEntryPage from './pages/StudyEntryPage';
import ResearchHistoryPage from './pages/ResearchHistoryPage';
import StudyWriteInterviewPage from './pages/StudyWriteInterviewPage';
import StudyWriteDraftPage from './pages/StudyWriteDraftPage';
import StudyWriteFinalPage from './pages/StudyWriteFinalPage';
import ReadOnlyViewGuard from './components/ReadOnlyViewGuard';
import CaseListPage from './pages/CaseListPage';
import LoginPage from './pages/LoginPage';
import SignupPage from './pages/SignupPage';
import PasswordResetPage from './pages/PasswordResetPage';
import AdminPage from './pages/AdminPage';
import { AuthProvider, RequireAuth } from './auth/AuthContext';

/** 실험 화면: 관리자만 */
const study = (element: ReactElement) => <RequireAuth adminOnly>{element}</RequireAuth>;

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
      <ReadOnlyViewGuard />
      {/*
        로그인(2026-11-30): 일반 Write·일반 Scaffold·원고 리뷰를 시작하는 화면은 로그인한 회원만 연다.
        실험 화면(/study/*, /research/history)은 관리자만 연다. 실험은 연구자가 관리자로 로그인해 둔
        브라우저에서 진행한다.
        사례 화면(/cases/:id 등)은 여기서 막지 않는다. 서버가 401/403 을 내고(주인 있는 사례는 주인·관리자,
        주인 없는 사례는 관리자만), 401 이면 api 계층이 로그인 화면으로 보낸다.
      */}
      <Routes>
        <Route path="/" element={<ModeSelectPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/reset-password" element={<PasswordResetPage />} />
        <Route path="/admin" element={<RequireAuth adminOnly><AdminPage /></RequireAuth>} />
        <Route path="/cases" element={<RequireAuth><CaseListPage /></RequireAuth>} />
        <Route path="/write" element={<RequireAuth><CaseInputPage mode="write" /></RequireAuth>} />
        {/* 일반 Write 의 질의응답 흐름. 화면은 실험용 Write 와 같은 파일이고, 주소로 어느 쪽인지 정한다(utils/writeFlow.ts) */}
        <Route path="/write/cases/:caseId/interview" element={<RequireAuth><StudyWriteInterviewPage /></RequireAuth>} />
        <Route path="/write/cases/:caseId/draft" element={<RequireAuth><StudyWriteDraftPage /></RequireAuth>} />
        <Route path="/write/cases/:caseId/final" element={<RequireAuth><StudyWriteFinalPage /></RequireAuth>} />
        <Route path="/scaffold" element={<RequireAuth><ScaffoldEntryPage /></RequireAuth>} />
        <Route path="/study/write" element={study(<StudyEntryPage mode="write" />)} />
        <Route path="/study/scaffold" element={study(<StudyEntryPage mode="scaffold" />)} />
        <Route path="/study/scaffold-v2" element={study(<StudyEntryPage mode="scaffold" scaffoldVersion="v2" />)} />
        <Route path="/study/write/input" element={study(<CaseInputPage mode="write" />)} />
        <Route path="/study/scaffold/input" element={study(<CaseInputPage mode="scaffold" />)} />
        <Route path="/study/scaffold-v2/input" element={study(<CaseInputPage mode="scaffold" scaffoldVersion="v2" />)} />
        <Route path="/study/write/cases/:caseId" element={study(<CaseOverviewPage studyMode />)} />
        <Route path="/study/write/cases/:caseId/interview" element={study(<StudyWriteInterviewPage />)} />
        <Route path="/study/write/cases/:caseId/draft" element={study(<StudyWriteDraftPage />)} />
        <Route path="/study/write/cases/:caseId/final" element={study(<StudyWriteFinalPage />)} />
        <Route path="/study/write/cases/:caseId/sections/:sectionId" element={study(<SectionDetailPage studyMode />)} />
        <Route path="/study/write/cases/:caseId/manuscript" element={study(<ManuscriptPage studyMode />)} />
        <Route path="/study/scaffold/cases/:caseId" element={study(<ScaffoldOverviewPage studyMode />)} />
        <Route
          path="/study/scaffold/cases/:caseId/sections/:sectionId"
          element={study(<ScaffoldSectionPage />)}
        />
        <Route path="/study/scaffold/cases/:caseId/summary" element={study(<ScaffoldSummaryPage studyMode />)} />
        <Route path="/research/history" element={study(<ResearchHistoryPage />)} />
        <Route path="/scaffold/cases/:caseId" element={<ScaffoldOverviewPage />} />
        <Route path="/scaffold/cases/:caseId/sections/:sectionId" element={<ScaffoldSectionPage />} />
        <Route path="/scaffold/cases/:caseId/summary" element={<ScaffoldSummaryPage />} />
        <Route path="/manuscript-review" element={<RequireAuth><ManuscriptReviewImportPage /></RequireAuth>} />
        <Route path="/manuscript-review/:reviewId" element={<RequireAuth><ManuscriptReviewResultPage /></RequireAuth>} />
        <Route path="/cases/:caseId" element={<CaseOverviewPage />} />
        <Route path="/cases/:caseId/sections/:sectionId" element={<SectionDetailPage />} />
        <Route path="/cases/:caseId/manuscript" element={<ManuscriptPage />} />
      </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
