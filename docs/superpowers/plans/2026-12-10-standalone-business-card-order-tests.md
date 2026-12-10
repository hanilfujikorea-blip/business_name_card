# 독립 명함발주 테스트 보강 구현 계획

> **For Codex:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan step by step.

**Goal:** 독립형 명함발주 서버가 신청자별 권한과 자동·반자동 메일 상태 전이를 지키는지 실제 DB·SMTP 없이 검증한다.

**Architecture:** 기존 `tests/businessCardOrderServer.test.cjs`의 주입형 인메모리 저장소/서버 핸들러 구성을 재사용한다. 메일은 Nodemailer transport를 테스트 안에서 stub하고, 각 시나리오 후 전역 환경과 mock을 원상 복구한다. 프로덕션 코드는 변경하지 않는다.

**Tech Stack:** Node.js, `node:test`, 기존 서버 테스트 helper, Nodemailer stub.

---

### Task 1: 기존 독립 서버 테스트와 테스트 격리 구조 확인

**Files:** `tests/businessCardOrderServer.test.cjs`

1. 현재 helper가 환경 변수, 임시 업로드 경로, 테스트용 DB 어댑터를 어떻게 격리하고 정리하는지 확인한다.
2. 전체 테스트에서 사용되는 Nodemailer import 방식과 `createTransport` 복구 위치를 확인한다.
3. 필요한 최소 범위에서만 helper를 확장하고 기존 허용 회사·200/400매 검증은 그대로 유지한다.

**Acceptance:** 테스트 파일만 변경 대상으로 삼고, 프로덕션 파일은 수정하지 않는다.

### Task 2: 신청자별 목록 격리와 관리자 전용 API 테스트 추가

**Files:** `tests/businessCardOrderServer.test.cjs`

1. 서로 다른 두 직원 계정으로 각각 신청을 만든다.
2. 각 신청자는 자기 신청만 조회하며, 관리자는 두 건 모두 조회하는지 확인한다.
3. 일반 직원이 관리자 설정·승인·반려·재시도 API를 호출하면 거부되는지 확인한다.
4. 기존 타인 신청 취소 거부 및 본인 신청 취소 허용 테스트를 유지한다.

**Acceptance:** 목록 응답에 다른 신청자의 신청이 섞이지 않고, 관리자 전용 동작이 일반 사용자에게 노출되지 않는다.

### Task 3: 자동/반자동 발송과 실패 재시도 테스트 추가

**Files:** `tests/businessCardOrderServer.test.cjs`

1. 테스트 SMTP transport를 주입해 실제 네트워크 연결과 실제 메일 발송을 차단한다.
2. 자동 모드에서는 신청 생성 과정에서 가짜 transport 발송이 호출되고 신청 상태가 발송 완료로 바뀌는지 검증한다.
3. 반자동 모드에서는 관리자 승인 전에는 발송되지 않고 대기 상태인지 검증한다.
4. 첫 승인 발송은 의도적으로 실패시켜 실패 상태를 확인하고, 관리자의 재시도는 성공시켜 완료 상태로 전환되는지 확인한다.
5. 각 테스트 종료 시 transport와 변경한 환경 설정을 복구한다.

**Acceptance:** 자동 발송 1회, 반자동 승인 전 0회·승인 후 발송, 실패 후 관리자 재시도 성공이 검증된다.

### Task 4: 회귀 검증 및 변경 범위 점검

**Files:** `tests/businessCardOrderServer.test.cjs`

1. `npm test`를 실행해 전체 독립형 테스트를 검증한다.
2. 실패 시 원인을 확인하고 테스트 변경 범위 안에서 수정한다. 제품 코드를 고쳐야만 통과하는 경우에는 범위를 넓히지 않고 사용자에게 보고한다.
3. Git diff를 확인해 테스트 파일 외 제품 파일 변경이 없는지, 포털 전용 테스트·설정·비밀정보가 포함되지 않았는지 검토한다.

**Acceptance:** `npm test` 통과, 실제 DB·SMTP 연결 없음, 비밀정보 및 포털 종속 파일 포함 없음.

### Task 5: 작업 브랜치 커밋 및 GitHub PR

**Files:** 테스트 파일 및 이 계획/설계 문서

1. 원격 `main`의 최신 상태를 fetch하고 이를 기준으로 새 작업 브랜치를 만든다.
2. 의도한 테스트·문서 변경만 stage해 커밋한다.
3. 작업 브랜치를 일반 push로 게시하고 `main`을 직접 수정하지 않는다.
4. GitHub PR을 생성해 테스트 범위, `npm test` 결과, 운영 SMTP 미사용을 설명한다.
5. PR URL과 커밋 식별자를 사용자에게 전달한다. 병합은 리뷰 정책에 따른다.

**Acceptance:** 원격 `main` 비변경, 작업 브랜치 push, PR 생성 확인.
