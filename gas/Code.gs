/**
 * ============================================================================
 * 스탬프 (Stamp) — Google Drive & Google Sheets 연동 브릿지 (Apps Script)
 * ============================================================================
 * [배포 방법]
 * 1. https://script.google.com 에서 새 프로젝트 생성 후 이 코드를 전체 붙여넣기 합니다.
 * 2. 아래 CONFIG의 API_SECRET 값을 원하는 비밀 문자열로 변경합니다.
 * 3. 상단 함수 선택에서 `setupStampDrive`를 선택하고 [실행]하여 Drive/Sheets 권한을 승인합니다.
 * 4. 우측 상단 [배포] -> [새 배포] -> 유형: [웹 앱]
 *    - 실행 주체: 나 (교사 본인 Google 계정)
 *    - 액세스 권한이 있는 사용자: 모든 사용자
 * 5. 발급된 웹 앱 URL(`/exec`)과 API_SECRET을 Vercel 프로젝트 환경변수에 등록합니다:
 *    - STAMP_GAS_WEBAPP_URL = <웹 앱 URL>
 *    - STAMP_GAS_API_SECRET = <설정한 API_SECRET>
 * ============================================================================
 */

const CONFIG = {
  ROOT_FOLDER_NAME: '2026_스탬프_제출서류',
  ROOT_FOLDER_ID: '', // 특정 기존 폴더를 쓰고 싶다면 폴더 ID 입력 (비워두면 자동 생성)
  SPREADSHEET_NAME: '2026_스탬프_제출대장',
  SPREADSHEET_ID: '', // 특정 기존 스프레드시트를 쓰고 싶다면 시트 ID 입력 (비워두면 자동 생성)
  SHEET_TAB_NAME: '제출대장',
  DATA_FOLDER_NAME: '_submissions_data',
  PENDING_FOLDER_NAME: '_서명대기',
  // Vercel 환경변수 STAMP_GAS_API_SECRET과 동일한 값으로 맞춰주세요.
  API_SECRET: 'change-this-to-your-secret-token',
};

const SHEET_HEADERS = [
  '제출ID',
  '상태',
  '제출일시',
  '확정일시',
  '서식종류',
  '학년',
  '반',
  '번호',
  '학번',
  '학생성명',
  '보호자성명',
  '기간',
  '일수',
  '담임교사',
  '학생서명',
  '학부모서명',
  '교사서명',
  '저장폴더',
  'PDF파일명',
  'PDF링크',
  'template_id',
  'drive_file_id',
  'json_file_id',
  'status_code',
];

function getEffectiveSecret_() {
  const propSecret = PropertiesService.getScriptProperties().getProperty('STAMP_GAS_API_SECRET');
  return (propSecret || CONFIG.API_SECRET || '').trim();
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

/**
 * 최초 1회 수동 실행용: 권한 승인 + 루트 폴더 & 제출대장 시트 즉시 생성 확인
 */
function setupStampDrive() {
  const ws = ensureWorkspace_();
  Logger.log('=== 스탬프 Google Drive 초기 설정 완료 ===');
  Logger.log('루트 폴더: ' + ws.rootFolder.getName() + ' -> ' + ws.rootFolder.getUrl());
  Logger.log('제출대장 시트: ' + ws.spreadsheet.getName() + ' -> ' + ws.spreadsheet.getUrl());
}

function doGet() {
  return jsonOut_({
    ok: true,
    service: 'Stamp Google Drive & Sheets Bridge',
    version: '2.0.0',
    message: '웹앱 브릿지가 정상 작동 중입니다. POST 요청으로 연동하세요.',
  });
}

function constantTimeEquals_(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const req = JSON.parse(raw);

    const expectedSecret = getEffectiveSecret_();
    const providedSecret = String(req.secret || '').trim();
    if (!expectedSecret || expectedSecret === 'change-this-to-your-secret-token') {
      return jsonOut_({ ok: false, error: 'Apps Script 서버에 유효한 API_SECRET이 설정되지 않았습니다.' });
    }
    if (!constantTimeEquals_(providedSecret, expectedSecret)) {
      return jsonOut_({ ok: false, error: '인증 토큰(API_SECRET)이 일치하지 않습니다.' });
    }

    const action = String(req.action || '').trim();
    switch (action) {
      case 'ping':
        return jsonOut_(handlePing_());
      case 'create_submission':
        return jsonOut_(handleSaveSubmission_(req, 'pending_teacher'));
      case 'complete_direct':
        return jsonOut_(handleSaveSubmission_(req, 'completed'));
      case 'complete_submission':
        return jsonOut_(handleSaveSubmission_(req, 'completed'));
      case 'list_submissions':
        return jsonOut_(handleListSubmissions_(req));
      case 'get_submission':
        return jsonOut_(handleGetSubmission_(req));
      case 'delete_submission':
        return jsonOut_(handleDeleteSubmission_(req));
      default:
        return jsonOut_({ ok: false, error: '지원하지 않는 요청 액션입니다: ' + action });
    }
  } catch (err) {
    return jsonOut_({
      ok: false,
      error: (err && err.message) ? err.message : String(err),
    });
  } finally {
    try {
      lock.releaseLock();
    } catch (_) {}
  }
}

