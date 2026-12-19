import React, { useState, useEffect } from 'react';
import SignaturePad from './SignaturePad';
import {
  FileText,
  Download,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Eye,
  User,
  Calendar,
  Paperclip,
  CheckSquare,
  UserCheck,
  MapPin,
  Compass,
  Plane,
  Info,
  Clock,
  BookOpen,
  Send,
  Users,
  Copy,
  Check,
  ExternalLink,
  HardDrive,
  FolderOpen,
  FileSpreadsheet
} from 'lucide-react';
import {
  loadTeacherNamePreset,
  saveTeacherNamePreset,
  base64ToPdfBlobUrl,
  triggerDownloadUrl
} from '../utils/signaturePreset';

const HOLIDAYS_2026 = new Set([
  '2026-01-01',
  '2026-02-16', '2026-02-17', '2026-02-18',
  '2026-03-01', '2026-03-02',
  '2026-05-05',
  '2026-05-24', '2026-05-25',
  '2026-06-06',
  '2026-08-15', '2026-08-17',
  '2026-09-24', '2026-09-25', '2026-09-26', '2026-09-28',
  '2026-10-03', '2026-10-05',
  '2026-10-09',
  '2026-12-25'
]);

function calculateBusinessDays(startM, startD, endM, endD, year = 2026, schoolHolidays = []) {
  if (!startM || !startD || !endM || !endD) {
    return { countStr: '', excludedList: [] };
  }
  const sm = parseInt(startM, 10);
  const sd = parseInt(startD, 10);
  const em = parseInt(endM, 10);
  const ed = parseInt(endD, 10);

  if (isNaN(sm) || isNaN(sd) || isNaN(em) || isNaN(ed)) {
    return { countStr: '', excludedList: [] };
  }

  const startDate = new Date(year, sm - 1, sd);
  const endDate = new Date(year, em - 1, ed);
  if (startDate > endDate) {
    return { countStr: '', excludedList: [] };
  }

  const schoolHolidayMap = new Map();
  if (Array.isArray(schoolHolidays)) {
    schoolHolidays.forEach((h) => {
      if (h && h.date) {
        schoolHolidayMap.set(h.date, { name: h.name || '학교 휴업일', type: h.type || '휴업일' });
      }
    });
  }

  let count = 0;
  const excludedList = [];
  const cur = new Date(startDate);

  while (cur <= endDate) {
    const dayOfWeek = cur.getDay();
    const dateStr = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
    const displayDate = `${cur.getMonth() + 1}/${cur.getDate()}`;

    if (dayOfWeek === 0 || dayOfWeek === 6) {
      // 주말 제외
    } else if (HOLIDAYS_2026.has(dateStr)) {
      excludedList.push({ date: dateStr, displayDate, name: '법정공휴일', type: '법정공휴일' });
    } else if (schoolHolidayMap.has(dateStr)) {
      const info = schoolHolidayMap.get(dateStr);
      excludedList.push({ date: dateStr, displayDate, name: info.name, type: info.type });
    } else {
      count++;
    }
    cur.setDate(cur.getDate() + 1);
  }

  return {
    countStr: count > 0 ? String(count) : '0',
    excludedList
  };
}

function getLatestSubmissionDeadline(startM, startD, year = 2026, requiredBusinessDays = 2, schoolHolidays = []) {
  if (!startM || !startD) return null;
  const sm = parseInt(startM, 10);
  const sd = parseInt(startD, 10);
  if (isNaN(sm) || isNaN(sd)) return null;

  const startDate = new Date(year, sm - 1, sd);
  if (isNaN(startDate.getTime())) return null;

  const schoolHolidaySet = new Set();
  if (Array.isArray(schoolHolidays)) {
    schoolHolidays.forEach((h) => {
      if (h && h.date) schoolHolidaySet.add(h.date);
    });
  }

  let count = 0;
  const cur = new Date(startDate);
  cur.setDate(cur.getDate() - 1);

  while (count < requiredBusinessDays) {
    const dayOfWeek = cur.getDay();
    const dateStr = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;

    if (dayOfWeek !== 0 && dayOfWeek !== 6 && !HOLIDAYS_2026.has(dateStr) && !schoolHolidaySet.has(dateStr)) {
      count++;
      if (count === requiredBusinessDays) {
        return new Date(cur);
      }
    }
    cur.setDate(cur.getDate() - 1);
  }
  return cur;
}

function isValidSignature(val) {
  return typeof val === 'string' && val.startsWith('data:image/') && val.length > 120;
}

