# 스탬프(Stamp) Google Drive & Google Sheets 연동 가이드

학생·학부모가 별도 구글 로그인 없이 웹에서 자필 서명한 서류를 교사 계정의 Google Drive 폴더와 Google Sheets 제출 대장에 자동 저장하기 위한 2분 설정 가이드입니다.

## 1. Google Apps Script 배포
1. [script.google.com](https://script.google.com)에 교사 Google 계정으로 로그인하고 **새 프로젝트**를 만듭니다.
2. 프로젝트 이름을 `Stamp_Drive_Bridge`로 바꾸고 `Code.gs` 내용을 이 저장소의 `gas/Code.gs` 전체 코드로 교체합니다.
3. 코드 상단의 `API_SECRET` 값을 본인이 사용할 비밀 문자열(예: `yeongseo-stamp-2026-xxxx`)로 바꾼 뒤 저장(`Ctrl+S`)합니다.
4. 상단 함수 목록에서 `setupStampDrive`를 선택하고 **실행**을 눌러 Google Drive/Sheets 접근 권한을 1회 승인합니다.
   - 실행 로그에 자동 생성된 `2026_스탬프_제출서류` 폴더와 `2026_스탬프_제출대장` 스프레드시트 링크가 표시됩니다.
5. 우측 상단 **배포 → 새 배포**를 클릭합니다.
   - 유형: **웹 앱**
   - 다음 사용자 인증 정보로 실행: **나**
   - 액세스 권한이 있는 사용자: **모든 사용자**
6. 배포 후 발급된 **웹 앱 URL**(`https://script.google.com/macros/s/.../exec`)을 복사합니다.

## 2. Vercel 환경변수 등록
Vercel 대시보드(`stamp-app` 프로젝트 → **Settings → Environment Variables**)에 아래 2개 변수를 추가한 뒤 Redeploy합니다.

| 변수 이름 | 값 |
|---|---|
| `STAMP_GAS_WEBAPP_URL` | 1단계에서 복사한 웹 앱 URL (`.../exec`) |
| `STAMP_GAS_API_SECRET` | `Code.gs`에 설정한 `API_SECRET` 값 |
| `STAMP_ADMIN_PASSWORD` *(필수)* | 교사 서명함/관리자 전용 비밀번호 (미설정 시 관리자 API가 비활성화됨) |

## 3. 자동 저장 폴더 구조 및 파일명 규칙
- 루트 폴더: `2026_스탬프_제출서류/`
  - `2026_스탬프_제출대장` (Google Sheets — 제출일시·학번·학생·서명 상태·PDF 링크 자동 기록)
  - `_서명대기/{서식명}/` (2단계 담임 서명 대기 중 임시 PDF, 담임 확정 시 자동 정리)
  - `결석신고서/{학년}학년_{반}반/20260904_20314_김서연_결석신고서.pdf`
  - `교외체험학습_국내/{학년}학년_{반}반/20260429_20314_김서연_교외체험학습_국내.pdf`
  - `교외체험학습_해외/{학년}학년_{반}반/20260708_20314_김서연_교외체험학습_해외.pdf`
