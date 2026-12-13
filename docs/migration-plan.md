# Session Family API Migration Plan

## Goal
Transform freeHands backend from project-centric to session-centric API, matching pi-web-main's session family API surface.

## Phase 1: Foundation (Session Storage & Types) ✅
- [x] Define session types (SessionInfo, SessionEntry, etc.)
- [x] Create session storage layer (JSONL-based like pi-web-main)
- [x] Implement session ID generation and path resolution

## Phase 2: Session CRUD APIs ✅
- [x] GET /api/sessions - List all sessions
- [x] GET /api/sessions/:id - Get session detail
- [x] PATCH /api/sessions/:id - Rename session
- [x] DELETE /api/sessions/:id - Delete session

## Phase 3: Agent Lifecycle APIs ✅
- [x] POST /api/agent/new - Create new agent session
- [x] POST /api/agent/:id - Send command to session
- [x] GET /api/agent/:id - Get agent state
- [x] GET /api/agent/:id/events - SSE event stream
- [x] GET /api/agent/running - Running sessions snapshot

## Phase 4: Session Management APIs ✅
- [x] POST /api/sessions/delete - Bulk delete
- [x] GET /api/sessions/search - Search sessions
- [x] POST /api/sessions/stats - Batch stats
- [x] POST /api/sessions/:id/fork - Fork session
- [x] GET /api/sessions/:id/context - Paginated context

## Phase 5: Verification ✅
- [x] Write API tests for all endpoints
- [x] Verify all APIs respond correctly
- [x] Test session lifecycle end-to-end

## Implementation Summary

### Files Created
1. **server/session-types.mjs** - Type definitions (SessionInfo, SessionEntry, SessionContext, etc.)
2. **server/session-store.mjs** - Session storage layer with JSONL persistence
3. **server/session-routes.mjs** - Session family API route handlers
4. **e2e/session-api.test.mjs** - Comprehensive API test suite (38 tests)

### Files Modified
1. **server.mjs** - Wired session routes into main server, added error handling

### API Endpoints Implemented (20 total)

#### Session CRUD (4)
- GET /api/sessions - List sessions with metadata
- GET /api/sessions/:id - Get session detail
- PATCH /api/sessions/:id - Rename session
- DELETE /api/sessions/:id - Delete session

#### Agent Lifecycle (5)
- POST /api/agent/new - Create new agent session
- POST /api/agent/:id - Send command to session
- GET /api/agent/:id - Get agent state
- GET /api/agent/:id/events - SSE event stream
- GET /api/agent/running - Running sessions snapshot

#### Session Management (7)
- POST /api/sessions/delete - Bulk delete
- GET /api/sessions/search - Search sessions
- POST /api/sessions/stats - Batch stats
- POST /api/sessions/:id/fork - Fork session
- GET /api/sessions/:id/context - Paginated context
- GET /api/sessions/:id/state - Live state
- POST /api/sessions/:id/auto-name - Auto-generate name

#### Auxiliary (4)
- GET /api/sessions/:id/export - Export HTML
- GET/POST /api/sessions/ui-state - UI state management
- POST /api/agent/:id/lease - Keep session alive

### Data Model

Sessions stored as JSONL files in `data/sessions/<uuid>.jsonl`:
```
{"type":"session","version":1,"id":"<uuid>","timestamp":"...","cwd":"/path"}
{"type":"message","id":"<8hex>","parentId":null,"timestamp":"...","message":{"role":"user","content":"..."}}
{"type":"session_info","id":"...","parentId":"...","name":"user-defined name"}
```

### Test Results
```
ℹ tests 38
ℹ pass 38
ℹ fail 0
ℹ duration_ms 2757
```

All session-family APIs respond correctly. Existing project APIs remain functional.
