# 독립형 관리자 화면 역할 선택기 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** 독립 개발용 앱의 상단 역할 전환을 실제 로그인 권한과 혼동하지 않도록 명확히 표시한다.

**Architecture:** `App.tsx`의 기존 직원/관리자 분기와 `/api/dev/session` 전환은 유지한다. 헤더에 개발 전용 역할 그룹 제목과 안내 문구를 표시하고, 두 버튼에 선택 상태를 접근성 속성으로 제공한다. 관리자 대시보드 기능이나 서버 권한은 바꾸지 않는다.

**Tech Stack:** React, TypeScript, Vite, Node.js `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-11-standalone-admin-role-selector-design.md`

## Global Constraints

- “독립형 개발용 앱”에서 직원/관리자 화면을 모두 검수할 수 있어야 한다.
- 실제 포털 로그인, 권한 체계, DB/API 보안은 변경하지 않는다.
- 관리자 검색, 필터, 승인, 반려, 재발송 기능은 변경하지 않는다.
- 개발용 역할 전환은 실제 배포 권한 관리가 아니다.

## Review Focus

- 전환이 실제 포털 인증으로 오인되지 않도록 개발용 안내 문구가 보이는지 확인한다.
- 사용자 역할과 선택 버튼의 `aria-pressed` 상태가 동기화되는지 브라우저에서 확인한다.
- 직원↔관리자 전환 때 기존 화면 조건부 렌더링과 세션 요청이 유지되는지 확인한다.
- 폭 375px 화면에서도 헤더 선택 그룹이 가로로 넘치지 않는지 확인한다.
- 전환 버튼이 아니라 페이지 제목/기능을 바꾸지 않았는지 diff를 확인한다.

---

### Task 1: 개발 전용 역할 선택기 표시

**Files:**
- Modify: `App.tsx`
- Verify: `npm test`, `npm run build`, 브라우저에서 `http://127.0.0.1:3100`

**Interfaces:**
- Consumes: 기존 `DemoRole`, `activateRole(nextRole)`, 역할별 조건부 렌더링
- Produces: 기존 API와 렌더링 동작을 유지하는 개발 전용 헤더 역할 그룹

- [x] **Step 1: 의존성 및 기준 빌드 확인**

  Run: `npm ci`
  Expected: lockfile 기준 의존성 설치 완료; package files 변경 없음.

  Run: `npm test`
  Expected: 기존 서버 테스트 5개 통과.

  Run: `npm run build`
  Expected: 기준 production build 성공.

- [x] **Step 2: 브라우저 기준 확인**
  - `npm run dev`로 `http://127.0.0.1:3100`을 띄운다.
  - 기존 헤더에 `개발 테스트 역할` 안내가 없음을 확인한다(새 표기에 대한 RED 기준).
  - 기존 직원 신청과 관리자 대시보드 전환이 동작하는지 확인한다.

- [x] **Step 3: 헤더 표시 변경**
  - 기존 두 버튼을 `role="group"`, `aria-label="개발 테스트 역할"` 그룹 안에 둔다.
  - 그룹 제목을 `개발 테스트 역할`로, 보조 문구를 `실제 포털 권한과 무관한 개발 전용 화면 전환입니다.`로 표시한다.
  - 직원/관리자 버튼에 `aria-pressed`를 현재 `role`에서 계산해 추가한다.
  - 버튼의 기존 라벨, `activateRole` 호출, 로딩/오류 처리, 페이지 분기를 유지한다.

- [x] **Step 4: 브라우저 확인**
  - 직원 화면이 기본 선택되고 직원 버튼만 `aria-pressed="true"`인지 확인한다.
  - 관리자 버튼을 눌렀을 때 관리자 대시보드와 버튼 선택 상태가 바뀌는지 확인한다.
  - 직원 화면으로 다시 전환되는지 확인한다.
  - 폭 375px와 데스크톱 폭에서 헤더가 잘리거나 가로로 넘치지 않는지 확인한다.

- [x] **Step 5: 전체 검증**

  Run: `npm test`
  Expected: 서버 테스트 5개 통과.

  Run: `npm run build`
  Expected: Vite production build succeeds.

  Run: `git diff --check`
  Expected: whitespace errors 없음.

- [x] **Step 6: 커밋**

  ```bash
  git add App.tsx docs/superpowers/specs/2026-12-11-standalone-admin-role-selector-design.md docs/superpowers/plans/2026-12-11-standalone-admin-role-selector.md
  git commit -m "feat: clarify standalone admin role switcher"
  ```

### Task 2: 별도 PR 생성

**Files:**
- Push branch: `codex/admin-role-selector-20261211`
- Target: `main`

- [ ] 검증된 브랜치를 일반 push하고 `main`은 직접 수정하지 않는다.
- [ ] 역할 선택기 표기만 변경했으며 실제 포털 인증/권한은 바꾸지 않았음을 PR 설명에 적는다.
- [ ] PR 생성 후 URL과 커밋 식별자를 전달한다. 병합은 저장소 리뷰 정책에 따른다.
