import React, { useEffect, useMemo, useState } from 'react'

const h = React.createElement

function MonitorPreview({ settings, screensaver }) {
  return h('div', { className: 'w98-monitor', 'aria-hidden': true },
    h('div', { className: 'w98-monitor-screen', 'data-wallpaper': settings.wallpaper, 'data-screensaver': screensaver || undefined, style: { '--w98-preview-desktop': settings.desktopColor } },
      screensaver
        ? screensaver === 'flying' && [1, 2, 3].map(number => h('span', { className: `w98-monitor-flag w98-monitor-flag-${number}`, key: number },
            ['#ff0000', '#00ff00', '#0000ff', '#ffff00'].map(color => h('span', { key: color, style: { background: color } }))))
        : [h('div', { className: 'w98-monitor-window', key: 'window', style: { '--w98-preview-accent': settings.accentColor } },
            h('span', null, 'Folio 98')),
          h('div', { className: 'w98-monitor-taskbar', key: 'taskbar' })]),
    h('div', { className: 'w98-monitor-stand' }))
}

export function DisplayProperties({ settings, onApply, onPreview, onClose }) {
  const [draft, setDraft] = useState(settings)
  const [tab, setTab] = useState('background')
  const update = values => setDraft(current => ({ ...current, ...values }))
  const apply = () => onApply(draft)

  return h('div', { className: 'w98-properties' },
    h('div', { className: 'w98-property-tabs', role: 'tablist', 'aria-label': 'Desktop Properties' },
      [['background', 'Background'], ['appearance', 'Appearance'], ['screensaver', 'Screen Saver']].map(([id, label]) =>
        h('button', {
          type: 'button', role: 'tab', key: id, 'aria-selected': tab === id,
          className: tab === id ? 'w98-selected-tab' : '', onClick: () => setTab(id),
        }, label))),
    h('div', { className: 'w98-property-page', role: 'tabpanel' },
      h(MonitorPreview, { settings: draft, screensaver: tab === 'screensaver' ? draft.screensaver : null }),
      tab === 'background' && h('div', { className: 'w98-property-controls' },
        h('label', { htmlFor: 'w98-wallpaper' }, 'Wallpaper:'),
        h('select', { id: 'w98-wallpaper', value: draft.wallpaper, onChange: event => update({ wallpaper: event.target.value }) },
          h('option', { value: 'none' }, '(None)'),
          h('option', { value: 'clouds' }, 'Clouds'),
          h('option', { value: 'plus' }, 'Plus!'),
          h('option', { value: 'folio' }, 'Folio 98'))),
      tab === 'appearance' && h('div', { className: 'w98-property-controls' },
        h('label', { htmlFor: 'w98-desktop-color' }, 'Desktop color:'),
        h('input', { id: 'w98-desktop-color', type: 'color', value: draft.desktopColor, onChange: event => update({ desktopColor: event.target.value }) }),
        h('label', { htmlFor: 'w98-accent-color' }, 'Active title bar:'),
        h('input', { id: 'w98-accent-color', type: 'color', value: draft.accentColor, onChange: event => update({ accentColor: event.target.value }) })),
      tab === 'screensaver' && h('div', { className: 'w98-property-controls' },
        h('label', { htmlFor: 'w98-screensaver' }, 'Screen saver:'),
        h('select', { id: 'w98-screensaver', value: draft.screensaver, onChange: event => update({ screensaver: event.target.value }) },
          h('option', { value: 'none' }, '(None)'),
          h('option', { value: 'flying' }, 'Flying Windows')),
        h('label', { htmlFor: 'w98-idle-minutes' }, 'Wait:'),
        h('div', { className: 'w98-idle-setting' },
          h('select', { id: 'w98-idle-minutes', value: draft.idleMinutes, onChange: event => update({ idleMinutes: Number(event.target.value) }) },
            [1, 2, 5, 10].map(minutes => h('option', { key: minutes, value: minutes }, `${minutes} minute${minutes === 1 ? '' : 's'}`))),
          h('span', null, 'of inactivity')),
        h('button', { type: 'button', disabled: draft.screensaver !== 'flying', onClick: onPreview }, 'Preview…'),
        h('p', { className: 'w98-property-hint' }, 'Move the pointer or press a key to exit the screen saver.'))),
    h('div', { className: 'w98-dialog-buttons' },
      h('button', { type: 'button', className: 'w98-default-button', onClick: () => { apply(); onClose() } }, 'OK'),
      h('button', { type: 'button', onClick: onClose }, 'Cancel'),
      h('button', { type: 'button', onClick: apply }, 'Apply')))
}

