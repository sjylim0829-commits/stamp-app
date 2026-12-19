import base64
import os
import traceback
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

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
UPLOAD_DIR = os.path.join(BASE_DIR, "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)

app = FastAPI(
    title="Stamp PDF & Web Signature API",
    description="학교 서식 자동 작성, 웹 자필 서명 합성 및 Google Drive·Sheets 연동 백엔드",
    version="2.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

template_manager = TemplateManager()
holidays_manager = HolidaysManager()
pdf_engine = PDFOverlayEngine()
validator = FormValidator()
drive_bridge = DriveBridge()


def get_admin_password() -> str:
    return os.environ.get("STAMP_ADMIN_PASSWORD", "661227").strip() or "661227"


def require_admin(request: Request, query_password: Optional[str] = None) -> None:
    provided = (request.headers.get("X-Admin-Password") or query_password or "").strip()
    if provided != get_admin_password():
        raise HTTPException(status_code=401, detail="교사/관리자 인증이 필요합니다.")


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
    tb = traceback.format_exc()
    print("=== SERVER EXCEPTION CAUGHT ===")
    print(tb)
    return JSONResponse(
        status_code=500,
        content={
            "detail": {
                "message": f"서버 처리 예외: {str(exc)}",
                "traceback": tb,
            }
        },
    )


def find_pdf_file(pdf_filename: str) -> str:
    candidate_paths = [
        os.path.join(UPLOAD_DIR, pdf_filename),
        os.path.join(BASE_DIR, pdf_filename),
        os.path.join(BASE_DIR, "data", pdf_filename),
        os.path.join(ROOT_DIR, pdf_filename),
        os.path.join(ROOT_DIR, "api", pdf_filename),
        os.path.join(os.getcwd(), pdf_filename),
        os.path.join(os.getcwd(), "server", "uploads", pdf_filename),
        os.path.join(os.getcwd(), "server", pdf_filename),
        os.path.join(os.getcwd(), "server", "data", pdf_filename),
    ]
    for path in candidate_paths:
        if os.path.exists(path):
            return path
    raise FileNotFoundError(f"기본 양식 PDF 파일({pdf_filename})을 서버 경로에서 찾을 수 없습니다.")


def find_gas_template_file() -> Optional[str]:
    candidates = [
        os.path.join(ROOT_DIR, "gas", "Code.gs"),
        os.path.join(BASE_DIR, "gas", "Code.gs"),
        os.path.join(os.getcwd(), "gas", "Code.gs"),
    ]
    for path in candidates:
        if os.path.exists(path):
            return path
    return None


@app.get("/")
def read_root():
    return {"message": "Stamp PDF & Web Signature Server is Running Successfully!", "version": "2.0.0"}


@app.post("/api/auth/verify")
def verify_admin_auth(payload: AuthVerifyRequest):
    if (payload.password or "").strip() == get_admin_password():
        return {"ok": True}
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
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"미리보기 이미지 생성 실패: {str(e)}")


@app.post("/api/templates")
def create_or_update_template(template_data: Dict[str, Any]):
    saved = template_manager.save_template(template_data)
    return {"status": "success", "template": saved}


@app.get("/api/school-holidays")
def list_school_holidays():
    return holidays_manager.get_all_holidays()


@app.post("/api/school-holidays")
def save_school_holiday(holiday_data: Dict[str, Any]):
    try:
        saved = holidays_manager.save_holiday(holiday_data)
        return {"status": "success", "holiday": saved, "holidays": holidays_manager.get_all_holidays()}
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"휴업일 저장 실패: {str(e)}")


@app.delete("/api/school-holidays/{holiday_id}")
def delete_school_holiday(holiday_id: str):
    deleted = holidays_manager.delete_holiday(holiday_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="삭제할 휴업일을 찾을 수 없습니다.")
    return {"status": "success", "message": "휴업일이 삭제되었습니다.", "holidays": holidays_manager.get_all_holidays()}


@app.post("/api/school-holidays/reset")
def reset_school_holidays():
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
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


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
    except FileNotFoundError as fnf_err:
        raise HTTPException(status_code=404, detail=str(fnf_err))
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail={"message": f"PDF 생성 중 오류: {str(e)}", "traceback": traceback.format_exc()},
        )

    try:
        summary = drive_bridge.save_submission(
            template=template,
            form_data=submission_data,
            pdf_bytes=pdf_bytes,
            status="pending_teacher",
        )
    except Exception as drive_err:
        raise HTTPException(
            status_code=502,
            detail={"message": f"구글 드라이브 저장 실패: {str(drive_err)}"},
        )

    return {
        "status": "success",
        "submission": summary,
        "pdf_base64": base64.b64encode(pdf_bytes).decode("ascii"),
    }


