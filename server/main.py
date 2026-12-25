import base64
import hmac
import logging
import os
import time
from typing import Any, Dict, Optional
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from drive_bridge import DriveBridge, build_standard_filename
from holidays_manager import HolidaysManager
from pdf_engine import PDFOverlayEngine
from templates_manager import TemplateManager
from validator import FormValidator

logger = logging.getLogger("stamp.server")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
UPLOAD_DIR = os.path.join(BASE_DIR, "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)

DEFAULT_ALLOWED_ORIGINS = [
    "https://stampyeongseo.web.app",
    "https://stampyeongseo.firebaseapp.com",
    "https://stampyeongseo.vercel.app",
    "https://stamp-app-jongyoon1.vercel.app",
    "https://stamp-app-sage.vercel.app",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
]

_env_origins = [o.strip() for o in os.environ.get("STAMP_ALLOWED_ORIGINS", "").split(",") if o.strip()]
ALLOWED_ORIGINS = _env_origins or DEFAULT_ALLOWED_ORIGINS

ALLOWED_PDF_DIRS = [
    os.path.realpath(UPLOAD_DIR),
    os.path.realpath(BASE_DIR),
    os.path.realpath(os.path.join(BASE_DIR, "data")),
    os.path.realpath(os.path.join(ROOT_DIR, "api")),
    os.path.realpath(ROOT_DIR),
]

ALLOWED_PDF_FILENAMES = {
    "2026_absence_report_base.pdf",
    "2026_field_trip_base.pdf",
    "sample_form.pdf",
    "2026학년도 결석신고서.pdf",
}

AUTH_WINDOW_SEC = 60.0
MAX_AUTH_FAILS_PER_WINDOW = 8
_auth_fail_tracker: Dict[str, tuple[int, float]] = {}

app = FastAPI(
    title="Stamp PDF & Web Signature API",
    description="학교 서식 자동 작성, 웹 자필 서명 합성 및 Google Drive·Sheets 연동 백엔드",
    version="2.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Admin-Password", "Accept"],
)

template_manager = TemplateManager()
holidays_manager = HolidaysManager()
pdf_engine = PDFOverlayEngine()
validator = FormValidator()
drive_bridge = DriveBridge()


def _get_client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for", "")
    if xff.strip():
        parts = [p.strip() for p in xff.split(",") if p.strip()]
        if parts:
            return parts[-1]
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _check_auth_rate_limit(ip: str) -> None:
    now = time.monotonic()
    rec = _auth_fail_tracker.get(ip)
    if rec:
        count, start = rec
        if (now - start) <= AUTH_WINDOW_SEC and count >= MAX_AUTH_FAILS_PER_WINDOW:
            raise HTTPException(status_code=429, detail="인증 실패 시도가 너무 많습니다. 1분 후 다시 시도해 주세요.")


def _record_auth_failure(ip: str) -> None:
    now = time.monotonic()
    rec = _auth_fail_tracker.get(ip)
    if not rec or (now - rec[1]) > AUTH_WINDOW_SEC:
        _auth_fail_tracker[ip] = (1, now)
    else:
        _auth_fail_tracker[ip] = (rec[0] + 1, rec[1])
    if len(_auth_fail_tracker) > 2000:
        expired = [k for k, (_, ts) in _auth_fail_tracker.items() if (now - ts) > AUTH_WINDOW_SEC]
        for k in expired:
            _auth_fail_tracker.pop(k, None)


def _clear_auth_failures(ip: str) -> None:
    _auth_fail_tracker.pop(ip, None)


def get_configured_admin_password() -> str:
    pw = os.environ.get("STAMP_ADMIN_PASSWORD", "").strip()
    if not pw:
        raise HTTPException(
            status_code=503,
            detail="서버 관리자 비밀번호(STAMP_ADMIN_PASSWORD)가 설정되지 않았습니다.",
        )
    return pw


def verify_password_constant_time(candidate: str, expected: str) -> bool:
    if not candidate or not expected:
        return False
    return hmac.compare_digest(candidate.encode("utf-8"), expected.encode("utf-8"))


