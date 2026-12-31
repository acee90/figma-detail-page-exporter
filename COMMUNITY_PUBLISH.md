# Figma Community 배포 정보 (복사해서 바로 붙여넣기)

Figma 데스크톱 앱 → **Plugins > Development > Manage plugins in development... > Publish** 화면에서 아래 값을 그대로 입력하면 됩니다.

---

## 기본 정보

- **Plugin Name**
  ```text
  상세페이지 GIF 분할 Export+
  ```

- **Tagline** *(한 줄 소개, 100자 이내)*
  ```text
  Figma 기본 Export 그대로 — GIF 위·아래를 자동 분할하고 너비까지 맞춰 ZIP으로 저장합니다.
  ```

- **Category**
  - `Import & Export` (또는 `Utilities`)

- **Tags** *(최대 5개)*
  - `export`
  - `gif`
  - `slice`
  - `ecommerce`
  - `detail-page`

- **Support Contact**
  - 본인 이메일 또는 GitHub Issues URL 입력 (예: `https://github.com/<your-id>/figma-detail-page-exporter/issues`)

---

## Description (소개 문구)

```markdown
상세페이지 프레임 하나만 선택하고 Export 버튼을 누르세요.
삽입된 GIF의 위·아래 정적 구간을 자동으로 분할하고, JPG/PNG와 GIF의 가로 너비를 동일하게 맞춰 순서대로 ZIP에 저장합니다.

[주요 기능]
1. 익숙한 Figma 기본 Export+ 인터페이스
   - 배율(0.5x~4x), 정적 포맷(JPEG / PNG), > Preview 목록을 기본 Export 패널처럼 바로 사용할 수 있습니다.

2. GIF 자동 감지 및 위·아래 자동 분할
   - 프레임 안의 GIF 레이어를 자동으로 찾아 상·하단 정적 이미지와 GIF 구간을 업로드 순서(01.jpg → 02.gif → 03.jpg)대로 분할합니다.

3. JPG·PNG·GIF 가로 너비 자동 통일
   - GIF가 Figma에 보이는 모습 그대로 나옵니다. 채우기 모드(Fill·Fit·Crop)대로 자르거나 여백을 넣고, 프레임 지연 시간과 반복 횟수를 유지한 채 출력 크기(레이어 크기 × 배율)에 맞춥니다.

4. 투명 GIF & 위 레이어 자동 합성
   - 투명 GIF나 GIF 위에 겹쳐진 텍스트·벡터 레이어도 자동으로 합성하여 Figma 화면과 동일하게 내보냅니다.

5. 100% 로컬 처리
   - 이미지는 외부 서버 전송 없이 Figma 데스크톱 앱 내부에서 처리됩니다. (버그 제보를 누를 때만 이름·이미지를 뺀 진단 데이터가 전송됩니다.)
```

---

## 에셋 파일

- **Icon (128 × 128 px)**: `assets/community/icon-128x128.png`
- **Cover Image (1920 × 960 px)**: `assets/community/cover-1920x960.png`

---

## Publish 시 참고

1. 처음 Publish 시 Figma가 정식 **Plugin ID**를 발급해 줍니다.
2. 발급된 ID를 `manifest.json`의 `"id"` 필드에 반영한 뒤 `npm run build`를 한 번 실행해 주세요.