@app.post("/api/submissions/complete-direct")
def complete_direct_submission(payload: CreateSubmissionRequest):
    """즉시 3인 완성: 한 화면에서 학생·학부모·교사 서명 완료 후 최종 PDF 생성 및 드라이브 저장."""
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
    except FileNotFoundError as fnf_err:
        raise HTTPException(status_code=404, detail=str(fnf_err))
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail={"message": f"PDF 생성 중 오류: {str(e)}", "traceback": traceback.format_exc()},
        )

    try:
        summary = drive_bridge.save_submission(
            template=template,
            form_data=submission_data,
            pdf_bytes=pdf_bytes,
            status="completed",
        )
    except Exception as drive_err:
        raise HTTPException(
            status_code=502,
            detail={"message": f"구글 드라이브 저장 실패: {str(drive_err)}"},
        )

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
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.get("/api/submissions/{submission_id}")
def get_submission_detail(submission_id: str, request: Request):
    require_admin(request)
    try:
        record = drive_bridge.get_submission(submission_id)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))

    if not record:
        raise HTTPException(status_code=404, detail="해당 제출 문서를 찾을 수 없습니다.")
    return record


@app.get("/api/submissions/{submission_id}/pdf")
def get_submission_pdf(
    submission_id: str,
    request: Request,
    download: bool = Query(default=False),
    pw: Optional[str] = Query(default=None),
):
    require_admin(request, query_password=pw)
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
    try:
        record = drive_bridge.get_submission(submission_id)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))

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
    except FileNotFoundError as fnf_err:
        raise HTTPException(status_code=404, detail=str(fnf_err))
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail={"message": f"최종 PDF 생성 중 오류: {str(e)}", "traceback": traceback.format_exc()},
        )

    try:
        updated_summary = drive_bridge.save_submission(
            template=template,
            form_data=merged_data,
            pdf_bytes=final_pdf_bytes,
            status="completed",
            submission_id=submission_id,
            existing_pending_file_id=existing_summary.get("drive_file_id"),
        )
    except Exception as drive_err:
        raise HTTPException(
            status_code=502,
            detail={"message": f"구글 드라이브 최종 저장 실패: {str(drive_err)}"},
        )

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
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))

    if not deleted:
        raise HTTPException(status_code=404, detail="삭제할 제출 문서를 찾을 수 없습니다.")
    return {"status": "success", "message": "제출 문서가 삭제되었습니다."}


# ------------------------------------------------------------------
# Direct PDF Fill & Test Print (Backward-compatible endpoints)
# ------------------------------------------------------------------
@app.post("/api/fill-pdf/{template_id}")
def fill_pdf_template(template_id: str, request: PDFSubmissionRequest):
    template = template_manager.get_template_by_id(template_id)
    if not template:
        raise HTTPException(status_code=404, detail="지정된 템플릿을 찾을 수 없습니다.")

    submission_data = request.data or {}
    stage = request.stage or "complete"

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
    except Exception as e:
        tb_str = traceback.format_exc()
        raise HTTPException(status_code=500, detail={"message": f"PDF 렌더링 중 오류 발생: {str(e)}", "traceback": tb_str})


@app.post("/api/test-print-pdf")
def test_print_pdf(request: TestPrintRequest):
    template = request.template
    if not template:
        raise HTTPException(status_code=400, detail="템플릿 정보가 필요합니다.")

    pdf_filename = template.get("pdf_filename", "2026_absence_report_base.pdf")
    try:
        pdf_path = find_pdf_file(pdf_filename)
    except FileNotFoundError as fnf_err:
        raise HTTPException(status_code=404, detail=str(fnf_err))

    sample_data = request.sample_data or {}
    try:
        output_pdf_bytes = pdf_engine.generate_filled_pdf(pdf_path, template, sample_data)
        return Response(
            content=output_pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": f"inline; filename=Test_Print_{template.get('id', 'custom')}.pdf"},
        )
    except Exception as e:
        tb_str = traceback.format_exc()
        raise HTTPException(status_code=500, detail={"message": f"시험 페이지 출력 중 오류: {str(e)}", "traceback": tb_str})
