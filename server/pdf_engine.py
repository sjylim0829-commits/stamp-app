import base64
import os
from typing import Any, Dict, Optional, Tuple
import fitz  # PyMuPDF

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_FONT_PATH = os.path.join(BASE_DIR, "fonts", "malgun.ttf")

DEFAULT_FONT_PATHS = [
    PROJECT_FONT_PATH,
    "C:\\Windows\\Fonts\\malgun.ttf",
    "C:\\Windows\\Fonts\\gulim.ttc",
    "C:\\Windows\\Fonts\\batang.ttc",
    "/usr/share/fonts/truetype/nanum/NanumGothic.ttf",
    "/System/Library/Fonts/Supplemental/AppleGothic.ttf",
]


def find_system_korean_font() -> Optional[str]:
    for p in DEFAULT_FONT_PATHS:
        if os.path.exists(p):
            return p
    return None


def decode_signature_data_url(raw_value: Any) -> Optional[bytes]:
    """Decode base64 data URL (e.g. data:image/png;base64,...) to raw image bytes."""
    if not isinstance(raw_value, str):
        return None
    s = raw_value.strip()
    if not s:
        return None
    if s.startswith("data:image/"):
        parts = s.split(",", 1)
        if len(parts) != 2 or not parts[1].strip():
            return None
        b64_payload = parts[1].strip()
    else:
        return None

    try:
        img_bytes = base64.b64decode(b64_payload, validate=False)
        if len(img_bytes) < 64:
            return None
        return img_bytes
    except Exception:
        return None


def trim_signature_png(png_bytes: bytes, padding: int = 4) -> Tuple[bytes, int, int]:
    """
    Trim transparent borders from a signature PNG using PyMuPDF only (no Pillow required).
    Returns (trimmed_png_bytes, width, height).
    """
    pix = fitz.Pixmap(png_bytes)
    w, h = pix.width, pix.height
    if w <= 2 or h <= 2:
        return png_bytes, max(w, 1), max(h, 1)

    if not pix.alpha:
        return png_bytes, w, h

    n = pix.n
    alpha_bytes = pix.samples[n - 1 :: n]
    row_len = w

    min_y = h
    max_y = -1
    min_x = w
    max_x = -1

    # Fast scan by rows using bytes non-zero check
    for y in range(h):
        row = alpha_bytes[y * row_len : (y + 1) * row_len]
        if any(b > 16 for b in row):
            if y < min_y:
                min_y = y
            if y > max_y:
                max_y = y
            # Find first and last non-transparent x in this row
            for x in range(w):
                if row[x] > 16:
                    if x < min_x:
                        min_x = x
                    break
            for x in range(w - 1, -1, -1):
                if row[x] > 16:
                    if x > max_x:
                        max_x = x
                    break

    if max_y < min_y or max_x < min_x:
        return png_bytes, w, h

    x0 = max(0, min_x - padding)
    y0 = max(0, min_y - padding)
    x1 = min(w, max_x + 1 + padding)
    y1 = min(h, max_y + 1 + padding)

    # Already tight enough
    if x0 == 0 and y0 == 0 and x1 == w and y1 == h:
        return png_bytes, w, h

    crop_rect = fitz.IRect(x0, y0, x1, y1)
    cropped = fitz.Pixmap(pix.colorspace, crop_rect, pix.alpha)
    cropped.copy(pix, crop_rect)
    out_bytes = cropped.tobytes("png")
    return out_bytes, cropped.width, cropped.height


def fit_rect_centered(box: fitz.Rect, img_w: int, img_h: int) -> fitz.Rect:
    """Compute a centered rect inside `box` preserving aspect ratio of (img_w, img_h)."""
    if img_w <= 0 or img_h <= 0 or box.width <= 0 or box.height <= 0:
        return box

    scale = min(box.width / img_w, box.height / img_h)
    target_w = img_w * scale
    target_h = img_h * scale
    dx = (box.width - target_w) / 2.0
    dy = (box.height - target_h) / 2.0
    return fitz.Rect(
        box.x0 + dx,
        box.y0 + dy,
        box.x0 + dx + target_w,
        box.y0 + dy + target_h,
    )


