# Tasks

## 1. Backend — Jira URL Parsing & New Issue Input

- [x] 1.1 Update `parseJiraUrl()` in `apps/backend/src/mr/jira-url.ts` (and update JSDoc comments in `jira-url.ts` and `apps/backend/src/jira-issues/parse-issue-input.ts`) to accept both `/jira/browse/<KEY>` and `/browse/<KEY>` paths via `/^(?:\/jira)?\/browse\/([A-Za-z][A-Za-z0-9_]*-\d+)\/?$/`, and add Jest unit tests (`apps/backend/src/mr/jira-url.spec.ts` and `apps/backend/src/jira-issues/parse-issue-input.spec.ts`) covering `/jira/browse/<KEY>`, `/browse/<KEY>`, lowercase/trailing-slash/query URLs, bare keys, and invalid path/protocol/host rejections; verify with `npx --prefix apps/backend jest jira-url parse-issue-input`.

## 2. Backend — Analysis Chat Jira URL Detection

- [x] 2.1 Update `AnalysisService.detectJiraKeys()` in `apps/backend/src/analysis/analysis.service.ts` to match `https?://${host}(?:/jira)?/browse/([A-Za-z][A-Za-z0-9_]*-\d+)` and add Jest unit tests (`apps/backend/src/analysis/analysis-jira-keys.spec.ts`) covering `/jira/browse/<KEY>`, `/browse/<KEY>`, non-prefixed keys from allowed host URLs, and ignored foreign-host URLs (without live Claude SDK calls); verify with `npx --prefix apps/backend jest analysis-jira-keys`.

## 3. Frontend — New Issue Modal Guidance

- [x] 3.1 Update the Jira Issue input placeholder in `apps/web/src/components/modals/AddIssueModal.tsx` to `https://tx-tech.atlassian.net/jira/browse/CORE-123` and verify `apps/web` compiles cleanly (`npm run build --workspace=web` or `npx --prefix apps/web tsc --noEmit`).

## 4. Verification

- [x] 4.1 Run full backend Jest test suite and workspace build/lint checks across `apps/backend` and `apps/web` to confirm all tests pass and there are no TypeScript or lint regressions.
