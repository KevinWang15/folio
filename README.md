# Folio

**Folio** is an enterprise-ready collaborative Markdown workspace and Wiki knowledge base designed for engineering, product, and operations teams.

## Key Capabilities

- **Visual Markdown Authoring (`markora`):** WYSIWYG block editor with live Markdown round-trip, slash commands (`/`), tables, code blocks, GitHub-style callouts, task checklists, `@mentions`, image/file uploads, and auto-generated floating outline.
- **Real-Time Collaborative Editing:** Authenticated, RBAC-enforced Yjs WebSocket hub (`/ws/docs/:docId`) with remote cursors, debounced PostgreSQL persistence, server-side read-only enforcement, and epoch-based room eviction on version restore.
- **Track Changes (Suggesting Mode):** Switch seamlessly between **Editing**, **Suggesting**, and **Viewing** modes to propose inline insertions and deletions, then accept or reject suggestions individually or in bulk.
- **Inline Comments & Highlights:** Highlight any text range (including code blocks), start threaded discussions with `@mention` notifications, resolve/reopen threads, and search comments.
- **Version Control & Visual Diff:** Automatic and named milestone snapshots, line-by-line visual diffs, and non-destructive one-click version restore.
- **Granular Sharing & Organization:** Nested Wiki Spaces and private Personal Spaces, drag-safe hierarchy moves, favorites, templates, Markdown/HTML export, and share links with viewer/commenter/editor roles, optional passwords, and expiry dates.
- **Authentication & Impersonation:** Local scrypt-hashed password login (with sliding rate limits), OIDC/SSO PKCE authentication (plus a local mock OIDC IdP for dev), sliding 30-day HttpOnly sessions, checksummed Personal Access Tokens (`flpat_`), and auditable Admin Impersonation.
- **Principled 4-Scope RBAC:** Composable capability evaluator across `global`, `organization` (`self` / `descendants` / `ancestors` reach), `space`, and `document` scopes, with `ownerIsPrincipal` and `managerIsPrincipal` conditions plus an interactive Policy Explainer.
- **Hybrid Lexical + Cross-Language Semantic Search:** Meilisearch full-text search with RBAC-compiled filter predicates and optional multilingual dense embeddings (`bge-m3-int8` ONNX embedder or any OpenAI-compatible `/v1/embeddings` endpoint) with graceful lexical fallback.
- **Ask AI, Inline Writing Copilot & MCP Server:** Workspace-grounded streaming Ask AI (tool-calling search, doc reading, version inspection, and targeted hunk edit proposals), inline selection copilot outputting directly to Tracked Suggestions, user BYOK configuration, and a stateless Streamable HTTP MCP endpoint (`/mcp`).
- **Client-Side ZIP Plugin System:** Extensible browser-local plugin runtime (IndexedDB storage, ES module URL rewriting, middleware hook chains, safe mode via `?safeMode=1`, and zero-plugin fast path).

## Quick Start (Development)

### Prerequisites
- **Node.js 26+** (`npm 11+`)
- **Docker** (for PostgreSQL 18 and Meilisearch)

### 1. Install Dependencies & Start Services

```bash
npm install
cp .env.example .env
npm run services
npm run db:seed
```

### 2. Run Dev Servers (API + Vite Client + Mock OIDC IdP)

```bash
npm run dev
```

- **Web App:** `http://127.0.0.1:5173`
- **API & WebSocket Server:** `http://127.0.0.1:3000`
- **Mock OIDC IdP:** `http://127.0.0.1:3002`

### Demo Accounts (Seeded)

| Username | Password | Role |
| --- | --- | --- |
| `ada` | `Password123!` | Full Administrator (can impersonate users & manage RBAC) |
| `linus` | `Password123!` | Engineering Editor & Group Manager |
| `mei` | `Password123!` | Product Editor & Engineering Commenter |
| `sam` | `Password123!` | Standard Member |

## Optional: Cross-Language Semantic Search Embedder

Start the optional local ONNX `bge-m3-int8` embedding service:

```bash
docker compose --profile embedder up -d
```

Then set in `.env`:

```env
EMBEDDINGS_URL=http://127.0.0.1:8081/v1/embeddings
EMBEDDINGS_MODEL=bge-m3-int8
```

## Scripts

```bash
npm run check       # ESLint (--max-warnings 0) + TypeScript + client/server build + test suite
npm run lint        # ESLint
npm run typecheck   # TypeScript across client, backend, and tests
npm run build       # Production client (dist/client) and server (dist/server) bundles
npm test            # Node.js test runner (tests/**/*.test.ts)
npm start           # Run production bundle (node --enable-source-maps dist/server/server.js)
```