class PDFOverlayEngine:
    def __init__(self, font_path: Optional[str] = None):
        self.font_path = font_path or find_system_korean_font()

    def generate_filled_pdf(
        self,
        pdf_path: str,
        template: Dict[str, Any],
        submission_data: Dict[str, Any],
    ) -> bytes:
        if not os.path.isabs(pdf_path):
            pdf_path = os.path.join(BASE_DIR, pdf_path)

        if not os.path.exists(pdf_path):
            raise FileNotFoundError(f"기본 양식 PDF 파일을 찾을 수 없습니다: {pdf_path}")

        doc = fitz.open(pdf_path)
        fields = template.get("fields", [])

        fields_by_page: Dict[int, list] = {}
        for f in fields:
            p_num = int(f.get("page", 0))
            fields_by_page.setdefault(p_num, []).append(f)

        for page_idx, page in enumerate(doc):
            if page_idx not in fields_by_page:
                continue

            font_name = "KoreanFont"
            font_loaded = False

            if self.font_path and os.path.exists(self.font_path):
                try:
                    page.insert_font(fontname=font_name, fontfile=self.font_path)
                    font_loaded = True
                except Exception as font_err:
                    print(f"Font loading fallback: {font_err}")

            if not font_loaded:
                font_name = "helv"

            for field in fields_by_page[page_idx]:
                field_id = field.get("id")
                field_type = field.get("field_type", "text")
                color_tag = field.get("color_tag")
                is_signature = field_type == "signature" or color_tag == "signature"
                is_legacy_shading = (
                    not is_signature
                    and (color_tag == "green" or field.get("handwriting_shading", False))
                )

                x = float(field.get("x", 100))
                y = float(field.get("y", 100))
                font_size = float(field.get("font_size", 11.0))
                width = float(field.get("width", 50))
                height = float(field.get("height", font_size + 6))

                # 1. 웹 자필 서명 이미지 오버레이 (투명 PNG 자동 크롭 + 비율 유지 중앙 배치)
                if is_signature:
                    raw_sig = submission_data.get(field_id)
                    sig_bytes = decode_signature_data_url(raw_sig)
                    if sig_bytes:
                        try:
                            trimmed_bytes, img_w, img_h = trim_signature_png(sig_bytes, padding=4)
                            box_rect = fitz.Rect(x, y, x + width, y + height)
                            target_rect = fit_rect_centered(box_rect, img_w, img_h)
                            page.insert_image(
                                target_rect,
                                stream=trimmed_bytes,
                                keep_proportion=True,
                                overlay=True,
                            )
                        except Exception as sig_err:
                            print(f"Signature overlay failed for {field_id}: {sig_err}")
                    continue

                # 2. 구버전 수기작성 음영 호환 처리
                if is_legacy_shading:
                    rect_shading = fitz.Rect(x, y, x + width, y + height)
                    shape = page.new_shape()
                    shape.draw_rect(rect_shading)
                    shape.finish(fill=(0.82, 0.82, 0.82), fill_opacity=0.30, color=None)
                    shape.commit(overlay=True)
                    continue

                val = submission_data.get(field_id, "")
                if val is None or str(val).strip() == "":
                    continue

                text_val = str(val).strip()

                # 3. 결석구분 (질병 / 인정) 동그라미(○) 표시
                if field_id == "absence_type":
                    if "질병" in text_val:
                        point_circle = fitz.Point(176.5, 214.0)
                        page.insert_text(point_circle, "○", fontsize=17, fontname=font_name, color=(0, 0, 0))
                    elif "인정" in text_val:
                        point_circle = fitz.Point(202.5, 214.0)
                        page.insert_text(point_circle, "○", fontsize=17, fontname=font_name, color=(0, 0, 0))
                    else:
                        rect = fitz.Rect(x, y, x + width, y + height)
                        page.insert_textbox(rect, text_val, fontsize=font_size, fontname=font_name, color=(0, 0, 0))
                    continue

                # 4. 개인정보 및 민감정보 동의 체크박스
                if field_id == "privacy_agree":
                    if text_val in ("V", "v", "true", "True", "Y", "y", "1", "on"):
                        point_v = fitz.Point(270.0, 517.5)
                        page.insert_text(point_v, "V", fontsize=11, fontname="helv", color=(0, 0, 0))
                    continue

                if field_id == "sensitive_agree":
                    if text_val in ("V", "v", "true", "True", "Y", "y", "1", "on"):
                        point_v = fitz.Point(270.0, 590.0)
                        page.insert_text(point_v, "V", fontsize=11, fontname="helv", color=(0, 0, 0))
                    continue

                color_hex = field.get("color", "#000000")
                r = int(color_hex[1:3], 16) / 255.0 if len(color_hex) >= 7 else 0.0
                g = int(color_hex[3:5], 16) / 255.0 if len(color_hex) >= 7 else 0.0
                b = int(color_hex[5:7], 16) / 255.0 if len(color_hex) >= 7 else 0.0
                color_tuple = (r, g, b)

                align_str = (field.get("align") or "left").lower()
                if align_str == "center":
                    align_flag = fitz.TEXT_ALIGN_CENTER
                elif align_str == "right":
                    align_flag = fitz.TEXT_ALIGN_RIGHT
                else:
                    align_flag = fitz.TEXT_ALIGN_LEFT

                rect = fitz.Rect(x, y, x + width, y + height)
                rc = page.insert_textbox(
                    rect,
                    text_val,
                    fontsize=font_size,
                    fontname=font_name,
                    color=color_tuple,
                    align=align_flag,
                )
                # 단일 행 박스가 폰트 메트릭보다 미세하게 작아 생략된 경우 높이 자동 보정 재시도
                if rc < 0 and not field.get("multiline", False) and "\n" not in text_val:
                    min_h = max(height, font_size * 1.85)
                    safe_rect = fitz.Rect(x, y, x + max(width, font_size * 1.6), y + min_h)
                    page.insert_textbox(
                        safe_rect,
                        text_val,
                        fontsize=font_size,
                        fontname=font_name,
                        color=color_tuple,
                        align=align_flag,
                    )

        # 템플릿에 지정된 단일 페이지만 추출
        target_page = template.get("page_index")
        if target_page is not None and 0 <= int(target_page) < len(doc):
            doc.select([int(target_page)])
        elif "selected_pages" in template and isinstance(template["selected_pages"], list):
            doc.select(template["selected_pages"])

        output_bytes = doc.tobytes(deflate=True)
        doc.close()
        return output_bytes

    def render_pdf_page_as_png(self, pdf_path: str, page_num: int = 0) -> bytes:
        if not os.path.isabs(pdf_path):
            pdf_path = os.path.join(BASE_DIR, pdf_path)
        doc = fitz.open(pdf_path)
        if page_num >= len(doc):
            page_num = 0
        page = doc[page_num]
        pix = page.get_pixmap(dpi=150)
        png_bytes = pix.tobytes("png")
        doc.close()
        return png_bytes