def require_admin(request: Request) -> None:
    ip = _get_client_ip(request)
    _check_auth_rate_limit(ip)
    expected = get_configured_admin_password()
    provided = (request.headers.get("X-Admin-Password") or "").strip()
    if not verify_password_constant_time(provided, expected):
        _record_auth_failure(ip)
        raise HTTPException(status_code=401, detail="교사/관리자 인증이 필요합니다.")
    _clear_auth_failures(ip)


def require_persistent_storage_configured() -> None:
    allow_local = os.environ.get("STAMP_ALLOW_LOCAL_STORAGE", "").strip() == "1"
    if not drive_bridge.is_configured() and not allow_local:
        raise HTTPException(
            status_code=503,
            detail="영구 저장소(Google Drive) 연동이 설정되지 않아 서류를 제출할 수 없습니다. 관리자에게 문의해 주세요.",
        )


def build_content_disposition(filename: str, inline: bool = False) -> str:
    mode = "inline" if inline else "attachment"
    ascii_fallback = "Stamp_Document.pdf"
    encoded = quote(filename, safe="")
    return f"{mode}; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}"


class PDFSubmissionRequest(BaseModel):
    data: Dict[str, Any]
    stage: Optional[str] = "complete"


class CreateSubmissionRequest(BaseModel):
    template_id: str
    data: Dict[str, Any]


class TeacherSignRequest(BaseModel):
    teacher_data: Dict[str, Any]


class AuthVerifyRequest(BaseModel):
    password: str


class DriveTestRequest(BaseModel):
    url: Optional[str] = None
    secret: Optional[str] = None


class TestPrintRequest(BaseModel):
    template: Dict[str, Any]
    sample_data: Optional[Dict[str, Any]] = None


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled server exception on %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500,
        content={"detail": "서버 내부 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요."},
    )


def find_pdf_file(pdf_filename: str) -> str:
    clean_name = str(pdf_filename or "").strip()
    if (
        not clean_name
        or os.path.basename(clean_name) != clean_name
        or ".." in clean_name
        or "/" in clean_name
        or "\\" in clean_name
        or not clean_name.lower().endswith(".pdf")
        or clean_name not in ALLOWED_PDF_FILENAMES
    ):
        raise HTTPException(status_code=400, detail="허용되지 않은 양식 PDF 파일명입니다.")

    candidate_paths = [
        os.path.join(UPLOAD_DIR, clean_name),
        os.path.join(BASE_DIR, clean_name),
        os.path.join(BASE_DIR, "data", clean_name),
        os.path.join(ROOT_DIR, "api", clean_name),
        os.path.join(ROOT_DIR, clean_name),
    ]
    for path in candidate_paths:
        real = os.path.realpath(path)
        if not any(real == d or real.startswith(d + os.sep) for d in ALLOWED_PDF_DIRS):
            continue
        if os.path.isfile(real) and real.lower().endswith(".pdf"):
            return real
    raise FileNotFoundError("지정된 기본 양식 PDF 파일을 서버에서 찾을 수 없습니다.")


def find_gas_template_file() -> Optional[str]:
    candidates = [
        os.path.join(ROOT_DIR, "gas", "Code.gs"),
        os.path.join(BASE_DIR, "gas", "Code.gs"),
    ]
    for path in candidates:
        if os.path.isfile(path):
            return path
    return None


@app.get("/")
def read_root():
    return {"message": "Stamp PDF & Web Signature Server is Running Successfully!", "version": "2.1.0"}


@app.post("/api/auth/verify")
def verify_admin_auth(payload: AuthVerifyRequest, request: Request):
    ip = _get_client_ip(request)
    _check_auth_rate_limit(ip)
    expected = get_configured_admin_password()
    candidate = (payload.password or "").strip()
    if verify_password_constant_time(candidate, expected):
        _clear_auth_failures(ip)
        return {"ok": True}
    _record_auth_failure(ip)
    raise HTTPException(status_code=401, detail="비밀번호가 올바르지 않습니다.")


# ------------------------------------------------------------------
# Templates & Holidays
# ------------------------------------------------------------------
@app.get("/api/templates")
def list_templates():
    return template_manager.get_all_templates()


