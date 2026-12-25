import base64
import os
import sys
import tempfile
import unittest

SERVER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if SERVER_DIR not in sys.path:
    sys.path.insert(0, SERVER_DIR)

from fastapi.testclient import TestClient
import main as stamp_main

# 1x1 white PNG data URL > 120 chars for valid signature check
DUMMY_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAALUlEQVRYR+3QQREAAAABQfqXFsNn"
    "FTizzAqAAAAAAAAAAAAAAAAAAAAAAAB4GQMAAAF86f5TAAAAAElFTkSuQmCC"
)
VALID_SIG_DATA_URL = f"data:image/png;base64,{DUMMY_PNG_B64}"


class StampSecurityAndE2ETests(unittest.TestCase):
    def setUp(self):
        stamp_main._auth_fail_tracker.clear()
        self.orig_env = dict(os.environ)
        self.tmp_dir = tempfile.TemporaryDirectory()
        stamp_main.drive_bridge.local_dir = self.tmp_dir.name
        self.client = TestClient(stamp_main.app)

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.orig_env)
        self.tmp_dir.cleanup()

    def test_01_missing_admin_env_returns_503(self):
        os.environ.pop("STAMP_ADMIN_PASSWORD", None)
        r = self.client.post("/api/auth/verify", json={"password": "any"})
        self.assertEqual(r.status_code, 503)

    def test_02_unauthenticated_write_endpoints_return_401(self):
        os.environ["STAMP_ADMIN_PASSWORD"] = "UnitTest#AdminSecret2027"
        r1 = self.client.post("/api/templates", json={"id": "t1", "pdf_filename": "2026_absence_report_base.pdf"})
        r2 = self.client.post("/api/school-holidays", json={"date": "2026-05-08", "name": "테스트", "type": "재량휴업일"})
        r3 = self.client.delete("/api/school-holidays/sh_20260501")
        r4 = self.client.post("/api/school-holidays/reset")
        r5 = self.client.post("/api/test-print-pdf", json={"template": {"pdf_filename": "2026_absence_report_base.pdf"}})
        for idx, resp in enumerate([r1, r2, r3, r4, r5], 1):
            self.assertEqual(resp.status_code, 401, f"Endpoint #{idx} expected 401, got {resp.status_code}")

    def test_03_path_traversal_rejected(self):
        admin_pw = "UnitTest#AdminSecret2027"
        os.environ["STAMP_ADMIN_PASSWORD"] = admin_pw
        headers = {"X-Admin-Password": admin_pw}
        for bad_name in ("../requirements.txt", "..\\requirements.txt", "/etc/passwd", "requirements.txt", "../api/index.py"):
            r = self.client.post(
                "/api/test-print-pdf",
                headers=headers,
                json={"template": {"id": "custom", "pdf_filename": bad_name, "fields": []}},
            )
            self.assertEqual(r.status_code, 400, f"Traversal {bad_name} must be 400, got {r.status_code}")

    def test_04_unconfigured_storage_blocks_fake_submission_success(self):
        os.environ["STAMP_ADMIN_PASSWORD"] = "UnitTest#AdminSecret2027"
        os.environ.pop("STAMP_GAS_WEBAPP_URL", None)
        os.environ.pop("STAMP_ALLOW_LOCAL_STORAGE", None)
        r = self.client.post("/api/submissions", json={"template_id": "2026_absence_report", "data": {}})
        self.assertEqual(r.status_code, 503)

    def test_05_full_e2e_student_submit_teacher_sign_and_pdf_download(self):
        admin_pw = "UnitTest#AdminSecret2027"
        os.environ["STAMP_ADMIN_PASSWORD"] = admin_pw
        os.environ["STAMP_ALLOW_LOCAL_STORAGE"] = "1"
        headers = {"X-Admin-Password": admin_pw}

        student_payload = {
            "template_id": "2026_absence_report",
            "data": {
                "grade": "2",
                "class_num": "3",
                "student_num": "14",
                "student_name": "테스트학생",
                "absence_type": "질병",
                "start_year": "2026",
                "start_month": "9",
                "start_day": "2",
                "end_year": "2026",
                "end_month": "9",
                "end_day": "3",
                "days_count": "2",
                "reason_detail": "감기 몸살 진료",
                "submit_year": "2026",
                "submit_month": "9",
                "submit_day": "4",
                "sign_name": "테스트학생",
                "student_signature": VALID_SIG_DATA_URL,
                "guardian_name": "테스트보호자",
                "guardian_signature": VALID_SIG_DATA_URL,
                "privacy_agree": "V",
                "sensitive_agree": "V",
            },
        }
        r_sub = self.client.post("/api/submissions", json=student_payload)
        self.assertEqual(r_sub.status_code, 200, f"Student submit failed: {r_sub.text}")
        sub_id = r_sub.json()["submission"]["submission_id"]

        # Query param ?pw= without header MUST be rejected (401)
        r_pw_query = self.client.get(f"/api/submissions/{sub_id}/pdf?pw={admin_pw}")
        self.assertEqual(r_pw_query.status_code, 401)

        # Teacher signs submission
        teacher_payload = {
            "teacher_data": {
                "teacher_opinion_reason": "유선 확인 완료",
                "teacher_proof_check": "진료확인서 확인",
                "teacher_confirm_year": "2026",
                "teacher_confirm_month": "9",
                "teacher_confirm_day": "4",
                "teacher_name": "담당교사",
                "teacher_signature": VALID_SIG_DATA_URL,
            }
        }
        r_sign = self.client.post(f"/api/submissions/{sub_id}/teacher-sign", headers=headers, json=teacher_payload)
        self.assertEqual(r_sign.status_code, 200, f"Teacher sign failed: {r_sign.text}")
        self.assertEqual(r_sign.json()["submission"]["status"], "completed")

        # Download final PDF with X-Admin-Password header
        r_pdf = self.client.get(f"/api/submissions/{sub_id}/pdf?download=true", headers=headers)
        self.assertEqual(r_pdf.status_code, 200)
        self.assertTrue(r_pdf.content.startswith(b"%PDF-"))


if __name__ == "__main__":
    unittest.main()
