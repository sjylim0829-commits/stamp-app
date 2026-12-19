from datetime import date, timedelta
from typing import Any, Dict, List, Tuple

try:
    from holidays_manager import HolidaysManager

    holidays_manager = HolidaysManager()
except ImportError:
    holidays_manager = None

HOLIDAYS_2026_SET = {
    "2026-01-01", "2026-02-16", "2026-02-17", "2026-02-18",
    "2026-03-01", "2026-03-02", "2026-05-05", "2026-05-24",
    "2026-05-25", "2026-06-06", "2026-08-15", "2026-08-17",
    "2026-09-24", "2026-09-25", "2026-09-26", "2026-09-28",
    "2026-10-03", "2026-10-05", "2026-10-09", "2026-12-25",
}


def get_school_holiday_set():
    if not holidays_manager:
        return set()
    try:
        h_list = holidays_manager.get_all_holidays()
        return {h.get("date") for h in h_list if h.get("date")}
    except Exception:
        return set()


def calculate_latest_field_trip_submission_deadline(
    start_dt: date, required_business_days: int = 2
) -> date:
    """
    체험학습 시작일(start_dt) 기준, 주말(토/일)과 공휴일, 학교 휴업일을 제외한
    평일 인정일수 기준 최소 required_business_days(2)일 전 제출 마감일을 반환
    """
    school_holidays = get_school_holiday_set()
    count = 0
    cur = start_dt - timedelta(days=1)

    while count < required_business_days:
        day_of_week = cur.weekday()  # 0: Mon, 5: Sat, 6: Sun
        date_str = cur.strftime("%Y-%m-%d")

        is_weekend = day_of_week in (5, 6)
        is_statutory = date_str in HOLIDAYS_2026_SET
        is_school_hol = date_str in school_holidays

        if not is_weekend and not is_statutory and not is_school_hol:
            count += 1
            if count == required_business_days:
                return cur

        cur -= timedelta(days=1)

    return cur


def _has_valid_signature(val: Any) -> bool:
    return isinstance(val, str) and val.strip().startswith("data:image/") and len(val.strip()) > 120


def _to_int(val: Any, default: int = 0) -> int:
    try:
        if val is None or str(val).strip() == "":
            return default
        return int(str(val).strip())
    except (ValueError, TypeError):
        return default


