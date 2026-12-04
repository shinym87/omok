# Node.js 기본 기능 + SSE로 서버 만들기 (외부 라이브러리 없음)

## Status

Accepted

## Context

내 PC 한 대를 서버로 쓰고, 다른 사람은 브라우저로만 접속한다. 상대가 돌을 두면 내 화면이 바로 바뀌어야 하므로 서버가 브라우저에 먼저 알려주는 방법이 필요하다. 사내 PC는 `npm install`이 프록시·보안 정책에 막힐 수 있고, 자동 업데이트(`git pull`) 뒤에 따로 설치 단계가 있으면 실패할 곳이 늘어난다.

## Decision

- 서버는 Node.js 기본 모듈(`http`, `fs`, `child_process` 등)만 쓴다. `package.json`에 dependencies가 없다.
- 서버 → 화면 실시간 전달은 SSE(Server-Sent Events, 브라우저 `EventSource`)를 쓰고, 화면 → 서버 동작은 일반 `POST /api/<action>`으로 보낸다.
- 오목 규칙 판정(`public/rules.js`)은 서버와 화면이 같은 파일을 쓴다. 최종 판정은 서버가 한다.

## Reason

- 설치 단계가 `git clone` 하나로 끝나고, 업데이트도 `git pull`만으로 끝난다.
- SSE는 모든 주요 브라우저에 기본으로 있고, 끊기면 브라우저가 알아서 다시 연결한다.
- 오목은 한 수마다 한 번 주고받는 정도라 WebSocket의 양방향 성능이 필요 없다.

## Alternatives

- Socket.IO / `ws` (WebSocket): 널리 쓰이지만 `npm install`이 필요하다.
- Python `http.server`: Windows에 Python이 기본 설치되어 있지 않고, 동시 연결 처리가 번거롭다.
- 사무실 도커 서버에 올리기: 상시 운영에는 좋지만, 첫 버전은 내 PC에서 써보고 나중에 옮긴다.

## Impact

- 브라우저 하나당 SSE 연결 하나를 유지한다. 사내 동료 규모(수십 명)에서는 문제없다.
- 상태는 메모리에만 있어 서버를 다시 켜면 사라진다. 전적 저장이 필요해지면 별도 결정을 남긴다.
