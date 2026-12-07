# jira-url-parsing Specification

## Purpose

Parses, validates, and extracts Jira issue keys from user-supplied Jira issue URLs and manual issue entries across the New Issue workflow and Analysis chat prefetching.

## Requirements

### Requirement: Jira issue URL parsing accepts both `/jira/browse/` and `/browse/` paths
The system SHALL accept HTTPS Jira issue URLs from allowed hosts whose path matches either `/jira/browse/<ISSUE_KEY>` or `/browse/<ISSUE_KEY>`, with an optional trailing slash and optional query string or hash fragment, and normalize the extracted issue key to uppercase.

#### Scenario: Parse new `/jira/browse/` issue URL
- **WHEN** a user supplies `https://tx-tech.atlassian.net/jira/browse/CORE-35795` with `tx-tech.atlassian.net` in the allowed host list
- **THEN** the system extracts issue key `CORE-35795`, project key `CORE`, and issue number `35795`

#### Scenario: Parse legacy `/browse/` issue URL
- **WHEN** a user supplies `https://tx-tech.atlassian.net/browse/CORE-35795` with `tx-tech.atlassian.net` in the allowed host list
- **THEN** the system extracts issue key `CORE-35795`, project key `CORE`, and issue number `35795`

#### Scenario: Parse lowercase issue key with trailing slash and query string
- **WHEN** a user supplies `https://tx-tech.atlassian.net/jira/browse/core-123/?focusedCommentId=42` with `tx-tech.atlassian.net` in the allowed host list
- **THEN** the system extracts issue key `CORE-123`, project key `CORE`, and issue number `123`

#### Scenario: Reject unsupported Jira URL path prefix
- **WHEN** a user supplies `https://tx-tech.atlassian.net/other/browse/CORE-123` or `https://tx-tech.atlassian.net/jira/jira/browse/CORE-123`
- **THEN** the system rejects the URL with an invalid URL error

#### Scenario: Reject non-HTTPS or disallowed host URL
- **WHEN** a user supplies `http://tx-tech.atlassian.net/jira/browse/CORE-123` or `https://evil.example.com/jira/browse/CORE-123`
- **THEN** the system rejects the URL with an appropriate validation error

### Requirement: New Issue manual entry accepts both Jira URL formats and bare keys
The system SHALL allow adding an issue via the New Issue endpoint using a `/jira/browse/<ISSUE_KEY>` URL, a `/browse/<ISSUE_KEY>` URL, or a bare Jira issue key (such as `CORE-1234`), returning an HTTP 400 validation error for malformed inputs or disallowed hosts.

#### Scenario: Add issue using `/jira/browse/` URL
- **WHEN** a client submits `https://tx-tech.atlassian.net/jira/browse/CORE-35795` and a valid group to the add-issue endpoint
- **THEN** the system resolves the issue key `CORE-35795` and proceeds to sync the issue

#### Scenario: Add issue using legacy `/browse/` URL or bare key
- **WHEN** a client submits `https://tx-tech.atlassian.net/browse/CORE-35795` or `core-35795` with a valid group to the add-issue endpoint
- **THEN** the system resolves the issue key `CORE-35795` and proceeds to sync the issue

#### Scenario: Reject invalid URL in New Issue modal submission
- **WHEN** a client submits an unsupported URL path or disallowed host to the add-issue endpoint
- **THEN** the system responds with HTTP 400 and a descriptive validation error message

### Requirement: New Issue modal displays updated Jira URL example
The New Issue modal input field SHALL display a placeholder example using the `/jira/browse/` URL format (`https://tx-tech.atlassian.net/jira/browse/CORE-123`).

#### Scenario: User opens New Issue modal
- **WHEN** a user opens the New Issue modal on the Issues page
- **THEN** the Jira Issue text input placeholder displays `https://tx-tech.atlassian.net/jira/browse/CORE-123`

### Requirement: Analysis chat detects Jira issue keys from `/jira/browse/` URLs
The system SHALL extract Jira issue keys from both `/jira/browse/<ISSUE_KEY>` and `/browse/<ISSUE_KEY>` URLs matching the configured Jira host in Analysis chat messages so referenced issues are prefetched into the Jira cache.

#### Scenario: Detect Jira key from `/jira/browse/` URL in chat message
- **WHEN** a user message contains `https://tx-tech.atlassian.net/jira/browse/OPS-901` (even when `OPS` is not in the configured bare-key prefix list)
- **THEN** Analysis key detection includes `OPS-901`

#### Scenario: Detect Jira key from legacy `/browse/` URL in chat message
- **WHEN** a user message contains `https://tx-tech.atlassian.net/browse/OPS-902`
- **THEN** Analysis key detection includes `OPS-902`

#### Scenario: Ignore URLs from other hosts during Analysis chat detection
- **WHEN** a user message contains `https://other.atlassian.net/jira/browse/OPS-903` where `OPS` is not in the configured bare-key prefix list
- **THEN** Analysis key detection does not extract `OPS-903` from that URL
