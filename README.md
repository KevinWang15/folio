# Folio

**Folio** is an enterprise-ready collaborative Markdown workspace and Wiki knowledge base designed for engineering, product, and operations teams.

## Key Capabilities

- **Visual Markdown Authoring (`markora`):** WYSIWYG block editor with live Markdown round-trip, compact formatting & table toolbar, in-document find (`Ctrl/Cmd+F`), slash commands (`/`), code blocks, GitHub-style callouts, task checklists, `@mentions`, image/file uploads with status/retry, and auto-generated floating outline.
- **Real-Time Collaborative Editing:** Authenticated, RBAC-enforced Yjs WebSocket hub (`/ws/docs/:docId`) with remote cursors, debounced PostgreSQL persistence, server-side write/Origin/frame-rate enforcement, and epoch-based room eviction on version restore or external REST/MCP writes.
- **Track Changes (Suggesting Mode):** Switch seamlessly between **Editing**, **Suggesting**, and **Viewing** modes to propose inline insertions and deletions, then accept or reject suggestions individually or in bulk.
- **Inline Comments & Highlights:** Highlight any text range (including code blocks), start threaded discussions with `@mention` notifications, resolve/reopen threads, and search comments.
- **Version Control & Visual Diff:** Automatic and named milestone snapshots, arbitrary version-A vs version-B line diffs, Markdown preview of historical snapshots, and non-destructive one-click version restore.
- **Granular Sharing & Organization:** Nested Wiki Spaces and private Personal Spaces, hierarchy moves, favorites, templates, sanitized Markdown/HTML export, and capability-capped share links with viewer/commenter/editor roles, optional passwords (8+ chars), and expiry dates.
- **Authentication, Impersonation & Audit Log:** Local scrypt-hashed password login (with split per-user & per-IP rate limits), OIDC/SSO PKCE authentication (plus a local mock OIDC IdP for dev), 7-day idle / 30-day absolute HttpOnly sessions with CSRF protection, checksummed Personal Access Tokens (`flpat_`), auditable Admin Impersonation, and a cursor-paginated security Audit Log (`/admin/audit`).
- **Principled 4-Scope RBAC:** Composable capability evaluator across `global`, `organization` (`self` / `descendants` / `ancestors` reach), `space`, and `document` scopes, with `ownerIsPrincipal` and `managerIsPrincipal` conditions plus an interactive Policy Explainer.
- **Hybrid Lexical + Cross-Language Semantic Search:** Meilisearch full-text search with RBAC-compiled filter predicates, heading-aware multi-chunk multilingual dense embeddings (`bge-m3-int8` ONNX embedder or any OpenAI-compatible `/v1/embeddings` endpoint), PostgreSQL live-hydration defense-in-depth, and automatic PostgreSQL lexical fallback when Meilisearch is absent.
- **Browser-Direct Ask AI, Inline Copilot & MCP Server:** Zero-proxy browser-direct `@kevinwang15/byok-ai` assistant with per-user saved credentials (`/api/ai/keys`), live model probing, workspace search/read/edit tools, inline selection copilot outputting directly to Tracked Suggestions, and an authenticated stateless Streamable HTTP MCP endpoint (`/mcp`).
- **Client-Side ZIP Plugin System:** Extensible browser-local plugin runtime (IndexedDB storage, CRC-32 + streaming ZIP-bomb-safe extraction, ES module URL rewriting, middleware hook chains, `ctx.ai` browser runs, cross-tab sync, and safe mode via `/plugins?safeMode=1`).

## Quick Start (Development)

### Prerequisites
- **Node.js 26+** (`npm 11+`)
- **Docker** (for PostgreSQL 18 and Meilisearch v1.37)

### 1. Install Dependencies & Start Services

```bash
npm ci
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
- **Mock OIDC IdP:** `http://127.0.0.1:3010`

### Demo Accounts (Seeded)

| Username | Password | Role |
| --- | --- | --- |
| `ada` | `Password123!` | Full Administrator (can impersonate users, inspect Audit Log & manage RBAC) |
| `linus` | `Password123!` | Engineering Editor & Group Manager |
| `mei` | `Password123!` | Product Editor & Engineering Commenter |
| `sam` | `Password123!` | Standard Member |

## Production image

After the checks pass on `main`, CI publishes `ghcr.io/kevinwang15/folio` with
the full Git commit SHA and updates `latest` for the current branch tip.
Run CI manually on `main` to rebuild. For a local build, use
`docker build --build-arg APP_COMMIT="$(git rev-parse HEAD)" -t folio .`.

Run one replica behind HTTPS on port 3000. Set `DATABASE_URL` to a PostgreSQL 18
database and `SITE_URL` to the public HTTPS origin. Set `TRUST_PROXY` only for
trusted proxy addresses. Mount persistent storage writable by UID 1000 at
`/data/attachments`. Set `MEILI_URL` and `MEILI_API_KEY` to enable Meilisearch.
The server applies migrations on startup. Use `/health` for liveness and
`/api/health/ready` for database readiness.

For local authentication, leave OIDC unset. Inside the running container, use
`node dist/server/admin.js password <username> <password>`, then
`node dist/server/admin.js grant <username>` to provision the first administrator.
Use a unique password and keep the development seed out of production.

## Optional: Cross-Language Semantic Search Embedder

Start the optional local ONNX `bge-m3-int8` embedding service:

```bash
docker compose --profile embeddings up -d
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
