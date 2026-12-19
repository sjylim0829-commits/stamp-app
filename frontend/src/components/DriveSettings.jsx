import React, { useState, useEffect, useCallback } from 'react';
import {
  HardDrive,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Copy,
  Check,
  Download,
  ExternalLink,
  FolderOpen,
  FileSpreadsheet,
  Code2,
  FlaskConical
} from 'lucide-react';

export default function DriveSettings({
  adminPassword,
  apiBase = '',
  driveStatus,
  onStatusUpdated
}) {
  const [liveStatus, setLiveStatus] = useState(driveStatus || null);
  const [checking, setChecking] = useState(false);

  const [testUrl, setTestUrl] = useState('');
  const [testSecret, setTestSecret] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);

  const [gasCode, setGasCode] = useState('');
  const [loadingCode, setLoadingCode] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const refreshLiveStatus = useCallback(async () => {
    setChecking(true);
    try {
      const res = await fetch(`${apiBase}/api/drive/status?live=true`);
      if (res.ok) {
        const data = await res.json();
        setLiveStatus(data);
        if (onStatusUpdated) onStatusUpdated(data);
      }
    } finally {
      setChecking(false);
    }
  }, [apiBase, onStatusUpdated]);

  const fetchGasTemplate = useCallback(async () => {
    setLoadingCode(true);
    try {
      const res = await fetch(`${apiBase}/api/drive/gas-template`, {
        headers: { 'X-Admin-Password': adminPassword }
      });
      if (res.ok) {
        const data = await res.json();
        setGasCode(data.code || '');
      }
    } finally {
      setLoadingCode(false);
    }
  }, [apiBase, adminPassword]);

  useEffect(() => {
    refreshLiveStatus();
    fetchGasTemplate();
  }, [refreshLiveStatus, fetchGasTemplate]);

  const handleTestConnection = async (e) => {
    e.preventDefault();
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch(`${apiBase}/api/drive/test`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Password': adminPassword
        },
        body: JSON.stringify({
          url: testUrl.trim() || null,
          secret: testSecret.trim() || null
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTestResult({
          ok: false,
          message: typeof data.detail === 'string' ? data.detail : `연결 테스트 실패 (${res.status})`
        });
      } else {
        setTestResult({
          ok: true,
          message: data.message || '연결 성공',
          root_folder_url: data.root_folder_url,
          spreadsheet_url: data.spreadsheet_url
        });
        if (!testUrl.trim()) {
          refreshLiveStatus();
        }
      }
    } catch (err) {
      setTestResult({ ok: false, message: `네트워크 오류: ${err.message}` });
    } finally {
      setTesting(false);
    }
  };

  const handleCopyCode = async () => {
    if (!gasCode) return;
    try {
      await navigator.clipboard.writeText(gasCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2200);
    } catch {
      // ignore
    }
  };

  const handleDownloadCode = () => {
    if (!gasCode) return;
    const blob = new Blob([gasCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Code.gs';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const isConnected = Boolean(liveStatus?.configured && liveStatus?.connected);

  return (
    <div className="drive-settings-root">
      <div className="section-header">
        <h2 className="section-title">
          <HardDrive size={20} className="section-title-icon" /> Google Drive & 제출 대장 시트 연동
        </h2>
        <p className="section-desc">
          Google Apps Script 웹앱 브릿지를 연결하면 학생·학부모가 별도 로그인 없이 서명 제출해도 교사 계정의 Google Drive 폴더와 제출 대장 스프레드시트에 자동 정리됩니다.
        </p>
      </div>

      {/* 현재 연동 상태 카드 */}
      <div className={`status-panel ${isConnected ? 'ok' : 'warn'}`}>
        <div className="status-panel-main">
          {isConnected ? <CheckCircle2 size={22} /> : <AlertCircle size={22} />}
          <div>
            <strong>
              {isConnected
                ? 'Google Drive 브릿지 연결 정상'
                : liveStatus?.configured
                  ? '환경변수는 등록되어 있으나 브릿지 응답 확인 필요'
                  : 'Google Drive 브릿지 미설정 (임시 저장 모드)'}
            </strong>
            <p>{liveStatus?.message || '상태를 확인 중입니다.'}</p>
          </div>
        </div>
        <div className="status-panel-actions">
          {liveStatus?.root_folder_url && (
            <a href={liveStatus.root_folder_url} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
              <FolderOpen size={14} /> 드라이브 폴더 열기
            </a>
          )}
          {liveStatus?.spreadsheet_url && (
            <a href={liveStatus.spreadsheet_url} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
              <FileSpreadsheet size={14} /> 제출 대장 시트 열기
            </a>
          )}
          <button type="button" className="btn btn-secondary btn-sm" onClick={refreshLiveStatus} disabled={checking}>
            <RefreshCw size={14} className={checking ? 'spin' : ''} /> 상태 재확인
          </button>
        </div>
      </div>

      {/* 2분 연동 설정 단계 */}
      <div className="setup-grid">
        <div className="setup-card">
          <h3>1. Apps Script 배포 순서</h3>
          <ol className="setup-steps">
            <li>
              <a href="https://script.google.com" target="_blank" rel="noreferrer">
                script.google.com <ExternalLink size={12} />
              </a>
              에 교사 Google 계정으로 접속해 새 프로젝트를 만듭니다.
            </li>
            <li>
              아래 <code>Code.gs</code> 전체 코드를 복사해 붙여넣고, 상단 <code>API_SECRET</code> 값을 원하는 비밀 문자열로 바꿉니다.
            </li>
            <li>
              상단 함수에서 <code>setupStampDrive</code>를 선택해 1회 실행하고 Drive·Sheets 권한을 승인합니다.
            </li>
            <li>
              <strong>배포 → 새 배포 → 웹 앱</strong>에서 실행 주체 <strong>나</strong>, 액세스 권한 <strong>모든 사용자</strong>로 배포하고 <code>/exec</code> URL을 복사합니다.
            </li>
            <li>
              Vercel 프로젝트 환경변수에 아래 두 값을 등록하고 Redeploy합니다.
              <div className="env-list">
                <code>STAMP_GAS_WEBAPP_URL = https://script.google.com/macros/s/.../exec</code>
                <code>STAMP_GAS_API_SECRET = 설정한 API_SECRET</code>
              </div>
            </li>
          </ol>
        </div>

        {/* 연결 사전 테스트 */}
        <div className="setup-card">
          <h3>2. 브릿지 연결 테스트</h3>
          <p className="setup-card-desc">
            Vercel 환경변수를 넣기 전에 배포한 웹 앱 URL과 API_SECRET이 정상 응답하는지 바로 시험할 수 있습니다. (비워두면 현재 서버에 설정된 환경변수를 테스트합니다.)
          </p>
          <form onSubmit={handleTestConnection} className="test-form">
            <div className="form-group">
              <label className="form-label">Apps Script 웹 앱 URL (선택)</label>
              <input
                type="url"
                className="form-input"
                placeholder="https://script.google.com/macros/s/.../exec"
                value={testUrl}
                onChange={(e) => setTestUrl(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label">API_SECRET (선택)</label>
              <input
                type="password"
                className="form-input"
                placeholder="Code.gs에 설정한 API_SECRET"
                value={testSecret}
                onChange={(e) => setTestSecret(e.target.value)}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={testing}>
              <FlaskConical size={16} /> {testing ? '연결 확인 중...' : '연결 테스트 실행'}
            </button>
          </form>

          {testResult && (
            <div className={`test-result ${testResult.ok ? 'ok' : 'err'}`}>
              <strong>{testResult.ok ? '연결 성공' : '연결 실패'}</strong>
              <p>{testResult.message}</p>
              {testResult.root_folder_url && (
                <div className="test-result-links">
                  <a href={testResult.root_folder_url} target="_blank" rel="noreferrer">
                    드라이브 폴더 확인 <ExternalLink size={12} />
                  </a>
                  {testResult.spreadsheet_url && (
                    <a href={testResult.spreadsheet_url} target="_blank" rel="noreferrer">
                      제출 대장 시트 확인 <ExternalLink size={12} />
                    </a>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Code.gs 소스 코드 복사 영역 */}
      <div className="code-panel">
        <div className="code-panel-head">
          <div className="code-panel-title">
            <Code2 size={17} />
            <strong>gas/Code.gs (Apps Script 전체 코드)</strong>
          </div>
          <div className="code-panel-actions">
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadCode} disabled={!gasCode}>
              <Download size={14} /> 파일 다운로드
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleCopyCode} disabled={!gasCode}>
              {copiedCode ? <><Check size={14} /> 복사 완료</> : <><Copy size={14} /> 전체 코드 복사</>}
            </button>
          </div>
        </div>
        <pre className="code-viewer">
          {loadingCode ? '코드를 불러오는 중입니다...' : gasCode || '코드를 불러오지 못했습니다.'}
        </pre>
      </div>
    </div>
  );
}