function hand(angle, length) {
  const radians = (angle - 90) * Math.PI / 180
  return { x2: 50 + Math.cos(radians) * length, y2: 50 + Math.sin(radians) * length }
}

function AnalogClock({ now }) {
  const seconds = now.getSeconds()
  const minutes = now.getMinutes() + seconds / 60
  const hours = now.getHours() % 12 + minutes / 60
  return h('svg', { className: 'w98-analog-clock', viewBox: '0 0 100 100', role: 'img', 'aria-label': `Analog clock, ${now.toLocaleTimeString()}` },
    h('circle', { cx: 50, cy: 50, r: 47, className: 'w98-clock-face' }),
    Array.from({ length: 12 }, (_, index) => {
      const outer = hand(index * 30, 42)
      const inner = hand(index * 30, 37)
      return h('line', { key: index, x1: inner.x2, y1: inner.y2, x2: outer.x2, y2: outer.y2, className: 'w98-clock-tick' })
    }),
    h('line', { x1: 50, y1: 50, ...hand(hours * 30, 24), className: 'w98-clock-hour' }),
    h('line', { x1: 50, y1: 50, ...hand(minutes * 6, 34), className: 'w98-clock-minute' }),
    h('line', { x1: 50, y1: 50, ...hand(seconds * 6, 37), className: 'w98-clock-second' }),
    h('circle', { cx: 50, cy: 50, r: 2.5, className: 'w98-clock-pin' }))
}

export function DateTimeProperties({ onClose }) {
  const [now, setNow] = useState(() => new Date())
  const [cursor, setCursor] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1))
  const [selected, setSelected] = useState(() => new Date(now.getFullYear(), now.getMonth(), now.getDate()))

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const calendar = useMemo(() => {
    const year = cursor.getFullYear()
    const month = cursor.getMonth()
    const first = new Date(year, month, 1).getDay()
    const days = new Date(year, month + 1, 0).getDate()
    return [...Array(first).fill(null), ...Array.from({ length: days }, (_, index) => index + 1)]
  }, [cursor])

  const moveMonth = amount => setCursor(current => new Date(current.getFullYear(), current.getMonth() + amount, 1))
  const monthLabel = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' }).format(cursor)
  const dateLabel = new Intl.DateTimeFormat('en', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(selected)

  return h('div', { className: 'w98-datetime-properties' },
    h('div', { className: 'w98-datetime-columns' },
      h('fieldset', null,
        h('legend', null, 'Date'),
        h('div', { className: 'w98-calendar-nav' },
          h('button', { type: 'button', 'aria-label': 'Previous month', onClick: () => moveMonth(-1) }, '◀'),
          h('strong', null, monthLabel),
          h('button', { type: 'button', 'aria-label': 'Next month', onClick: () => moveMonth(1) }, '▶')),
        h('div', { className: 'w98-calendar', role: 'grid', 'aria-label': monthLabel },
          ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(day => h('span', { key: day, role: 'columnheader' }, day)),
          calendar.map((day, index) => day === null
            ? h('span', { key: `blank-${index}`, className: 'w98-calendar-blank' })
            : h('button', {
                type: 'button', role: 'gridcell', key: day,
                className: selected.getFullYear() === cursor.getFullYear() && selected.getMonth() === cursor.getMonth() && selected.getDate() === day ? 'w98-calendar-selected' : '',
                onClick: () => setSelected(new Date(cursor.getFullYear(), cursor.getMonth(), day)),
              }, day))),
        h('p', { className: 'w98-selected-date' }, dateLabel)),
      h('fieldset', { className: 'w98-time-panel' },
        h('legend', null, 'Time'),
        h(AnalogClock, { now }),
        h('label', { htmlFor: 'w98-current-time' }, 'Current time:'),
        h('input', { id: 'w98-current-time', type: 'time', value: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`, readOnly: true }))),
    h('div', { className: 'w98-dialog-buttons' },
      h('button', { type: 'button', className: 'w98-default-button', onClick: onClose }, 'OK'),
      h('button', { type: 'button', onClick: onClose }, 'Cancel')))
}
