import base64
import json
import os
import re
import ssl
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
LOCAL_SUBMISSIONS_DIR = os.path.join(DATA_DIR, "local_submissions")
TMP_SUBMISSIONS_DIR = "/tmp/stamp_submissions"
LOCAL_CONFIG_FILE = os.path.join(DATA_DIR, "drive_config.json")

KST = timezone(timedelta(hours=9))

TEMPLATE_FOLDER_MAP = {
    "2026_absence_report": "결석신고서",
    "2026_field_trip_domestic": "교외체험학습_국내",
    "2026_field_trip_overseas": "교외체험학습_해외",
}


def now_kst_iso() -> str:
    return datetime.now(KST).strftime("%Y-%m-%d %H:%M:%S")


def sanitize_filename_part(value: str, fallback: str = "미입력") -> str:
    text = re.sub(r'[\\/:*?"<>|\s]+', "", str(value or "").strip())
    return text or fallback


def build_student_code(data: Dict[str, Any]) -> str:
    grade = re.sub(r"\D", "", str(data.get("grade", ""))) or "0"
    class_num = re.sub(r"\D", "", str(data.get("class_num", ""))) or "0"
    student_num = re.sub(r"\D", "", str(data.get("student_num", ""))) or "0"
    return f"{grade}{int(class_num):02d}{int(student_num):02d}"


def build_class_folder(data: Dict[str, Any]) -> str:
    grade = re.sub(r"\D", "", str(data.get("grade", ""))) or "0"
    class_num = re.sub(r"\D", "", str(data.get("class_num", ""))) or "0"
    return f"{grade}학년_{class_num}반"


def build_template_folder(template: Dict[str, Any]) -> str:
    t_id = template.get("id", "")
    if t_id in TEMPLATE_FOLDER_MAP:
        return TEMPLATE_FOLDER_MAP[t_id]
    return sanitize_filename_part(template.get("short_name") or template.get("name") or t_id, "기타서식")


def build_standard_filename(
    template: Dict[str, Any], data: Dict[str, Any], pending: bool = False
) -> str:
    year = re.sub(r"\D", "", str(data.get("submit_year", ""))) or "2026"
    sm = re.sub(r"\D", "", str(data.get("submit_month", "")))
    sd = re.sub(r"\D", "", str(data.get("submit_day", "")))
    if sm and sd:
        date_part = f"{year}{int(sm):02d}{int(sd):02d}"
    else:
        date_part = datetime.now(KST).strftime("%Y%m%d")

    student_code = build_student_code(data)
    student_name = sanitize_filename_part(data.get("student_name") or data.get("sign_name"), "학생")
    short_name = build_template_folder(template)
    prefix = "[서명대기]_" if pending else ""
    return f"{prefix}{date_part}_{student_code}_{student_name}_{short_name}.pdf"


def build_period_summary(data: Dict[str, Any]) -> str:
    sm = str(data.get("start_month", "")).strip()
    sd = str(data.get("start_day", "")).strip()
    em = str(data.get("end_month", "")).strip()
    ed = str(data.get("end_day", "")).strip()
    if sm and sd and em and ed:
        return f"{sm}/{sd}~{em}/{ed}"
    return ""


def get_guardian_name(data: Dict[str, Any]) -> str:
    return str(data.get("guardian_name") or data.get("parent_name_sign") or "").strip()


def has_signature(data: Dict[str, Any], field_id: str) -> bool:
    val = data.get(field_id)
    return isinstance(val, str) and val.strip().startswith("data:image/") and len(val.strip()) > 120


def generate_submission_id() -> str:
    stamp = datetime.now(KST).strftime("%y%m%d%H%M")
    return f"ST-{stamp}-{uuid.uuid4().hex[:5].upper()}"


