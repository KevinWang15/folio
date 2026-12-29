// Search relevance evaluation against the real embedder: npm run search:eval
//
// Indexes a small multilingual corpus (English, Chinese, Japanese) into a throwaway database and
// Meilisearch index, runs golden queries (same language, cross-language, paraphrases, and unrelated
// queries that should find nothing) and reports recall@1, recall@3 and noise for several semantic
// similarity thresholds. Needs EMBEDDINGS_URL (docker compose --profile embeddings up -d) and Meilisearch.
import { DOCS_PATH, type DocumentDetail } from '#shared/documents.ts'
import { searchPath, type SearchResults } from '#shared/search.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { readEmbeddingsConfig } from '../backend/config.ts'
import { createTestHarness, json } from './helpers.ts'

const CORPUS: Record<string, { title: string; markdown: string }> = {
  remote: { title: '员工远程办公规范', markdown: '员工每周可申请两天远程办公。远程办公期间需保持即时通讯在线，并参加每日站会。' },
  rollback: { title: 'Deployment rollback runbook', markdown: 'If error rates rise after a release, roll back with the deploy tool, then open an incident and page the on-call engineer.' },
  onboarding: { title: '新メンバーのオンボーディング', markdown: '入社初日はアカウントを発行し、開発環境を準備します。最初の一週間でメンターと学習計画を立てます。' },
  expenses: { title: 'Travel expense reimbursement', markdown: 'Submit receipts for flights, hotels and meals within 30 days. Managers approve claims before finance pays them.' },
  postmortem: { title: '故障复盘模板', markdown: '故障结束后五个工作日内完成复盘：时间线、影响范围、根本原因和改进措施，复盘不追究个人责任。' },
  design: { title: 'デザインレビューの進め方', markdown: '画面のデザインは実装前にレビューします。アクセシビリティ、色のコントラスト、文言を確認します。' },
  roadmap: { title: 'Q3 product roadmap', markdown: 'This quarter we ship offline editing, faster search and a new sharing dialog. Mobile apps move to next quarter.' },
  passwords: { title: '账号与密码安全策略', markdown: '密码至少十二位，必须开启双重验证。不要在聊天工具中发送密码，离职当天停用账号。' },
  leave: { title: 'Vacation and sick leave', markdown: 'Everyone gets 20 days of paid vacation a year. Tell your manager two weeks ahead; sick days need no notice.' },
  codereview: { title: 'コードレビューのガイドライン', markdown: 'プルリクエストは小さく保ち、二人の承認を得てからマージします。レビューは一営業日以内に返します。' },
  backups: { title: 'Database backup and restore', markdown: 'Postgres is backed up every night and kept for 35 days. Test a restore every month on the staging server.' },
  meetings: { title: '周会纪要模板', markdown: '每周一上午十点开周会。纪要包含上周进展、本周计划、风险和需要的支持，会后当天发出。' },
}

