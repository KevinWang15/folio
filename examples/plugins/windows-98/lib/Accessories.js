import React, { useEffect, useRef, useState } from 'react'
import { Modal } from '@folio/ui'
import { WindowsMark } from './Taskbar.js'
import { RUN_COMMANDS } from './window-layout.js'

const h = React.createElement

// OK submits the dialog's form.
function DialogButtons({ onCancel }) {
  return h('div', { className: 'w98-dialog-buttons' },
    h('button', { type: 'submit', className: 'w98-default-button' }, 'OK'),
    onCancel && h('button', { type: 'button', onClick: onCancel }, 'Cancel'))
}

export function RunDialog({ onRun, onClose }) {
  const [command, setCommand] = useState('')
  return h('form', {
    className: 'w98-run-dialog',
    onSubmit: event => {
      event.preventDefault()
      if (command.trim()) onRun(command)
    },
  },
    h('div', { className: 'w98-run-main' },
      h('span', { className: 'w98-run-icon', 'aria-hidden': true }, h(WindowsMark)),
      h('div', null,
        h('p', null, 'Type the name of a program, or a Folio address such as /settings, and Folio 98 will open it for you.'),
        h('label', { htmlFor: 'w98-run-command' }, 'Open:'),
        h('input', {
          id: 'w98-run-command',
          value: command,
          onChange: event => setCommand(event.target.value),
          autoFocus: true,
          autoComplete: 'off',
          spellCheck: false,
          placeholder: Object.keys(RUN_COMMANDS).join(', '),
        }))),
    h(DialogButtons, { onCancel: onClose }))
}

export function ErrorDialog({ command, onClose }) {
  return h('form', { className: 'w98-error-dialog', onSubmit: event => { event.preventDefault(); onClose() } },
    h('div', { className: 'w98-error-main' },
      h('span', { className: 'w98-error-icon', 'aria-hidden': true }),
      h('p', null, `Cannot find the file '${command}' (or one of its components). Make sure the path and filename are correct and that all required libraries are available.`)),
    h(DialogButtons))
}

export function Winver({ userName, onClose }) {
  return h('div', { className: 'w98-winver' },
    h('div', { className: 'w98-winver-brand' },
      h('div', { className: 'w98-winver-logo' }, h(WindowsMark)),
      h('div', null,
        h('p', { className: 'w98-winver-microsoft' }, 'Folio'),
        h('h2', null, 'Windows 98'),
        h('p', null, 'Second Edition'))),
    h('div', { className: 'w98-winver-divider' }),
    h('p', null, 'Folio 98'),
    h('p', null, 'Version 4.10.2222 A'),
    h('p', null, 'A tribute to the Windows 98 desktop, made for Folio. Windows is a trademark of Microsoft Corporation, which has nothing to do with this plugin.'),
    h('p', null, 'This product is licensed to:'),
    h('p', { className: 'w98-winver-user' }, userName || 'Folio User'),
    h('div', { className: 'w98-winver-resources' },
      h('p', null, 'Physical memory available to Folio: 65,536 KB'),
      h('p', null, 'System resources: 98% free')),
    h('div', { className: 'w98-dialog-buttons' }, h('button', { type: 'button', className: 'w98-default-button', onClick: onClose }, 'OK')))
}

export function ShutdownDialog({ onConfirm, onClose }) {
  const [action, setAction] = useState('shutdown')
  return h(Modal, { open: true, onClose, title: 'Shut Down Windows' },
    h('form', { className: 'w98-shutdown-dialog', onSubmit: event => { event.preventDefault(); onConfirm(action) } },
      h('div', { className: 'w98-shutdown-main' },
        h('span', { className: 'w98-shutdown-icon', 'aria-hidden': true }),
        h('div', { className: 'w98-shutdown-choice' },
          h('p', null, 'What do you want the computer to do?'),
          h('fieldset', { 'aria-label': 'Shut down options' },
            h('label', null, h('input', { type: 'radio', name: 'shutdown', disabled: true }), 'Stand by'),
            h('label', null, h('input', { type: 'radio', name: 'shutdown', checked: action === 'shutdown', onChange: () => setAction('shutdown') }), 'Shut down'),
            h('label', null, h('input', { type: 'radio', name: 'shutdown', checked: action === 'restart', onChange: () => setAction('restart') }), 'Restart')))),
      h(DialogButtons, { onCancel: onClose })))
}