export default function FormFiller({
  templates = [],
  selectedTemplateId = '',
  onSelectTemplate,
  schoolHolidays = [],
  driveStatus = null,
  onSubmissionCreated,
  apiBase = ''
}) {
  const [workflowMode, setWorkflowMode] = useState('two_step'); // 'two_step' | 'direct'
  const [selectedTemplate, setSelectedTemplate] = useState(null);
  const [formData, setFormData] = useState({});
  const [validationError, setValidationError] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submissionResult, setSubmissionResult] = useState(null);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState(null);
  const [holidayDeductions, setHolidayDeductions] = useState([]);
  const [copiedLink, setCopiedLink] = useState(false);

  const initFormState = (template) => {
    const initial = {};
    const savedTeacher = loadTeacherNamePreset();
    if (template && template.fields) {
      template.fields.forEach((f) => {
        if (f.id === 'privacy_agree' || f.id === 'sensitive_agree') {
          initial[f.id] = 'V';
        } else if (f.id === 'teacher_name' && savedTeacher) {
          initial[f.id] = savedTeacher;
        } else {
          initial[f.id] = '';
        }
      });
    }
    if (!initial.teacher_name && savedTeacher) {
      initial.teacher_name = savedTeacher;
    }
    setFormData(initial);
    setValidationError(null);
    setFieldErrors({});
    setSubmissionResult(null);
    setPdfPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setHolidayDeductions([]);
    setCopiedLink(false);
  };

  useEffect(() => {
    if (selectedTemplateId && templates.length > 0) {
      const found = templates.find((t) => t.id === selectedTemplateId) || templates[0];
      setSelectedTemplate(found);
      initFormState(found);
    } else if (templates.length > 0) {
      setSelectedTemplate(templates[0]);
      if (onSelectTemplate) onSelectTemplate(templates[0].id);
      initFormState(templates[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTemplateId, templates]);

  useEffect(() => {
    if (formData.start_month && formData.start_day && formData.end_month && formData.end_day) {
      const { countStr, excludedList } = calculateBusinessDays(
        formData.start_month,
        formData.start_day,
        formData.end_month,
        formData.end_day,
        2026,
        schoolHolidays
      );
      if (countStr !== '') {
        setFormData((prev) => ({ ...prev, days_count: countStr }));
        setHolidayDeductions(excludedList);
      }
    }
  }, [schoolHolidays]);

  const handleTemplateChange = (t) => {
    setSelectedTemplate(t);
    if (onSelectTemplate) onSelectTemplate(t.id);
    initFormState(t);
  };

  const isAbsenceReport = selectedTemplate?.id === '2026_absence_report';
  const isDomesticFieldTrip = selectedTemplate?.id === '2026_field_trip_domestic';
  const isOverseasFieldTrip = selectedTemplate?.id === '2026_field_trip_overseas';
  const isFieldTrip = isDomesticFieldTrip || isOverseasFieldTrip;
  const isDirectMode = workflowMode === 'direct';

  const latestFieldTripDeadline =
    isFieldTrip && formData.start_month && formData.start_day
      ? getLatestSubmissionDeadline(formData.start_month, formData.start_day, 2026, 2, schoolHolidays)
      : null;

  const handleInputChange = (fieldId, value) => {
    if (fieldId === 'teacher_name') {
      saveTeacherNamePreset(value);
    }

    setFormData((prev) => {
      const updated = { ...prev, [fieldId]: value };

      if (fieldId === 'student_name') {
        updated.sign_name = value ? `${value}` : '';
        updated.student_name_sign = value ? `${value}` : '';
      }

      if (['start_month', 'start_day', 'end_month', 'end_day'].includes(fieldId)) {
        const { countStr, excludedList } = calculateBusinessDays(
          updated.start_month,
          updated.start_day,
          updated.end_month,
          updated.end_day,
          2026,
          schoolHolidays
        );
        if (countStr !== '') {
          updated.days_count = countStr;
          setHolidayDeductions(excludedList);
        } else {
          setHolidayDeductions([]);
        }
      }

      return updated;
    });

    if (fieldErrors[fieldId]) {
      setFieldErrors((prev) => {
        const updated = { ...prev };
        delete updated[fieldId];
        return updated;
      });
    }
    if (validationError) setValidationError(null);
  };

  const fillToday = (monthField, dayField) => {
    const now = new Date();
    handleInputChange(monthField, String(now.getMonth() + 1));
    handleInputChange(dayField, String(now.getDate()));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedTemplate) return;

    const missingFields = [];
    const errors = {};
    const stage = isDirectMode ? 'complete' : 'student_parent';

    selectedTemplate.fields.forEach((field) => {
      const isSig = field.field_type === 'signature' || field.color_tag === 'signature';
      const section = field.section || 'student_parent';

      if (!isSig && (field.color_tag === 'green' || field.handwriting_shading)) return;
      if (stage === 'student_parent' && section === 'teacher') return;

      const isReq = field.required || field.color_tag === 'blue' || isSig;
      if (!isReq) return;

      const val = formData[field.id];
      if (isSig) {
        if (!isValidSignature(val)) {
          missingFields.push(`${field.label} (자필 서명 필요)`);
          errors[field.id] = `'${field.label}'란에 직접 필기해 서명해 주세요.`;
        }
      } else if (!val || String(val).trim() === '') {
        missingFields.push(field.label || field.id);
        errors[field.id] = `'${field.label}' 항목은 필수 입력 사항입니다.`;
      }
    });

    const sm = parseInt(formData.start_month, 10);
    const sd = parseInt(formData.start_day, 10);
    const em = parseInt(formData.end_month, 10);
    const ed = parseInt(formData.end_day, 10);
    const subM = parseInt(formData.submit_month, 10);
    const subD = parseInt(formData.submit_day, 10);
    const year = parseInt(formData.submit_year, 10) || 2026;

    if (sm && sd && em && ed) {
      const startDt = new Date(year, sm - 1, sd);
      const endDt = new Date(year, em - 1, ed);
      if (startDt > endDt) {
        missingFields.push('기간 설정 오류 (시작일이 종료일보다 늦음)');
        errors.start_day = '시작 일자는 종료 일자보다 앞서거나 같아야 합니다.';
      }
    }

    if (isFieldTrip && sm && sd && subM && subD) {
      const subDt = new Date(year, subM - 1, subD);
      const deadline = getLatestSubmissionDeadline(sm, sd, year, 2, schoolHolidays);
      if (deadline && subDt > deadline) {
        const dMonth = deadline.getMonth() + 1;
        const dDay = deadline.getDate();
        const msg = `교외 체험학습 신청서는 시작일(${sm}월 ${sd}일) 기준 평일 2일 전인 ${dMonth}월 ${dDay}일까지 제출해야 합니다.`;
        missingFields.push(`신청서 제출 기한 초과 (최대 제출 가능일: ${dMonth}월 ${dDay}일)`);
        errors.submit_day = msg;
      }
    }

    if (isAbsenceReport) {
      if (em && ed && subM && subD) {
        const endDt = new Date(year, em - 1, ed);
        const subDt = new Date(year, subM - 1, subD);
        if (subDt <= endDt) {
          missingFields.push('신고서 제출 일자 (결석 종료일보다 이후여야 함)');
          errors.submit_day = '신고서 제출 일자는 결석 종료 일자보다 이후 날짜여야 합니다.';
        }
      }

      if (isDirectMode) {
        const tm = parseInt(formData.teacher_confirm_month, 10);
        const td = parseInt(formData.teacher_confirm_day, 10);
        if (subM && subD && tm && td) {
          const subDt = new Date(year, subM - 1, subD);
          const tchDt = new Date(year, tm - 1, td);
          if (tchDt < subDt) {
            missingFields.push('담임 확인 일자 (신고 제출일과 같거나 이후여야 함)');
            errors.teacher_confirm_day = '담임 확인 일자는 신고서 제출 일자와 같거나 이후 날짜여야 합니다.';
          }
        }
        if (em && ed && tm && td) {
          const endDt = new Date(year, em - 1, ed);
          const tchDt = new Date(year, tm - 1, td);
          const diffDays = Math.round((tchDt - endDt) / (1000 * 60 * 60 * 24));
          if (diffDays > 5) {
            missingFields.push(`담임 확인 일자 (결석 종료일로부터 ${diffDays}일 경과, 5일 이내)`);
            errors.teacher_confirm_day = `담임 확인 일자가 결석 종료일로부터 ${diffDays}일 경과했습니다. 5일 이내여야 합니다.`;
          }
        }
      }
    }

    if (missingFields.length > 0) {
      setValidationError({
        message: '필수 항목 누락, 자필 서명 미완료 또는 날짜 규칙 오류를 확인해 주세요.',
        missingFields
      });
      setFieldErrors(errors);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    setIsSubmitting(true);
    setValidationError(null);
    setFieldErrors({});

    const endpoint = isDirectMode
      ? `${apiBase}/api/submissions/complete-direct`
      : `${apiBase}/api/submissions`;

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template_id: selectedTemplate.id,
          data: formData
        })
      });

      const rawText = await response.text();
      let parsed = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { detail: rawText };
      }

      if (!response.ok) {
        const detail = parsed.detail || {};
        const errMessage =
          typeof detail === 'string'
            ? detail
            : detail.message || `처리 중 오류가 발생했습니다 (${response.status})`;
        setValidationError({
          message: errMessage,
          missingFields: detail.missing_fields || []
        });
        setFieldErrors(detail.field_errors || {});
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const sub = parsed.submission || {};
      const blobUrl = parsed.pdf_base64 ? base64ToPdfBlobUrl(parsed.pdf_base64) : null;

      setPdfPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return blobUrl;
      });
      setSubmissionResult(sub);
      if (onSubmissionCreated) onSubmissionCreated(sub);
      window.scrollTo({ top: 0, behavior: 'smooth' });

      // 즉시 완성 모드에서는 완성 PDF 자동 다운로드 제공
      if (isDirectMode && blobUrl) {
        triggerDownloadUrl(blobUrl, sub.filename || `${selectedTemplate.name}.pdf`);
      }
    } catch (err) {
      setValidationError({
        message: `서버 통신 오류가 발생했습니다: ${err.message}`,
        missingFields: []
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const getField = (id) => selectedTemplate?.fields?.find((f) => f.id === id);

  const renderSingleField = (fieldId, customLabel = null) => {
    const field = getField(fieldId);
    if (!field) return null;

    const isError = Boolean(fieldErrors[field.id]);
    const isRequired = field.required || field.color_tag === 'blue';
    const isDaysCount = field.id === 'days_count';
    const isSignName = field.id === 'sign_name' || field.id === 'student_name_sign';

    if (field.id === 'absence_type') {
      return (
        <div className="form-group">
          <label className="form-label">
            결석 구분 <span className="badge-required">필수</span>
          </label>
          <div className="segmented-choice">
            {['질병', '인정'].map((opt) => (
              <button
                key={opt}
                type="button"
                className={`segmented-choice-btn ${formData.absence_type === opt ? 'active' : ''}`}
                onClick={() => handleInputChange('absence_type', opt)}
              >
                {opt} 결석
              </button>
            ))}
          </div>
          {isError && <div className="error-text">{fieldErrors[field.id]}</div>}
        </div>
      );
    }

    if (field.id === 'privacy_agree' || field.id === 'sensitive_agree') {
      const checked = formData[field.id] === 'V' || formData[field.id] === true;
      return (
        <div className="form-group full-width">
          <label className={`consent-check-row ${checked ? 'checked' : ''} ${isError ? 'error' : ''}`}>
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => handleInputChange(field.id, e.target.checked ? 'V' : '')}
            />
            <span>
              <strong>{field.id === 'privacy_agree' ? '개인정보' : '민감정보'} 수집·이용에 동의합니다.</strong>
              <small>체크 시 PDF 양식의 [동의: □] 항목에 자동으로 체크 표시됩니다.</small>
            </span>
          </label>
          {isError && <div className="error-text">{fieldErrors[field.id]}</div>}
        </div>
      );
    }

    if (field.id.startsWith('proof_') && !field.id.includes('etc')) {
      const checked = formData[field.id] === 'O' || formData[field.id] === 'V' || formData[field.id] === true;
      return (
        <div className="form-group">
          <label className={`proof-check-row ${checked ? 'checked' : ''}`}>
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => handleInputChange(field.id, e.target.checked ? 'O' : '')}
            />
            <span>{field.label}</span>
          </label>
        </div>
      );
    }

    return (
      <div className={`form-group ${field.multiline ? 'full-width' : ''}`}>
        <label className="form-label">
          {customLabel || field.label}
          {isRequired ? (
            <span className="badge-required">필수</span>
          ) : (
            <span className="badge-optional">선택</span>
          )}
          {isDaysCount && <span className="label-helper">주말·휴업일 제외 자동 계산</span>}
          {isSignName && <span className="label-helper">학생 성명 자동 반영</span>}
        </label>

        {field.multiline ? (
          <textarea
            rows={5}
            className={`form-textarea ${isError ? 'error' : ''}`}
            placeholder={field.placeholder || '학습 목표, 주요 일정 및 탐방·체험 활동 내용을 구체적으로 입력해 주세요.'}
            value={formData[field.id] || ''}
            onChange={(e) => handleInputChange(field.id, e.target.value)}
          />
        ) : (
          <input
            type="text"
            className={`form-input ${isError ? 'error' : ''}`}
            placeholder={field.placeholder || `${field.label} 입력`}
            value={formData[field.id] || ''}
            onChange={(e) => handleInputChange(field.id, e.target.value)}
            readOnly={isDaysCount && Boolean(formData.days_count)}
          />
        )}
        {isError && <div className="error-text">{fieldErrors[field.id]}</div>}
      </div>
    );
  };

  const teacherReviewLink = submissionResult
    ? `${window.location.origin}${window.location.pathname}?tab=teacher&id=${encodeURIComponent(submissionResult.submission_id)}`
    : '';

  const handleCopyTeacherLink = async () => {
    if (!teacherReviewLink) return;
    try {
      await navigator.clipboard.writeText(teacherReviewLink);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
    } catch {
      // fallback
    }
  };

  return (
    <div className="filler-root">
      {/* 드라이브 연동 상태 표시 스트립 */}
      <div className={`drive-strip ${driveStatus?.configured ? 'connected' : 'local'}`}>
        <div className="drive-strip-left">
          <HardDrive size={15} />
          <span>
            {driveStatus?.configured
              ? 'Google Drive 자동 저장 및 제출 대장 시트 기록이 활성화되어 있습니다.'
              : '현재 임시 저장 모드로 실행 중입니다. 관리자 설정에서 Google Drive 브릿지를 연결하면 드라이브에 영구 저장됩니다.'}
          </span>
        </div>
        {driveStatus?.root_folder_url && (
          <a
            href={driveStatus.root_folder_url}
            target="_blank"
            rel="noreferrer"
            className="drive-strip-link"
          >
            <FolderOpen size={14} /> 드라이브 폴더
          </a>
        )}
      </div>

      {/* 작성 방식 선택 (2단계 vs 즉시 3인) */}
      <div className="workflow-switcher">
        <button
          type="button"
          className={`workflow-option ${workflowMode === 'two_step' ? 'active' : ''}`}
          onClick={() => {
            setWorkflowMode('two_step');
            setSubmissionResult(null);
            setValidationError(null);
          }}
        >
          <div className="workflow-option-head">
            <Send size={17} />
            <strong>학생·학부모 제출 (2단계 서명)</strong>
            <span className="workflow-chip">권장</span>
          </div>
          <p>가정에서 학생·학부모 자필 서명 후 제출하면, 담임교사가 서명함에서 확인·서명해 최종 PDF를 확정합니다.</p>
        </button>

        <button
          type="button"
          className={`workflow-option ${workflowMode === 'direct' ? 'active' : ''}`}
          onClick={() => {
            setWorkflowMode('direct');
            setSubmissionResult(null);
            setValidationError(null);
          }}
        >
          <div className="workflow-option-head">
            <Users size={17} />
            <strong>3인 즉시 작성·서명 (한 화면 완성)</strong>
          </div>
          <p>한 기기에서 학생·학부모·담임교사가 모두 서명하고 완성된 PDF를 즉시 다운로드·드라이브 저장합니다.</p>
        </button>
      </div>

      {/* 서식 선택 */}
      <div className="section-header">
        <h2 className="section-title">
          <FileText size={20} className="section-title-icon" /> 서식 선택
        </h2>
        <p className="section-desc">
          작성할 서식을 선택하면 표준 양식 1페이지에 입력 내용과 웹 자필 서명이 정밀 합성됩니다.
        </p>
      </div>

      <div className="template-grid">
        {templates.map((t) => {
          const isDocDomestic = t.id.includes('domestic');
          const isDocOverseas = t.id.includes('overseas');
          return (
            <button
              type="button"
              key={t.id}
              className={`template-card ${selectedTemplate?.id === t.id ? 'selected' : ''}`}
              onClick={() => handleTemplateChange(t)}
            >
              <div className="template-card-head">
                {isDocDomestic ? (
                  <Compass size={18} />
                ) : isDocOverseas ? (
                  <Plane size={18} />
                ) : (
                  <FileText size={18} />
                )}
                <span className="template-card-title">{t.name}</span>
              </div>
              <p className="template-card-desc">{t.description || '학교 표준 서식'}</p>
            </button>
          );
        })}
      </div>

      {/* 제출/완성 결과 패널 */}
      {submissionResult && (
        <div className={`result-panel ${submissionResult.status === 'completed' ? 'completed' : 'pending'}`}>
          <div className="result-panel-head">
            <CheckCircle2 size={22} />
            <div>
              <h3>
                {submissionResult.status === 'completed'
                  ? '최종 서명 완료 및 PDF 저장이 완료되었습니다.'
                  : '학생·학부모 서명이 접수되었습니다. (담임 서명 대기)'}
              </h3>
              <p className="result-meta">
                접수번호 <code>{submissionResult.submission_id}</code> · 파일명{' '}
                <code>{submissionResult.filename}</code>
              </p>
            </div>
          </div>

          <div className="result-details-grid">
            <div>
              <span className="result-k">저장 위치</span>
              <span className="result-v">
                {submissionResult.storage_mode === 'google_drive'
                  ? `Google Drive / ${submissionResult.folder_path}`
                  : `로컬 임시 저장 (${submissionResult.folder_path})`}
              </span>
            </div>
            <div>
              <span className="result-k">서명 현황</span>
              <span className="result-v">
                학생 {submissionResult.has_student_signature ? '완료' : '미완료'} · 학부모{' '}
                {submissionResult.has_guardian_signature ? '완료' : '미완료'} · 담임{' '}
                {submissionResult.has_teacher_signature ? '완료' : '대기 중'}
              </span>
            </div>
          </div>

          {submissionResult.status === 'pending_teacher' && (
            <div className="teacher-link-box">
              <div className="teacher-link-label">담임교사 확인 바로가기 링크</div>
              <div className="teacher-link-row">
                <input type="text" readOnly value={teacherReviewLink} className="form-input mono-input" />
                <button type="button" className="btn btn-secondary" onClick={handleCopyTeacherLink}>
                  {copiedLink ? <><Check size={15} /> 복사됨</> : <><Copy size={15} /> 링크 복사</>}
                </button>
              </div>
            </div>
          )}

          <div className="result-actions">
            {pdfPreviewUrl && (
              <>
                <a href={pdfPreviewUrl} target="_blank" rel="noreferrer" className="btn btn-secondary">
                  <Eye size={16} /> PDF 미리보기
                </a>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => triggerDownloadUrl(pdfPreviewUrl, submissionResult.filename)}
                >
                  <Download size={16} /> PDF 다운로드
                </button>
              </>
            )}

            {submissionResult.drive_url && (
              <a
                href={submissionResult.drive_url}
                target="_blank"
                rel="noreferrer"
                className="btn btn-primary"
              >
                <ExternalLink size={16} /> Google Drive에서 열기
              </a>
            )}

            {submissionResult.spreadsheet_url && (
              <a
                href={submissionResult.spreadsheet_url}
                target="_blank"
                rel="noreferrer"
                className="btn btn-secondary"
              >
                <FileSpreadsheet size={16} /> 제출 대장 시트
              </a>
            )}

            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => initFormState(selectedTemplate)}
            >
              <RefreshCw size={15} /> 새 문서 작성
            </button>
          </div>
        </div>
      )}

      {selectedTemplate && (
        <form onSubmit={handleSubmit} className="form-container">
          {validationError && (
            <div className="alert-banner" role="alert">
              <AlertTriangle className="alert-icon" size={20} />
              <div>
                <div className="alert-title">{validationError.message}</div>
                {validationError.missingFields?.length > 0 && (
                  <ul className="alert-list">
                    {validationError.missingFields.map((label, idx) => (
                      <li key={idx}>{label}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {isFieldTrip ? (
            <>
              {/* 1. 학생 인적사항 */}
              <section className="form-section">
                <div className="section-bar">
                  <User size={17} />
                  <h3>1. 학생 인적사항</h3>
                </div>
                <div className="form-grid four-col-head">
                  {renderSingleField('grade')}
                  {renderSingleField('class_num')}
                  {renderSingleField('student_num')}
                  {renderSingleField('student_name')}
                </div>
                <div className="form-grid" style={{ marginTop: '16px' }}>
                  {renderSingleField('address')}
                  {renderSingleField('phone')}
                </div>
              </section>

              {/* 2. 체험학습 기간 및 장소 */}
              <section className="form-section">
                <div className="section-bar">
                  {isOverseasFieldTrip ? <Plane size={17} /> : <MapPin size={17} />}
                  <h3>{isOverseasFieldTrip ? '2. 해외 체험학습 기간 및 목적지' : '2. 국내 체험학습 기간 및 장소'}</h3>
                </div>
                <div className="form-grid">
                  <div className="form-group full-width">
                    <label className="form-label">
                      체험학습 기간 <span className="badge-required">필수</span>
                    </label>
                    <div className="date-range-row">
                      <div className="date-pair">
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.start_day ? 'error' : ''}`}
                          placeholder="5"
                          value={formData.start_month || ''}
                          onChange={(e) => handleInputChange('start_month', e.target.value)}
                        />
                        <span>월</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.start_day ? 'error' : ''}`}
                          placeholder="6"
                          value={formData.start_day || ''}
                          onChange={(e) => handleInputChange('start_day', e.target.value)}
                        />
                        <span>일</span>
                      </div>
                      <span className="date-tilde">~</span>
                      <div className="date-pair">
                        <input
                          type="text"
                          inputMode="numeric"
                          className="form-input date-num"
                          placeholder="5"
                          value={formData.end_month || ''}
                          onChange={(e) => handleInputChange('end_month', e.target.value)}
                        />
                        <span>월</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          className="form-input date-num"
                          placeholder="8"
                          value={formData.end_day || ''}
                          onChange={(e) => handleInputChange('end_day', e.target.value)}
                        />
                        <span>일</span>
                      </div>
                      <div className="days-pill">
                        평일 인정 일수 <strong>{formData.days_count ? `${formData.days_count}일` : '자동 계산'}</strong>
                      </div>
                    </div>
                    {fieldErrors.start_day && <div className="error-text">{fieldErrors.start_day}</div>}

                    {holidayDeductions.length > 0 && (
                      <div className="holiday-note">
                        <span>기간 중 공휴일·학교 휴업일 {holidayDeductions.length}일이 자동 제외되었습니다:</span>
                        <div className="holiday-tags">
                          {holidayDeductions.map((d, i) => (
                            <span key={i} className="holiday-tag">
                              {d.displayDate} {d.name}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                  {renderSingleField('location')}
                </div>
              </section>

              {/* 3. 학습 계획 */}
              <section className="form-section">
                <div className="section-bar">
                  <BookOpen size={17} />
                  <h3>3. 학습 계획 (육하원칙 및 교육적 활동)</h3>
                </div>
                <div className="guide-note">
                  <Info size={16} />
                  <span>
                    여행 목적, 주요 일정, 방문지별 탐방·체험 활동과 정리 계획을 육하원칙에 맞추어 직접 작성해 주세요.
                  </span>
                </div>
                <div className="form-grid">
                  {renderSingleField('study_plan')}
                </div>
              </section>

              {/* 4. 신청 제출 및 학생·학부모 웹 자필 서명 */}
              <section className="form-section">
                <div className="section-bar">
                  <CheckSquare size={17} />
                  <h3>4. 신청 제출 및 학생·학부모 자필 서명</h3>
                </div>
                <div className="form-grid">
                  <div className="form-group full-width">
                    <label className="form-label">
                      신청 제출 일자 <span className="badge-required">필수</span>
                      <span className="label-helper">시작일 기준 평일 2일 전까지</span>
                    </label>
                    <div className="date-pair">
                      <input
                        type="text"
                        inputMode="numeric"
                        className={`form-input date-num ${fieldErrors.submit_day ? 'error' : ''}`}
                        placeholder="4"
                        value={formData.submit_month || ''}
                        onChange={(e) => handleInputChange('submit_month', e.target.value)}
                      />
                      <span>월</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        className={`form-input date-num ${fieldErrors.submit_day ? 'error' : ''}`}
                        placeholder="29"
                        value={formData.submit_day || ''}
                        onChange={(e) => handleInputChange('submit_day', e.target.value)}
                      />
                      <span>일</span>
                      <button
                        type="button"
                        className="btn-inline"
                        onClick={() => fillToday('submit_month', 'submit_day')}
                      >
                        오늘 날짜
                      </button>
                    </div>
                    {latestFieldTripDeadline && (
                      <div className="deadline-hint">
                        <Clock size={14} />
                        최대 제출 가능일: {latestFieldTripDeadline.getMonth() + 1}월 {latestFieldTripDeadline.getDate()}일 (주말·공휴일·학교 휴업일 제외 평일 2일 전)
                      </div>
                    )}
                    {fieldErrors.submit_day && <div className="error-text">{fieldErrors.submit_day}</div>}
                  </div>

                  {renderSingleField('student_name_sign')}
                  {renderSingleField('parent_name_sign')}

                  <div className="form-group">
                    <SignaturePad
                      label="학생 자필 서명"
                      roleLabel="학생"
                      value={formData.student_signature || ''}
                      onChange={(val) => handleInputChange('student_signature', val)}
                      error={fieldErrors.student_signature}
                    />
                  </div>
                  <div className="form-group">
                    <SignaturePad
                      label="학부모 자필 서명"
                      roleLabel="학부모"
                      value={formData.guardian_signature || ''}
                      onChange={(val) => handleInputChange('guardian_signature', val)}
                      error={fieldErrors.guardian_signature}
                    />
                  </div>
                </div>
              </section>

              {/* 5. 담임 결재 영역 */}
              <section className={`form-section ${!isDirectMode ? 'section-deferred' : ''}`}>
                <div className="section-bar">
                  <UserCheck size={17} />
                  <h3>5. 담임교사 결재란</h3>
                </div>
                {!isDirectMode ? (
                  <p className="deferred-desc">
                    2단계 서명 모드에서는 제출 완료 후 담임교사가 <strong>교사 서명함</strong>에서 신청 내역을 검토하고 결재일과 담임 자필 서명을 입력해 최종 PDF를 확정합니다.
                  </p>
                ) : (
                  <div className="form-grid">
                    <div className="form-group">
                      <label className="form-label">
                        결재일 <span className="badge-required">필수</span>
                      </label>
                      <div className="date-pair">
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.approval_month ? 'error' : ''}`}
                          placeholder="4"
                          value={formData.approval_month || ''}
                          onChange={(e) => handleInputChange('approval_month', e.target.value)}
                        />
                        <span>월</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.approval_day ? 'error' : ''}`}
                          placeholder="29"
                          value={formData.approval_day || ''}
                          onChange={(e) => handleInputChange('approval_day', e.target.value)}
                        />
                        <span>일</span>
                        <button
                          type="button"
                          className="btn-inline"
                          onClick={() => fillToday('approval_month', 'approval_day')}
                        >
                          오늘 날짜
                        </button>
                      </div>
                      {(fieldErrors.approval_month || fieldErrors.approval_day) && (
                        <div className="error-text">{fieldErrors.approval_month || fieldErrors.approval_day}</div>
                      )}
                    </div>

                    <div className="form-group">
                      <label className="form-label">
                        담임교사 성명 <span className="badge-optional">대장 기록용</span>
                      </label>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="박지훈"
                        value={formData.teacher_name || ''}
                        onChange={(e) => handleInputChange('teacher_name', e.target.value)}
                      />
                    </div>

                    <div className="form-group full-width">
                      <SignaturePad
                        label="담임 결재 자필 서명"
                        roleLabel="담임교사"
                        value={formData.teacher_signature || ''}
                        onChange={(val) => handleInputChange('teacher_signature', val)}
                        error={fieldErrors.teacher_signature}
                        enableTeacherPreset
                      />
                    </div>
                  </div>
                )}
              </section>
            </>
          ) : (
            /* ======================================================== */
            /* CASE B: 2026학년도 결석신고서 */
            /* ======================================================== */
            <>
              <section className="form-section">
                <div className="section-bar">
                  <User size={17} />
                  <h3>1. 학생 인적사항</h3>
                </div>
                <div className="form-grid four-col-head">
                  {renderSingleField('grade')}
                  {renderSingleField('class_num')}
                  {renderSingleField('student_num')}
                  {renderSingleField('student_name')}
                </div>
              </section>

              <section className="form-section">
                <div className="section-bar">
                  <Calendar size={17} />
                  <h3>2. 결석 기간 및 사유</h3>
                </div>
                <div className="form-grid">
                  {renderSingleField('absence_type')}
                  {renderSingleField('reason_detail')}

                  <div className="form-group full-width">
                    <label className="form-label">
                      결석 시작일 및 종료일 <span className="badge-required">필수</span>
                    </label>
                    <div className="date-range-row">
                      <div className="date-pair">
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.start_day ? 'error' : ''}`}
                          placeholder="9"
                          value={formData.start_month || ''}
                          onChange={(e) => handleInputChange('start_month', e.target.value)}
                        />
                        <span>월</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.start_day ? 'error' : ''}`}
                          placeholder="1"
                          value={formData.start_day || ''}
                          onChange={(e) => handleInputChange('start_day', e.target.value)}
                        />
                        <span>일</span>
                      </div>
                      <span className="date-tilde">~</span>
                      <div className="date-pair">
                        <input
                          type="text"
                          inputMode="numeric"
                          className="form-input date-num"
                          placeholder="9"
                          value={formData.end_month || ''}
                          onChange={(e) => handleInputChange('end_month', e.target.value)}
                        />
                        <span>월</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          className="form-input date-num"
                          placeholder="3"
                          value={formData.end_day || ''}
                          onChange={(e) => handleInputChange('end_day', e.target.value)}
                        />
                        <span>일</span>
                      </div>
                      <div className="days-pill">
                        평일 결석 일수 <strong>{formData.days_count ? `${formData.days_count}일` : '자동 계산'}</strong>
                      </div>
                    </div>
                    {fieldErrors.start_day && <div className="error-text">{fieldErrors.start_day}</div>}

                    {holidayDeductions.length > 0 && (
                      <div className="holiday-note">
                        <span>결석 기간 중 공휴일·학교 휴업일 {holidayDeductions.length}일이 자동 제외되었습니다:</span>
                        <div className="holiday-tags">
                          {holidayDeductions.map((d, i) => (
                            <span key={i} className="holiday-tag">
                              {d.displayDate} {d.name}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </section>

              <section className="form-section">
                <div className="section-bar">
                  <Paperclip size={17} />
                  <h3>3. 증빙서류 확인 (선택 사항)</h3>
                </div>
                <div className="form-grid">
                  {renderSingleField('proof_1')}
                  {renderSingleField('proof_2')}
                  {renderSingleField('proof_3')}
                  {renderSingleField('proof_4_etc')}
                </div>
              </section>

              <section className="form-section">
                <div className="section-bar">
                  <CheckSquare size={17} />
                  <h3>4. 신고서 제출 및 학생·보호자 자필 서명</h3>
                </div>
                <div className="form-grid">
                  <div className="form-group full-width">
                    <label className="form-label">
                      신고서 제출 일자 <span className="badge-required">필수</span>
                      <span className="label-helper">결석 종료일 이후 날짜</span>
                    </label>
                    <div className="date-pair">
                      <input
                        type="text"
                        inputMode="numeric"
                        className={`form-input date-num ${fieldErrors.submit_day ? 'error' : ''}`}
                        placeholder="9"
                        value={formData.submit_month || ''}
                        onChange={(e) => handleInputChange('submit_month', e.target.value)}
                      />
                      <span>월</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        className={`form-input date-num ${fieldErrors.submit_day ? 'error' : ''}`}
                        placeholder="4"
                        value={formData.submit_day || ''}
                        onChange={(e) => handleInputChange('submit_day', e.target.value)}
                      />
                      <span>일</span>
                      <button
                        type="button"
                        className="btn-inline"
                        onClick={() => fillToday('submit_month', 'submit_day')}
                      >
                        오늘 날짜
                      </button>
                    </div>
                    {fieldErrors.submit_day && <div className="error-text">{fieldErrors.submit_day}</div>}
                  </div>

                  {renderSingleField('sign_name')}
                  {renderSingleField('guardian_name')}

                  <div className="form-group">
                    <SignaturePad
                      label="본인(학생) 자필 서명"
                      roleLabel="학생"
                      value={formData.student_signature || ''}
                      onChange={(val) => handleInputChange('student_signature', val)}
                      error={fieldErrors.student_signature}
                    />
                  </div>
                  <div className="form-group">
                    <SignaturePad
                      label="보호자(법정대리인) 자필 서명"
                      roleLabel="학부모"
                      value={formData.guardian_signature || ''}
                      onChange={(val) => handleInputChange('guardian_signature', val)}
                      error={fieldErrors.guardian_signature}
                    />
                  </div>

                  {renderSingleField('privacy_agree')}
                  {renderSingleField('sensitive_agree')}
                </div>
              </section>

              <section className={`form-section ${!isDirectMode ? 'section-deferred' : ''}`}>
                <div className="section-bar">
                  <UserCheck size={17} />
                  <h3>5. 담임교사 확인 및 서명</h3>
                </div>
                {!isDirectMode ? (
                  <p className="deferred-desc">
                    2단계 서명 모드에서는 제출 완료 후 담임교사가 <strong>교사 서명함</strong>에서 확인 방법·내용과 담임 자필 서명을 입력해 최종 PDF를 완성합니다.
                  </p>
                ) : (
                  <div className="form-grid">
                    {renderSingleField('teacher_opinion_reason')}
                    {renderSingleField('teacher_proof_check')}

                    <div className="form-group">
                      <label className="form-label">
                        담임 확인 일자 <span className="badge-required">필수</span>
                        <span className="label-helper">결석 종료일로부터 5일 이내</span>
                      </label>
                      <div className="date-pair">
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.teacher_confirm_day ? 'error' : ''}`}
                          placeholder="9"
                          value={formData.teacher_confirm_month || ''}
                          onChange={(e) => handleInputChange('teacher_confirm_month', e.target.value)}
                        />
                        <span>월</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          className={`form-input date-num ${fieldErrors.teacher_confirm_day ? 'error' : ''}`}
                          placeholder="5"
                          value={formData.teacher_confirm_day || ''}
                          onChange={(e) => handleInputChange('teacher_confirm_day', e.target.value)}
                        />
                        <span>일</span>
                        <button
                          type="button"
                          className="btn-inline"
                          onClick={() => fillToday('teacher_confirm_month', 'teacher_confirm_day')}
                        >
                          오늘 날짜
                        </button>
                      </div>
                      {fieldErrors.teacher_confirm_day && (
                        <div className="error-text">{fieldErrors.teacher_confirm_day}</div>
                      )}
                    </div>

                    {renderSingleField('teacher_name')}

                    <div className="form-group full-width">
                      <SignaturePad
                        label="담임교사 자필 서명"
                        roleLabel="담임교사"
                        value={formData.teacher_signature || ''}
                        onChange={(val) => handleInputChange('teacher_signature', val)}
                        error={fieldErrors.teacher_signature}
                        enableTeacherPreset
                      />
                    </div>
                  </div>
                )}
              </section>
            </>
          )}

          <div className="form-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => initFormState(selectedTemplate)}
              disabled={isSubmitting}
            >
              <RefreshCw size={16} /> 내용 초기화
            </button>

            <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
              {isSubmitting ? (
                '처리 및 저장 중...'
              ) : isDirectMode ? (
                <>
                  <Download size={17} /> 최종 PDF 완성 및 드라이브 저장
                </>
              ) : (
                <>
                  <Send size={17} /> 서명 제출 및 담임 확인 요청
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