class FormValidator:
    @staticmethod
    def validate_submission(
        template: Dict[str, Any],
        submission_data: Dict[str, Any],
        stage: str = "complete",
    ) -> Tuple[bool, List[str], Dict[str, str]]:
        """
        stage:
          - "student_parent": 2단계 1차 제출 (학생·학부모 항목 + 학생·학부모 자필 서명 검사)
          - "teacher_sign":   2단계 2차 담임 서명 (담임 항목 + 담임 자필 서명 + 확인일 규칙 검사)
          - "complete":       즉시 전체 완성 (모든 필수 항목 + 3인 자필 서명 + 전체 날짜 규칙 검사)
        """
        fields = template.get("fields", [])
        template_id = template.get("id", "")
        missing_labels: List[str] = []
        field_errors: Dict[str, str] = {}

        # 1. 필수 항목 및 서명 누락 검사
        for field in fields:
            field_id = field.get("id")
            label = field.get("label", field_id)
            field_type = field.get("field_type", "text")
            color_tag = field.get("color_tag")
            section = field.get("section", "student_parent")
            is_signature = field_type == "signature" or color_tag == "signature"

            # 구버전 수기 음영 필드는 제외
            if not is_signature and (color_tag == "green" or field.get("handwriting_shading", False)):
                continue

            # 단계별 섹션 필터
            if stage == "student_parent" and section == "teacher":
                continue
            if stage == "teacher_sign" and section != "teacher":
                continue

            is_required = bool(field.get("required", False)) or color_tag in ("blue", "signature")
            if not is_required:
                continue

            val = submission_data.get(field_id)
            if is_signature:
                if not _has_valid_signature(val):
                    missing_labels.append(f"{label} (웹 자필 서명 필요)")
                    field_errors[field_id] = f"'{label}'란에 직접 필기하여 서명해 주세요."
            else:
                if val is None or (isinstance(val, str) and len(val.strip()) == 0):
                    missing_labels.append(label)
                    field_errors[field_id] = f"'{label}' 항목은 필수 입력 항목입니다."

        # 2. 날짜 유효성 검사
        try:
            year = _to_int(submission_data.get("submit_year"), 2026)
            sm_start = _to_int(submission_data.get("start_month"), 0)
            sd_start = _to_int(submission_data.get("start_day"), 0)
            em_end = _to_int(submission_data.get("end_month"), 0)
            ed_end = _to_int(submission_data.get("end_day"), 0)
            sm_sub = _to_int(submission_data.get("submit_month"), 0)
            sd_sub = _to_int(submission_data.get("submit_day"), 0)

            # 학생·학부모 단계 및 전체 단계: 기간 & 제출일 규칙 검사
            if stage in ("student_parent", "complete"):
                if sm_start > 0 and sd_start > 0 and em_end > 0 and ed_end > 0:
                    start_dt = date(year, sm_start, sd_start)
                    end_dt = date(year, em_end, ed_end)
                    if start_dt > end_dt:
                        msg = "시작 일자는 종료 일자보다 앞서거나 같아야 합니다."
                        missing_labels.append("기간 설정 오류 (시작일이 종료일보다 늦음)")
                        field_errors["start_day"] = msg

                if "absence" in template_id:
                    if em_end > 0 and ed_end > 0 and sm_sub > 0 and sd_sub > 0:
                        end_dt = date(year, em_end, ed_end)
                        sub_dt = date(year, sm_sub, sd_sub)
                        if sub_dt <= end_dt:
                            msg = "신고서 제출 일자는 결석 종료 일자보다 이후 날짜여야 합니다."
                            missing_labels.append("신고 제출 일자 (결석 종료일보다 이후여야 함)")
                            field_errors["submit_day"] = msg

                elif "field_trip" in template_id:
                    if sm_start > 0 and sd_start > 0 and sm_sub > 0 and sd_sub > 0:
                        start_dt = date(year, sm_start, sd_start)
                        sub_dt = date(year, sm_sub, sd_sub)
                        latest_deadline = calculate_latest_field_trip_submission_deadline(
                            start_dt, required_business_days=2
                        )
                        if sub_dt > latest_deadline:
                            deadline_str = f"{latest_deadline.month}월 {latest_deadline.day}일"
                            msg = (
                                f"교외 체험학습 신청서는 체험학습 시작일({sm_start}월 {sd_start}일) 기준 "
                                f"평일 2일 전인 {deadline_str}까지 제출해야 합니다. (주말·공휴일·학교휴업일 제외)"
                            )
                            missing_labels.append(f"신청서 제출 기한 초과 (최대 제출 가능일: {deadline_str})")
                            field_errors["submit_day"] = msg

            # 담임 서명 단계 및 전체 단계: 담임 확인 일자 규칙 검사
            if stage in ("teacher_sign", "complete") and "absence" in template_id:
                tm = _to_int(submission_data.get("teacher_confirm_month"), 0)
                td = _to_int(submission_data.get("teacher_confirm_day"), 0)

                if sm_sub > 0 and sd_sub > 0 and tm > 0 and td > 0:
                    sub_dt = date(year, sm_sub, sd_sub)
                    tch_dt = date(year, tm, td)
                    if tch_dt < sub_dt:
                        msg = "담임 확인 일자는 신고서 제출 일자와 같거나 이후 날짜여야 합니다."
                        missing_labels.append("담임 확인 일자 (신고 제출일보다 이전)")
                        field_errors["teacher_confirm_day"] = msg

                if em_end > 0 and ed_end > 0 and tm > 0 and td > 0:
                    end_dt = date(year, em_end, ed_end)
                    tch_dt = date(year, tm, td)
                    diff_days = (tch_dt - end_dt).days
                    if diff_days > 5:
                        msg = f"담임 확인 일자가 결석 종료일로부터 {diff_days}일 경과했습니다. 5일 이내여야 합니다."
                        missing_labels.append("담임 확인 일자 (결석 종료일로부터 5일 초과)")
                        field_errors["teacher_confirm_day"] = msg

            # 체험학습 결재일 유효 날짜 검사
            if stage in ("teacher_sign", "complete") and "field_trip" in template_id:
                am = _to_int(submission_data.get("approval_month"), 0)
                ad = _to_int(submission_data.get("approval_day"), 0)
                if am > 0 and ad > 0:
                    date(year, am, ad)  # 유효한 달력 날짜인지 검증

        except ValueError:
            missing_labels.append("올바르지 않은 날짜 형식 (월·일 숫자 확인 필요)")
            field_errors["submit_day"] = "입력한 월·일이 유효한 달력 날짜인지 확인해 주세요."
        except TypeError:
            pass

        is_valid = len(missing_labels) == 0
        return is_valid, missing_labels, field_errors
