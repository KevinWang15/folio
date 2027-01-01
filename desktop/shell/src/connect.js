// Connect, the page the window shows until it has a Folio server (main.mjs): a field for the
// server's address, filled in by a folio://connect?server= link. Connecting asks the window
// (preload.cjs folioDesktopPage.connect), which checks the address is a Folio, has the native part
// keep it, and opens it. When the window is on a server already, it offers the way back there.
const query = new URLSearchParams(location.search)

const WORDS = {
  en: {
    title: 'Connect to your Folio',
    body: 'Enter your Folio’s address, as you open it in a browser.',
    placeholder: 'folio.example.com',
    connect: 'Connect',
    connecting: 'Connecting…',
    current: 'Connected to {server}.',
    back: 'Back',
    window: { minimize: 'Minimize', toggleMaximize: 'Maximize', close: 'Close' },
    errors: {
      invalid: 'Enter a web address, such as folio.example.com.',
      unreachable: 'Nothing answered at that address. Check it and your network.',
      notFolio: 'That address isn’t a Folio server.',
      refused: 'The app couldn’t keep this server: {detail}',
      other: 'Connecting didn’t work: {detail}',
    },
  },
  'zh-CN': {
    title: '连接到你的 Folio',
    body: '输入 Folio 的地址，即你在浏览器中打开它时的地址。',
    placeholder: 'folio.example.com',
    connect: '连接',
    connecting: '正在连接…',
    current: '已连接到 {server}。',
    back: '返回',
    window: { minimize: '最小化', toggleMaximize: '最大化', close: '关闭' },
    errors: {
      invalid: '请输入网址，例如 folio.example.com。',
      unreachable: '该地址没有响应。请检查地址和网络。',
      notFolio: '该地址不是 Folio 服务器。',
      refused: '应用无法保存此服务器：{detail}',
      other: '连接失败：{detail}',
    },
  },
  ja: {
    title: 'Folio に接続',
    body: 'ブラウザーで開くときの Folio のアドレスを入力してください。',
    placeholder: 'folio.example.com',
    connect: '接続',
    connecting: '接続しています…',
    current: '{server} に接続しています。',
    back: '戻る',
    window: { minimize: '最小化', toggleMaximize: '最大化', close: '閉じる' },
    errors: {
      invalid: 'folio.example.com のような Web アドレスを入力してください。',
      unreachable: 'そのアドレスから応答がありません。アドレスとネットワークを確認してください。',
      notFolio: 'そのアドレスは Folio サーバーではありません。',
      refused: 'このサーバーを保存できませんでした: {detail}',
      other: '接続できませんでした: {detail}',
    },
  },
}

const language = navigator.language.toLowerCase()
const lang = language.startsWith('zh') ? 'zh-CN' : language.startsWith('ja') ? 'ja' : 'en'
const words = WORDS[lang]
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '')

document.documentElement.lang = lang
document.getElementById('title').textContent = words.title
document.getElementById('body').textContent = words.body
const form = document.getElementById('form')
const input = document.getElementById('address')
const error = document.getElementById('error')
const submit = document.getElementById('submit')
const label = document.getElementById('submit-label')
input.placeholder = words.placeholder
input.setAttribute('aria-label', words.title)
label.textContent = words.connect

const current = query.get('current')
if (current) {
  document.getElementById('current-label').textContent = fill(words.current, { server: current.replace(/^https?:\/\//, '') })
  const back = document.getElementById('back')
  back.textContent = words.back
  back.href = current
  document.getElementById('current').hidden = false
}

const prefill = query.get('server')
if (prefill) input.value = prefill

function showError(text, detail) {
  error.textContent = text
  error.title = detail ?? ''
  input.setAttribute('aria-invalid', text ? 'true' : 'false')
}

let busy = false
form.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy) return
  busy = true
  showError('')
  submit.setAttribute('aria-busy', 'true')
  label.textContent = words.connecting
  let answer
  try {
    answer = await window.folioDesktopPage.connect(input.value)
  } catch (failure) {
    answer = { error: 'other', detail: failure.message }
  }
  busy = false
  submit.removeAttribute('aria-busy')
  label.textContent = words.connect
  // Connected: the window is on its way to the server.
  if (!answer?.error) return
  const text = words.errors[answer.error] ?? words.errors.other
  showError(fill(text, { detail: answer.detail ?? answer.error }), answer.detail)
  input.focus()
  input.select()
})
input.addEventListener('input', () => showError(''))

// The window's buttons (preload.cjs lends them).
for (const control of document.querySelectorAll('[data-action]')) {
  control.setAttribute('aria-label', words.window[control.dataset.action])
  control.addEventListener('click', () => window.folioDesktop?.window[control.dataset.action]())
}

if (prefill) submit.focus()
else input.focus()
