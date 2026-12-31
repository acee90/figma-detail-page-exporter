# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

쇼핑몰 상세페이지 디자이너. Figma로 세로형 상품 상세페이지를 반복해서 만들고, 스마트스토어·쿠팡·자사몰 등에 올릴 이미지로 내보낸다.

## Product Purpose

GIF가 들어간 상세페이지를 내보낼 때, Photoshop이나 수동 Slice로 GIF 위아래를 자르고 순서를 맞추던 반복 작업을 없앤다. 프레임 하나를 선택해 내보내면 정적 구간(JPG/PNG)과 GIF가 업로드 순서대로 번호가 붙은 ZIP 하나로 저장된다. 분할선을 손으로 고치지 않고 바로 업로드할 수 있으면 성공이다.

## Positioning

Figma 기본 Export처럼 익숙하게 쓰면서 GIF 구간까지 자동으로 처리한다. 새로 배울 도구가 아니라 기본 Export의 확장으로 느껴져야 한다.

## Operating Context

- Figma Design 안에서 실행되는 플러그인 창(현재 폭 300px)이다. 일반 웹페이지가 아니며, Figma의 밝은·어두운 테마 색을 따른다.
- 흐름: 프레임 하나 선택 → 배율·포맷 확인 → Export → ZIP 저장 → 쇼핑몰에 번호순 업로드.
- 결과가 이상하면 제보용 JSON을 저장해 개발자에게 보낸다.

## Capabilities and Constraints

- GIF 레이어 감지와 위아래 자동 분할, 정적 구간 최대 높이 분할, Figma에 보이는 대로(Fill·Fit·Crop) GIF 자르기와 리사이즈, 투명 GIF와 위 레이어 합성, 순번 ZIP 저장.
- 영상(MP4) 구간 위아래 분할. 사용자가 원본 MP4를 지정하면 GIF(15fps)로 변환하고, 지정하지 않으면 멈춘 이미지로 내보낸다. Figma가 영상 원본을 플러그인에 주지 않아 자동으로 가져올 수 없다.
- 배율 0.5x~4x, 정적 포맷 JPEG/PNG.
- 내보내기는 모두 로컬에서 처리한다. 플러그인은 외부로 아무것도 전송하지 않는다. 제보용 JSON에는 이름과 이미지를 담지 않는다.
- JPG 품질 조절과 용량 안내는 아직 없다(GitHub 이슈 #3).

## Brand Commitments

- 이름: 상세페이지 GIF 분할 Export+
- 배율, 포맷, Export, Preview로 이어지는 Figma 기본 Export와 비슷한 구성을 유지한다.
- 안내와 오류 문구는 한국어로 쓴다.

## Evidence on Hand

- Figma Community 페이지: https://www.figma.com/community/plugin/1711599004165970494/gif-export
- 아이콘과 커버: `assets/community/icon-128x128.png`, `assets/community/cover-1920x960.png`
- 테스트용 GIF: `fixtures/gifs/`
- 사용자 후기, 사용 통계, 고객 사례는 없다. 만들어 쓰지 않는다.

## Product Principles

1. 익숙함이 먼저다. 기본 Export를 쓸 줄 알면 설명 없이 쓸 수 있어야 한다.
2. 프레임 선택과 Export만으로 끝나야 한다. 나머지 옵션은 필요할 때만 보인다.
3. 조용히 틀리지 않는다. 처리하지 못한 구간은 어느 레이어인지, 왜 그런지, 무엇을 하면 되는지 알려준다.
4. 데이터를 밖으로 보낼 때는 사용자가 직접 누르고, 무엇이 전송되는지 알 수 있어야 한다.
