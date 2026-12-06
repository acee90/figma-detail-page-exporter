# 상세페이지 순차 내보내기 · 기술 설계

이 설계는 [PRD](PRD.md)의 MVP를 Figma Design 플러그인으로 구현하는 기준이다. Figma 런타임에서 확인할 가정과 채택 기준은 [TASKS](TASKS.md)의 기술 검증에 연결한다.

## 1. 실행 구조

TypeScript를 사용한다. 빌드 결과는 `manifest.json`, Figma API를 호출하는 `main.js`, 브라우저 코드를 인라인한 `ui.html`로 구성한다. 매니페스트는 `editorType: ["figma"]`, `documentAccess: "dynamic-page"`, `networkAccess.allowedDomains: ["none"]`을 사용한다. 플러그인에서 외부 서버로 문서나 파일을 전송하지 않는다. Figma는 이미지 바이트 요청 시 자체 문서의 이미지를 로드할 수 있다. [플러그인 매니페스트](https://developers.figma.com/docs/plugins/manifest/) · [플러그인 실행 모델](https://developers.figma.com/docs/plugins/how-plugins-run/) · [Image API](https://developers.figma.com/docs/plugins/api/Image/)

| 모듈 | 담당 |
| --- | --- |
| Main | 선택 프레임 조회, 가시 레이어 및 이미지 채우기 조사, 이미지 바이트 읽기, 배치 검사, Figma 렌더러 호출, 임시 노드 정리 |
| Core | GIF 헤더·블록 검사, 프레임 기준 좌표와 분할 구간 계산, 파일명 부여, 출력 계획 검증. Figma와 DOM에서 독립된 함수로 구현 |
| UI iframe | 선택·분할 목록 표시, 로컬 파일 선택과 매칭 확인, 출력 진행률과 오류 안내, ZIP 생성 및 다운로드 |

Main과 UI는 `figma.ui.postMessage`와 `parent.postMessage`로 통신한다. 노드 ID, 치수, 오류 코드, `Uint8Array` 등 직렬화 가능한 데이터만 전달한다. 메인에서 플러그인 노드 객체를 전달하거나 이 메서드가 바이트 버퍼를 무복사로 전달한다고 가정하지 않는다. [UI 메시지 전달](https://developers.figma.com/docs/plugins/creating-ui/) · [`figma.ui.postMessage`](https://developers.figma.com/docs/plugins/api/properties/figma-ui-postmessage/)

## 2. 프레임과 GIF 읽기 (PRD-01~03)

1. 유효한 `FRAME` 하나를 세션의 분석 대상으로 고정한다. 선택 프레임을 독립적으로 내보내며 프레임 외부의 레이아웃과 겹침은 포함하지 않는다. 루트는 축에 정렬되어 있어야 하고 너비와 높이는 양의 정수여야 한다. 선택 변경은 대상 프레임을 다시 분석할 수 있는 계기로 사용한다. 수동 매칭 모드에서는 프레임을 유지한 채 그 안의 이미지 레이어를 지정한다.
2. 프레임 하위 트리에서 숨겨진 가지와 투명도가 0인 레이어를 건너뛴다. 보이는 `IMAGE` 채우기를 수집한다. 여러 채우기가 있으면 각 인덱스를 보관하며, `figma.mixed`는 배열처럼 읽지 않고 필요한 경우 지원하지 않는 채우기로 보고한다. GIF를 담은 이미지 선 등 별도 이미지 표현을 확인한 경우 지원하지 않는 배치로 처리한다.
3. `imageHash`마다 `figma.getImageByHash(hash)?.getBytesAsync()`를 공유한다. 가시 채우기의 이미지 읽기는 제한된 병렬도로 실행한다. 형식 판별은 확장자 없이 바이트로 한다. GIF의 `GIF87a` 또는 `GIF89a` 시그니처를 확인하고 논리 화면 폭·높이, 블록 경계, 프레임 유무, 그래픽 제어 확장의 투명 플래그를 검사한다. 크기가 비정상이거나 잘린 GIF, 투명 플래그가 있는 GIF는 오류로 처리한다. 이 검사는 컨테이너 판별이며 GIF 픽셀을 디코딩하거나 다시 쓰는 과정이 없다. [Figma Image API](https://developers.figma.com/docs/plugins/api/Image/) · [ImagePaint](https://developers.figma.com/docs/plugins/api/Paint/#imagepaint) · [GIF89a 규격](https://www.w3.org/Graphics/GIF/spec-gif89a.txt)
4. 추출 실패는 `정적 이미지`로 판정하지 않고 레이어별 오류로 기록한다. Figma가 유효한 정적 형식으로 바꿔 저장한 경우에는 원래 GIF였는지 추정할 수 없으므로, 사용자가 해당 레이어를 직접 지정해 덮어쓸 수 있게 한다. 수동 파일도 같은 검사와 배치 규칙을 적용한다. 파일은 분석 세션에만 보관하며 대상 노드·채우기 인덱스·이미지 참조가 달라지면 매칭을 다시 확인한다.
5. GIF 바이트가 어느 경로에서 왔는지 계획에 기록한다. 자동 추출의 보존 기준은 API가 반환한 바이트이고 직접 지정의 보존 기준은 사용자가 선택한 파일이다. 자동 추출을 처음 업로드한 파일과 비교하는 방법과 결과 표시는 기술 검증에서 결정한다. Figma는 프레임 애니메이션을 GIF로 렌더링하는 기능도 문서화하고 있으며, 이 제품의 원본 보존 경로는 저장된 이미지 바이트를 사용한다. [Figma ExportSettings](https://developers.figma.com/docs/plugins/api/ExportSettings/) · [FrameNode](https://developers.figma.com/docs/plugins/api/FrameNode/)

유사 도구도 이미지 채우기의 GIF 바이트를 재압축 없이 내보내는 기능을 문서화한다. T02에서 동일한 Figma 레이어를 Export Image Fills 또는 TinyImage와 개발 플러그인으로 각각 내보내고, 최초 파일까지 포함한 바이트 비교로 지원 범위를 확인한다. [조사 및 비교 기준](RESEARCH.md)

### 배치 검사

- 노드의 `absoluteTransform`을 루트 프레임의 역변환과 합성해 루트 기준 표시 영역을 구한다. GIF 노드와 루트 사이에 회전·뒤집기·기울임이 있는지 검사한다. 너비·높이와 상하단은 정수 픽셀과의 수치 오차만 허용한다(예: `1e-4 px`). 허용 범위를 넘으면 정렬 방법을 안내한다.
- 가시 `IMAGE` 채우기 하나를 가진 직사각형 레이어를 지원한다. `FILL` 또는 `FIT` 상태에서 원본 치수와 레이어 치수가 동일하고, 이미지 채우기의 회전과 필터가 기본값이어야 한다. 레이어의 `x=0`, `width=frame.width`, `height=gif.height`, `0 ≤ top < bottom ≤ frame.height`를 확인한다.
- GIF 레이어와 내부 조상의 투명도, 블렌드 모드, 모서리, 스트로크, 마스크, 효과와 클리핑을 검사한다. 불투명·기본 합성 상태이어야 하며 클리핑 프레임은 GIF를 완전히 포함해야 한다. 상호작용을 안전하게 판별할 수 없는 서브트리는 해당 GIF 배치의 검사 오류로 처리한다.
- 부모의 합성 순서를 따라 GIF 앞쪽에서 보이는 노드를 검사한다. 렌더 범위가 GIF 영역과 교차할 가능성이 있는 텍스트, 그래픽 또는 효과가 있으면 레이어 이름을 표시한다. 기본 합성 상태의 불투명 GIF 뒤에 깔린 배경은 허용한다. 경계만 닿는 경우는 겹침에서 제외한다. 오토 레이아웃의 자식 그리기 순서도 검증 사례에 포함한다. [FrameNode](https://developers.figma.com/docs/plugins/api/FrameNode/) · [RectangleNode](https://developers.figma.com/docs/plugins/api/RectangleNode/)

## 3. 출력 계획 (PRD-02, PRD-04~05, PRD-07~09)

구간은 모두 프레임 로컬 좌표의 `[top, bottom)`으로 표현한다. 각 구간은 전체 폭을 사용한다. `Gif` 항목에는 입력 바이트를 찾을 키를 연결하고, `Jpeg` 항목에는 렌더링 창을 연결한다.

```ts
type ExportPart =
  | { kind: 'jpeg'; top: number; bottom: number }
  | { kind: 'gif'; top: number; bottom: number; sourceKey: string };
```

GIF 구간을 상단 Y 순으로 정렬한다. 이전 구간 하단과 다음 GIF 상단이 같으면 JPEG를 생략하고, 이전 하단이 다음 상단보다 크면 GIF 겹침 오류를 반환한다. 양수 높이인 사이 구간과 마지막 구간을 JPEG로 채운다. GIF가 없으면 `[0, H)`를 JPEG로 계획한다. 전체 계획에서 첫 상단이 `0`, 마지막 하단이 `H`, 인접 경계가 동일하고 모든 높이가 양수임을 검사한다. 파일 번호는 최종 분할 이후 붙인다. 번호 자릿수는 `max(2, 전체 파일 개수의 자릿수)`다.

### 섹션 우선 분할 · 후속 단계

1. 직접 자식 `FRAME`의 이름이 `[section]`으로 시작하면 그 상하단을 후보로 수집한다. 정적 구간 내부의 정수 경계만 남긴다. 해당 줄을 지나는 다른 가시 자식의 렌더 범위가 있거나 스트로크·그림자가 걸치면 후보에서 제외한다. 루트 프레임 자체의 배경은 경계를 가리지 않는다.
2. 각 JPEG 구간에서 `min(사용자 최대 높이, 선택한 환경과 폭에서 검증된 최대 출력 높이)`를 유효 한도로 적용한다. 구간이 한도 이하면 유지하고, 넘으면 시작점 뒤부터 한도까지의 가장 아래쪽 안전한 경계에서 자른다. 남은 구간에 같은 규칙을 적용한다. 유효 한도가 입력값보다 낮으면 UI에 함께 표시한다.
3. 한도 안에 안전한 경계가 없으면 문제 구간과 강제 분할선을 계획에 표시한다. 사용자가 강제 분할을 확인한 경우에만 `start + limit`에서 자른다. 초과 구간과 강제 분할 확인은 JPEG에만 적용한다. 이미 계획된 GIF 구간은 그대로 사용한다.

## 4. JPEG 렌더링과 배포 조건 (PRD-04, PRD-06)

### 1순위 · 임시 복제본에서 구간별 렌더링

선택 프레임을 현재 페이지의 기존 작업과 겹치지 않는 임시 컨테이너에 복제한다. 흰 배경과 출력 범위를 고정하고 복제본의 자동 배치 및 화면 크기가 원본과 일치하는지 검사한다. 각 정적 구간에 대해 절대 위치의 Slice를 만들고, `exportAsync`로 `JPG` 1×·sRGB 출력을 검증한다. Slice가 같은 영역의 복제 프레임을 캡처하도록 `contentsOnly: false` 및 `useAbsoluteBounds` 조합을 실험한다. 클리핑, 배경 및 주변 프레임이 렌더링에 미치는 영향은 실제 Figma에서 확인해야 한다. GIF 구간은 렌더링을 건너뛴다. [createSlice](https://developers.figma.com/docs/plugins/api/properties/figma-createslice/) · [SliceNode](https://developers.figma.com/docs/plugins/api/SliceNode/) · [ExportSettings](https://developers.figma.com/docs/plugins/api/ExportSettings/)

### 대안 · 제한된 크기의 전체 PNG에서 JPEG 자르기

구간별 캡처가 렌더링 일치 기준을 통과하지 못하면, 검증된 프레임 크기 안에서 전체 프레임을 PNG 1×·sRGB로 내보낸다. UI에서 정해진 Y 구간만 흰 배경의 Canvas에 복사하고 JPEG를 저장한다. 전체 PNG의 가로·세로와 메모리 예산이 검증 범위 안에 들어야 한다. 30,000 px급 입력의 지원 여부는 전체 렌더링의 한계와 별도로 검증한다. 출시 환경별 기본 렌더러는 검증으로 결정하며 한 내보내기에는 한 렌더러를 사용한다. [ExportSettings](https://developers.figma.com/docs/plugins/api/ExportSettings/)

### 검증과 정리

- JPEG 출력 전 폭, 개별 구간 높이, 픽셀 면적, 추정 메모리를 검사한다. 전체 PNG 경로에는 원본 프레임 면적도 포함한다. 최초 기술 검증에서 폭별 성공 범위와 ZIP 예산을 결정한다. 30,000 px는 후속 기능의 설정 제안값이다.
- 출력 JPEG 헤더에서 폭·높이를 읽어 계획과 비교한다. 불일치, 렌더러 오류 또는 메모리 한도 초과 시 해당 구간을 표시하고 내보내기를 실패 처리한다. 품질 슬라이더는 첫 버전 범위 밖이며 Figma JPG 설정에는 품질 값이 문서화되어 있지 않다. Canvas 경로를 채택하면 지원 환경에서 같은 고정 품질 값을 사용한다. [ExportSettingsImage](https://developers.figma.com/docs/plugins/api/ExportSettings/#exportsettingsimage)
- 원래 프레임의 노드를 직접 수정하지 않는다. 임시 노드는 생성 직후 실행별로 추적하고 `finally`와 `figma.on('close')`에서 삭제한다. 분석 화면 진입만으로 임시 노드를 만들지 않는다. 성공·실패·취소·닫기 후 임시 노드와 선택 상태를 비교한다. 앱 강제 종료는 정리 콜백이 보장되지 않으므로 기술 검증에서 잔여 가능성과 복구 방법을 결정한다. [Figma 플러그인 이벤트](https://developers.figma.com/docs/plugins/api/properties/figma-on/)

## 5. 작업 상태와 ZIP (PRD-03, PRD-05~06)

- 분석 요청에는 `analysisId`, 내보내기 요청에는 `jobId`를 사용한다. `분석 중 → 확인 → 준비 중 → 다운로드 가능` 순서로 진행한다. 새 분석을 시작하거나 취소하면 지연된 이전 응답을 무시한다. 한 번에 하나의 렌더링 작업을 실행한다.
- 내보내기 직전에 대상과 분할 계획을 다시 확인한다. 분석 후에 대상 트리의 렌더링에 영향을 주는 변경이 감지되면 미리보기를 갱신하고 확인을 다시 받는다. 렌더링 도중에는 고정한 복제본과 GIF 바이트를 사용한다. 원본에서 직접 렌더링하는 대안에서는 작업 중 대상 변경이 감지되면 결과를 폐기한다. 변경 이벤트 처리는 플러그인의 임시 노드를 제외한다.
- 구간을 순차 처리하고 UI가 파일 수신을 확인한 뒤 다음 구간으로 진행한다. GIF 바이트는 그대로 ZIP 엔트리에 전달하고, JPEG는 크기 검사를 통과한 바이트를 전달한다. ZIP 엔트리에는 `STORE` 압축 방식을 사용하고 ZIP 내부에는 결과 파일만 둔다. 전체 파일 바이트와 패키징용 버퍼를 포함한 메모리 예산을 적용한다.
- 렌더링 API 호출 중에는 취소 표시를 먼저 갱신한다. 호출이 반환되면 결과를 폐기하고 임시 자원을 정리한다. 모든 엔트리가 성공했을 때 UI에서 ZIP Blob을 만든다. 다운로드 버튼 클릭으로 Blob URL을 저장하고, 다운로드 이후 안전한 시점이나 작업 초기화·닫기 때 URL과 버퍼를 해제한다. 파일 준비 실패 시 다운로드 링크를 제공하지 않는다. 데스크톱과 Chrome 다운로드는 독립적으로 검증한다.
