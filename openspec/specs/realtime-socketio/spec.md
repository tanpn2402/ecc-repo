# realtime-socketio Specification

## Purpose

Provides the application-wide Socket.IO transport on `/socket.io`, forwarding live MR and Jira review events on the default namespace and supporting isolated feature namespaces such as `/analysis`.

## Requirements

### Requirement: Shared Socket.IO adapter and Vite proxy
The backend SHALL configure NestJS `IoAdapter` on the shared HTTP server at `/socket.io`, supporting both the default namespace (`RealtimeGateway`) and feature namespaces (`/analysis`). The Vite development server SHALL proxy `/socket.io` with WebSocket support (`ws: true`) to the backend.

#### Scenario: Connect web client to Socket.IO in development and production
- **WHEN** the web frontend initializes `socket.api.ts` in dev mode (via Vite proxy) or production (served by NestJS)
- **THEN** the client connects over `/socket.io` and receives events on both the default namespace and `/analysis`

### Requirement: App-wide MR and Jira realtime event forwarding
`RealtimeGateway` on the default Socket.IO namespace SHALL forward `jira.review.started`, `jira.review.console`, `jira.review.completed`, `jira.review.failed`, `jira.data.updated`, and `mr.data.updated` events from backend services to connected clients under their respective event names.

#### Scenario: Broadcast MR data update to connected web clients
- **WHEN** `MRService` emits `mr.data.updated`
- **THEN** `RealtimeGateway` broadcasts `mr.data.updated` with the payload to all clients connected to the default namespace

### Requirement: Live review console snapshot via acknowledgement
`RealtimeGateway` SHALL handle `jira.review.subscribe` (`{ mrId }`) and return `{ mrId, consoleLog }` through the Socket.IO acknowledgement, seeding the live Console tab with the in-memory transcript of an in-progress review (or `null` when unavailable).

#### Scenario: Subscribe to an in-progress review mid-run
- **WHEN** a client emits `jira.review.subscribe` with an active `mrId` via `emitWithAck`
- **THEN** the server responds in the ack with the buffered `consoleLog` so the Console view renders prior output alongside incoming `jira.review.console` events
