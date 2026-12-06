# T01 검증용 GIF 샘플 목록

이 파일은 `npm run generate:gifs`로 결정론적으로 생성됩니다.

| 파일명 | 용도 | 크기(px) | 프레임 | 지연 | 반복 | 바이트 길이 | SHA-256 | 기대 판정 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `01-basic-opaque-860x480.gif` | 기준 불투명 GIF (500ms, 무한 반복, 1px 경계 마커) | 860×480 | 2 | 500ms/500ms | 무한(0) | 5386 | `7fa29ffc41d1dc9d3fba7428811c8f4f78b365ff44b854f3861ba3fab67caeb4` | 통과 (`transparencyIssue: null`) |
| `02-variable-delay-loop2-860x480.gif` | 가변 지연(200/800/400ms) 및 2회 반복 불투명 GIF | 860×480 | 3 | 200ms/800ms/400ms | 2 | 8726 | `09aaaf0af88a400d33c6cc5291d190fb18bdb1170680b7fd205935904b1956ff` | 통과 (`transparencyIssue: null`) |
| `03-delta-optimized-opaque-860x480.gif` | 프레임 2+에 델타 최적화 투명 플래그가 적용된 불투명 GIF | 860×480 | 3 | 400ms/400ms/400ms | 무한(0) | 4003 | `b35e488ade6b1c8696f1a920c89c63e2343703741c258b4625caf924b55d876e` | 통과 (`transparencyIssue: null`) |
| `04-transparent-frame0-860x480.gif` | 첫 프레임 GCE 투명 플래그가 켜진 투명 GIF | 860×480 | 2 | 500ms/500ms | 무한(0) | 3634 | `64faaacfb3df13ae6e5013f5edf2dce295a92d9c7904d5eb1437993574e5162c` | 차단 (`first-frame-transparent-flag`) |
| `05-transparent-partial-frame0-860x480.gif` | 첫 프레임이 논리 화면 일부만 덮어 배경이 비치는 투명 GIF | 860×480 | 2 | 500ms/500ms | 무한(0) | 2818 | `a1598d6a1e8cfc6bd0fcc9ebe4d483d59cac0e41a1edb9c8aeeb476eb4605e14` | 차단 (`partial-first-frame`) |
| `06-transparent-disposal2-860x480.gif` | disposal=2 이후 후속 프레임이 배경을 복원해 노출하는 투명 GIF | 860×480 | 2 | 500ms/500ms | 무한(0) | 3205 | `3008820b3cf75e8cbe3835e328be8975c9907397c6fee0846524409167252490` | 차단 (`disposal2-background-exposure`) |
| `07-scaled-ratio-opaque-1000x560.gif` | 860px 폭에 비율 유지 축소 배치 시 경고 허용 검증용 1000x560 GIF | 1000×560 | 2 | 400ms/400ms | 무한(0) | 6860 | `e2ae3b9b31c257d8d19ac6438324e3241a5704248ee854d9ff8dbf5efd6d13e9` | 통과 (`transparencyIssue: null`) |
| `08-tall-banner-opaque-860x1080.gif` | 긴 상세페이지 실무 모션 배너 규모(860x1080, 4프레임) GIF | 860×1080 | 4 | 300ms/300ms/300ms/300ms | 무한(0) | 14443 | `b62d161f3e12df8ae3a08fcf1fe8e2f31a0c27abe2bbc706efc5f940c9fb1691` | 통과 (`transparencyIssue: null`) |
