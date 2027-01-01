// Connect, the page the window shows until it has a Folio server (main.mjs): a field for the
// server's address, filled in by a folio://connect?server= link. Connecting asks the window
// (preload.cjs folioDesktopPage.connect), which checks the address is a Folio, has the native part
// keep it, and opens it. When the window is on a server already, it offers the way back there
// (also Esc). Keyboard first: the field has the focus, Enter connects, and an error selects what
// was typed to fix it.
const query = new URLSearchParams(location.search)

const WORDS = {
  en: {
    title: 'Connect to your Folio',
    lead: 'Enter the address you open Folio at in your browser.',
    label: 'Server address',
    placeholder: 'folio.example.com',
    hint: 'For example folio.example.com, or example.com/folio. A page’s address works too.',
    connect: 'Connect',
    checking: 'Checking…',
    checkingHost: 'Looking for Folio at {host}…',
    opening: 'Connected. Opening Folio…',
    current: 'Now on {server}',
    back: 'Go back',
    window: { minimize: 'Minimize', toggleMaximize: 'Maximize', close: 'Close' },
    errors: {
      invalid: 'That isn’t a web address. Try something like folio.example.com.',
      unreachable: 'Nothing answered at {host}. Check the address and your network.',
      notFolio: '{host} doesn’t answer like a Folio server. Check the address; Folio may be under a path, such as example.com/folio.',
      refused: 'The app couldn’t keep this server: {detail}',
      other: 'Connecting didn’t work: {detail}',
    },
  },
  'zh-CN': {
    title: '连接到你的 Folio',
    lead: '输入你在浏览器中打开 Folio 时使用的地址。',
    label: '服务器地址',
    placeholder: 'folio.example.com',
    hint: '例如 folio.example.com 或 example.com/folio。也可以粘贴某个页面的地址。',
    connect: '连接',
    checking: '正在检查…',
    checkingHost: '正在 {host} 查找 Folio…',
    opening: '已连接，正在打开 Folio…',
    current: '当前：{server}',
    back: '返回',
    window: { minimize: '最小化', toggleMaximize: '最大化', close: '关闭' },
    errors: {
      invalid: '这不是网址。请输入类似 folio.example.com 的地址。',
      unreachable: '{host} 没有响应。请检查地址和网络。',
      notFolio: '{host} 的响应不像 Folio 服务器。请检查地址；Folio 可能在某个路径下，例如 example.com/folio。',
      refused: '应用无法保存此服务器：{detail}',
      other: '连接失败：{detail}',
    },
  },
  ja: {
    title: 'Folio に接続',
    lead: 'ブラウザーで Folio を開くときのアドレスを入力してください。',
    label: 'サーバーのアドレス',
    placeholder: 'folio.example.com',
    hint: 'たとえば folio.example.com や example.com/folio。ページのアドレスでもかまいません。',
    connect: '接続',
    checking: '確認しています…',
    checkingHost: '{host} で Folio を探しています…',
    opening: '接続しました。Folio を開いています…',
    current: '現在：{server}',
    back: '戻る',
    window: { minimize: '最小化', toggleMaximize: '最大化', close: '閉じる' },
    errors: {
      invalid: 'Web アドレスではありません。folio.example.com のように入力してください。',
      unreachable: '{host} から応答がありません。アドレスとネットワークを確認してください。',
      notFolio: '{host} は Folio サーバーとして応答しません。アドレスを確認してください。Folio は example.com/folio のようにパスの下にあることがあります。',
      refused: 'このサーバーを保存できませんでした: {detail}',
      other: '接続できませんでした: {detail}',
    },
  },
}

const language = navigator.language.toLowerCase()
const lang = language.startsWith('zh') ? 'zh-CN' : language.startsWith('ja') ? 'ja' : 'en'
const words = WORDS[lang]
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '')
const $ = id => document.getElementById(id)

document.documentElement.lang = lang
$('title').textContent = words.title
$('lead').textContent = words.lead
$('label').textContent = words.label
const form = $('form')
const input = $('address')
const hint = $('hint')
const submit = $('submit')
const label = $('submit-label')
input.placeholder = words.placeholder
label.textContent = words.connect

/** The host an address names, for the messages ("folio.example.com"), or the address itself. */
function hostOf(address) {
  const text = address.trim()
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)
    return `${url.host}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return text
  }
}

/** The hint under the field: `kind` '' (the example), 'busy' or 'error'. */
function showHint(text, kind = '', detail = '') {
  hint.textContent = text || words.hint
  hint.className = kind ? `hint is-${kind}` : 'hint'
  hint.title = detail
  input.setAttribute('aria-invalid', kind === 'error' ? 'true' : 'false')
}
showHint('')

const current = query.get('current')
if (current) {
  $('current-label').textContent = fill(words.current, { server: current.replace(/^https?:\/\//, '') })
  const back = $('back')
  back.textContent = words.back
  back.href = current
  $('footer').hidden = false
  // Esc goes back to the server the window was on.
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !busy) location.href = current
  })
}

const prefill = query.get('server')
if (prefill) input.value = prefill

let busy = false
function setBusy(on, text) {
  busy = on
  input.disabled = on
  submit.disabled = on
  submit.setAttribute('aria-busy', on ? 'true' : 'false')
  label.textContent = on ? words.checking : words.connect
  if (text) showHint(text, 'busy')
}

form.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy) return
  const address = input.value
  if (!address.trim()) {
    showHint(words.errors.invalid, 'error')
    input.focus()
    return
  }
  const host = hostOf(address)
  setBusy(true, fill(words.checkingHost, { host }))
  let answer
  try {
    answer = await window.folioDesktopPage.connect(address)
  } catch (failure) {
    answer = { error: 'other', detail: failure.message }
  }
  if (!answer?.error) {
    // Connected: the window is on its way to the server.
    showHint(words.opening, 'busy')
    return
  }
  setBusy(false)
  const text = words.errors[answer.error] ?? words.errors.other
  showHint(fill(text, { host, detail: answer.detail ?? answer.error }), 'error', answer.detail ?? '')
  input.focus()
  input.select()
})
input.addEventListener('input', () => {
  if (hint.classList.contains('is-error')) showHint('')
})

// The window's buttons (preload.cjs lends them).
for (const control of document.querySelectorAll('[data-action]')) {
  control.setAttribute('aria-label', words.window[control.dataset.action])
  control.title = words.window[control.dataset.action]
  control.addEventListener('click', () => window.folioDesktop?.window[control.dataset.action]())
}

if (prefill) submit.focus()
else input.focus()