@app.get("/api/templates/{template_id}")
def get_template(template_id: str):
    template = template_manager.get_template_by_id(template_id)
    if not template:
        raise HTTPException(status_code=404, detail="템플릿을 찾을 수 없습니다.")
    return template


@app.get("/api/templates/{template_id}/preview-image")
def get_template_preview_image(template_id: str):
    template = template_manager.get_template_by_id(template_id)
    if not template:
        raise HTTPException(status_code=404, detail="지정된 템플릿을 찾을 수 없습니다.")

    pdf_filename = template.get("pdf_filename", "2026_absence_report_base.pdf")
    page_num = int(template.get("page_index", 0))

    try:
        pdf_path = find_pdf_file(pdf_filename)
    except FileNotFoundError as fnf_err:
        raise HTTPException(status_code=404, detail=str(fnf_err))

    try:
        png_bytes = pdf_engine.render_pdf_page_as_png(pdf_path, page_num=page_num)
        return Response(content=png_bytes, media_type="image/png")
    except Exception:
        logger.exception("Failed to render template preview image for %s", template_id)
        raise HTTPException(status_code=500, detail="미리보기 이미지 생성 중 오류가 발생했습니다.")


@app.post("/api/templates")
def create_or_update_template(template_data: Dict[str, Any], request: Request):
    require_admin(request)
    pdf_filename = str(template_data.get("pdf_filename") or "2026_absence_report_base.pdf").strip()
    find_pdf_file(pdf_filename)
    saved = template_manager.save_template(template_data)
    return {"status": "success", "template": saved}


@app.get("/api/school-holidays")
def list_school_holidays():
    return holidays_manager.get_all_holidays()


@app.post("/api/school-holidays")
def save_school_holiday(holiday_data: Dict[str, Any], request: Request):
    require_admin(request)
    try:
        saved = holidays_manager.save_holiday(holiday_data)
        return {"status": "success", "holiday": saved, "holidays": holidays_manager.get_all_holidays()}
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception:
        logger.exception("Failed to save school holiday")
        raise HTTPException(status_code=500, detail="휴업일 저장 중 오류가 발생했습니다.")


@app.delete("/api/school-holidays/{holiday_id}")
def delete_school_holiday(holiday_id: str, request: Request):
    require_admin(request)
    deleted = holidays_manager.delete_holiday(holiday_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="삭제할 휴업일을 찾을 수 없습니다.")
    return {"status": "success", "message": "휴업일이 삭제되었습니다.", "holidays": holidays_manager.get_all_holidays()}


@app.post("/api/school-holidays/reset")
def reset_school_holidays(request: Request):
    require_admin(request)
    defaults = holidays_manager.reset_to_defaults()
    return {"status": "success", "message": "기본 추천 휴업일로 초기화되었습니다.", "holidays": defaults}


# ------------------------------------------------------------------
# Google Drive Bridge Status & Setup
# ------------------------------------------------------------------
@app.get("/api/drive/status")
def get_drive_status(live: bool = Query(default=False)):
    return drive_bridge.get_status(live_ping=live)


@app.post("/api/drive/test")
def test_drive_connection(payload: DriveTestRequest, request: Request):
    require_admin(request)
    try:
        res = drive_bridge.test_connection(
            override_url=payload.url,
            override_secret=payload.secret,
        )
        return {"status": "success", **res}
    except Exception:
        logger.exception("Drive bridge connection test failed")
        raise HTTPException(status_code=400, detail="Google Drive 브릿지 연결 확인에 실패했습니다. 설정값을 확인해 주세요.")


@app.get("/api/drive/gas-template")
def get_gas_template_code(request: Request):
    require_admin(request)
    gas_path = find_gas_template_file()
    if not gas_path:
        raise HTTPException(status_code=404, detail="gas/Code.gs 템플릿 파일을 찾을 수 없습니다.")
    with open(gas_path, "r", encoding="utf-8") as f:
        return {"filename": "Code.gs", "code": f.read()}


