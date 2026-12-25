import React, { useState, useEffect, useCallback } from 'react';
import SignaturePad from './SignaturePad';
import {
  RefreshCw,
  Search,
  CheckCircle2,
  Clock,
  FileText,
  ExternalLink,
  Download,
  Eye,
  Trash2,
  FolderOpen,
  FileSpreadsheet,
  AlertTriangle,
  PenTool,
  Check
} from 'lucide-react';
import {
  loadTeacherNamePreset,
  saveTeacherNamePreset,
  base64ToPdfBlobUrl,
  triggerDownloadUrl
} from '../utils/signaturePreset';

const QUICK_CONFIRM_METHODS = [
  '학부모 전화 통화 확인',
  '진단서·처방전 확인',
  '학부모 문자메시지 확인'
];

export default function TeacherInbox({
  adminPassword,
  apiBase = '',
  initialSelectedId = '',
  onPendingCountChange
}) {
  const [submissions, setSubmissions] = useState([]);
  const [storageMode, setStorageMode] = useState('local_fallback');
  const [spreadsheetUrl, setSpreadsheetUrl] = useState(null);
  const [rootFolderUrl, setRootFolderUrl] = useState(null);

  const [statusFilter, setStatusFilter] = useState('pending_teacher'); // 'pending_teacher' | 'completed' | 'all'
  const [templateFilter, setTemplateFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState('');

  const [selectedId, setSelectedId] = useState(initialSelectedId || '');
  const [detailRecord, setDetailRecord] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [teacherForm, setTeacherForm] = useState({});
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [signing, setSigning] = useState(false);
  const [signSuccess, setSignSuccess] = useState(null);
  const [finalPdfUrl, setFinalPdfUrl] = useState(null);

  const fetchList = useCallback(async () => {
    setLoadingList(true);
    setListError('');
    try {
      const res = await fetch(`${apiBase}/api/submissions`, {
        headers: { 'X-Admin-Password': adminPassword }
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `목록 조회 실패 (${res.status})`);
      }
      const data = await res.json();
      const list = Array.isArray(data.submissions) ? data.submissions : [];
      setSubmissions(list);
      setStorageMode(data.storage_mode || 'local_fallback');
      setSpreadsheetUrl(data.spreadsheet_url || null);
      setRootFolderUrl(data.root_folder_url || null);

      if (onPendingCountChange) {
        const pendingCnt = list.filter((it) => it.status === 'pending_teacher').length;
        onPendingCountChange(pendingCnt);
      }

      if (initialSelectedId && list.some((it) => it.submission_id === initialSelectedId)) {
        setSelectedId(initialSelectedId);
        const target = list.find((it) => it.submission_id === initialSelectedId);
        if (target && target.status === 'completed') {
          setStatusFilter('all');
        }
      }
    } catch (err) {
      setListError(err.message);
    } finally {
      setLoadingList(false);
    }
  }, [apiBase, adminPassword, initialSelectedId, onPendingCountChange]);

  useEffect(() => {
    fetchList();
  }, [fetchList]);

  const fetchDetail = useCallback(
    async (subId) => {
      if (!subId) {
        setDetailRecord(null);
        return;
      }
      setLoadingDetail(true);
      setSubmitError('');
      setFieldErrors({});
      setSignSuccess(null);
      setFinalPdfUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });

      try {
        const res = await fetch(`${apiBase}/api/submissions/${encodeURIComponent(subId)}`, {
          headers: { 'X-Admin-Password': adminPassword }
        });
        if (!res.ok) {
          throw new Error(`문서 상세 정보를 불러오지 못했습니다 (${res.status})`);
        }
        const record = await res.json();
        setDetailRecord(record);

        const data = record.data || {};
        const now = new Date();
        const savedTeacher = loadTeacherNamePreset();

        setTeacherForm({
          teacher_opinion_reason: data.teacher_opinion_reason || '',
          teacher_proof_check: data.teacher_proof_check || '',
          teacher_confirm_month: data.teacher_confirm_month || String(now.getMonth() + 1),
          teacher_confirm_day: data.teacher_confirm_day || String(now.getDate()),
          teacher_name: data.teacher_name || savedTeacher || '',
          approval_month: data.approval_month || String(now.getMonth() + 1),
          approval_day: data.approval_day || String(now.getDate()),
          teacher_signature: data.teacher_signature || ''
        });
      } catch (err) {
        setSubmitError(err.message);
        setDetailRecord(null);
      } finally {
        setLoadingDetail(false);
      }
    },
    [apiBase, adminPassword]
  );

  useEffect(() => {
    if (selectedId) {
      fetchDetail(selectedId);
    }
  }, [selectedId, fetchDetail]);

  const filteredList = submissions.filter((item) => {
    if (statusFilter !== 'all' && item.status !== statusFilter) return false;
    if (templateFilter !== 'all' && item.template_id !== templateFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const hay = `${item.student_name} ${item.student_code} ${item.guardian_name} ${item.submission_id} ${item.template_name}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const pendingCount = submissions.filter((it) => it.status === 'pending_teacher').length;
  const completedCount = submissions.filter((it) => it.status === 'completed').length;

  const updateTeacherField = (key, value) => {
    if (key === 'teacher_name') {
      saveTeacherNamePreset(value);
    }
    setTeacherForm((prev) => ({ ...prev, [key]: value }));
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (submitError) setSubmitError('');
  };

  const handleCompleteSign = async (e) => {
    e.preventDefault();
    if (!detailRecord) return;
    const subId = detailRecord.summary?.submission_id;
    const templateId = detailRecord.summary?.template_id || '';
    const isAbsence = templateId.includes('absence');

    const errs = {};
    if (isAbsence) {
      if (!teacherForm.teacher_opinion_reason?.trim()) errs.teacher_opinion_reason = '확인 방법을 입력해 주세요.';
      if (!teacherForm.teacher_proof_check?.trim()) errs.teacher_proof_check = '확인 내용을 입력해 주세요.';
      if (!teacherForm.teacher_confirm_month?.trim() || !teacherForm.teacher_confirm_day?.trim()) {
        errs.teacher_confirm_day = '담임 확인 일자를 입력해 주세요.';
      }
      if (!teacherForm.teacher_name?.trim()) errs.teacher_name = '담임교사 성명을 입력해 주세요.';
    } else {
      if (!teacherForm.approval_month?.trim() || !teacherForm.approval_day?.trim()) {
        errs.approval_day = '결재 월·일을 입력해 주세요.';
      }
    }

    if (!teacherForm.teacher_signature || !teacherForm.teacher_signature.startsWith('data:image/')) {
      errs.teacher_signature = '담임교사 자필 서명을 그려주시거나 저장된 서명을 적용해 주세요.';
    }

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setSubmitError('필수 입력 항목 또는 담임 서명을 확인해 주세요.');
      return;
    }

    setSigning(true);
    setSubmitError('');
    try {
      const res = await fetch(`${apiBase}/api/submissions/${encodeURIComponent(subId)}/teacher-sign`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Password': adminPassword
        },
        body: JSON.stringify({ teacher_data: teacherForm })
      });

      const raw = await res.text();
      let parsed = {};
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = { detail: raw };
      }

      if (!res.ok) {
        const detail = parsed.detail || {};
        setSubmitError(typeof detail === 'string' ? detail : detail.message || `확정 실패 (${res.status})`);
        if (detail.field_errors) setFieldErrors(detail.field_errors);
        return;
      }

      const updated = parsed.submission;
      const pdfUrl = parsed.pdf_base64 ? base64ToPdfBlobUrl(parsed.pdf_base64) : null;
      setFinalPdfUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return pdfUrl;
      });
      setSignSuccess(updated);
      setDetailRecord((prev) => (prev ? { ...prev, summary: updated, data: { ...prev.data, ...teacherForm } } : prev));
      await fetchList();
    } catch (err) {
      setSubmitError(`서버 통신 오류: ${err.message}`);
    } finally {
      setSigning(false);
    }
  };

  const handleDelete = async (subId) => {
    if (!window.confirm('이 제출 문서를 삭제하시겠습니까? (드라이브 파일과 시트 행도 함께 정리됩니다)')) return;
    try {
      const res = await fetch(`${apiBase}/api/submissions/${encodeURIComponent(subId)}`, {
        method: 'DELETE',
        headers: { 'X-Admin-Password': adminPassword }
      });
      if (!res.ok) throw new Error('삭제하지 못했습니다.');
      if (selectedId === subId) {
        setSelectedId('');
        setDetailRecord(null);
      }
      await fetchList();
    } catch (err) {
      setSubmitError(err.message);
    }
  };

  const handleOpenAuthenticatedPdf = async (subId, shouldDownload = false, targetFilename = 'Stamp_Document.pdf') => {
    try {
      const url = `${apiBase}/api/submissions/${encodeURIComponent(subId)}/pdf${shouldDownload ? '?download=true' : ''}`;
      const res = await fetch(url, {
        headers: { 'X-Admin-Password': adminPassword }
      });
      if (!res.ok) {
        throw new Error(`PDF 열람 실패 (${res.status})`);
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      if (shouldDownload) {
        triggerDownloadUrl(blobUrl, targetFilename);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
      } else {
        window.open(blobUrl, '_blank', 'noopener,noreferrer');
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
      }
    } catch (err) {
      setSubmitError(err.message || 'PDF 문서를 불러오지 못했습니다.');
    }
  };

  const summary = detailRecord?.summary || null;
  const data = detailRecord?.data || {};
  const isAbsence = summary?.template_id?.includes('absence');

  return (
    <div className="inbox-root">
      {/* 상단 요약 및 외부 링크 바 */}
      <div className="inbox-top-bar">
        <div className="inbox-stats">
          <button
            type="button"
            className={`stat-tab ${statusFilter === 'pending_teacher' ? 'active' : ''}`}
            onClick={() => setStatusFilter('pending_teacher')}
          >
            <Clock size={15} />
            <span>서명 대기</span>
            <strong className="tabular">{pendingCount}</strong>
          </button>
          <button
            type="button"
            className={`stat-tab ${statusFilter === 'completed' ? 'active' : ''}`}
            onClick={() => setStatusFilter('completed')}
          >
            <CheckCircle2 size={15} />
            <span>최종 완료</span>
            <strong className="tabular">{completedCount}</strong>
          </button>
          <button
            type="button"
            className={`stat-tab ${statusFilter === 'all' ? 'active' : ''}`}
            onClick={() => setStatusFilter('all')}
          >
            <span>전체</span>
            <strong className="tabular">{submissions.length}</strong>
          </button>
        </div>

        <div className="inbox-top-actions">
          {rootFolderUrl && (
            <a href={rootFolderUrl} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
              <FolderOpen size={14} /> 드라이브 폴더
            </a>
          )}
          {spreadsheetUrl && (
            <a href={spreadsheetUrl} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
              <FileSpreadsheet size={14} /> 제출 대장 시트
            </a>
          )}
          <button type="button" className="btn btn-secondary btn-sm" onClick={fetchList} disabled={loadingList}>
            <RefreshCw size={14} className={loadingList ? 'spin' : ''} /> 새로고침
          </button>
        </div>
      </div>

      {storageMode === 'local_fallback' && (
        <div className="inbox-notice">
          현재 임시 저장소(로컬 폴백)에서 목록을 읽고 있습니다. <strong>관리자 설정 → 드라이브 연동</strong>에서 Google Apps Script를 연결하면 Google Drive 및 제출 대장 시트와 실시간 동기화됩니다.
        </div>
      )}

      {listError && (
        <div className="alert-banner">
          <AlertTriangle size={18} className="alert-icon" />
          <div className="alert-title">{listError}</div>
        </div>
      )}

      {/* 좌우 분할 워크스페이스 */}
      <div className="inbox-split">
        {/* 좌측 목록 */}
        <aside className="inbox-list-col">
          <div className="inbox-filter-row">
            <div className="search-box">
              <Search size={15} />
              <input
                type="text"
                placeholder="학생명·학번·접수번호 검색"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <select
              className="form-select compact-select"
              value={templateFilter}
              onChange={(e) => setTemplateFilter(e.target.value)}
              aria-label="서식 필터"
            >
              <option value="all">전체 서식</option>
              <option value="2026_absence_report">결석신고서</option>
              <option value="2026_field_trip_domestic">체험학습(국내)</option>
              <option value="2026_field_trip_overseas">체험학습(해외)</option>
            </select>
          </div>

          <div className="inbox-list-scroll">
            {loadingList ? (
              <div className="empty-state">제출 문서를 불러오는 중입니다...</div>
            ) : filteredList.length === 0 ? (
              <div className="empty-state">
                <FileText size={28} />
                <p>표시할 제출 문서가 없습니다.</p>
                <span>학생·학부모가 2단계 서명으로 제출하면 이곳에 나타납니다.</span>
              </div>
            ) : (
              filteredList.map((item) => {
                const isActive = item.submission_id === selectedId;
                const isPending = item.status === 'pending_teacher';
                return (
                  <button
                    key={item.submission_id}
                    type="button"
                    className={`inbox-item ${isActive ? 'active' : ''}`}
                    onClick={() => setSelectedId(item.submission_id)}
                  >
                    <div className="inbox-item-top">
                      <span className={`status-badge ${isPending ? 'pending' : 'completed'}`}>
                        {isPending ? '담임 서명 대기' : '최종 완료'}
                      </span>
                      <span className="inbox-time tabular">{item.submitted_at?.slice(5, 16)}</span>
                    </div>
                    <div className="inbox-item-student">
                      <strong>{item.student_name || '학생'}</strong>
                      <span className="tabular">
                        {item.grade}학년 {item.class_num}반 {item.student_num}번
                      </span>
                    </div>
                    <div className="inbox-item-meta">
                      <span>{item.template_folder || item.template_name}</span>
                      {item.period && <span className="tabular">{item.period}</span>}
                    </div>
                    <div className="inbox-sig-dots">
                      <span className={item.has_student_signature ? 'ok' : ''}>학생</span>
                      <span className={item.has_guardian_signature ? 'ok' : ''}>학부모</span>
                      <span className={item.has_teacher_signature ? 'ok' : ''}>담임</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* 우측 상세 검토 및 담임 서명 */}
        <div className="inbox-detail-col">
          {!selectedId ? (
            <div className="empty-state tall">
              <PenTool size={32} />
              <p>좌측 목록에서 검토할 문서를 선택해 주세요.</p>
              <span>학생·학부모 입력 내역과 자필 서명을 확인한 뒤 담임 서명을 완료할 수 있습니다.</span>
            </div>
          ) : loadingDetail ? (
            <div className="empty-state tall">문서와 서명 이미지를 불러오는 중입니다...</div>
          ) : !summary ? (
            <div className="empty-state tall">문서를 찾을 수 없습니다.</div>
          ) : (
            <div className="detail-card">
              {/* 문서 헤더 */}
              <div className="detail-header">
                <div>
                  <div className="detail-badges">
                    <span className={`status-badge ${summary.status === 'pending_teacher' ? 'pending' : 'completed'}`}>
                      {summary.status === 'pending_teacher' ? '담임 서명 대기' : '최종 완료'}
                    </span>
                    <code className="detail-id">{summary.submission_id}</code>
                  </div>
                  <h3>
                    {summary.student_name} ({summary.grade}학년 {summary.class_num}반 {summary.student_num}번) —{' '}
                    {summary.template_name}
                  </h3>
                  <p className="detail-sub">
                    제출일시 {summary.submitted_at}
                    {summary.completed_at ? ` · 확정일시 ${summary.completed_at}` : ''}
                  </p>
                </div>

                <div className="detail-head-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => handleOpenAuthenticatedPdf(summary.submission_id, false, summary.filename)}
                  >
                    <Eye size={14} /> PDF 보기
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => handleOpenAuthenticatedPdf(summary.submission_id, true, summary.filename)}
                  >
                    <Download size={14} /> 다운로드
                  </button>
                  {summary.drive_url && (
                    <a href={summary.drive_url} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                      <ExternalLink size={14} /> Drive
                    </a>
                  )}
                  <button
                    type="button"
                    className="btn btn-danger-ghost btn-sm"
                    onClick={() => handleDelete(summary.submission_id)}
                    title="문서 삭제"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>

              {/* 제출 정보 요약 테이블 */}
              <div className="review-kv-grid">
                <div>
                  <span>기간 · 일수</span>
                  <strong className="tabular">
                    {summary.period || '-'} ({summary.days_count || '-'}일)
                  </strong>
                </div>
                <div>
                  <span>보호자 성명</span>
                  <strong>{summary.guardian_name || '-'}</strong>
                </div>
                {isAbsence ? (
                  <>
                    <div>
                      <span>결석 구분</span>
                      <strong>{data.absence_type || '-'}</strong>
                    </div>
                    <div>
                      <span>결석 사유</span>
                      <strong>{data.reason_detail || '-'}</strong>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <span>장소 / 목적지</span>
                      <strong>{data.location || '-'}</strong>
                    </div>
                    <div>
                      <span>연락처</span>
                      <strong className="tabular">{data.phone || '-'}</strong>
                    </div>
                  </>
                )}
                {data.study_plan && (
                  <div className="full-span">
                    <span>학습 계획</span>
                    <pre className="plan-preview">{data.study_plan}</pre>
                  </div>
                )}
              </div>

              {/* 학생 & 학부모 서명 이미지 미리보기 */}
              <div className="submitted-sigs-grid">
                <div className="submitted-sig-box">
                  <div className="submitted-sig-head">
                    <span>학생 자필 서명</span>
                    <strong>{data.sign_name || data.student_name_sign || summary.student_name}</strong>
                  </div>
                  {data.student_signature ? (
                    <img src={data.student_signature} alt="학생 자필 서명" />
                  ) : (
                    <span className="sig-missing">서명 없음</span>
                  )}
                </div>

                <div className="submitted-sig-box">
                  <div className="submitted-sig-head">
                    <span>학부모(보호자) 자필 서명</span>
                    <strong>{summary.guardian_name || '-'}</strong>
                  </div>
                  {data.guardian_signature ? (
                    <img src={data.guardian_signature} alt="학부모 자필 서명" />
                  ) : (
                    <span className="sig-missing">서명 없음</span>
                  )}
                </div>
              </div>

              {/* 담임 서명 완료 배너 */}
              {signSuccess && (
                <div className="sign-done-banner">
                  <div className="sign-done-head">
                    <Check size={18} />
                    <strong>
                      담임 서명 및 최종 PDF 저장 완료 ({signSuccess.filename})
                    </strong>
                  </div>
                  <p>저장 경로: {signSuccess.folder_path}</p>
                  <div className="result-actions">
                    {finalPdfUrl && (
                      <>
                        <a href={finalPdfUrl} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                          <Eye size={14} /> 최종 PDF 미리보기
                        </a>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => triggerDownloadUrl(finalPdfUrl, signSuccess.filename)}
                        >
                          <Download size={14} /> 최종 PDF 다운로드
                        </button>
                      </>
                    )}
                    {signSuccess.drive_url && (
                      <a href={signSuccess.drive_url} target="_blank" rel="noreferrer" className="btn btn-primary btn-sm">
                        <ExternalLink size={14} /> Google Drive에서 열기
                      </a>
                    )}
                  </div>
                </div>
              )}

              {/* 담임 확인 및 자필 서명 입력 폼 */}
              <form onSubmit={handleCompleteSign} className="teacher-sign-form">
                <h4>
                  {summary.status === 'completed'
                    ? '담임 확인 내역 (수정 후 재확정 가능)'
                    : '담임교사 확인 및 자필 서명'}
                </h4>

                {submitError && (
                  <div className="alert-banner compact">
                    <AlertTriangle size={17} className="alert-icon" />
                    <div className="alert-title">{submitError}</div>
                  </div>
                )}

                {isAbsence ? (
                  <div className="form-grid">
                    <div className="form-group full-width">
                      <label className="form-label">
                        담임 확인 방법 <span className="badge-required">필수</span>
                      </label>
                      <div className="quick-chips">
                        {QUICK_CONFIRM_METHODS.map((m) => (
                          <button
                            key={m}
                            type="button"
                            className="quick-chip"
                            onClick={() => updateTeacherField('teacher_opinion_reason', m)}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        className={`form-input ${fieldErrors.teacher_opinion_reason ? 'error' : ''}`}
                        placeholder="예: 학부모 전화 통화 및 처방전 확인"
                        value={teacherForm.teacher_opinion_reason || ''}
                        onChange={(e) => updateTeacherField('teacher_opinion_reason', e.target.value)}
                      />
                      {fieldErrors.teacher_opinion_reason && (
                        <div className="error-text">{fieldErrors.teacher_opinion_reason}</div>
                      )}
                    </div>

                    <div className="form-group full-width">
                      <label className="form-label">
                        전화 혹은 문자 메시지 확인 내용 <span className="badge-required">필수</span>
                      </label>
                      <input
                        type="text"
                        className={`form-input ${fieldErrors.teacher_proof_check ? 'error' : ''}`}
                        placeholder="예: 보호자와 유선 통화하여 결석 사유 및 진료 사실 확인"
                        value={teacherForm.teacher_proof_check || ''}
                        onChange={(e) => updateTeacherField('teacher_proof_check', e.target.value)}
                      />
                      {fieldErrors.teacher_proof_check && (
                        <div className="error-text">{fieldErrors.teacher_proof_check}</div>
                      )}
                    </div>

                    <div className="form-group">
                      <label className="form-label">
                        담임 확인 일자 <span className="badge-required">필수</span>
                      </label>
                      <div className="date-pair">
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.teacher_confirm_day ? 'error' : ''}`}
                          value={teacherForm.teacher_confirm_month || ''}
                          onChange={(e) => updateTeacherField('teacher_confirm_month', e.target.value)}
                        />
                        <span>월</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.teacher_confirm_day ? 'error' : ''}`}
                          value={teacherForm.teacher_confirm_day || ''}
                          onChange={(e) => updateTeacherField('teacher_confirm_day', e.target.value)}
                        />
                        <span>일</span>
                      </div>
                      {fieldErrors.teacher_confirm_day && (
                        <div className="error-text">{fieldErrors.teacher_confirm_day}</div>
                      )}
                    </div>

                    <div className="form-group">
                      <label className="form-label">
                        담임교사 성명 <span className="badge-required">필수</span>
                      </label>
                      <input
                        type="text"
                        className={`form-input ${fieldErrors.teacher_name ? 'error' : ''}`}
                        placeholder="박지훈"
                        value={teacherForm.teacher_name || ''}
                        onChange={(e) => updateTeacherField('teacher_name', e.target.value)}
                      />
                      {fieldErrors.teacher_name && <div className="error-text">{fieldErrors.teacher_name}</div>}
                    </div>
                  </div>
                ) : (
                  <div className="form-grid">
                    <div className="form-group">
                      <label className="form-label">
                        상단 결재일 <span className="badge-required">필수</span>
                      </label>
                      <div className="date-pair">
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.approval_day ? 'error' : ''}`}
                          value={teacherForm.approval_month || ''}
                          onChange={(e) => updateTeacherField('approval_month', e.target.value)}
                        />
                        <span>월</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.approval_day ? 'error' : ''}`}
                          value={teacherForm.approval_day || ''}
                          onChange={(e) => updateTeacherField('approval_day', e.target.value)}
                        />
                        <span>일</span>
                      </div>
                      {fieldErrors.approval_day && <div className="error-text">{fieldErrors.approval_day}</div>}
                    </div>

                    <div className="form-group">
                      <label className="form-label">
                        담임교사 성명 <span className="badge-optional">대장 기록용</span>
                      </label>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="박지훈"
                        value={teacherForm.teacher_name || ''}
                        onChange={(e) => updateTeacherField('teacher_name', e.target.value)}
                      />
                    </div>
                  </div>
                )}

                <div style={{ marginTop: '16px' }}>
                  <SignaturePad
                    label={isAbsence ? '담임교사 자필 서명' : '상단 결재란 담임 자필 서명'}
                    roleLabel="담임교사"
                    value={teacherForm.teacher_signature || ''}
                    onChange={(val) => updateTeacherField('teacher_signature', val)}
                    error={fieldErrors.teacher_signature}
                    enableTeacherPreset
                  />
                </div>

                <div className="form-actions" style={{ marginTop: '20px' }}>
                  <button type="submit" className="btn btn-primary" disabled={signing}>
                    {signing ? (
                      '최종 PDF 생성 및 저장 중...'
                    ) : (
                      <>
                        <CheckCircle2 size={17} /> 담임 서명 완료 · 드라이브 최종 저장
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
