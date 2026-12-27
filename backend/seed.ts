/**
 * Idempotent development seed script (`npm run db:seed`):
 * Populates Company org hierarchy, 4 realistic users (matching Mock OIDC + local password `Password123!`),
 * groups with delegated managers, Wiki spaces (company-wide + org-private!), nested bilingual EN/ZH
 * Markdown documents, version history snapshots, review comments, and reusable starter templates.
 */
import './env.ts'
import { readConfig } from './config.ts'
import { createDatabase, migrate, transaction } from './db.ts'
import { ADMINISTRATOR, bindSystemRole, writeSystemRoles } from './access/roles.ts'
import { createAccounts } from './auth/accounts.ts'
import { countWords } from '#shared/markdown.ts'

const config = readConfig()
const db = createDatabase(config.databaseUrl)

const TEMPLATES = [
  {
    title: 'Engineering RFC / Technical Design',
    description: 'Structured architecture proposal with context, goals, design alternatives, and rollout plan.',
    category: 'Engineering',
    icon: 'cpu',
    markdown: `> [!IMPORTANT]\n> **Status:** Draft · **Author:** @username · **Reviewers:** @engineering\n\n## 1. Context & Problem Statement\n\nDescribe the user or system problem and why we need to solve it now.\n\n## 2. Goals & Non-Goals\n\n- **Goal:** Measurable outcome we are targeting.\n- **Non-Goal:** Explicitly out of scope for this iteration.\n\n## 3. Proposed Architecture\n\n| Component | Responsibility | SLA / Scaling |\n| --- | --- | --- |\n| API Gateway | Auth, rate limiting, routing | 99.95% |\n| Worker Pool | Async indexing & snapshots | Horizontal |\n\n## 4. Security, Permissions & Rollout Plan\n\n- [ ] Threat model reviewed\n- [ ] Feature flag & gradual rollout\n- [ ] Monitoring & rollback runbook ready\n`,
  },
  {
    title: 'Meeting Notes & Action Items',
    description: 'Capture agenda, discussion notes, decisions, and assignable action items.',
    category: 'Collaboration',
    icon: 'calendar',
    markdown: `## Meeting Overview\n\n- **Date:** YYYY-MM-DD\n- **Attendees:** @ada, @linus, @mei\n- **Facilitator:** @mei\n\n## Agenda\n\n1. Review last week's action items\n2. Key milestones & blockers\n3. Decisions required\n\n## Key Decisions\n\n> [!NOTE]\n> Record agreed-upon decisions clearly so absent teammates can catch up asynchronously.\n\n## Action Items\n\n- [ ] Finalize API schema — @linus\n- [ ] Share launch checklist — @mei\n- [ ] Schedule security review — @ada\n`,
  },
  {
    title: 'Product Requirements Document (PRD)',
    description: 'Define user scenarios, success metrics, UX flows, and milestone scope.',
    category: 'Product',
    icon: 'compass',
    markdown: `## 1. Executive Summary\n\nOne paragraph explaining what we are building and why it matters.\n\n## 2. Target Users & Pain Points\n\n- **Primary Persona:** Knowledge workers collaborating on living specs.\n- **Pain Point:** Fragmented docs, unclear ownership, slow search across languages.\n\n## 3. Functional Requirements\n\n| Priority | Requirement | Acceptance Criteria |\n| --- | --- | --- |\n| P0 | Real-time co-editing | Live cursors, conflict-free merge |\n| P0 | Granular sharing | View / Comment / Edit + Share links |\n| P1 | AI Writing Copilot | Inline polish & tracked suggestions |\n\n## 4. Launch Metrics\n\n- Weekly active editors\n- Search-to-click time under 3 seconds\n`,
  },
  {
    title: 'Incident Postmortem (事故复盘报告)',
    description: 'Blameless incident timeline, root cause analysis, and preventive follow-ups.',
    category: 'Operations',
    icon: 'shield-alert',
    markdown: `> [!WARNING]\n> **Severity:** SEV-2 · **Duration:** 24 minutes · **Impact:** Elevated API latency\n\n## 摘要 / Summary\n\n简要说明故障影响范围、持续时间与最终恢复方式。\n\n## 时间线 / Timeline\n\n- **14:02** 告警触发，P99 延迟升高\n- **14:08** 定位到连接池耗尽\n- **14:26** 完成限流与回滚，指标恢复正常\n\n## 根因分析 / Root Cause\n\n说明直接原因与系统性诱因。\n\n## 改进项 / Action Items\n\n- [ ] 增加连接池水位告警\n- [ ] 补充压测与自动降级策略\n`,
  },
]