# ------------------------------------------------------------------
# 2-Step & Direct Web Signature Submissions + Google Drive Storage
# ------------------------------------------------------------------
@app.post("/api/submissions")
def create_student_parent_submission(payload: CreateSubmissionRequest):
    """2단계 1차: 학생·학부모 작성 및 자필 서명 후 제출 (담임 서명 대기 저장)."""
    require_persistent_storage_configured()
    template = template_manager.get_template_by_id(payload.template_id)
    if not template:
        raise HTTPException(status_code=404, detail="지정된 템플릿을 찾을 수 없습니다.")

    submission_data = payload.data or {}
    is_valid, missing_fields, field_errors = validator.validate_submission(
        template, submission_data, stage="student_parent"
    )
    if not is_valid:
        raise HTTPException(
            status_code=400,
            detail={
                "message": "필수 입력 항목 누락, 서명 미완료 또는 제출 기한 위반으로 제출할 수 없습니다.",
                "missing_fields": missing_fields,
                "field_errors": field_errors,
            },
        )

    pdf_filename = template.get("pdf_filename", "2026_absence_report_base.pdf")
    try:
        pdf_path = find_pdf_file(pdf_filename)
        pdf_bytes = pdf_engine.generate_filled_pdf(pdf_path, template, submission_data)
    except HTTPException:
        raise
    except FileNotFoundError as fnf_err:
        raise HTTPException(status_code=404, detail=str(fnf_err))
    except Exception:
        logger.exception("Failed to generate student submission PDF")
        raise HTTPException(status_code=500, detail={"message": "PDF 생성 중 서버 오류가 발생했습니다."})

    try:
        summary = drive_bridge.save_submission(
            template=template,
            form_data=submission_data,
            pdf_bytes=pdf_bytes,
            status="pending_teacher",
        )
    except Exception:
        logger.exception("Failed to persist submission to Google Drive")
        raise HTTPException(status_code=502, detail={"message": "구글 드라이브 저장 처리 중 오류가 발생했습니다."})

    return {
        "status": "success",
        "submission": summary,
        "pdf_base64": base64.b64encode(pdf_bytes).decode("ascii"),
    }


@app.post("/api/submissions/complete-direct")
def complete_direct_submission(payload: CreateSubmissionRequest, request: Request):
    """즉시 3인 완성: 교사 인증 하에 한 화면에서 학생·학부모·교사 서명 완료 후 최종 PDF 생성 및 드라이브 저장."""
    require_admin(request)
    require_persistent_storage_configured()
    template = template_manager.get_template_by_id(payload.template_id)
    if not template:
        raise HTTPException(status_code=404, detail="지정된 템플릿을 찾을 수 없습니다.")

    submission_data = payload.data or {}
    is_valid, missing_fields, field_errors = validator.validate_submission(
        template, submission_data, stage="complete"
    )
    if not is_valid:
        raise HTTPException(
            status_code=400,
            detail={
                "message": "필수 입력 항목 누락, 서명 미완료 또는 날짜 규칙 위반으로 완료할 수 없습니다.",
                "missing_fields": missing_fields,
                "field_errors": field_errors,
            },
        )

    pdf_filename = template.get("pdf_filename", "2026_absence_report_base.pdf")
    try:
        pdf_path = find_pdf_file(pdf_filename)
        pdf_bytes = pdf_engine.generate_filled_pdf(pdf_path, template, submission_data)
    except HTTPException:
        raise
    except FileNotFoundError as fnf_err:
        raise HTTPException(status_code=404, detail=str(fnf_err))
    except Exception:
        logger.exception("Failed to generate complete-direct PDF")
        raise HTTPException(status_code=500, detail={"message": "PDF 생성 중 서버 오류가 발생했습니다."})

    try:
        summary = drive_bridge.save_submission(
            template=template,
            form_data=submission_data,
            pdf_bytes=pdf_bytes,
            status="completed",
        )
    except Exception:
        logger.exception("Failed to persist complete-direct submission to Google Drive")
        raise HTTPException(status_code=502, detail={"message": "구글 드라이브 저장 처리 중 오류가 발생했습니다."})

    return {
        "status": "success",
        "submission": summary,
        "pdf_base64": base64.b64encode(pdf_bytes).decode("ascii"),
    }


@app.get("/api/submissions")
def list_submissions(
    request: Request,
    status: Optional[str] = Query(default="all"),
    template_id: Optional[str] = Query(default="all"),
):
    require_admin(request)
    try:
        return drive_bridge.list_submissions(status=status, template_id=template_id)
    except Exception:
        logger.exception("Failed to list submissions")
        raise HTTPException(status_code=502, detail="제출 목록을 불러오는 중 오류가 발생했습니다.")


