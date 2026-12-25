import React, { useState, useEffect, useCallback } from 'react';
import FormFiller from './components/FormFiller';
import TeacherInbox from './components/TeacherInbox';
import DriveSettings from './components/DriveSettings';
import TemplateEditor from './components/TemplateEditor';
import SchoolHolidayManager from './components/SchoolHolidayManager';
import {
  Stamp,
  FileCheck,
  Inbox,
  Settings,
  Lock,
  Unlock,
  ShieldCheck,
  Calendar,
  Layers,
  HardDrive,
  LogOut
} from 'lucide-react';

const SESSION_PW_KEY = 'stamp_admin_session_pw_v2';
const API_BASE = import.meta.env.PROD ? '' : 'http://localhost:8000';

const FALLBACK_DEFAULT_HOLIDAYS = [
  { id: 'sh_20260501', date: '2026-05-01', name: '근로자의 날 / 개교기념일', type: '개교기념일', memo: '학교 지정 휴업일' },
  { id: 'sh_20260504', date: '2026-05-04', name: '어린이날 징검다리 재량휴업일', type: '재량휴업일', memo: '5/5 어린이날 연계 휴업' },
  { id: 'sh_20260605', date: '2026-06-05', name: '현충일 징검다리 재량휴업일', type: '재량휴업일', memo: '6/6 현충일 연계 휴업' },
  { id: 'sh_20261002', date: '2026-10-02', name: '개천절 징검다리 재량휴업일', type: '재량휴업일', memo: '10/3 개천절 연계 휴업' },
  { id: 'sh_20261119', date: '2026-11-19', name: '대학수학능력시험일', type: '수능일', memo: '수능 시험장 운영' }
];

function readInitialQueryParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    const id = params.get('id') || '';
    if (tab === 'teacher' || tab === 'admin' || tab === 'fill') {
      return { tab, id };
    }
    return { tab: 'fill', id: '' };
  } catch {
    return { tab: 'fill', id: '' };
  }
}

