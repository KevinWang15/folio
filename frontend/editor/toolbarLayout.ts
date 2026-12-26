// Use the available content width of the toolbar, including when a side panel
// opens or the sidebar is resized. Higher ranks move into More first.
export interface ToolSlot {
  rank: number
  wide?: boolean
}

export function layoutToolbar<T extends ToolSlot>(groups: T[][], width: number, hasPlugins: boolean) {
  const button = width < 380 ? 34 : 28
  const gap = 2
  const divider = 8
  const styleWidth = width >= 720 ? 104 : 62
  const ranks = [...new Set(groups.flat().map(tool => tool.rank))].sort((a, b) => b - a)
  for (const rank of ranks) {
    const visible = groups.map(group => group.filter(tool => tool.rank <= rank)).filter(group => group.length)
    const hidden = groups.map(group => group.filter(tool => tool.rank > rank)).filter(group => group.length)
    const more = hasPlugins || hidden.length > 0
    const tools = visible.flat()
    const buttons = tools.length + Number(more)
    const separators = visible.length - 1
    const required = tools.reduce((sum, tool) => sum + (tool.wide ? styleWidth : button), 0)
      + (more ? button : 0) + separators * divider + (buttons + separators - 1) * gap
    if (required <= width || rank === 0) {
      return { visible, hidden, more, styleWidth, button, gap, divider }
    }
  }
  throw new Error('Toolbar needs a primary action')
}