@app.get("/api/submissions/{submission_id}")
def get_submission_detail(submission_id: str, request: Request):
    require_admin(request)
    try:
        record = drive_bridge.get_submission(submission_id)
    except Exception:
        logger.exception("Failed to get submission detail for %s", submission_id)
        raise HTTPException(status_code=502, detail="제출 문서를 불러오는 중 오류가 발생했습니다.")

    if not record:
        raise HTTPException(status_code=404, detail="해당 제출 문서를 찾을 수 없습니다.")
    return record


@app.get("/api/submissions/{submission_id}/pdf")
def get_submission_pdf(
    submission_id: str,
    request: Request,
    download: bool = Query(default=False),
):
    # Query-string password (`?pw=`) permanently removed to prevent URL/referer secret leakage (`A4-6`)
    require_admin(request)
    record = drive_bridge.get_submission(submission_id)
    if not record:
        raise HTTPException(status_code=404, detail="해당 제출 문서를 찾을 수 없습니다.")

    summary = record.get("summary", {})
    form_data = record.get("data", {})
    filename = summary.get("filename") or f"{submission_id}.pdf"

    pdf_bytes = drive_bridge.get_submission_pdf_bytes(submission_id)
    if pdf_bytes is None:
        template = template_manager.get_template_by_id(summary.get("template_id", ""))
        if not template:
            raise HTTPException(status_code=404, detail="연결된 서식 템플릿을 찾을 수 없습니다.")
        pdf_path = find_pdf_file(template.get("pdf_filename", "2026_absence_report_base.pdf"))
        pdf_bytes = pdf_engine.generate_filled_pdf(pdf_path, template, form_data)

    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": build_content_disposition(filename, inline=not download)},
    )


@app.post("/api/submissions/{submission_id}/teacher-sign")
def teacher_sign_submission(submission_id: str, payload: TeacherSignRequest, request: Request):
    """2단계 2차: 담임 교사 확인 내용 및 자필 서명 추가 → 최종 PDF 생성 및 드라이브 확정 저장."""
    require_admin(request)
    require_persistent_storage_configured()
    try:
        record = drive_bridge.get_submission(submission_id)
    except Exception:
        logger.exception("Failed to fetch submission %s for teacher sign", submission_id)
        raise HTTPException(status_code=502, detail="제출 문서를 불러오는 중 오류가 발생했습니다.")

    if not record:
        raise HTTPException(status_code=404, detail="서명할 제출 문서를 찾을 수 없습니다.")

    existing_summary = record.get("summary", {})
    existing_data = dict(record.get("data", {}))
    template_id = existing_summary.get("template_id", "")
    template = template_manager.get_template_by_id(template_id)
    if not template:
        raise HTTPException(status_code=404, detail="서식 템플릿을 찾을 수 없습니다.")

    merged_data = {**existing_data, **(payload.teacher_data or {})}
    if existing_summary.get("submitted_at"):
        merged_data["_submitted_at"] = existing_summary["submitted_at"]

    is_valid, missing_fields, field_errors = validator.validate_submission(
        template, merged_data, stage="teacher_sign"
    )
    if not is_valid:
        raise HTTPException(
            status_code=400,
            detail={
                "message": "담임 확인 항목 누락, 담임 서명 미완료 또는 확인 일자 오류로 확정할 수 없습니다.",
                "missing_fields": missing_fields,
                "field_errors": field_errors,
            },
        )

    pdf_filename = template.get("pdf_filename", "2026_absence_report_base.pdf")
    try:
        pdf_path = find_pdf_file(pdf_filename)
        final_pdf_bytes = pdf_engine.generate_filled_pdf(pdf_path, template, merged_data)
    except HTTPException:
        raise
    except FileNotFoundError as fnf_err:
        raise HTTPException(status_code=404, detail=str(fnf_err))
    except Exception:
        logger.exception("Failed to generate teacher-signed PDF for %s", submission_id)
        raise HTTPException(status_code=500, detail={"message": "최종 PDF 생성 중 서버 오류가 발생했습니다."})

    try:
        updated_summary = drive_bridge.save_submission(
            template=template,
            form_data=merged_data,
            pdf_bytes=final_pdf_bytes,
            status="completed",
            submission_id=submission_id,
            existing_pending_file_id=existing_summary.get("drive_file_id"),
        )
    except Exception:
        logger.exception("Failed to save teacher-signed submission %s to Google Drive", submission_id)
        raise HTTPException(status_code=502, detail={"message": "구글 드라이브 최종 저장 처리 중 오류가 발생했습니다."})

    return {
        "status": "success",
        "submission": updated_summary,
        "pdf_base64": base64.b64encode(final_pdf_bytes).decode("ascii"),
    }


