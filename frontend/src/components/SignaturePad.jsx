import React, { useRef, useState, useEffect, useCallback } from 'react';
import {
  PenTool,
  RotateCcw,
  Trash2,
  Check,
  BookmarkCheck,
  BookmarkPlus,
  X
} from 'lucide-react';
import {
  loadTeacherSignaturePreset,
  saveTeacherSignaturePreset,
  clearTeacherSignaturePreset
} from '../utils/signaturePreset';

const PEN_COLORS = [
  { id: 'black', label: '검정 잉크', hex: '#0f172a' },
  { id: 'navy', label: '남색 볼펜', hex: '#1e3a8a' }
];

const PEN_WIDTHS = [
  { id: 'thin', label: '얇게', value: 2.0 },
  { id: 'normal', label: '보통', value: 3.0 },
  { id: 'thick', label: '굵게', value: 4.4 }
];

/**
 * 캔버스에서 잉크가 실제 그려진 영역만 여백을 잘라 투명 배경 PNG Data URL로 반환합니다.
 * PDF 서명란 크기에 맞추어 축소될 때 서명이 작아지거나 치우치는 문제를 방지합니다.
 */
function trimCanvasToPngDataUrl(canvas, padding = 10) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || w === 0 || h === 0) return '';

  const imgData = ctx.getImageData(0, 0, w, h).data;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    const rowOffset = y * w * 4;
    for (let x = 0; x < w; x++) {
      const alpha = imgData[rowOffset + x * 4 + 3];
      if (alpha > 12) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return '';
  }

  const cropX = Math.max(0, minX - padding);
  const cropY = Math.max(0, minY - padding);
  const cropW = Math.min(w - cropX, maxX - minX + 1 + padding * 2);
  const cropH = Math.min(h - cropY, maxY - minY + 1 + padding * 2);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = cropW;
  outCanvas.height = cropH;
  const outCtx = outCanvas.getContext('2d');
  outCtx.drawImage(canvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
  return outCanvas.toDataURL('image/png');
}