const QUERIES: Array<{ q: string; expect: string | null }> = [
  { q: 'remote work policy', expect: 'remote' },
  { q: '远程办公', expect: 'remote' },
  { q: 'working from home', expect: 'remote' },
  { q: '在家办公几天', expect: 'remote' },
  { q: 'how to roll back a bad release', expect: 'rollback' },
  { q: '发布出问题怎么回滚', expect: 'rollback' },
  { q: 'リリースのロールバック', expect: 'rollback' },
  { q: 'onboarding first week', expect: 'onboarding' },
  { q: '新员工入职第一天', expect: 'onboarding' },
  { q: 'オンボーディング', expect: 'onboarding' },
  { q: 'expense claims receipts', expect: 'expenses' },
  { q: '差旅报销', expect: 'expenses' },
  { q: '経費精算', expect: 'expenses' },
  { q: 'incident postmortem', expect: 'postmortem' },
  { q: '故障复盘', expect: 'postmortem' },
  { q: 'design review accessibility', expect: 'design' },
  { q: '设计评审', expect: 'design' },
  { q: 'what ships this quarter', expect: 'roadmap' },
  { q: '路线图', expect: 'roadmap' },
  { q: 'password requirements two-factor', expect: 'passwords' },
  { q: '密码安全', expect: 'passwords' },
  { q: 'パスワードのルール', expect: 'passwords' },
  { q: 'paid vacation days', expect: 'leave' },
  { q: '年假几天', expect: 'leave' },
  { q: 'pull request approvals', expect: 'codereview' },
  { q: '代码评审规范', expect: 'codereview' },
  { q: 'database backups retention', expect: 'backups' },
  { q: '数据库备份恢复', expect: 'backups' },
  { q: 'weekly meeting notes', expect: 'meetings' },
  { q: '週次ミーティングの議事録', expect: 'meetings' },
  { q: 'banana smoothie recipe', expect: null },
  { q: 'football world cup results', expect: null },
  { q: '今天天气怎么样', expect: null },
  { q: 'how to train a puppy', expect: null },
  { q: '量子力学の入門', expect: null },
]

const THRESHOLDS = (process.env.EVAL_THRESHOLDS ?? '0.45,0.5,0.55,0.6,0.65').split(',').map(Number)

async function evaluate(minSimilarity: number) {
  const base = readEmbeddingsConfig()
  if (!base) throw new Error('Set EMBEDDINGS_URL to run the search evaluation')
  const harness = await createTestHarness({ meilisearch: true, embeddings: { ...base, minSimilarity } })
  try {
    const { app, search, sync } = harness.folio
    const { cookie } = await harness.user('eval', { admin: true })
    const space = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers: { cookie } }))
    const ids = new Map<string, string>()
    for (const [key, doc] of Object.entries(CORPUS)) {
      const created = json<DocumentDetail>(await app.inject({ method: 'POST', url: DOCS_PATH, headers: { cookie }, payload: { spaceId: space.id, ...doc } }), 201)
      ids.set(created.id, key)
    }
    await sync.reindexAll()
    if (!search.semanticEnabled) throw new Error('Semantic search did not turn on; is the embedder running?')

    let top1 = 0, top3 = 0, expected = 0, noise = 0, unrelatedWithHits = 0, unrelated = 0
    const misses: string[] = []
    for (const { q, expect } of QUERIES) {
      const res = json<SearchResults>(await app.inject({ url: searchPath({ q, type: 'document', limit: 10 }), headers: { cookie } }))
      const keys = res.hits.map(hit => ids.get(hit.id) ?? '?')
      if (expect === null) {
        unrelated++
        if (keys.length) unrelatedWithHits++
        noise += keys.length
        if (keys.length) misses.push(`  "${q}" should find nothing, found ${keys.join(', ')}`)
        continue
      }
      expected++
      if (keys[0] === expect) top1++
      if (keys.slice(0, 3).includes(expect)) top3++
      else misses.push(`  "${q}" expected ${expect}, got ${keys.slice(0, 3).join(', ') || 'nothing'}`)
      noise += keys.filter(key => key !== expect).length
    }
    return { minSimilarity, recall1: top1 / expected, recall3: top3 / expected, unrelatedWithHits: `${unrelatedWithHits}/${unrelated}`, extraHitsPerQuery: noise / QUERIES.length, misses }
  } finally {
    await harness.close()
  }
}

for (const threshold of THRESHOLDS) {
  const result = await evaluate(threshold)
  console.log(`minSimilarity ${threshold.toFixed(2)}: recall@1 ${(result.recall1 * 100).toFixed(0)}%, recall@3 ${(result.recall3 * 100).toFixed(0)}%, unrelated queries with hits ${result.unrelatedWithHits}, extra hits per query ${result.extraHitsPerQuery.toFixed(2)}`)
  if (process.env.EVAL_VERBOSE) console.log(result.misses.join('\n'))
}