@app.delete("/api/submissions/{submission_id}")
def delete_submission(submission_id: str, request: Request):
    require_admin(request)
    try:
        deleted = drive_bridge.delete_submission(submission_id)
    except Exception:
        logger.exception("Failed to delete submission %s", submission_id)
        raise HTTPException(status_code=502, detail="제출 문서 삭제 처리 중 오류가 발생했습니다.")

    if not deleted:
        raise HTTPException(status_code=404, detail="삭제할 제출 문서를 찾을 수 없습니다.")
    return {"status": "success", "message": "제출 문서가 삭제되었습니다."}


# ------------------------------------------------------------------
# Direct PDF Fill & Test Print
# ------------------------------------------------------------------
@app.post("/api/fill-pdf/{template_id}")
def fill_pdf_template(template_id: str, payload: PDFSubmissionRequest):
    template = template_manager.get_template_by_id(template_id)
    if not template:
        raise HTTPException(status_code=404, detail="지정된 템플릿을 찾을 수 없습니다.")

    submission_data = payload.data or {}
    stage = payload.stage or "complete"

    is_valid, missing_fields, field_errors = validator.validate_submission(
        template, submission_data, stage=stage
    )
    if not is_valid:
        raise HTTPException(
            status_code=400,
            detail={
                "message": "필수 입력 사항 누락, 자필 서명 미완료 또는 날짜 순서 위반으로 PDF 출력이 차단되었습니다.",
                "missing_fields": missing_fields,
                "field_errors": field_errors,
            },
        )

    pdf_filename = template.get("pdf_filename", "2026_absence_report_base.pdf")
    try:
        pdf_path = find_pdf_file(pdf_filename)
    except FileNotFoundError as fnf_err:
        raise HTTPException(status_code=404, detail=str(fnf_err))

    try:
        output_pdf_bytes = pdf_engine.generate_filled_pdf(pdf_path, template, submission_data)
        filename = build_standard_filename(template, submission_data, pending=(stage == "student_parent"))
        return Response(
            content=output_pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": build_content_disposition(filename, inline=False)},
        )
    except Exception:
        logger.exception("Failed to render filled PDF for %s", template_id)
        raise HTTPException(status_code=500, detail={"message": "PDF 렌더링 중 서버 오류가 발생했습니다."})


@app.post("/api/test-print-pdf")
def test_print_pdf(payload: TestPrintRequest, request: Request):
    require_admin(request)
    template = payload.template
    if not template:
        raise HTTPException(status_code=400, detail="템플릿 정보가 필요합니다.")

    pdf_filename = str(template.get("pdf_filename") or "2026_absence_report_base.pdf").strip()
    try:
        pdf_path = find_pdf_file(pdf_filename)
    except FileNotFoundError as fnf_err:
        raise HTTPException(status_code=404, detail=str(fnf_err))

    sample_data = payload.sample_data or {}
    try:
        output_pdf_bytes = pdf_engine.generate_filled_pdf(pdf_path, template, sample_data)
        safe_id = "".join(ch for ch in str(template.get("id", "custom")) if ch.isalnum() or ch in ("_", "-")) or "custom"
        return Response(
            content=output_pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": f"inline; filename=Test_Print_{safe_id}.pdf"},
        )
    except Exception:
        logger.exception("Failed to render test print PDF")
        raise HTTPException(status_code=500, detail={"message": "시험 페이지 출력 중 서버 오류가 발생했습니다."})