// ============================================================================
// Workspace (Folder & Sheet) Helpers
// ============================================================================
function getOrCreateFolderByName_(parent, name) {
  const iter = parent ? parent.getFoldersByName(name) : DriveApp.getFoldersByName(name);
  if (iter.hasNext()) {
    return iter.next();
  }
  return parent ? parent.createFolder(name) : DriveApp.createFolder(name);
}

function ensureWorkspace_() {
  const props = PropertiesService.getScriptProperties();

  // 1. 루트 폴더 확보
  let rootFolder = null;
  const savedFolderId = (CONFIG.ROOT_FOLDER_ID || props.getProperty('STAMP_ROOT_FOLDER_ID') || '').trim();
  if (savedFolderId) {
    try {
      const f = DriveApp.getFolderById(savedFolderId);
      if (!f.isTrashed()) rootFolder = f;
    } catch (_) {}
  }
  if (!rootFolder) {
    rootFolder = getOrCreateFolderByName_(null, CONFIG.ROOT_FOLDER_NAME);
    props.setProperty('STAMP_ROOT_FOLDER_ID', rootFolder.getId());
  }

  // 2. 내부 데이터 / 서명대기 폴더 확보
  const dataFolder = getOrCreateFolderByName_(rootFolder, CONFIG.DATA_FOLDER_NAME);
  const pendingFolder = getOrCreateFolderByName_(rootFolder, CONFIG.PENDING_FOLDER_NAME);

  // 3. 제출대장 스프레드시트 확보
  let spreadsheet = null;
  const savedSheetId = (CONFIG.SPREADSHEET_ID || props.getProperty('STAMP_SPREADSHEET_ID') || '').trim();
  if (savedSheetId) {
    try {
      const file = DriveApp.getFileById(savedSheetId);
      if (!file.isTrashed()) {
        spreadsheet = SpreadsheetApp.openById(savedSheetId);
      }
    } catch (_) {}
  }

  if (!spreadsheet) {
    const existingFiles = rootFolder.getFilesByName(CONFIG.SPREADSHEET_NAME);
    while (existingFiles.hasNext()) {
      const f = existingFiles.next();
      if (!f.isTrashed() && f.getMimeType() === MimeType.GOOGLE_SHEETS) {
        spreadsheet = SpreadsheetApp.openById(f.getId());
        break;
      }
    }
  }

  if (!spreadsheet) {
    spreadsheet = SpreadsheetApp.create(CONFIG.SPREADSHEET_NAME);
    const ssFile = DriveApp.getFileById(spreadsheet.getId());
    ssFile.moveTo(rootFolder);
  }
  props.setProperty('STAMP_SPREADSHEET_ID', spreadsheet.getId());

  let sheet = spreadsheet.getSheetByName(CONFIG.SHEET_TAB_NAME);
  if (!sheet) {
    sheet = spreadsheet.getSheets()[0];
    sheet.setName(CONFIG.SHEET_TAB_NAME);
  }

  if (sheet.getLastRow() === 0) {
    sheet.appendRow(SHEET_HEADERS);
    sheet.setFrozenRows(1);
    const headerRange = sheet.getRange(1, 1, 1, SHEET_HEADERS.length);
    headerRange
      .setFontWeight('bold')
      .setBackground('#1e3a8a')
      .setFontColor('#ffffff')
      .setHorizontalAlignment('center');
    sheet.setColumnWidth(1, 155);
    sheet.setColumnWidth(2, 105);
    sheet.setColumnWidth(3, 145);
    sheet.setColumnWidth(4, 145);
    sheet.setColumnWidth(5, 190);
    sheet.setColumnWidth(18, 220);
    sheet.setColumnWidth(19, 250);
    sheet.setColumnWidth(20, 95);
    // 내부 메타 컬럼 숨김
    sheet.hideColumns(21, 4);
  }

  return { rootFolder, dataFolder, pendingFolder, spreadsheet, sheet };
}

function findRowBySubmissionId_(sheet, submissionId) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim() === String(submissionId).trim()) {
      return i + 2;
    }
  }
  return -1;
}