export default function SignaturePad({
  label = '자필 서명',
  roleLabel = '',
  value = '',
  onChange,
  required = true,
  error = '',
  enableTeacherPreset = false,
  height = 156,
  hint = '마우스, 손가락 또는 스타일러스 펜으로 직접 서명해 주세요.'
}) {
  const canvasRef = useRef(null);
  const strokesRef = useRef([]); // [{ color, width, points: [{x,y,t}] }]
  const currentStrokeRef = useRef(null);
  const isDrawingRef = useRef(false);
  const lastEmittedRef = useRef('');

  const [penColor, setPenColor] = useState(PEN_COLORS[0].hex);
  const [penWidth, setPenWidth] = useState(PEN_WIDTHS[1].value);
  const [strokeCount, setStrokeCount] = useState(0);
  const [hasExternalImage, setHasExternalImage] = useState(false);
  const [savedPreset, setSavedPreset] = useState(() =>
    enableTeacherPreset ? loadTeacherSignaturePreset() : ''
  );
  const [presetNotice, setPresetNotice] = useState('');

  const drawStroke = useCallback((ctx, stroke) => {
    const pts = stroke.points;
    if (!pts || pts.length === 0) return;

    ctx.save();
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, stroke.width * 0.55, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    ctx.lineWidth = stroke.width;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);

    for (let i = 1; i < pts.length - 1; i++) {
      const midX = (pts[i].x + pts[i + 1].x) / 2;
      const midY = (pts[i].y + pts[i + 1].y) / 2;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
    ctx.restore();
  }, []);

  const redrawCanvas = useCallback(
    (externalImgDataUrl = null) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const targetW = Math.max(1, Math.round(rect.width * dpr));
      const targetH = Math.max(1, Math.round(rect.height * dpr));

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      if (externalImgDataUrl) {
        const img = new Image();
        img.onload = () => {
          const pad = 16 * dpr;
          const availW = Math.max(10, canvas.width - pad * 2);
          const availH = Math.max(10, canvas.height - pad * 2);
          const scale = Math.min(availW / img.width, availH / img.height);
          const drawW = img.width * scale;
          const drawH = img.height * scale;
          const dx = (canvas.width - drawW) / 2;
          const dy = (canvas.height - drawH) / 2;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, dx, dy, drawW, drawH);
        };
        img.src = externalImgDataUrl;
        return;
      }

      ctx.scale(dpr, dpr);
      strokesRef.current.forEach((stroke) => drawStroke(ctx, stroke));
    },
    [drawStroke]
  );

  // Sync when `value` is cleared or set externally (e.g. preset applied or form reset)
  useEffect(() => {
    if (!value) {
      strokesRef.current = [];
      setStrokeCount(0);
      setHasExternalImage(false);
      lastEmittedRef.current = '';
      redrawCanvas(null);
    } else if (value !== lastEmittedRef.current) {
      strokesRef.current = [];
      setStrokeCount(0);
      setHasExternalImage(true);
      lastEmittedRef.current = value;
      redrawCanvas(value);
    }
  }, [value, redrawCanvas]);

  // Handle container resize cleanly
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (hasExternalImage && value) {
        redrawCanvas(value);
      } else {
        redrawCanvas(null);
      }
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [hasExternalImage, value, redrawCanvas]);

  const getLocalPoint = (e) => {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      t: Date.now()
    };
  };

  const emitTrimmedSignature = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dataUrl = trimCanvasToPngDataUrl(canvas, 12);
    lastEmittedRef.current = dataUrl;
    if (onChange) onChange(dataUrl);
  }, [onChange]);

  const handlePointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (canvas.setPointerCapture) {
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }

    // If an external preset image was shown and user starts drawing, start fresh strokes
    if (hasExternalImage) {
      setHasExternalImage(false);
      strokesRef.current = [];
      redrawCanvas(null);
    }

    // Ensure backing store matches current CSS size
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      redrawCanvas(null);
    }

    const pt = getLocalPoint(e);
    const stroke = {
      color: penColor,
      width: e.pointerType === 'pen' && e.pressure > 0 ? Math.max(1.5, penWidth * (0.65 + e.pressure * 0.7)) : penWidth,
      points: [pt]
    };

    isDrawingRef.current = true;
    currentStrokeRef.current = stroke;
    strokesRef.current.push(stroke);

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawStroke(ctx, stroke);
  };

  const handlePointerMove = (e) => {
    if (!isDrawingRef.current || !currentStrokeRef.current) return;
    e.preventDefault();

    const pt = getLocalPoint(e);
    const pts = currentStrokeRef.current.points;
    const prev = pts[pts.length - 1];
    const dist = Math.hypot(pt.x - prev.x, pt.y - prev.y);
    if (dist < 1.2) return;

    pts.push(pt);
    redrawCanvas(null);
  };

  const finishStroke = () => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    currentStrokeRef.current = null;
    setStrokeCount(strokesRef.current.length);
    emitTrimmedSignature();
  };

  const handleUndo = () => {
    if (hasExternalImage) {
      handleClear();
      return;
    }
    if (strokesRef.current.length === 0) return;
    strokesRef.current.pop();
    setStrokeCount(strokesRef.current.length);
    redrawCanvas(null);
    if (strokesRef.current.length === 0) {
      lastEmittedRef.current = '';
      if (onChange) onChange('');
    } else {
      emitTrimmedSignature();
    }
  };

  const handleClear = () => {
    strokesRef.current = [];
    currentStrokeRef.current = null;
    isDrawingRef.current = false;
    setStrokeCount(0);
    setHasExternalImage(false);
    lastEmittedRef.current = '';
    redrawCanvas(null);
    if (onChange) onChange('');
  };

  const handleSavePreset = () => {
    if (!value) return;
    if (saveTeacherSignaturePreset(value)) {
      setSavedPreset(value);
      setPresetNotice('현재 담임 서명을 이 기기에 저장했습니다.');
      setTimeout(() => setPresetNotice(''), 2600);
    }
  };

  const handleApplyPreset = () => {
    if (!savedPreset) return;
    strokesRef.current = [];
    setStrokeCount(0);
    setHasExternalImage(true);
    lastEmittedRef.current = savedPreset;
    redrawCanvas(savedPreset);
    if (onChange) onChange(savedPreset);
  };

  const handleDeletePreset = () => {
    clearTeacherSignaturePreset();
    setSavedPreset('');
    setPresetNotice('저장된 담임 서명을 삭제했습니다.');
    setTimeout(() => setPresetNotice(''), 2200);
  };

  const isSigned = Boolean(value && value.startsWith('data:image/'));

  return (
    <div className={`sig-pad-wrapper ${error ? 'has-error' : ''} ${isSigned ? 'is-signed' : ''}`}>
      {/* Header Row */}
      <div className="sig-pad-header">
        <div className="sig-pad-title-row">
          <PenTool size={15} className="sig-pad-icon" />
          <span className="sig-pad-label">{label}</span>
          {roleLabel && <span className="sig-role-tag">{roleLabel}</span>}
          {required && <span className="badge-required">필수</span>}
        </div>
        <span className={`sig-status-pill ${isSigned ? 'done' : 'empty'}`}>
          {isSigned ? (
            <>
              <Check size={13} /> 서명 완료
            </>
          ) : (
            '서명 대기'
          )}
        </span>
      </div>

      {/* Teacher Preset Bar */}
      {enableTeacherPreset && (
        <div className="sig-preset-bar">
          {savedPreset ? (
            <div className="sig-preset-saved-group">
              <button
                type="button"
                className="sig-preset-apply-btn"
                onClick={handleApplyPreset}
              >
                <img src={savedPreset} alt="저장된 담임 서명" className="sig-preset-thumb" />
                <span>
                  <BookmarkCheck size={14} /> 저장된 내 서명 적용
                </span>
              </button>
              <button
                type="button"
                className="sig-icon-btn subtle"
                onClick={handleDeletePreset}
                title="저장된 서명 삭제"
                aria-label="저장된 서명 삭제"
              >
                <X size={14} />
              </button>
            </div>
          ) : (
            <span className="sig-preset-hint">
              자주 쓰는 담임 서명을 아래에 그린 뒤 저장하면 다음 문서부터 원클릭 적용됩니다.
            </span>
          )}

          {isSigned && (
            <button
              type="button"
              className="sig-preset-save-btn"
              onClick={handleSavePreset}
            >
              <BookmarkPlus size={14} /> 내 서명으로 저장
            </button>
          )}
        </div>
      )}

      {presetNotice && <div className="sig-preset-notice">{presetNotice}</div>}

      {/* Canvas Surface */}
      <div className="sig-canvas-stage" style={{ height: `${height}px` }}>
        {!isSigned && (
          <div className="sig-canvas-placeholder" aria-hidden="true">
            <span className="sig-placeholder-main">여기에 자필로 서명해 주세요</span>
            <span className="sig-placeholder-sub">{hint}</span>
          </div>
        )}
        <div className="sig-baseline" aria-hidden="true" />
        <canvas
          ref={canvasRef}
          className="sig-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          onPointerLeave={finishStroke}
        />
      </div>

      {/* Toolbar Footer */}
      <div className="sig-pad-toolbar">
        <div className="sig-tool-group">
          <div className="sig-color-dots" role="group" aria-label="잉크 색상">
            {PEN_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`sig-color-dot ${penColor === c.hex ? 'active' : ''}`}
                style={{ backgroundColor: c.hex }}
                onClick={() => setPenColor(c.hex)}
                title={c.label}
                aria-label={c.label}
              />
            ))}
          </div>

          <div className="sig-width-group" role="group" aria-label="펜 굵기">
            {PEN_WIDTHS.map((w) => (
              <button
                key={w.id}
                type="button"
                className={`sig-width-btn ${penWidth === w.value ? 'active' : ''}`}
                onClick={() => setPenWidth(w.value)}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>

        <div className="sig-tool-group">
          <button
            type="button"
            className="sig-action-btn"
            onClick={handleUndo}
            disabled={strokeCount === 0 && !hasExternalImage}
          >
            <RotateCcw size={13} /> 되돌리기
          </button>
          <button
            type="button"
            className="sig-action-btn danger"
            onClick={handleClear}
            disabled={!isSigned}
          >
            <Trash2 size={13} /> 지우기
          </button>
        </div>
      </div>

      {error && <div className="error-text">{error}</div>}
    </div>
  );
}
