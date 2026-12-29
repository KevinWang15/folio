import { useEffect, useMemo } from 'react'
import { useActiveMarkdown, usePluginStorage } from '@folio/host'
import { Badge } from '@folio/ui'
import { DEFAULT_SETTINGS, SETTINGS_KEY } from './settings.js'
import { analyze } from './stats.js'

const today = () => new Date().toLocaleDateString('sv')

// Counts words added to this page today against the daily goal. The first time a page is opened on a day,
// its word count becomes that day's baseline.
function useWordsToday(ctx, documentId, words) {
  const [day, setDay, loaded] = usePluginStorage(ctx, 'today', { date: '', baselines: {} })
  const date = today()
  const baseline = day.date === date ? day.baselines[documentId] : undefined
  useEffect(() => {
    if (!loaded || baseline !== undefined) return
    const baselines = day.date === date ? day.baselines : {}
    void setDay({ date, baselines: { ...baselines, [documentId]: words } })
  }, [loaded, baseline, date, day, documentId, words, setDay])
  return baseline === undefined ? 0 : Math.max(0, words - baseline)
}

function Row({ label, value }) {
  return (
    <div className="wt-row">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

export function StatsPanel({ ctx, document }) {
  const markdown = useActiveMarkdown()
  const stats = useMemo(() => analyze(markdown), [markdown])
  const added = useWordsToday(ctx, document.documentId, stats.words)
  const [prefs] = usePluginStorage(ctx, SETTINGS_KEY, DEFAULT_SETTINGS)
  const goal = { ...DEFAULT_SETTINGS, ...prefs }.dailyGoal
  const percent = goal > 0 ? Math.min(100, Math.round((added / goal) * 100)) : 0

  return (
    <div className="wt-panel">
      <section className="wt-goal" aria-label="Daily goal">
        <div className="wt-row">
          <span>Today in this page</span>
          <strong>{added.toLocaleString()} / {goal.toLocaleString()} words</strong>
        </div>
        <div className="wt-meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <div style={{ '--wt-percent': `${percent}%` }} />
        </div>
      </section>

      <section>
        <Row label="Words" value={stats.words.toLocaleString()} />
        <Row label="Characters" value={stats.characters.toLocaleString()} />
        <Row label="Reading time" value={`${stats.minutes} min`} />
        <Row label="Links" value={stats.links.length} />
        {stats.openTasks + stats.doneTasks > 0 && <Row label="Tasks done" value={`${stats.doneTasks} of ${stats.openTasks + stats.doneTasks}`} />}
      </section>

      {(stats.skippedLevels.length > 0 || stats.longSentences.length > 0) && (
        <section className="wt-checks">
          <h3>Checks</h3>
          {stats.skippedLevels.map((h, i) => (
            <p key={`h${i}`}><Badge tone="warning">Heading</Badge> “{h.text}” skips a level (H{h.level}).</p>
          ))}
          {stats.longSentences.slice(0, 3).map((sentence, i) => (
            <p key={`s${i}`}><Badge tone="warning">Long sentence</Badge> {sentence.slice(0, 90)}{sentence.length > 90 ? '…' : ''}</p>
          ))}
        </section>
      )}
    </div>
  )
}
