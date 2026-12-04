# 개발 공통 규칙

이 문서는 이 저장소에서 일하는 사람과 모든 AI Agent(Claude, Codex, Gemini 등)가 따르는 공통 규칙의 **단일 기준(Single Source of Truth)** 이다. 어떤 도구를 쓰더라도 작업을 시작하기 전에 이 문서를 먼저 읽는다.

이 저장소는 한 사람이 AI Agent와 함께 개발하는 개인 프로젝트이다.

## 1. 작업 시작 전 확인 순서

1. `AGENTS.md` (이 문서)
2. `PROJECT_STATUS.md` - 지금 어디까지 왔고 다음에 무엇을 하는지
3. `docs/PLAN.md` - 무엇을 왜 만드는지
4. 필요한 경우 `docs/decisions/`

다음 Git 상태도 확인한다.

```bash
git branch --show-current
git status
git log --oneline -5
```

Commit하지 않은 변경은 내가 작업하던 내용일 수 있다. 내용을 확인하지 않고 삭제, 덮어쓰기, 되돌리기를 하지 않는다.

## 2. 개발 순서: 기획 문서 먼저

1. 아이디어를 정리한다.
2. `docs/PLAN.md`에 목적, 핵심 기능, 범위, 첫 버전(MVP)을 적는다.
3. 기술 Stack을 고르고 이유를 `docs/decisions/`에 남긴다.
4. 첫 버전을 만든다.
5. 직접 써보고, 떠오른 기능은 `docs/PLAN.md`의 "나중에 고려할 기능"에 적는다.

`docs/PLAN.md`에 첫 버전 범위가 정해지기 전에는 Source Code, Database, 배포 설정을 만들지 않는다. 범위에 없는 기능은 먼저 `docs/PLAN.md`에 추가할지 확인한 뒤 만든다.

## 3. Git Branch

```text
main
 └── feat/<task>
```

- `main`: 동작이 확인된 안정 버전만 둔다.
- `feat/<task>`: 기능 추가나 큰 변경은 작업 Branch에서 하고, 확인이 끝나면 `main`에 합친다. 버그 수정은 `fix/<task>`를 쓸 수 있다.
- `<task>`는 `voice-input`, `notion-import`처럼 목적이 드러나는 짧은 영문 이름을 쓴다. `test`, `work`, `final`처럼 모호한 이름은 피한다.
- 문서만 고치는 작은 변경은 `main`에서 바로 해도 된다.

## 4. 상태값

`PROJECT_STATUS.md`의 상태는 다음 값만 사용한다.

| 상태 | 의미 |
|---|---|
| `IDEA` | 아이디어만 있는 상태 |
| `PLANNING` | 기획 문서를 정리하는 중 |
| `IN_PROGRESS` | 개발 중 |
| `BLOCKED` | 외부 결정이나 의존성 때문에 진행 불가 |
| `TESTING` | 직접 써보며 확인하는 중 |
| `DONE` | 목표를 달성해 종료 |
| `PAUSED` | 다시 시작할 수 있도록 일시 중단 |
| `DROPPED` | 이유를 기록하고 그만두기로 함 |

## 5. 문서 역할

| 문서 | 역할 |
|---|---|
| `README.md` | 이 프로젝트가 무엇이고 어떻게 실행·설치하는지 |
| `PROJECT_STATUS.md` | 현재 상태, 다음 할 일, 알려진 문제 |
| `docs/PLAN.md` | 기획: 목적, 기능, 범위, 첫 버전, 나중에 고려할 기능 |
| `docs/decisions/` | 중요한 선택과 이유(ADR) |

새 문서를 만들기 전에 위 역할 중 어디에 해당하는지 확인한다. `final2.md`, `temp.md`, `new_notes.md` 같은 중복·임시 문서는 만들지 않는다. 작업 로그를 `README.md`에 쌓지 않는다.

## 6. 문서 작성 원칙

- 문서는 비개발자도 이해할 수 있는 한국어로 작성한다.
- 코드 Identifier, API, Library, Framework, Git Command, 파일·디렉터리·Branch 이름, Commit Message는 원문 표기를 유지한다.
- 문서는 변경 과정보다 현재 상태를 먼저 설명한다. 중요한 선택 과정은 `docs/decisions/`에 남긴다.
- 기능, API, DB Schema, 구조, Library, 실행·설치 방법, 환경 변수가 바뀌면 관련 문서도 함께 갱신한다.
- 이미 기록된 Decision은 삭제하지 않고 상태를 `Superseded` 또는 `Rejected`로 바꿔 이력을 보존한다.

## 7. Commit 규칙

하나의 논리적인 목적을 한 Commit에 담는다. 설명은 한글로, `type`과 선택적인 `scope`는 영문 표준 표기로 쓴다.

```text
<type>(선택적 scope): 명확한 한글 변경 내용
```

예:

```text
feat(search): 음성으로 메모 찾기 추가
fix(import): 한글 CSV 깨짐 수정
docs: 설치 방법 정리
refactor(storage): 메모 저장 로직 분리
chore: 프로젝트 기본 문서 추가
```

- type은 `feat`, `fix`, `docs`, `refactor`, `test`, `chore`를 사용한다.
- `update`, `수정`, `final2`처럼 목적을 알 수 없는 메시지는 쓰지 않는다.
- 관련 없는 변경을 한 Commit에 섞지 않는다.
- 이미 원격에 Push된 Commit Message는 다시 쓰지 않는다.

## 8. 안전과 보안

- `.env`, API Key, Access Token, Password, Private Key, Credential, 개인정보, 운영 DB 및 서버 접속정보를 Commit하지 않는다. 필요한 설정은 `.env.example`에 이름만 적는다.
- `git reset --hard`, `git clean -fd`, `git push --force`, `git rebase`는 대상과 영향을 확인하지 않고 실행하지 않는다.
- 기존 변경을 임의로 삭제하거나 되돌리지 않는다.

## 9. 작업 종료 점검

1. `PROJECT_STATUS.md`의 상태, 다음 할 일, 알려진 문제를 실제 상태로 맞춘다.
2. 다음 작업 세션(사람이든 AI든)이 이전 대화 없이 이어갈 수 있도록 "다음 할 일"을 구체적으로 적는다.
3. 바뀐 기능·실행 방법이 있으면 `README.md`와 `docs/PLAN.md`를 갱신한다.
4. `git status`와 `git diff`로 범위를 확인한다.
5. 테스트 가능한 내용을 실제로 확인하고, 확인한 것과 확인하지 못한 것을 구분해 기록한다.
6. 논리적인 단위로 Commit한다.

`DROPPED`로 끝나도 이유와 배운 점을 남기면 유효한 기록이다.
