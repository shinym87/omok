# GitHub 새 버전을 서버 PC가 직접 받아오는 자동 업데이트

## Status

Accepted

## Context

memo-app처럼 GitHub에 올리면 자동으로 반영되기를 원한다. memo-app은 정적 웹앱이라 GitHub Pages가 배포를 맡았지만, 오목은 방과 대국을 관리하는 서버가 필요해 GitHub Pages로 배포할 수 없다. 서버는 사내망 안의 내 PC에서 돌고, 외부(GitHub)에서 내 PC로 들어오는 연결은 만들 수 없다.

## Decision

서버 PC에서 실행기(`run.js`)가 60초마다 `git fetch`로 `origin/main`을 확인하고, 새 Commit이 있으면 `git pull --ff-only` 후 서버를 다시 시작한다(Pull 방식).

- 진행 중인 대국이 있으면 서버의 `/internal/status`(서버 PC 자신만 접근 가능)로 확인해 끝날 때까지 미룬다.
- 로컬 저장소가 원격과 갈라져 있으면 덮어쓰지 않고 건너뛴다.
- 화면은 서버가 보내는 버전(Git Commit 해시)이 바뀌면 자동으로 새로고침한다.
- 실행기를 켤 때도 먼저 최신 버전을 받는다.
- 실행기 자신(`run.js`, `config.js`)이 바뀐 업데이트면 종료 코드 3으로 끝내고, `start.bat`이 실행기를 다시 띄운다. `start.bat`은 실행 중에 내용이 바뀌면 Windows가 엉뚱한 줄을 읽을 수 있어 되도록 고치지 않는다.
- 서버 PC마다 다른 설정(포트 등)은 Git에 올리지 않는 `.env`에 둔다. 추적되는 파일을 서버 PC에서 고치면 `--ff-only` 업데이트가 멈추기 때문이다.

## Reason

- 사내망 PC에서 GitHub로 나가는 연결만 있으면 되고, 들어오는 연결(Webhook)이 필요 없다.
- 저장소가 Public이면 서버 PC에 GitHub 인증 정보를 둘 필요가 없다.
- `--ff-only`와 갈라짐 검사로 서버 PC의 파일을 실수로 덮어쓰지 않는다.

## Alternatives

- GitHub Webhook: 사내 PC로 외부 요청이 들어와야 해서 불가.
- GitHub Actions self-hosted runner: 서버 PC에 runner 설치·등록이 필요하고 관리할 것이 늘어난다.
- 수동 업데이트(`git pull` 후 재실행): 업데이트할 때마다 서버 PC에 직접 손을 대야 한다.

## Impact

- 서버 PC에 Git이 필요하다.
- 업데이트가 반영될 때까지 최대 1분(+대국 종료 대기)이 걸린다.
- 서버가 다시 켜지면 메모리의 방·채팅이 사라진다.
- 저장소를 Private으로 바꾸면 서버 PC에 읽기 권한(Deploy key 등)을 따로 설정해야 한다.
