import { StatsPanel } from '../StatsPanel.jsx'

export function sidebarPanels(input, next, ctx) {
  return [
    ...next(input),
    { id: 'writing-stats', title: 'Writing stats', icon: 'list', render: () => <StatsPanel ctx={ctx} document={input.document} /> },
  ]
}
