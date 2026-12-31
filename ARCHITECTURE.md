# 상세페이지 순차 내보내기 · 기술 설계

이 설계는 [PRD](PRD.md)의 MVP를 Figma Design 플러그인으로 구현하는 기준이다. Figma 런타임에서 확인할 가정과 채택 기준은 [TASKS](TASKS.md)의 기술 검증에 연결한다.

## 1. 실행 구조

TypeScript를 사용한다. 빌드 결과는 `manifest.json`, Figma API를 호출하는 `main.js`, 브라우저 코드를 인라인한 `ui.html`로 구성한다. 매니페스트는 `editorType: ["figma"]`, `documentAccess: "dynamic-page"`, `networkAccess.allowedDomains: ["none"]`으로 설정한다. 버그 제보는 이름을 가리고 이미지를 뺀 JSON 파일로 저장하며 전송하지 않는다. Figma는 이미지 바이트 요청 시 자체 문서의 이미지를 로드할 수 있다. [플러그인 매니페스트](https://developers.figma.com/docs/plugins/manifest/) · [플러그인 실행 모델](https://developers.figma.com/docs/plugins/how-plugins-run/) · [Image API](https://developers.figma.com/docs/plugins/api/Image/)

| 모듈 | 담당 |
| --- | --- |
| Main | 선택 프레임 조회, 가시 레이어 및 이미지 채우기 조사, 이미지 바이트 읽기, 배치 검사, Figma 렌더러 호출, 임시 노드 정리 |
| Core | GIF 헤더·블록 검사, 프레임 기준 좌표와 분할 구간 계산, 파일명 부여, 출력 계획 검증. Figma와 DOM에서 독립된 함수로 구현 |
| UI iframe | 선택·분할 목록 표시, 로컬 파일 선택과 매칭 확인, 출력 진행률과 오류 안내, ZIP 생성 및 다운로드 |

Main과 UI는 `figma.ui.postMessage`와 `parent.postMessage`로 통신한다. 노드 ID, 치수, 오류 코드, `Uint8Array` 등 직렬화 가능한 데이터만 전달한다. 메인에서 플러그인 노드 객체를 전달하거나 이 메서드가 바이트 버퍼를 무복사로 전달한다고 가정하지 않는다. [UI 메시지 전달](https://developers.figma.com/docs/plugins/creating-ui/) · [`figma.ui.postMessage`](https://developers.figma.com/docs/plugins/api/properties/figma-ui-postmessage/)

## 2. 프레임과 GIF 읽기 (PRD-01~03)

1. 유효한 `FRAME` 하나를 세션의 분석 대상으로 고정한다. 선택 프레임을 독립적으로 내보내며 프레임 외부의 레이아웃과 겹침은 포함하지 않는다. 루트는 축에 정렬되어 있어야 하고 너비와 높이는 양의 정수여야 한다. 선택 변경은 대상 프레임을 다시 분석할 수 있는 계기로 사용한다. 수동 매칭 모드에서는 프레임을 유지한 채 그 안의 이미지 레이어를 지정한다.
2. 프레임 하위 트리에서 숨겨진 가지와 투명도가 0인 레이어를 건너뛴다. 보이는 `IMAGE` 채우기를 수집한다. 여러 채우기가 있으면 각 인덱스를 보관하며, `figma.mixed`는 배열처럼 읽지 않고 필요한 경우 지원하지 않는 채우기로 보고한다. GIF를 담은 이미지 선 등 별도 이미지 표현을 확인한 경우 지원하지 않는 배치로 처리한다.
3. `imageHash`마다 `figma.getImageByHash(hash)?.getBytesAsync()`를 공유한다. 가시 채우기의 이미지 읽기는 제한된 병렬도로 실행한다. 형식 판별은 확장자 없이 바이트로 한다. GIF의 `GIF87a` 또는 `GIF89a` 시그니처를 확인하고 논리 화면 폭·높이, 블록 경계, 프레임 유무를 검사한다. 크기가 비정상이거나 잘린 GIF는 오류로 처리한다. 애니메이션 GIF의 2번째 이후 프레임은 델타 프레임 최적화를 위해 그래픽 제어 확장(GCE)의 `transparentColorFlag = 1`을 쓰는 것이 일반적이므로, 파일 전체에서 플래그 유무만 보고 거부하지 않는다. 대신 (a) 첫 프레임(Frame 0)이 논리 화면 `(0, 0, W, H)` 전체를 덮지 않거나, (b) 첫 프레임의 GCE에 `transparentColorFlag = 1`이 설정되어 있거나, (c) 이전 프레임의 처리 방식이 `disposal method = 2`(배경 복원)인데 다음 프레임이 논리 화면 전체를 불투명하게 덮지 않는 경우를 투명 GIF로 판정해 오류 처리한다. 일부 인코더가 불투명 GIF의 첫 프레임에도 미사용 투명 인덱스를 기록하는지 여부는 T01·T02에서 대표 인코더 샘플로 검증해 첫 프레임 픽셀 인덱스 사용 여부 검사나 예외 규칙 필요성을 확정한다. 이 검사는 컨테이너 판별이며 GIF 픽셀을 다시 인코딩하거나 수정하지 않는다. [Figma Image API](https://developers.figma.com/docs/plugins/api/Image/) · [ImagePaint](https://developers.figma.com/docs/plugins/api/Paint/#imagepaint) · [GIF89a 규격](https://www.w3.org/Graphics/GIF/spec-gif89a.txt)
4. 추출 실패는 `정적 이미지`로 판정하지 않고 레이어별 오류로 기록한다. Figma가 유효한 정적 형식으로 바꿔 저장한 경우에는 원래 GIF였는지 추정할 수 없으므로, 사용자가 해당 레이어를 직접 지정해 덮어쓸 수 있게 한다. 수동 파일도 같은 검사와 배치 규칙을 적용한다. 파일은 분석 세션에만 보관하며 대상 노드·채우기 인덱스·이미지 참조가 달라지면 매칭을 다시 확인한다.
5. GIF 바이트가 어느 경로에서 왔는지 계획에 기록한다. 자동 추출의 보존 기준은 API가 반환한 바이트이고 직접 지정의 보존 기준은 사용자가 선택한 파일이다. 자동 추출을 처음 업로드한 파일과 비교하는 방법과 결과 표시는 기술 검증에서 결정한다. Figma는 프레임 애니메이션을 GIF로 렌더링하는 기능도 문서화하고 있으며, 이 제품의 원본 보존 경로는 저장된 이미지 바이트를 사용한다. [Figma ExportSettings](https://developers.figma.com/docs/plugins/api/ExportSettings/) · [FrameNode](https://developers.figma.com/docs/plugins/api/FrameNode/)

유사 도구도 이미지 채우기의 GIF 바이트를 재압축 없이 내보내는 기능을 문서화한다. T02에서 동일한 Figma 레이어를 Export Image Fills 또는 TinyImage와 개발 플러그인으로 각각 내보내고, 최초 파일까지 포함한 바이트 비교로 지원 범위를 확인한다. [조사 및 비교 기준](RESEARCH.md)

### 배치 검사

- 루트 프레임 자체의 캔버스 좌표 `(x, y)`는 너비·높이가 정수여도 소수점일 수 있다. 노드의 `absoluteTransform`을 루트 프레임의 역변환과 합성해 루트 로컬 좌표 기준 표시 영역을 구하며, GIF 노드와 루트 사이에 회전·뒤집기·기울임이 있는지 검사한다. 너비·높이와 상하단은 정수 픽셀과의 수치 오차만 허용한다(예: `1e-4 px`). 허용 범위를 넘으면 정렬 방법을 안내하고, 루트 프레임의 소수점 캔버스 좌표로 인한 1 px 반올림 오차는 렌더러 단계에서 방어한다.
- 지원하는 GIF 레이어는 `RECTANGLE` 또는 `cornerRadius = 0`이고 가시 자식이 없는 `FRAME`으로, 최상위 가시 채우기가 단일 `IMAGE` 채우기인 경우다. 불투명한 `IMAGE` 채우기 아래에 깔린 단색 등 불투명 배경 채우기(예: `[SOLID, IMAGE]`)는 출력에 영향을 주지 않으므로 허용하고, GIF 채우기 위의 가시 채우기나 둘 이상의 가시 `IMAGE` 채우기는 오류로 처리한다. 이미지 채우기는 `FILL`·`FIT`·`CROP` 상태이고 회전과 필터가 기본값이어야 하며, 레이어는 `x=0`, `width=frame.width`, 정수 픽셀 상·하단(`0 ≤ top < bottom ≤ frame.height`)을 만족해야 한다. 출력 크기는 항상 `layer 크기 × 배율`이다. `imagePlacement.ts`가 채우기 모드(`FILL`·`FIT`·`CROP`의 `imageTransform`)로 이미지를 그릴 위치를 계산하고, 프레임마다 그 위치에 그려 다시 인코딩한다. 이미지가 레이어를 다 덮지 않거나 투명하면 뒤 배경을 합성한다. 크기가 같고 자르거나 합성할 것이 없으면 원본 바이트를 그대로 쓴다. 프레임 폭보다 좁은 레이어와 `TILE` 모드는 오류로 차단한다.
- `VIDEO` 채우기도 같은 규칙으로 후보가 된다. 플러그인 API는 `videoHash`만 주므로 원본 파일은 사용자가 지정한다. 지정 전에는 `videoStills`로 넘겨 위아래만 자르고 경고를 보인다. 지정하면 UI가 `<video>` 탐색과 캔버스로 15fps 화면을 뽑고, `videoGif.ts`가 앞 화면과 달라진 픽셀만 저장하는 GIF로 만든다. 플러그인 iframe은 보안 컨텍스트가 아니어서 WebCodecs를 쓸 수 없고, HEVC는 열리지 않아 오류로 안내한다.
- GIF 레이어와 내부 조상의 투명도, 블렌드 모드, 모서리, 스트로크, 마스크, 효과와 클리핑을 검사한다. Figma의 마스크(`isMask: true`)는 자손이 아니라 같은 부모 내 뒤따르는 형제 노드를 클리핑하므로, GIF 레이어 단계와 각 내부 조상 단계 모두에서 앞선 가시 형제 중 `isMask: true`가 있는지 검사한다. 불투명·기본 합성 상태이어야 하며 클리핑 프레임이 GIF의 위아래를 자르면 채우기 모드에 맞춰 보이는 영역만 크롭하거나(기본값) 가려진 부분까지 전체를 내보내도록 사용자가 고르게 하며, 원본 디자인은 수정하지 않는다. 0.5 px 이하의 차이는 반올림 오차로 허용한다. 좌우가 잘린 GIF는 오류로 처리하고, 완전히 가려진 GIF는 정적 구간에 포함한다. 상호작용을 안전하게 판별할 수 없는 서브트리는 해당 GIF 배치의 검사 오류로 처리한다.
- 부모의 합성 순서를 따라 GIF 앞쪽에서 보이는 노드를 검사한다. 오토 레이아웃의 `itemReverseZIndex`를 반영해 실제 그리기 순서를 판별하고, 빈 노드나 숨겨진 노드에서 `absoluteRenderBounds`가 `null`일 수 있음과 조상의 `clipsContent: true` 클리핑 범위를 함께 반영해 전경 교차(스트로크·효과 포함)를 검사한다. 렌더 범위가 GIF 영역과 교차할 가능성이 있는 텍스트, 그래픽 또는 효과가 있으면 레이어 이름을 표시한다. 기본 합성 상태의 불투명 GIF 뒤에 깔린 배경은 허용하며, 경계만 닿거나 0.05 px 이하로 겹치는 경우는 겹침에서 제외한다. 합성용 PNG를 만들 때는 레이어를 `visible = false`가 아니라 `opacity = 0`으로 숨긴다. `visible`을 끄면 오토 레이아웃이 빈자리를 메워 다음 섹션이 GIF 자리로 밀려온다. [FrameNode](https://developers.figma.com/docs/plugins/api/FrameNode/) · [RectangleNode](https://developers.figma.com/docs/plugins/api/RectangleNode/)

## 3. 출력 계획 (PRD-02, PRD-04~05, PRD-07~09)

구간은 모두 프레임 로컬 좌표의 `[top, bottom)`으로 표현한다. 각 구간은 전체 폭을 사용한다. `Gif` 항목에는 입력 바이트를 찾을 키를 연결하고, `Jpeg` 항목에는 렌더링 창을 연결한다. 각 항목과 계획 메타데이터는 차단이 아닌 경고 목록(예: GIF 크기 불일치 경고, 유효 한도 자동 분할 안내)을 함께 보관할 수 있다.

```ts
type ExportPart =
  | { kind: 'jpeg'; top: number; bottom: number }
  | { kind: 'gif'; top: number; bottom: number; sourceKey: string };
```

GIF 구간을 상단 Y 순으로 정렬한다. 이전 구간 하단과 다음 GIF 상단이 같으면 JPEG를 생략하고, 이전 하단이 다음 상단보다 크면 GIF 겹침 오류를 반환한다. 양수 높이인 사이 구간과 마지막 구간을 JPEG로 채운다. GIF가 없으면 `[0, H)`를 JPEG로 계획한다.

각 JPEG 정적 구간 `[start, end)`에 `effectiveLimit = min(사용자 최대 높이(켜진 경우), 검증된 최대 출력 높이)`를 적용한다. 구간이 한도보다 길면 아래 "긴 구간을 자르는 위치" 규칙으로 나눈다. 검증된 최대 출력 높이는 30,000 px(출력 기준, 면적 103.2 MP)이다. 32,768 px를 넘기면 Figma가 오류 없이 이미지를 축소한다. 최대 높이 옵션의 기본값은 꺼짐이고, 사용자가 바꾼 값은 `figma.clientStorage`에 저장한다. GIF 구간은 분할하지 않는다.

전체 계획에서 첫 상단이 `0`, 마지막 하단이 `H`, 인접 경계가 동일하고 모든 높이가 양수임을 검사한다. 최종 분할 이후 순서대로 `export-01.jpg`, `export-02.gif` 형식의 파일명을 부여하며, 번호 자릿수는 `max(2, 전체 파일 개수의 자릿수)`다. ZIP 파일명은 선택한 루트 프레임 이름에서 파일 시스템 금지 문자(`/`, `\`, `:`, `*`, `?`, `"`, `<`, `>`, `|`, 제어 문자)를 치환·제거하고 앞뒤 공백과 마침표를 정리해 생성하며, 결과가 비어 있으면 `export.zip`을 기본값으로 사용한다.

### 긴 구간을 자르는 위치

분석 단계에서 두 가지를 모은다(`cutGuides`). 하나는 프레임 폭의 90% 이상을 채우는 컨테이너(깊이 3까지)의 상하단이고, 다른 하나는 중간을 자르면 안 되는 레이어의 렌더 범위다. 폭을 채우는 단색·그라디언트 배경은 뒤쪽 목록에서 뺀다. `findCutPoint`는 한도 안에서 다음 순서로 고른다.

1. **섹션 경계:** 다른 레이어가 가로지르지 않는 경계. 한도의 절반을 넘긴 경계 중 바깥쪽 섹션의 가장 아래쪽을 고르고, 없으면 가장 아래쪽 경계를 쓴다. 1.5 px 이하의 겹침은 무시한다.
2. **레이어 사이:** 한도에서 위로 올라가며 아무 레이어도 걸치지 않는 곳.
3. **한도:** 둘 다 없으면 한도에서 그대로 자른다.

한도의 10%보다 앞에서는 자르지 않으며, 한도보다 긴 레이어는 어디서 잘라도 끊기므로 판단에서 뺀다. 고른 이유는 리포트의 `cuts`에 `section`, `layer-gap`, `limit`으로 남는다.

## 4. JPEG 렌더링과 배포 조건 (PRD-04, PRD-06)

### 1순위 · 임시 복제본에서 구간별 렌더링

선택 프레임을 현재 페이지의 기존 작업과 겹치지 않는 임시 컨테이너에 복제한다. 흰 배경과 출력 범위를 고정하고 복제본의 자동 배치 및 화면 크기가 원본과 일치하는지 검사한다. 복제 방식의 1차 후보는 **클리핑 래퍼 `FrameNode` 방식**과 **`SliceNode` 방식**으로 두 가지이며 T03에서 비교해 결정한다. 클리핑 래퍼 방식은 단일 임시 뷰포트 `FrameNode`(`width = W`, `height = bottom - top`, `clipsContent = true`, 흰색 배경) 안에 복제본을 넣고 정적 구간마다 `clone.y = -top`으로 이동시킨 뒤 래퍼를 `contentsOnly: true`로 `exportAsync`해 주변 캔버스 간섭을 차단한다. `SliceNode` 방식은 각 정적 구간에 절대 위치의 Slice를 만들어 `contentsOnly: false` 및 `useAbsoluteBounds` 조합으로 `exportAsync`를 검증한다. 두 방식 모두 `JPG` 1×·sRGB를 출력하고 GIF 구간은 건너뛰며, 다음 안전장치를 적용한다.

- **Variable Mode 상속 유지**: 대상 프레임이 `Section`이나 상위 `Frame` 안에 있을 때 `currentPage`로 복제하면 조상에서 상속되던 `explicitVariableModes`가 끊어질 수 있으므로, 조상에서 해석된 `explicitVariableModes`를 임시 컨테이너에 복사하고 전체 프레임 내보내기 결과와 시각적으로 대조한다.
- **정수 캔버스 좌표 배치**: 원본 루트 프레임이 소수점 `(x, y)`에 있어도 임시 컨테이너와 복제본은 정수 캔버스 좌표에 배치해 1 px 반올림 오차를 방지한다.
- **협업자 노출 및 Undo 검증**: 복제 노드가 멀티플레이어 파일의 다른 작업자 화면에 노출되는 영향과 내보내기·취소 후 `Cmd/Ctrl + Z` Undo 스택이 손상되지 않는지를 T03에서 확인한다.

[createSlice](https://developers.figma.com/docs/plugins/api/properties/figma-createslice/) · [SliceNode](https://developers.figma.com/docs/plugins/api/SliceNode/) · [ExportSettings](https://developers.figma.com/docs/plugins/api/ExportSettings/)

### 대안 · 제한된 크기의 전체 PNG에서 JPEG 자르기

구간별 캡처가 렌더링 일치 기준을 통과하지 못하면, 검증된 프레임 크기 안에서 전체 프레임을 PNG 1×·sRGB로 내보낸다. UI에서 정해진 Y 구간만 흰 배경의 Canvas에 복사하고 JPEG를 저장한다. 전체 PNG의 가로·세로와 메모리 예산이 검증 범위 안에 들어야 하며, 30,000 px급 입력의 지원 여부는 전체 렌더링의 한계와 별도로 검증한다. 이 경로는 문서를 전혀 수정하지 않으므로 멀티플레이어 노출, Undo 영향, Variable Mode 단절, 강제 종료 시 잔여 노드 문제가 발생하지 않는다. 따라서 T03에서 이 경로가 품질 일치 기준과 목표 높이·메모리 한도(소수점 루트 좌표 포함)를 충족하면 검증된 범위 안에서 기본 렌더러로 채택할 수 있다. 출시 환경별 기본 렌더러는 검증으로 결정하며 한 내보내기에는 한 렌더러를 사용한다. [ExportSettings](https://developers.figma.com/docs/plugins/api/ExportSettings/)

### 검증과 정리

- JPEG 출력 전 폭, 개별 구간 높이, 픽셀 면적, 추정 메모리를 검사한다. 전체 PNG 경로에는 원본 프레임 면적도 포함한다. 최초 기술 검증에서 폭별 성공 범위와 ZIP 예산을 결정한다. 30,000 px는 후속 기능의 설정 제안값이다.
- 출력 JPEG 헤더에서 폭·높이를 읽어 계획과 비교한다. 불일치, 렌더러 오류 또는 메모리 한도 초과 시 해당 구간을 표시하고 내보내기를 실패 처리한다. 품질 슬라이더는 첫 버전 범위 밖이며 Figma JPG 설정에는 품질 값이 문서화되어 있지 않다. Canvas 경로를 채택하면 지원 환경에서 같은 고정 품질 값을 사용한다. [ExportSettingsImage](https://developers.figma.com/docs/plugins/api/ExportSettings/#exportsettingsimage)
- 원래 프레임의 노드를 직접 수정하지 않는다. 임시 노드는 생성 직후 실행별로 추적하고 `finally`와 `figma.on('close')`에서 삭제한다. `figma.on('close')` 콜백은 동기 실행만 보장되고 내부의 `await`는 종료 시 중단되므로, 닫기 정리 핸들러는 동기 `remove()` 호출만 실행한다. 또한 임시 컨테이너 생성 직후 `setPluginData`로 플러그인 식별자와 실행 ID를 기록해, 앱 강제 종료 등으로 정리 콜백이 실행되지 못한 잔여 노드를 다음 실행 시 감지해 정리(또는 사용자 확인 후 삭제)할 수 있게 한다. 분석 화면 진입만으로 임시 노드를 만들지 않으며, 성공·실패·취소·닫기 후 임시 노드와 선택 상태를 비교한다. [Figma 플러그인 이벤트](https://developers.figma.com/docs/plugins/api/properties/figma-on/)

## 5. 작업 상태와 ZIP (PRD-03, PRD-05~06)

- 분석 요청에는 `analysisId`, 내보내기 요청에는 `jobId`를 사용한다. `분석 중 → 확인 → 준비 중 → 다운로드 가능` 순서로 진행한다. 새 분석을 시작하거나 취소하면 지연된 이전 응답을 무시한다. 한 번에 하나의 렌더링 작업을 실행한다.
- `documentAccess: "dynamic-page"` 환경에서 `figma.on('documentchange')`를 사용하려면 `figma.loadAllPagesAsync()`를 먼저 호출해야 해 대규모 문서에서 지연이 발생하므로, 대상 페이지의 `PageNode.on('nodechange')`(필요 시 `figma.on('stylechange')` 병행)로 변경을 감지한다. 또한 라이브러리·변수 편집 같은 간접 변경까지 놓치지 않도록 내보내기 직전 대상 트리 스냅샷 재검증을 주된 안전장치로 사용한다. 분석 후에 대상 트리의 렌더링에 영향을 주는 변경이 감지되면 미리보기를 갱신하고 확인을 다시 받는다. 렌더링 도중에는 고정한 복제본과 GIF 바이트를 사용하며, 원본에서 직접 렌더링하는 대안에서는 작업 중 대상 변경이 감지되면 결과를 폐기한다. 변경 이벤트 처리는 플러그인의 임시 노드를 제외한다. [동적 페이지 마이그레이션](https://developers.figma.com/docs/plugins/migrating-to-dynamic-loading/) · [PageNode](https://developers.figma.com/docs/plugins/api/PageNode/)
- 구간을 순차 처리하고 UI가 파일 수신을 확인한 뒤 다음 구간으로 진행한다. GIF 바이트는 그대로 ZIP 엔트리에 전달하고, JPEG는 크기 검사를 통과한 바이트를 전달한다. ZIP 엔트리에는 `STORE` 압축 방식을 사용하고 ZIP 내부에는 결과 파일만 둔다. UI에서 ZIP을 패키징할 때는 엔트리가 도착할 때마다 CRC-32를 계산해 두고, 최종 조립 시 로컬 파일 헤더 버퍼, 기존 파일 `Uint8Array` 참조, Central Directory 조각을 `new Blob(parts, { type: 'application/zip' })`로 묶어 모든 페이로드를 하나의 거대한 `Uint8Array`로 재복사하지 않도록 하여 피크 힙 메모리를 절감한다. 전체 파일 바이트와 패키징용 버퍼를 포함한 메모리 예산을 적용한다.
- 렌더링 API 호출 중에는 취소 표시를 먼저 갱신한다. 호출이 반환되면 결과를 폐기하고 임시 자원을 정리한다. 모든 엔트리가 성공했을 때 UI에서 ZIP Blob을 만든다. 다운로드 버튼 클릭으로 Blob URL을 저장하고, 다운로드 이후 안전한 시점이나 작업 초기화·닫기 때 URL과 버퍼를 해제한다. 파일 준비 실패 시 다운로드 링크를 제공하지 않는다. 데스크톱과 Chrome 다운로드는 독립적으로 검증한다.