function saveOrUpdateJsonFile_(dataFolder, submissionId, recordObj) {
  const fileName = submissionId + '.json';
  const content = JSON.stringify(recordObj);
  const iter = dataFolder.getFilesByName(fileName);
  if (iter.hasNext()) {
    const file = iter.next();
    file.setContent(content);
    return file;
  }
  return dataFolder.createFile(fileName, content, MimeType.PLAIN_TEXT);
}

// ============================================================================
// Action Handlers
// ============================================================================
function handlePing_() {
  const ws = ensureWorkspace_();
  return {
    ok: true,
    root_folder_name: ws.rootFolder.getName(),
    root_folder_id: ws.rootFolder.getId(),
    root_folder_url: ws.rootFolder.getUrl(),
    spreadsheet_id: ws.spreadsheet.getId(),
    spreadsheet_url: ws.spreadsheet.getUrl(),
    message: 'Google Drive 폴더 및 제출 대장 시트와 정상 연결되었습니다.',
  };
}

function handleSaveSubmission_(req, statusCode) {
  const ws = ensureWorkspace_();
  const summary = Object.assign({}, req.summary || {});
  const formData = req.data || {};
  const submissionId = String(summary.submission_id || '').trim();
  const filename = String(req.filename || summary.filename || (submissionId + '.pdf')).trim();
  const pdfBase64 = String(req.pdf_base64 || '');

  if (!submissionId || !pdfBase64) {
    return { ok: false, error: 'submission_id 또는 PDF 데이터가 비어 있습니다.' };
  }

  const isPending = statusCode === 'pending_teacher';
  const templateFolderName = String(summary.template_folder || '기타서식').trim();
  const classFolderName = String(summary.class_folder || '기타반').trim();

  // 대상 폴더 결정: 대기=_서명대기/{서식명}, 완료={서식명}/{학년}학년_{반}반
  let targetFolder;
  let folderPath;
  if (isPending) {
    targetFolder = getOrCreateFolderByName_(ws.pendingFolder, templateFolderName);
    folderPath = ws.rootFolder.getName() + '/' + CONFIG.PENDING_FOLDER_NAME + '/' + templateFolderName;
  } else {
    const tFolder = getOrCreateFolderByName_(ws.rootFolder, templateFolderName);
    targetFolder = getOrCreateFolderByName_(tFolder, classFolderName);
    folderPath = ws.rootFolder.getName() + '/' + templateFolderName + '/' + classFolderName;
  }

  // 기존 대기 임시 PDF가 있고 최종 완료로 전환되는 경우 휴지통 정리
  const existingPendingFileId = String(req.existing_pending_file_id || '').trim();
  if (!isPending && existingPendingFileId) {
    try {
      DriveApp.getFileById(existingPendingFileId).setTrashed(true);
    } catch (_) {}
  }

  // PDF 파일 업로드
  const pdfBytes = Utilities.base64Decode(pdfBase64);
  const pdfBlob = Utilities.newBlob(pdfBytes, 'application/pdf', filename);
  const pdfFile = targetFolder.createFile(pdfBlob);
  const driveFileId = pdfFile.getId();
  const driveUrl = pdfFile.getUrl();

  summary.status = statusCode;
  summary.status_label = isPending ? '담임 서명 대기' : '최종 완료';
  summary.filename = filename;
  summary.folder_path = folderPath;
  summary.drive_file_id = driveFileId;
  summary.drive_url = driveUrl;
  summary.spreadsheet_url = ws.spreadsheet.getUrl();
  summary.storage_mode = 'google_drive';

  // 원본 JSON + 서명 데이터는 _submissions_data 폴더에 저장 (시트 셀 크기 제한 회피)
  const jsonFile = saveOrUpdateJsonFile_(ws.dataFolder, submissionId, {
    summary: summary,
    data: formData,
  });

  // 제출 대장 시트 행 생성 또는 업데이트
  const rowValues = [
    submissionId,
    summary.status_label,
    summary.submitted_at || '',
    summary.completed_at || '',
    summary.template_name || '',
    summary.grade || '',
    summary.class_num || '',
    summary.student_num || '',
    summary.student_code || '',
    summary.student_name || '',
    summary.guardian_name || '',
    summary.period || '',
    summary.days_count || '',
    summary.teacher_name || '',
    summary.has_student_signature ? '완료' : '미서명',
    summary.has_guardian_signature ? '완료' : '미서명',
    summary.has_teacher_signature ? '완료' : '대기',
    folderPath,
    filename,
    '=HYPERLINK("' + driveUrl + '", "PDF 열기")',
    summary.template_id || '',
    driveFileId,
    jsonFile.getId(),
    statusCode,
  ];

  const existingRow = findRowBySubmissionId_(ws.sheet, submissionId);
  let targetRowIdx;
  if (existingRow > 0) {
    targetRowIdx = existingRow;
    ws.sheet.getRange(targetRowIdx, 1, 1, rowValues.length).setValues([rowValues]);
  } else {
    ws.sheet.appendRow(rowValues);
    targetRowIdx = ws.sheet.getLastRow();
  }

  // 상태 셀 배경색 강조
  const statusCell = ws.sheet.getRange(targetRowIdx, 2);
  if (isPending) {
    statusCell.setBackground('#fef3c7').setFontColor('#92400e').setFontWeight('bold');
  } else {
    statusCell.setBackground('#d1fae5').setFontColor('#065f46').setFontWeight('bold');
  }

  return {
    ok: true,
    submission_id: submissionId,
    drive_file_id: driveFileId,
    drive_url: driveUrl,
    folder_path: folderPath,
    spreadsheet_url: ws.spreadsheet.getUrl(),
  };
}