export default function App() {
  const initialQuery = readInitialQueryParams();
  const [activeTab, setActiveTab] = useState(initialQuery.tab); // 'fill' | 'teacher' | 'admin'
  const [adminSubTab, setAdminSubTab] = useState('drive'); // 'drive' | 'holidays' | 'templates'
  const [deepLinkSubmissionId, setDeepLinkSubmissionId] = useState(initialQuery.id);

  const [templates, setTemplates] = useState([]);
  const [schoolHolidays, setSchoolHolidays] = useState([]);
  const [driveStatus, setDriveStatus] = useState(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [loading, setLoading] = useState(true);

  const [verifiedPassword, setVerifiedPassword] = useState(() => {
    try {
      return sessionStorage.getItem(SESSION_PW_KEY) || '';
    } catch {
      return '';
    }
  });
  const [passwordInput, setPasswordInput] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [verifyingAuth, setVerifyingAuth] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);

  const isTeacherUnlocked = Boolean(verifiedPassword);

  const fetchTemplates = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/templates`);
      if (res.ok) {
        const data = await res.json();
        setTemplates(data);
        localStorage.setItem('stamp_templates', JSON.stringify(data));
        setSelectedTemplateId((prev) => prev || (data[0]?.id || ''));
        return;
      }
    } catch (err) {
      console.warn('Failed to fetch templates:', err);
    }
    try {
      const local = localStorage.getItem('stamp_templates');
      if (local) {
        const parsed = JSON.parse(local);
        setTemplates(parsed);
        setSelectedTemplateId((prev) => prev || (parsed[0]?.id || ''));
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchSchoolHolidays = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/school-holidays`);
      if (res.ok) {
        const data = await res.json();
        setSchoolHolidays(data);
        localStorage.setItem('stamp_school_holidays', JSON.stringify(data));
        return;
      }
    } catch (err) {
      console.warn('Failed to fetch holidays:', err);
    }
    try {
      const local = localStorage.getItem('stamp_school_holidays');
      setSchoolHolidays(local ? JSON.parse(local) : FALLBACK_DEFAULT_HOLIDAYS);
    } catch {
      setSchoolHolidays(FALLBACK_DEFAULT_HOLIDAYS);
    }
  }, []);

  const fetchDriveStatus = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/drive/status`);
      if (res.ok) {
        const data = await res.json();
        setDriveStatus(data);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchPendingCount = useCallback(
    async (pw) => {
      if (!pw) return;
      try {
        const res = await fetch(`${API_BASE}/api/submissions?status=pending_teacher`, {
          headers: { 'X-Admin-Password': pw }
        });
        if (res.ok) {
          const data = await res.json();
          setPendingCount((data.submissions || []).length);
        } else if (res.status === 401) {
          sessionStorage.removeItem(SESSION_PW_KEY);
          setVerifiedPassword('');
        }
      } catch {
        // ignore
      }
    },
    []
  );

  useEffect(() => {
    let alive = true;
    const init = async () => {
      setLoading(true);
      await Promise.all([fetchTemplates(), fetchSchoolHolidays(), fetchDriveStatus()]);
      if (alive) setLoading(false);
    };
    init();
    return () => {
      alive = false;
    };
  }, [fetchTemplates, fetchSchoolHolidays, fetchDriveStatus]);

  useEffect(() => {
    if (verifiedPassword) {
      fetchPendingCount(verifiedPassword);
    }
  }, [verifiedPassword, fetchPendingCount]);

  const handleTeacherUnlock = async (e) => {
    e.preventDefault();
    const candidate = passwordInput.trim();
    if (!candidate) return;

    setVerifyingAuth(true);
    setPasswordError('');
    try {
      const res = await fetch(`${API_BASE}/api/auth/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: candidate })
      });
      if (res.ok) {
        sessionStorage.setItem(SESSION_PW_KEY, candidate);
        setVerifiedPassword(candidate);
        setPasswordInput('');
      } else if (res.status === 503) {
        setPasswordError('서버에 관리자 비밀번호 환경변수가 아직 설정되지 않았습니다.');
      } else if (res.status === 429) {
        setPasswordError('인증 시도가 너무 많습니다. 1분 후 다시 시도해 주세요.');
      } else {
        setPasswordError('비밀번호가 올바르지 않습니다.');
      }
    } catch {
      setPasswordError('인증 서버와 통신할 수 없습니다. 네트워크 상태를 확인해 주세요.');
    } finally {
      setVerifyingAuth(false);
    }
  };

  const handleLock = () => {
    sessionStorage.removeItem(SESSION_PW_KEY);
    setVerifiedPassword('');
    setPendingCount(0);
    setActiveTab('fill');
  };

  const handleSubmissionCreated = (sub) => {
    if (sub?.status === 'pending_teacher' && isTeacherUnlocked) {
      setPendingCount((c) => c + 1);
    }
  };

  const needsAuth = activeTab === 'teacher' || activeTab === 'admin';

  return (
    <div className="app-container">
      {/* Top Header */}
      <header className="app-header">
        <div className="logo-section">
          <div className="logo-badge">
            <Stamp size={22} />
          </div>
          <div>
            <h1 className="logo-title">스탬프 (Stamp)</h1>
            <p className="logo-subtitle">학교 서식 웹 자필 서명 · PDF 자동 완성 · Google Drive 저장</p>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="주요 메뉴">
          <button
            type="button"
            className={`nav-tab ${activeTab === 'fill' ? 'active' : ''}`}
            onClick={() => setActiveTab('fill')}
          >
            <FileCheck size={16} />
            <span>양식 작성·서명</span>
          </button>

          <button
            type="button"
            className={`nav-tab ${activeTab === 'teacher' ? 'active' : ''}`}
            onClick={() => setActiveTab('teacher')}
          >
            <Inbox size={16} />
            <span>교사 서명함</span>
            {!isTeacherUnlocked ? (
              <Lock size={13} className="tab-lock" />
            ) : pendingCount > 0 ? (
              <span className="tab-count tabular">{pendingCount}</span>
            ) : null}
          </button>

          <button
            type="button"
            className={`nav-tab ${activeTab === 'admin' ? 'active' : ''}`}
            onClick={() => setActiveTab('admin')}
          >
            <Settings size={16} />
            <span>관리자 설정</span>
            {!isTeacherUnlocked && <Lock size={13} className="tab-lock" />}
          </button>
        </nav>
      </header>

      {/* Main Content */}
      <main className="main-card">
        {loading ? (
          <div className="loading-state">서식과 학사 정보를 불러오는 중입니다...</div>
        ) : activeTab === 'fill' ? (
          <FormFiller
            templates={templates}
            selectedTemplateId={selectedTemplateId}
            onSelectTemplate={setSelectedTemplateId}
            schoolHolidays={schoolHolidays}
            driveStatus={driveStatus}
            onSubmissionCreated={handleSubmissionCreated}
            apiBase={API_BASE}
          />
        ) : needsAuth && !isTeacherUnlocked ? (
          <div className="auth-gate">
            <div className="auth-icon-ring">
              <ShieldCheck size={30} />
            </div>
            <h2>교사 · 관리자 전용 영역</h2>
            <p>
              제출된 서명 대기 문서 확인, 담임 서명 확정, Google Drive 연동 및 서식 설정은 교사 인증 후 이용할 수 있습니다.
            </p>
            <form onSubmit={handleTeacherUnlock} className="auth-form">
              <input
                type="password"
                className="form-input auth-password-input"
                placeholder="교사/관리자 비밀번호 입력"
                value={passwordInput}
                onChange={(e) => {
                  setPasswordInput(e.target.value);
                  setPasswordError('');
                }}
                autoFocus
              />
              {passwordError && <div className="auth-error">{passwordError}</div>}
              <button type="submit" className="btn btn-primary" disabled={verifyingAuth}>
                <Unlock size={16} /> {verifyingAuth ? '확인 중...' : '인증하고 열기'}
              </button>
            </form>
          </div>
        ) : activeTab === 'teacher' ? (
          <div>
            <div className="admin-session-bar">
              <div className="admin-session-title">
                <Inbox size={18} />
                <strong>교사 서명함</strong>
                <span>학생·학부모가 제출한 서류를 검토하고 담임 자필 서명으로 최종 확정합니다.</span>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={handleLock}>
                <LogOut size={14} /> 잠금
              </button>
            </div>
            <TeacherInbox
              adminPassword={verifiedPassword}
              apiBase={API_BASE}
              initialSelectedId={deepLinkSubmissionId}
              onPendingCountChange={(cnt) => {
                setPendingCount(cnt);
                if (deepLinkSubmissionId) setDeepLinkSubmissionId('');
              }}
            />
          </div>
        ) : (
          <div>
            <div className="admin-subnav">
              <div className="admin-subnav-tabs">
                <button
                  type="button"
                  className={`subtab-btn ${adminSubTab === 'drive' ? 'active' : ''}`}
                  onClick={() => setAdminSubTab('drive')}
                >
                  <HardDrive size={15} /> 드라이브 연동
                </button>
                <button
                  type="button"
                  className={`subtab-btn ${adminSubTab === 'holidays' ? 'active' : ''}`}
                  onClick={() => setAdminSubTab('holidays')}
                >
                  <Calendar size={15} /> 학교 휴업일 관리
                </button>
                <button
                  type="button"
                  className={`subtab-btn ${adminSubTab === 'templates' ? 'active' : ''}`}
                  onClick={() => setAdminSubTab('templates')}
                >
                  <Layers size={15} /> 서식 좌표 매핑
                </button>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={handleLock}>
                <LogOut size={14} /> 잠금
              </button>
            </div>

            {adminSubTab === 'drive' ? (
              <DriveSettings
                adminPassword={verifiedPassword}
                apiBase={API_BASE}
                driveStatus={driveStatus}
                onStatusUpdated={setDriveStatus}
              />
            ) : adminSubTab === 'holidays' ? (
              <SchoolHolidayManager
                adminPassword={verifiedPassword}
                schoolHolidays={schoolHolidays}
                onHolidaysUpdated={fetchSchoolHolidays}
                apiBase={API_BASE}
              />
            ) : (
              <TemplateEditor
                adminPassword={verifiedPassword}
                templates={templates}
                onTemplateUpdated={fetchTemplates}
                apiBase={API_BASE}
              />
            )}
          </div>
        )}
      </main>
    </div>
  );
}
