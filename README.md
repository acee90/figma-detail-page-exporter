<div align="center">

# Figma Export+ (상세페이지 GIF 자동 분할 내보내기)

**Figma 기본 Export 그대로 — GIF만 알아서 자르고 너비까지 맞춰 ZIP으로 저장합니다.**

[![Figma Community](https://img.shields.io/badge/Figma%20Community-Install-F24E1E?logo=figma&logoColor=white)](https://www.figma.com/community/plugin/1711599004165970494/gif-export)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](#개발-스크립트)
[![Offline Local](https://img.shields.io/badge/Export-100%25%20Local-14AE5C)](#주요-기능)

<br />

**[Figma Community에서 바로 설치하기 →](https://www.figma.com/community/plugin/1711599004165970494/gif-export)**

<br />

`export-01.jpg` → `export-02.gif` → `export-03.jpg`

상세페이지 프레임 하나를 선택하고 **Export** 버튼만 누르세요.<br />
삽입된 GIF의 위·아래 정적 구간을 자동으로 분할하고, 모든 결과물의 가로 너비를 동일하게 맞춰 순서대로 ZIP에 담아줍니다.

</div>

---

## 왜 만들었나요?

커머스 상세페이지를 Figma로 작업하고 스마트스토어·쿠팡·자사몰에 올릴 때, 매번 반복되는 번거로움이 있습니다.

| 기존 방식 | Figma Export+ |
| :--- | :--- |
| Figma 기본 Export는 GIF를 정지 이미지로 내보냄 | 삽입된 GIF를 자동 감지해 움직이는 `.gif` 그대로 추출 |
| GIF 위·아래를 수동으로 Slice하거나 프레임을 쪼개야 함 | 프레임 하나만 선택하면 위·아래 정적 구간을 자동 분할 |
| JPG(예: 860px)와 GIF 원본(예: 1000px)의 너비가 달라 깨짐 | 출력 배율(`1x`, `2x` 등)에 맞춰 **GIF 너비를 자동 리사이즈** |
| 업로드 순서를 맞추기 위해 파일명을 일일이 변경 | `export-01.jpg`, `export-02.gif`, `export-03.jpg` 순차 넘버링 + ZIP 저장 |

---

## 주요 기능

- **익숙한 Figma Export+ 인터페이스**
  Figma 기본 Export 패널과 동일한 배율(`0.5x`~`4x`), 포맷(`JPEG` / `PNG`), `> Preview` 구조를 제공합니다.
- **GIF 자동 감지 & 위·아래 자동 분할**
  프레임 안의 GIF 레이어를 자동으로 찾아 상·하단 정적 이미지와 GIF 구간을 업로드 순서대로 분할합니다.
- **Figma Motion 애니메이션을 GIF로 변환**
  Figma Motion 타임라인으로 움직이는 레이어를 찾아, 그 레이어가 있는 전체 폭 섹션을 반복 재생 GIF로 내보냅니다. 프로토타입 Smart Animate는 지원하지 않습니다.
- **JPG · PNG · GIF 가로 너비 자동 통일**
  GIF가 Figma에 보이는 모습 그대로 나옵니다. 채우기 모드(Fill·Fit·Crop)대로 자르거나 여백을 넣고, 프레임 지연 시간과 반복 횟수를 유지한 채 출력 크기(`레이어 크기 × 배율`)에 맞춥니다. 이미 크기가 같고 합성할 것이 없으면 원본 바이트를 무손실 그대로 보존합니다.
- **긴 상세페이지 안전 자동 분할**
  30,000px(출력 기준)보다 긴 정적 구간은 섹션 경계에서 나눕니다. 경계가 없으면 레이어를 가로지르지 않는 곳에서 자릅니다. `...` 옵션에서 최대 높이(`px`)를 더 낮게 지정할 수 있고, 이 설정은 다음에 열 때도 유지됩니다.
- **내보내기 100% 로컬 처리**
  이미지를 외부 서버에 올리지 않고 Figma 데스크톱 앱 내부에서 즉시 처리되고 ZIP으로 저장됩니다.

---

## 버그 제보

결과가 잘못 잘렸거나 오류가 나면 **리포트용 JSON 저장**을 누르세요. 무엇이 이상한지 한 줄 적으면 더 빨리 고칠 수 있습니다(선택). 저장한 파일을 Figma 플러그인 페이지의 지원 연락처로 보내 주세요. 플러그인은 아무것도 전송하지 않습니다.

- 담기는 정보: 직접 적은 설명, 플러그인·환경(User Agent) 정보, 내보내기 설정, 레이어 배치와 GIF 분석 결과, 자른 위치별 이유, 출력 파일 크기, 오류 메시지와 스택, 최근 로그
- 프레임·레이어·파일 이름은 `<name-1>` 형태로 가려집니다. 이미지 원본은 담기지 않습니다.
- 진단의 `JSON 복사/저장`은 이름이 가려지지 않으니 제보에는 쓰지 마세요.

---

## 동작 흐름

```mermaid
flowchart LR
    A["상세페이지 프레임 선택"] --> B["배율 · 포맷 선택\n(1x / JPEG 또는 PNG)"]
    B --> C["Export 클릭"]
    C --> D["정적 구간 렌더링\n+ GIF 너비 자동 맞춤"]
    D --> E["순차 ZIP 다운로드\n01.jpg → 02.gif → 03.jpg"]
```

---

## 설치 방법

로컬 개발 플러그인은 **Figma 데스크톱 앱**에서 불러올 수 있습니다.

### 1. 저장소 클론 및 빌드

```bash
git clone <repository-url>
cd figma-detail-page-exporter
npm install
npm run build
```

> 개발 중 코드 수정 사항을 실시간으로 반영하려면 `npm run watch`를 실행하세요.

### 2. Figma 데스크톱 앱에 플러그인 등록

1. **Figma 데스크톱 앱**을 열고 디자인 파일을 엽니다.
2. 상단 메뉴에서 **Plugins > Development > Import plugin from manifest...** 를 선택합니다.
3. 프로젝트 루트의 `manifest.json` 파일을 선택합니다.
4. **Plugins > Development > 상세페이지 순차 내보내기 (Dev)** 를 실행합니다.

---

## 사용 방법

1. **프레임 선택**: 상세페이지 루트 프레임(`FRAME`, 오토 레이아웃 포함), 컴포넌트 또는 인스턴스 하나를 선택합니다.
2. **옵션 확인**: 기본 Export 패널처럼 배율(`1x`, `2x` 등)과 정적 포맷(`JPEG` / `PNG`)을 선택합니다.
   - `...` 버튼에서 **GIF 구분 자동 분할**, **정적 최대 높이 제한**, **GIF·MP4 직접 지정** 옵션을 조절할 수 있습니다.
   - 영상(MP4) 레이어는 위아래가 자동으로 나뉩니다. Figma가 영상 원본을 플러그인에 주지 않으므로, GIF로 내보내려면 안내에 나오는 **원본 MP4 지정**에서 PC에 있는 파일을 고르세요. 지정하지 않으면 멈춘 이미지로 나옵니다.
   - `> Preview`를 열면 분할될 파일 목록과 리사이즈 후 출력 크기를 미리 확인할 수 있습니다.
3. **Export 클릭**: `Export <프레임명>` 버튼을 누르면 ZIP 파일이 생성되고 자동으로 다운로드됩니다.

---

## 개발 스크립트

| 명령어 | 설명 |
| :--- | :--- |
| `npm run build` | `dist/main.js` 및 `dist/ui.html` 프로덕션 빌드 |
| `npm run watch` | 파일 변경 감지 및 자동 리빌드 |
| `npm run typecheck` | Core / Main / UI / Test 전체 TypeScript 타입 검사 |
| `npm test` | Vitest 단위 테스트 실행 (GIF 파싱·리사이즈·플래너·ZIP) |

---

## 문서

프로젝트 기획과 상세 설계는 아래 문서에서 확인할 수 있습니다.

- [PRD.md](PRD.md) — 제품 요구사항, 사용 흐름, 승인 기준
- [RESEARCH.md](RESEARCH.md) — 유사 플러그인 조사 및 차별화 포인트
- [ARCHITECTURE.md](ARCHITECTURE.md) — GIF 바이트 처리, 렌더링 파이프라인, ZIP 생성 설계
- [TASKS.md](TASKS.md) — 기술 검증 및 구현 작업 목록