function handleListSubmissions_(req) {
  const ws = ensureWorkspace_();
  const statusFilter = String(req.status || '').trim();
  const templateFilter = String(req.template_id || '').trim();
  const lastRow = ws.sheet.getLastRow();
  const submissions = [];

  if (lastRow >= 2) {
    const values = ws.sheet.getRange(2, 1, lastRow - 1, SHEET_HEADERS.length).getValues();
    for (let i = values.length - 1; i >= 0; i--) {
      const r = values[i];
      const subId = String(r[0] || '').trim();
      if (!subId) continue;

      const statusCode = String(r[23] || (r[1] === '최종 완료' ? 'completed' : 'pending_teacher')).trim();
      const templateId = String(r[20] || '').trim();

      if (statusFilter && statusFilter !== 'all' && statusCode !== statusFilter) continue;
      if (templateFilter && templateFilter !== 'all' && templateId !== templateFilter) continue;

      const driveFileId = String(r[21] || '').trim();
      submissions.push({
        submission_id: subId,
        status: statusCode,
        status_label: String(r[1] || ''),
        submitted_at: String(r[2] || ''),
        completed_at: String(r[3] || ''),
        template_name: String(r[4] || ''),
        grade: String(r[5] || ''),
        class_num: String(r[6] || ''),
        student_num: String(r[7] || ''),
        student_code: String(r[8] || ''),
        student_name: String(r[9] || ''),
        guardian_name: String(r[10] || ''),
        period: String(r[11] || ''),
        days_count: String(r[12] || ''),
        teacher_name: String(r[13] || ''),
        has_student_signature: String(r[14]) === '완료',
        has_guardian_signature: String(r[15]) === '완료',
        has_teacher_signature: String(r[16]) === '완료',
        folder_path: String(r[17] || ''),
        filename: String(r[18] || ''),
        template_id: templateId,
        drive_file_id: driveFileId || null,
        drive_url: driveFileId ? ('https://drive.google.com/file/d/' + driveFileId + '/view') : null,
        spreadsheet_url: ws.spreadsheet.getUrl(),
        storage_mode: 'google_drive',
      });
    }
  }

  return {
    ok: true,
    spreadsheet_url: ws.spreadsheet.getUrl(),
    root_folder_url: ws.rootFolder.getUrl(),
    submissions: submissions,
  };
}

function handleGetSubmission_(req) {
  const ws = ensureWorkspace_();
  const submissionId = String(req.submission_id || '').trim();
  if (!submissionId) {
    return { ok: false, error: 'submission_id가 필요합니다.' };
  }

  const iter = ws.dataFolder.getFilesByName(submissionId + '.json');
  if (!iter.hasNext()) {
    return { ok: true, record: null };
  }
  const file = iter.next();
  const parsed = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
  return { ok: true, record: parsed };
}

function handleDeleteSubmission_(req) {
  const ws = ensureWorkspace_();
  const submissionId = String(req.submission_id || '').trim();
  if (!submissionId) {
    return { ok: false, error: 'submission_id가 필요합니다.' };
  }

  const rowIdx = findRowBySubmissionId_(ws.sheet, submissionId);
  if (rowIdx > 0) {
    const driveFileId = String(ws.sheet.getRange(rowIdx, 22).getValue() || '').trim();
    const jsonFileId = String(ws.sheet.getRange(rowIdx, 23).getValue() || '').trim();
    if (driveFileId) {
      try { DriveApp.getFileById(driveFileId).setTrashed(true); } catch (_) {}
    }
    if (jsonFileId) {
      try { DriveApp.getFileById(jsonFileId).setTrashed(true); } catch (_) {}
    }
    ws.sheet.deleteRow(rowIdx);
  } else {
    const iter = ws.dataFolder.getFilesByName(submissionId + '.json');
    while (iter.hasNext()) {
      try { iter.next().setTrashed(true); } catch (_) {}
    }
  }

  return { ok: true, deleted: true };
}
