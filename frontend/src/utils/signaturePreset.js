const TEACHER_SIG_KEY = 'stamp_teacher_signature_preset_v1';
const TEACHER_NAME_KEY = 'stamp_teacher_name_preset_v1';

export function loadTeacherSignaturePreset() {
  try {
    return localStorage.getItem(TEACHER_SIG_KEY) || '';
  } catch {
    return '';
  }
}

export function saveTeacherSignaturePreset(dataUrl) {
  try {
    if (!dataUrl) {
      localStorage.removeItem(TEACHER_SIG_KEY);
    } else {
      localStorage.setItem(TEACHER_SIG_KEY, dataUrl);
    }
    return true;
  } catch {
    return false;
  }
}

export function clearTeacherSignaturePreset() {
  try {
    localStorage.removeItem(TEACHER_SIG_KEY);
  } catch {
    // ignore
  }
}

export function loadTeacherNamePreset() {
  try {
    return localStorage.getItem(TEACHER_NAME_KEY) || '';
  } catch {
    return '';
  }
}

export function saveTeacherNamePreset(name) {
  try {
    if (name && name.trim()) {
      localStorage.setItem(TEACHER_NAME_KEY, name.trim());
    }
  } catch {
    // ignore
  }
}

export function base64ToPdfBlobUrl(pdfBase64) {
  const binary = atob(pdfBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: 'application/pdf' });
  return URL.createObjectURL(blob);
}

export function triggerDownloadUrl(url, filename) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename || 'Stamp_Document.pdf';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function createSampleSignatureDataUrl(label = '서명') {
  const canvas = document.createElement('canvas');
  canvas.width = 260;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.beginPath();
  ctx.moveTo(28, 66);
  ctx.quadraticCurveTo(56, 18, 86, 56);
  ctx.quadraticCurveTo(116, 82, 146, 30);
  ctx.quadraticCurveTo(176, 20, 206, 56);
  ctx.quadraticCurveTo(222, 64, 236, 36);
  ctx.stroke();

  if (label) {
    ctx.font = 'italic 600 13px sans-serif';
    ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
    ctx.fillText(label, 12, 20);
  }
  return canvas.toDataURL('image/png');
}