try {
  await migrate(db)
  await writeSystemRoles(db)
  const accounts = createAccounts(db)

  // 1. Seed 4 users (matching dev Mock OIDC + local password `Password123!`)
  const ada = await accounts.setPassword({ username: 'ada', password: 'Password123!', name: 'Ada Lovelace', email: 'ada@folio.local', givenName: 'Ada' })
  const linus = await accounts.setPassword({ username: 'linus', password: 'Password123!', name: 'Linus Chen', email: 'linus@folio.local', givenName: 'Linus' })
  const mei = await accounts.setPassword({ username: 'mei', password: 'Password123!', name: 'Mei Zhang', email: 'mei@folio.local', givenName: 'Mei' })
  const sam = await accounts.setPassword({ username: 'sam', password: 'Password123!', name: 'Sam Rivera', email: 'sam@folio.local', givenName: 'Sam' })

  await transaction(db, async client => {
    const { rows: [root] } = await client.query<{ id: string }>('SELECT org_root() AS id')
    const rootId = root.id

    // Promote Ada as full administrator
    for (const grant of ADMINISTRATOR) {
      await bindSystemRole(client, { type: 'user', id: ada.id }, grant.role, grant.place)
    }

    // Link dev Mock OIDC identities explicitly so local password + SSO demo users share accounts safely.
    const DEV_TENANT = '4f011000-0000-4000-8000-000000000001'
    for (const [userId, oid] of [
      [ada.id, '4f011000-0000-4000-8000-000000000101'],
      [linus.id, '4f011000-0000-4000-8000-000000000102'],
      [mei.id, '4f011000-0000-4000-8000-000000000103'],
      [sam.id, '4f011000-0000-4000-8000-000000000104'],
    ] as const) {
      await client.query(
        `INSERT INTO user_identities (user_id, provider, tenant_id, object_id)
         VALUES ($1, 'oidc', $2, $3)
         ON CONFLICT (provider, tenant_id, object_id) DO NOTHING`,
        [userId, DEV_TENANT, oid],
      )
    }

    // 2. Org tree: Company -> Engineering (-> Platform), Product, Operations
    const ensureOrg = async (parentId: string, name: string): Promise<string> => {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM org_nodes WHERE parent_id = $1 AND lower(name) = lower($2)',
        [parentId, name],
      )
      if (existing.rows[0]) return existing.rows[0].id
      const { rows: [created] } = await client.query<{ id: string }>(
        'INSERT INTO org_nodes (parent_id, name) VALUES ($1, $2) RETURNING id',
        [parentId, name],
      )
      return created.id
    }

    const engId = await ensureOrg(rootId, 'Engineering')
    const platformId = await ensureOrg(engId, 'Platform')
    const prodId = await ensureOrg(rootId, 'Product')
    await ensureOrg(rootId, 'Operations')

    await client.query('UPDATE users SET org_node_id = $2 WHERE id = $1', [linus.id, platformId])
    await client.query('UPDATE users SET org_node_id = $2 WHERE id = $1', [mei.id, prodId])
    await client.query('UPDATE users SET org_node_id = $2 WHERE id = $1', [sam.id, rootId])

    // 3. Groups + managers + bindings
    const ensureGroup = async (name: string, description: string): Promise<string> => {
      const { rows: [g] } = await client.query<{ id: string }>(
        `INSERT INTO groups (name, description) VALUES ($1, $2)
         ON CONFLICT (name) DO UPDATE SET description = excluded.description
         RETURNING id`,
        [name, description],
      )
      return g.id
    }

    const engGroupId = await ensureGroup('Engineering Team', 'Core engineering and platform architects')
    const prodGroupId = await ensureGroup('Product & Design', 'Product managers and UX designers')

    await client.query('INSERT INTO group_memberships (group_id, user_id) VALUES ($1, $2), ($1, $3) ON CONFLICT DO NOTHING', [engGroupId, ada.id, linus.id])
    await client.query('INSERT INTO group_managers (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [engGroupId, linus.id])
    await client.query('INSERT INTO group_memberships (group_id, user_id) VALUES ($1, $2), ($1, $3) ON CONFLICT DO NOTHING', [prodGroupId, ada.id, mei.id])

    // Engineering team gets Editor access on Engineering subtree; Product gets Commenter on Engineering + Editor on Product
    await bindSystemRole(client, { type: 'group', id: engGroupId }, 'SpaceEditor', { kind: 'organization', nodeId: engId, reach: 'descendants' })
    await bindSystemRole(client, { type: 'group', id: engGroupId }, 'DocEditor', { kind: 'organization', nodeId: engId, reach: 'descendants' })
    await bindSystemRole(client, { type: 'group', id: prodGroupId }, 'SpaceEditor', { kind: 'organization', nodeId: prodId, reach: 'descendants' })
    await bindSystemRole(client, { type: 'group', id: prodGroupId }, 'DocEditor', { kind: 'organization', nodeId: prodId, reach: 'descendants' })
    await bindSystemRole(client, { type: 'group', id: prodGroupId }, 'SpaceViewer', { kind: 'organization', nodeId: engId, reach: 'self' })
    await bindSystemRole(client, { type: 'group', id: prodGroupId }, 'DocCommenter', { kind: 'organization', nodeId: engId, reach: 'self' })
    // The example templates are readable by anyone, including guests.
    await bindSystemRole(client, { type: 'anyone' }, 'TemplateReader', { kind: 'global' })

    // 4. Wiki Spaces
    const ensureSpace = async (slug: string, name: string, description: string, icon: string, orgNodeId: string, createdBy: string) => {
      const { rows: [sp] } = await client.query<{ id: string }>(
        `INSERT INTO spaces (slug, name, description, icon, kind, org_node_id, created_by)
         VALUES ($1, $2, $3, $4, 'wiki', $5, $6)
         ON CONFLICT (slug) DO UPDATE SET name = excluded.name, description = excluded.description
         RETURNING id`,
        [slug, name, description, icon, orgNodeId, createdBy],
      )
      return sp.id
    }

    const handbookId = await ensureSpace(
      'company-handbook',
      'Company Handbook',
      'Organization-wide policies, onboarding guides, and shared operating principles.',
      'book-open',
      rootId,
      ada.id,
    )
    const engSpaceId = await ensureSpace(
      'engineering-wiki',
      'Engineering & Architecture',
      'System designs, RFCs, runbooks, and internal platform documentation (Engineering-scoped).',
      'cpu',
      engId,
      linus.id,
    )
    const prodSpaceId = await ensureSpace(
      'product-specs',
      'Product & Roadmap',
      'PRDs, quarterly planning, user research, and launch playbooks (Product-scoped).',
      'compass',
      prodId,
      mei.id,
    )

    // Allow all signed-in members to comment/suggest in Company Handbook
    await bindSystemRole(client, { type: 'user', id: linus.id }, 'DocEditor', { kind: 'space', spaceId: handbookId })
    await bindSystemRole(client, { type: 'user', id: mei.id }, 'DocEditor', { kind: 'space', spaceId: handbookId })
    await bindSystemRole(client, { type: 'user', id: sam.id }, 'DocCommenter', { kind: 'space', spaceId: handbookId })

    // 5. Seed rich multilingual sample documents if not already present
    const ensureDoc = async (spec: {
      spaceId: string
      parentId?: string | null
      title: string
      icon: string
      markdown: string
      ownerId: string
      sortOrder: number
      isPinned?: boolean
    }): Promise<string> => {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM documents WHERE space_id = $1 AND title = $2 AND trashed_at IS NULL LIMIT 1',
        [spec.spaceId, spec.title],
      )
      if (existing.rows[0]) return existing.rows[0].id
      const words = countWords(spec.markdown)
      const { rows: [doc] } = await client.query<{ id: string }>(
        `INSERT INTO documents (space_id, parent_id, sort_order, title, icon, doc_type, markdown, owner_id, created_by, updated_by, word_count, is_pinned)
         VALUES ($1, $2, $3, $4, $5, 'doc', $6, $7, $7, $7, $8, $9)
         RETURNING id`,
        [spec.spaceId, spec.parentId ?? null, spec.sortOrder, spec.title, spec.icon, spec.markdown, spec.ownerId, words, spec.isPinned ?? false],
      )
      await client.query(
        `INSERT INTO document_versions (document_id, version_number, title, markdown, label, is_named, change_summary, word_count, created_by)
         VALUES ($1, 1, $2, $3, 'v1.0 Initial Release', true, 'Seeded initial milestone', $4, $5)`,
        [doc.id, spec.title, spec.markdown, words, spec.ownerId],
      )
      return doc.id
    }

    const welcomeId = await ensureDoc({
      spaceId: handbookId,
      title: 'Welcome to Folio — Quick Start Guide',
      icon: 'sparkles',
      ownerId: ada.id,
      sortOrder: 100,
      isPinned: true,
      markdown: `> [!TIP]\n> Press **⌘K** (or **Ctrl+K**) anywhere to search across documents, spaces, and comments in English or Chinese.\n\n## What is Folio?\n\n**Folio** is a collaborative Markdown document and Wiki knowledge base designed for engineering and product teams.\n\n### Core Capabilities\n\n- **Real-time Collaboration:** Co-edit seamlessly with live remote cursors powered by CRDT sync.\n- **Track Changes (Suggesting Mode):** Switch from *Editing* to *Suggesting* in the top bar to propose inline insertions and deletions for review.\n- **Inline Comments & Highlights:** Select any phrase—even inside code blocks—to leave threaded comments and \`@mention\` teammates like @linus or @mei.\n- **Version History & Visual Diff:** Save named milestones, inspect line-by-line diffs, and restore any revision in one click.\n- **Ask AI & Inline Copilot:** Type \`/ai\` or select text to summarize, polish, translate, or propose edits as tracked suggestions.\n\n### Demo Accounts\n\n| Username | Password | Role |\n| --- | --- | --- |\n| \`ada\` | \`Password123!\` | Full Administrator (can impersonate users) |\n| \`linus\` | \`Password123!\` | Engineering Editor & Group Manager |\n| \`mei\` | \`Password123!\` | Product Editor & Engineering Commenter |\n| \`sam\` | \`Password123!\` | Standard Member |\n`,
    })

    await ensureDoc({
      spaceId: handbookId,
      parentId: welcomeId,
      title: '新员工入职指南与协作规范 (Onboarding Guide)',
      icon: 'book',
      ownerId: mei.id,
      sortOrder: 200,
      markdown: `> [!NOTE]\n> 本文档用于演示跨语言搜索（Cross-Language Semantic Search）：使用英文搜索 *"remote work reimbursement policy"* 或 *"new hire setup"* 同样可以召回相关中文内容。\n\n## 第一周入职清单\n\n- [x] 完成 SSO 单点登录与开发环境配置\n- [ ] 加入所在部门的组织架构与权限组\n- [ ] 阅读工程架构 RFC 与发布值班规范\n- [ ] 在个人空间（My Space）中创建自己的工作笔记\n\n## 远程办公与报销制度\n\n员工每周可申请最多两天远程办公，需提前在团队日历中标注。差旅与办公设备报销请在每月 25 日前提交审批单。\n\n## 文档协作礼仪\n\n1. 对他人主导的规格文档，建议先切换至 **Suggesting（建议模式）** 或使用行内批注提出修改意见。\n2. 重大评审定稿前，请点击右上角 **Version History -> Save Named Version** 冻结里程碑版本。\n`,
    })

    const rfcId = await ensureDoc({
      spaceId: engSpaceId,
      title: 'RFC-001: Hybrid Lexical & Cross-Language Semantic Search',
      icon: 'search',
      ownerId: linus.id,
      sortOrder: 100,
      isPinned: true,
      markdown: `> [!IMPORTANT]\n> **Visibility:** Engineering-scoped space. Colleagues outside Engineering cannot see or search this space unless granted explicit access.\n\n## Architecture Overview\n\nFolio combines **Meilisearch** typo-tolerant lexical retrieval with **multilingual dense embeddings** (\`bge-m3-int8\` or any OpenAI-compatible \`/v1/embeddings\` endpoint).\n\n\`\`\`ts\nconst hybrid = {\n  embedder: 'default',\n  semanticRatio: 0.5,\n  minSimilarity: 0.58,\n}\n\`\`\`\n\n## Security Invariant\n\nEvery search query compiles the caller's live 4-scope RBAC grants (\`orgNodeId\`, \`spaceId\`, \`docId\`, \`ownerId\`) directly into Meilisearch \`filter\` predicates. Private results require a matching grant. Trashed documents are excluded.\n\n## Calibration & Graceful Degradation\n\n1. Lexical hits are always preserved unconditionally (zero lexical regression).\n2. Purely semantic hits below \`minSimilarity\` are filtered out.\n3. If the embedding endpoint times out, queries fall back to lexical search seamlessly.\n`,
    })

    await ensureDoc({
      spaceId: engSpaceId,
      parentId: rfcId,
      title: 'Production Deployment & Yjs Collaboration Runbook',
      icon: 'server',
      ownerId: linus.id,
      sortOrder: 200,
      markdown: `## Real-Time Sync Topology\n\nCollaborative editing runs over authenticated WebSocket rooms at \`/ws/docs/:docId\`.\n\n- On upgrade, the server validates the session cookie or link session and checks live RBAC (\`doc.read\`, \`doc.review\`, \`doc.comment\`, \`doc.write\`).\n- Reviewers receive live CRDT updates and remote cursors, while unauthorized mutations are rejected server-side.\n- Room state is compacted and persisted to PostgreSQL \`documents.yjs_state\` on a 2-second debounce and on graceful shutdown.\n\n## Restoring a Historical Version\n\nRestoring a version creates a new non-destructive revision, clears stale CRDT state, increments \`yjs_epoch\`, and broadcasts close code \`4001\` so active clients resync cleanly.\n`,
    })

    await ensureDoc({
      spaceId: prodSpaceId,
      title: 'Q1 Knowledge Platform Roadmap',
      icon: 'map',
      ownerId: mei.id,
      sortOrder: 100,
      isPinned: true,
      markdown: `## Strategic Themes\n\n1. **Frictionless Authoring:** Markora visual Markdown editor with slash commands, tables, code blocks, and media uploads.\n2. **Trustworthy Governance:** Principled RBAC, org-private spaces, share link passwords & expiry, and admin impersonation for support debugging.\n3. **AI-Native Workflows:** Ask AI grounded in authorized workspace knowledge + inline writing copilot outputting directly to Tracked Suggestions.\n\n| Milestone | Target | Owner |\n| --- | --- | --- |\n| Collaborative Studio & Tracked Changes | Done | @linus |\n| Hybrid Cross-Lingual Search | Done | @ada |\n| Client-Side Plugin Ecosystem | Done | @mei |\n`,
    })

    // 6. Seed templates
    for (const tpl of TEMPLATES) {
      const exists = await client.query('SELECT 1 FROM document_templates WHERE title = $1 AND is_system = true', [tpl.title])
      if (exists.rows.length === 0) {
        await client.query(
          `INSERT INTO document_templates (title, description, category, icon, markdown, is_system, created_by)
           VALUES ($1, $2, $3, $4, $5, true, $6)`,
          [tpl.title, tpl.description, tpl.category, tpl.icon, tpl.markdown, ada.id],
        )
      }
    }
  })

  console.log('Folio seed complete! Demo credentials: ada / linus / mei / sam with password "Password123!"')
} finally {
  await db.end()
}
