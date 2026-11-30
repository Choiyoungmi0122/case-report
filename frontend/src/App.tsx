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

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
      <ReadOnlyViewGuard />
      {/*
        로그인(2026-11-30): 일반 Write·일반 Scaffold·원고 리뷰를 시작하는 화면은 로그인한 회원만 연다.
        실험 화면(/study/*, /research/history)은 전처럼 로그인 없이 연다.
        사례 화면(/cases/:id 등)은 여기서 막지 않는다. 주인 있는 사례는 서버가 401/403 을 내고,
        401 이면 api 계층이 로그인 화면으로 보낸다(실험 사례는 주인이 없어 그대로 열린다).
      */}
      <Routes>
        <Route path="/" element={<ModeSelectPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/reset-password" element={<PasswordResetPage />} />
        <Route path="/admin" element={<RequireAuth adminOnly><AdminPage /></RequireAuth>} />
        <Route path="/cases" element={<RequireAuth><CaseListPage /></RequireAuth>} />
        <Route path="/write" element={<RequireAuth><CaseInputPage mode="write" /></RequireAuth>} />
        <Route path="/scaffold" element={<RequireAuth><ScaffoldEntryPage /></RequireAuth>} />
        <Route path="/study/write" element={<StudyEntryPage mode="write" />} />
        <Route path="/study/scaffold" element={<StudyEntryPage mode="scaffold" />} />
        <Route path="/study/scaffold-v2" element={<StudyEntryPage mode="scaffold" scaffoldVersion="v2" />} />
        <Route path="/study/write/input" element={<CaseInputPage mode="write" />} />
        <Route path="/study/scaffold/input" element={<CaseInputPage mode="scaffold" />} />
        <Route path="/study/scaffold-v2/input" element={<CaseInputPage mode="scaffold" scaffoldVersion="v2" />} />
        <Route path="/study/write/cases/:caseId" element={<CaseOverviewPage studyMode />} />
        <Route path="/study/write/cases/:caseId/interview" element={<StudyWriteInterviewPage />} />
        <Route path="/study/write/cases/:caseId/draft" element={<StudyWriteDraftPage />} />
        <Route path="/study/write/cases/:caseId/final" element={<StudyWriteFinalPage />} />
        <Route path="/study/write/cases/:caseId/sections/:sectionId" element={<SectionDetailPage studyMode />} />
        <Route path="/study/write/cases/:caseId/manuscript" element={<ManuscriptPage studyMode />} />
        <Route path="/study/scaffold/cases/:caseId" element={<ScaffoldOverviewPage studyMode />} />
        <Route
          path="/study/scaffold/cases/:caseId/sections/:sectionId"
          element={<ScaffoldSectionPage />}
        />
        <Route path="/study/scaffold/cases/:caseId/summary" element={<ScaffoldSummaryPage studyMode />} />
        <Route path="/research/history" element={<ResearchHistoryPage />} />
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
