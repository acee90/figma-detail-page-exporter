# Figma 상세페이지 내보내기

Figma에서 상세페이지 프레임 하나를 선택하면 삽입된 GIF의 위아래에서 정적 구간을 나누고, JPEG와 원본 GIF를 업로드 순서대로 ZIP에 저장하는 플러그인 기획이다.

`export-01.jpeg` → `export-02.gif` → `export-03.jpeg`

- [제품 요구사항](PRD.md) — 사용 흐름, MVP 범위, 승인 기준
- [유사 제품 및 대체 워크플로 조사](RESEARCH.md) — 기존 플러그인 비교와 제품 우선순위
- [기술 설계](ARCHITECTURE.md) — GIF 바이트 보존, JPEG 렌더링, ZIP 생성
- [개발 작업 목록](TASKS.md) — Figma 기술 검증, 구현 순서, 출시 검수

현재는 개발 전 기획 단계다. 첫 기술 검증에서는 Figma에서 추출한 GIF를 최초 파일과 비교하고, 정적 구간을 정확한 크기의 JPEG로 내보낼 수 있는 범위를 확인한다.