class DriveBridge:
    """
    Google Apps Script 웹앱 브릿지를 통한 Google Drive(PDF·폴더·원본JSON) + Google Sheets(제출 대장) 연동.
    환경변수 미설정 시 로컬/임시 파일 스토리지로 안전하게 폴백합니다.
    """

    def __init__(self):
        self.local_dir = self._resolve_writable_dir()

    def _resolve_writable_dir(self) -> str:
        for candidate in (LOCAL_SUBMISSIONS_DIR, TMP_SUBMISSIONS_DIR):
            try:
                os.makedirs(candidate, exist_ok=True)
                probe = os.path.join(candidate, ".write_probe")
                with open(probe, "w", encoding="utf-8") as f:
                    f.write("ok")
                os.remove(probe)
                return candidate
            except (OSError, PermissionError):
                continue
        return TMP_SUBMISSIONS_DIR

    def get_config(self) -> Dict[str, str]:
        url = os.environ.get("STAMP_GAS_WEBAPP_URL", "").strip()
        secret = os.environ.get("STAMP_GAS_API_SECRET", "").strip()

        if not url and os.path.exists(LOCAL_CONFIG_FILE):
            try:
                with open(LOCAL_CONFIG_FILE, "r", encoding="utf-8") as f:
                    cfg = json.load(f)
                    url = str(cfg.get("gas_webapp_url", "")).strip()
                    secret = secret or str(cfg.get("gas_api_secret", "")).strip()
            except Exception:
                pass

        return {"url": url, "secret": secret}

    def is_configured(self) -> bool:
        return bool(self.get_config().get("url"))

    def _call_gas(
        self,
        action: str,
        payload: Dict[str, Any],
        override_url: Optional[str] = None,
        override_secret: Optional[str] = None,
        timeout: int = 40,
    ) -> Dict[str, Any]:
        cfg = self.get_config()
        url = (override_url or cfg["url"]).strip()
        secret = (override_secret if override_secret is not None else cfg["secret"]).strip()

        if not url:
            raise RuntimeError("Google Apps Script 웹앱 URL(STAMP_GAS_WEBAPP_URL)이 설정되지 않았습니다.")

        body = {
            "action": action,
            "secret": secret,
            **payload,
        }
        raw_bytes = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=raw_bytes,
            headers={
                "Content-Type": "application/json; charset=utf-8",
                "Accept": "application/json",
                "User-Agent": "StampApp-DriveBridge/2.0",
            },
            method="POST",
        )

        ctx = ssl.create_default_context()
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
                resp_text = resp.read().decode("utf-8", errors="replace").strip()
        except urllib.error.HTTPError as he:
            err_body = he.read().decode("utf-8", errors="replace")[:300]
            raise RuntimeError(f"Google Apps Script HTTP 오류 ({he.code}): {err_body}")
        except urllib.error.URLError as ue:
            raise RuntimeError(f"Google Apps Script 연결 실패: {ue.reason}")

        if resp_text.startswith("<") or "accounts.google.com" in resp_text:
            raise RuntimeError(
                "Google Apps Script 웹앱이 로그인 화면(HTML)을 반환했습니다. "
                "Apps Script 배포 설정에서 '실행 주체: 나', '액세스 권한이 있는 사용자: 모든 사용자'로 다시 배포해 주세요."
            )

        try:
            parsed = json.loads(resp_text)
        except json.JSONDecodeError:
            raise RuntimeError(f"Google Apps Script 응답을 해석할 수 없습니다: {resp_text[:240]}")

        if not isinstance(parsed, dict) or not parsed.get("ok"):
            err_msg = parsed.get("error") if isinstance(parsed, dict) else "알 수 없는 브릿지 오류"
            raise RuntimeError(f"Google Drive 브릿지 오류: {err_msg}")

        return parsed

    # ------------------------------------------------------------------
    # Local fallback storage helpers (when GAS env var is not configured)
    # ------------------------------------------------------------------
    def _local_index_path(self) -> str:
        return os.path.join(self.local_dir, "index.json")

    def _load_local_index(self) -> List[Dict[str, Any]]:
        p = self._local_index_path()
        if not os.path.exists(p):
            return []
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, list) else []
        except Exception:
            return []

    def _save_local_index(self, items: List[Dict[str, Any]]) -> None:
        os.makedirs(self.local_dir, exist_ok=True)
        with open(self._local_index_path(), "w", encoding="utf-8") as f:
            json.dump(items, f, ensure_ascii=False, indent=2)

    def _save_local_record(
        self,
        summary: Dict[str, Any],
        form_data: Dict[str, Any],
        pdf_bytes: bytes,
    ) -> None:
        os.makedirs(self.local_dir, exist_ok=True)
        sub_id = summary["submission_id"]
        with open(os.path.join(self.local_dir, f"{sub_id}.json"), "w", encoding="utf-8") as f:
            json.dump({"summary": summary, "data": form_data}, f, ensure_ascii=False, indent=2)
        with open(os.path.join(self.local_dir, f"{sub_id}.pdf"), "wb") as f:
            f.write(pdf_bytes)

        items = [it for it in self._load_local_index() if it.get("submission_id") != sub_id]
        items.insert(0, summary)
        self._save_local_index(items)

    # ------------------------------------------------------------------
    # Public operations
    # ------------------------------------------------------------------
    def get_status(self, live_ping: bool = False) -> Dict[str, Any]:
        configured = self.is_configured()
        base = {
            "configured": configured,
            "storage_mode": "google_drive" if configured else "local_fallback",
            "connected": False,
            "root_folder_name": "2026_스탬프_제출서류",
            "root_folder_url": None,
            "spreadsheet_url": None,
            "message": (
                "Google Apps Script 브릿지가 연결되어 있습니다."
                if configured
                else "Google Drive 브릿지가 아직 설정되지 않아 임시 저장 모드로 동작 중입니다."
            ),
        }
        if configured and live_ping:
            try:
                res = self._call_gas("ping", {}, timeout=15)
                base["connected"] = True
                base["root_folder_name"] = res.get("root_folder_name", base["root_folder_name"])
                base["root_folder_url"] = res.get("root_folder_url")
                base["spreadsheet_url"] = res.get("spreadsheet_url")
                base["message"] = res.get("message", "Google Drive 및 제출 대장 시트 연결 정상")
            except Exception as exc:
                base["connected"] = False
                base["message"] = str(exc)
        return base

    def test_connection(
        self, override_url: Optional[str] = None, override_secret: Optional[str] = None
    ) -> Dict[str, Any]:
        res = self._call_gas(
            "ping",
            {},
            override_url=override_url,
            override_secret=override_secret,
            timeout=20,
        )
        return {
            "connected": True,
            "root_folder_name": res.get("root_folder_name"),
            "root_folder_url": res.get("root_folder_url"),
            "spreadsheet_url": res.get("spreadsheet_url"),
            "message": res.get("message", "Google Drive 브릿지 연결에 성공했습니다."),
        }

    def save_submission(
        self,
        template: Dict[str, Any],
        form_data: Dict[str, Any],
        pdf_bytes: bytes,
        status: str,  # "pending_teacher" | "completed"
        submission_id: Optional[str] = None,
        existing_pending_file_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        sub_id = submission_id or generate_submission_id()
        is_pending = status == "pending_teacher"
        filename = build_standard_filename(template, form_data, pending=is_pending)
        template_folder = build_template_folder(template)
        class_folder = build_class_folder(form_data)
        student_code = build_student_code(form_data)
        now_str = now_kst_iso()

        summary: Dict[str, Any] = {
            "submission_id": sub_id,
            "status": status,
            "status_label": "담임 서명 대기" if is_pending else "최종 완료",
            "submitted_at": form_data.get("_submitted_at") or now_str,
            "completed_at": "" if is_pending else now_str,
            "template_id": template.get("id", ""),
            "template_name": template.get("name", ""),
            "template_folder": template_folder,
            "class_folder": class_folder,
            "folder_path": (
                f"2026_스탬프_제출서류/_서명대기/{template_folder}"
                if is_pending
                else f"2026_스탬프_제출서류/{template_folder}/{class_folder}"
            ),
            "grade": str(form_data.get("grade", "")).strip(),
            "class_num": str(form_data.get("class_num", "")).strip(),
            "student_num": str(form_data.get("student_num", "")).strip(),
            "student_code": student_code,
            "student_name": str(form_data.get("student_name") or form_data.get("sign_name") or "").strip(),
            "guardian_name": get_guardian_name(form_data),
            "period": build_period_summary(form_data),
            "days_count": str(form_data.get("days_count", "")).strip(),
            "teacher_name": str(form_data.get("teacher_name", "")).strip(),
            "has_student_signature": has_signature(form_data, "student_signature"),
            "has_guardian_signature": has_signature(form_data, "guardian_signature"),
            "has_teacher_signature": has_signature(form_data, "teacher_signature"),
            "filename": filename,
            "drive_file_id": None,
            "drive_url": None,
            "spreadsheet_url": None,
            "storage_mode": "local_fallback",
        }

        if self.is_configured():
            action = (
                "complete_submission"
                if (not is_pending and submission_id is not None)
                else ("create_submission" if is_pending else "complete_direct")
            )
            gas_payload = {
                "summary": summary,
                "data": form_data,
                "filename": filename,
                "pdf_base64": base64.b64encode(pdf_bytes).decode("ascii"),
                "existing_pending_file_id": existing_pending_file_id or "",
            }
            gas_res = self._call_gas(action, gas_payload, timeout=45)
            summary["drive_file_id"] = gas_res.get("drive_file_id")
            summary["drive_url"] = gas_res.get("drive_url")
            summary["spreadsheet_url"] = gas_res.get("spreadsheet_url")
            summary["folder_path"] = gas_res.get("folder_path", summary["folder_path"])
            summary["storage_mode"] = "google_drive"
            # 로컬에도 캐시해 두면 같은 인스턴스에서 즉시 미리보기 속도가 빠름
            try:
                self._save_local_record(summary, form_data, pdf_bytes)
            except Exception:
                pass
            return summary

        self._save_local_record(summary, form_data, pdf_bytes)
        return summary

    def list_submissions(
        self, status: Optional[str] = None, template_id: Optional[str] = None
    ) -> Dict[str, Any]:
        if self.is_configured():
            res = self._call_gas(
                "list_submissions",
                {"status": status or "", "template_id": template_id or ""},
                timeout=25,
            )
            return {
                "storage_mode": "google_drive",
                "spreadsheet_url": res.get("spreadsheet_url"),
                "root_folder_url": res.get("root_folder_url"),
                "submissions": res.get("submissions", []),
            }

        items = self._load_local_index()
        if status and status != "all":
            items = [it for it in items if it.get("status") == status]
        if template_id and template_id != "all":
            items = [it for it in items if it.get("template_id") == template_id]
        return {
            "storage_mode": "local_fallback",
            "spreadsheet_url": None,
            "root_folder_url": None,
            "submissions": items,
        }

    def get_submission(self, submission_id: str) -> Optional[Dict[str, Any]]:
        if self.is_configured():
            res = self._call_gas("get_submission", {"submission_id": submission_id}, timeout=25)
            record = res.get("record")
            return record if isinstance(record, dict) else None

        p = os.path.join(self.local_dir, f"{submission_id}.json")
        if not os.path.exists(p):
            return None
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f)

    def get_submission_pdf_bytes(self, submission_id: str) -> Optional[bytes]:
        local_pdf = os.path.join(self.local_dir, f"{submission_id}.pdf")
        if os.path.exists(local_pdf):
            with open(local_pdf, "rb") as f:
                return f.read()
        return None

    def delete_submission(self, submission_id: str) -> bool:
        if self.is_configured():
            self._call_gas("delete_submission", {"submission_id": submission_id}, timeout=25)

        items = self._load_local_index()
        new_items = [it for it in items if it.get("submission_id") != submission_id]
        deleted_local = len(new_items) < len(items)
        if deleted_local:
            self._save_local_index(new_items)
        for ext in ("json", "pdf"):
            p = os.path.join(self.local_dir, f"{submission_id}.{ext}")
            if os.path.exists(p):
                try:
                    os.remove(p)
                except OSError:
                    pass
        return True if self.is_configured() else deleted_local
