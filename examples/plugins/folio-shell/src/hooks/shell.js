export function sidebarItems(input, next) {
  return [...next(input), { id: 'terminal', to: '/terminal', label: 'Terminal', group: 'main', icon: 'code' }]
}
