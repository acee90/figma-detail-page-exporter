# 유사 제품 및 대체 워크플로 조사

2026년 12월 6일 기준으로 Figma 공식 도움말, 플러그인 제작사 문서와 공개 저장소를 검토했다. 플러그인을 실행해 얻은 검증 결과는 [개발 작업 목록](TASKS.md)의 T02·T08에서 기록한다.

## 유사 제품

| 도구 | 공개 문서에서 확인한 기능 | 상세페이지 작업에 적용할 때 | 출처 |
| --- | --- | --- | --- |
| Full Page Export | Figma의 긴 프레임을 한 장으로 내보내거나, Max 플랜에서 이미지당 높이·용량 한도에 맞춰 JPG·PNG를 번호순 ZIP으로 저장한다. 제작사는 빈 줄을 분할 후보로 활용한다고 설명한다. | 정적 상세페이지의 분할과 파일 번호 부여를 대체할 수 있다. GIF 레이어의 위아래를 분할점으로 삼거나 GIF를 사이에 배치하는 기능은 공개 문서에서 확인되지 않았다. | [Northpixel 제품 문서](https://northpixelhq.com/full-page-export/) |
| Export Image Fills | 선택한 프레임, 페이지 또는 문서의 이미지 채우기를 추출해 ZIP으로 저장한다. 제작사 설명에 따르면 GIF는 크기를 바꾸거나 재인코딩하지 않는다. | Figma에 저장된 GIF 파일을 회수할 때 쓸 수 있다. 출력은 개별 이미지 채우기이며, 텍스트와 배경이 합성된 JPEG 구간은 Figma에서 별도로 저장한다. | [Figma Community](https://www.figma.com/community/plugin/1611049281032806333/export-image-fills) · [제작자 저장소](https://github.com/Skyller111/export-image-fills) |
| TinyImage | 선택한 GIF 채우기를 `GIF Editor`로 열어 편집 없이 다운로드하면 기존 GIF 데이터를 재압축 없이 사용한다. `Fills` 탭에서도 원본 이미지 채우기를 일괄 다운로드할 수 있다. | GIF 파일을 회수하거나 정적 이미지 내보내기에 활용할 수 있다. GIF 경계 자동 분할과 혼합 파일 순차 패키징은 공개 문서에서 확인되지 않았다. | [GIF 저장](https://docs.hypermatic.com/tinyimage/gif) · [원본 이미지 채우기 다운로드](https://docs.hypermatic.com/tinyimage/fills) |
| Toolulah 상세페이지 분할 | 브라우저에 올린 정적 이미지를 높이 제한과 단색 여백을 기준으로 자르고, 절단선을 미리 보여 준 뒤 번호순 ZIP으로 저장한다. | 이미 JPG·PNG·WebP로 저장한 상세페이지에 적용할 수 있다. Figma 프레임이나 GIF가 입력 형식에 포함되어 있지 않다. | [Toolulah 상세페이지 분할](https://toolulah.com/ko/tools/seller-detail-page/) |

## 기존 작업의 기준선

Figma 기본 Slice나 자식 프레임으로 각 GIF 위아래 정적 구간을 나누어 JPG로 저장한다. 최초 GIF 파일이 있으면 그 파일을 사용하고, 없으면 Export Image Fills나 TinyImage로 Figma에 저장된 GIF를 회수한다. 마지막으로 위에서 아래로 번호를 맞춘다. 이 흐름에서는 Photoshop 없이 작업할 수 있고, 디자인이 바뀔 때 분할 경계와 파일 순서를 다시 확인해야 한다. [Figma 정적 디자인 내보내기](https://help.figma.com/hc/ko/articles/360040028114-Figma%EC%97%90%EC%84%9C-%EB%82%B4%EB%B3%B4%EB%82%B4%EA%B8%B0) · [Export Image Fills](https://github.com/Skyller111/export-image-fills)

## 제품 우선순위

- **MVP.** 프레임 하나에서 GIF의 표시 영역을 읽고, 앞뒤 정적 구간과 GIF 파일을 화면 순서대로 한 번에 저장한다. 검토한 공개 자료에서는 이 흐름 전체를 지원하는 플러그인을 확인하지 못했다.
- **후속 기능.** 높이 제한, 여백 우선 분할과 번호순 ZIP은 기존 도구가 제공한다. 후속 작업은 디자이너가 Figma에서 지정한 섹션 경계를 이용해 페이지 구성을 유지하는 데 초점을 둔다. [Full Page Export](https://northpixelhq.com/full-page-export/) · [Toolulah](https://toolulah.com/ko/tools/seller-detail-page/)
- **GIF 보존 검증.** 공개 문서는 Figma에서 꺼낸 GIF에 대한 재압축 여부를 설명한다. 최초 업로드 파일과 바이트·용량이 같은지는 별개로 확인한다. 검증용 GIF로 최초 파일, 각 도구에서 추출한 파일, MVP ZIP에서 해제한 파일의 SHA-256과 길이를 비교한다. [Figma Image API](https://developers.figma.com/docs/plugins/api/Image/)