const POWER_OFF_CRASHES = [
  { code: '0E', address: '0028:C0001988', module: 'TASKBAR', joke: 'The taskbar has stopped responding. It was last seen near the Start button.' },
  { code: '0D', address: '0028:C00010FF', module: 'MARKDOWN', joke: 'A table tried to become a heading and a list at the same time.' },
  { code: '0C', address: '001D:0000FE04', module: 'CLIPPY', joke: 'CLIPPY.DLL tried to help and made everything considerably worse.' },
  { code: '06', address: '0028:C0009A17', module: 'MSPAINT', joke: 'Paint could not save your masterpiece. Modern art is temporary anyway.' },
  { code: '0E', address: '0028:C000B0DE', module: 'MOUSE', joke: 'Your mouse moved without permission from the system administrator.' },
  { code: '0E', address: '0028:C0006400', module: 'RAM', joke: 'Windows has run out of errors. Please install more RAM and try again.' },
  { code: '0E', address: '0028:C000E12B', module: 'KEYBOARD', joke: 'Keyboard not found. Press any key to continue.' },
  { code: '0E', address: '0028:C001E7E7', module: 'INTERNET', joke: 'The Internet has been temporarily disconnected for its own protection.' },
]

// The text of a random crash, a line per entry; empty entries are blank lines.
function powerOffLines() {
  const crash = POWER_OFF_CRASHES[Math.floor(Math.random() * POWER_OFF_CRASHES.length)]
  return [
    `A fatal exception ${crash.code} has occurred at ${crash.address} in VxD ${crash.module}(01).`,
    'The current application will be terminated.',
    '',
    crash.joke,
    '',
    '* Press any key to terminate the current application.',
    '* Press CTRL+ALT+DEL again to restart your computer. You will',
    '  lose any unsaved information in all applications.',
  ]
}

// A line of text broken into lines that fit `width`.
function wrappedLines(context, text, width) {
  const lines = []
  let line = ''
  for (const word of text.split(' ')) {
    const candidate = line ? `${line} ${word}` : word
    if (line && context.measureText(candidate).width > width) {
      lines.push(line)
      line = word
    } else line = candidate
  }
  lines.push(line)
  return lines
}

export function PowerOff({ onPowerOn }) {
  const rootRef = useRef(null)
  const canvasRef = useRef(null)
  const [lines] = useState(powerOffLines)

  // Drawn once, when the screen appears.
  useEffect(() => {
    rootRef.current?.focus()
    const context = canvasRef.current.getContext('2d')
    context.imageSmoothingEnabled = false
    context.fillStyle = '#0000aa'
    context.fillRect(0, 0, 640, 400)
    context.font = '16px monospace'
    context.textBaseline = 'alphabetic'
    context.fillStyle = '#aaaaaa'
    context.fillRect(280, 24, 80, 26)
    context.fillStyle = '#000'
    context.textAlign = 'center'
    context.fillText('Windows', 320, 43)
    context.fillStyle = '#fff'
    context.textAlign = 'left'
    let y = 86
    for (const text of lines) {
      for (const line of wrappedLines(context, text, 608)) {
        if (line) context.fillText(line, 16, y)
        y += 23
      }
    }
    context.textAlign = 'center'
    context.fillText('Press any key to continue _', 320, 366)
  }, [lines])

  return h('div', {
    className: 'w98-power-off',
    role: 'dialog',
    'aria-label': `Windows fatal exception. ${lines.join(' ')} Press any key or click to restart Folio 98.`,
    tabIndex: -1,
    ref: rootRef,
    onClick: onPowerOn,
    onKeyDown: onPowerOn,
  }, h('canvas', { ref: canvasRef, width: 640, height: 400, 'aria-hidden': true }))
}
