// The page the window shows when the server doesn't answer (window.mjs): it says why in words, with
// Chromium's error below for whoever needs it, and goes back to where it was going on Try again (or
// Enter), when the network comes back, and every 15 seconds. Change server… leaves this server for
// Connect (main.mjs).
const query = new URLSearchParams(location.search)
const target = query.get('url')
const error = query.get('error') || ''
const host = (() => {
  try {
    return new URL(target).host
  } catch {
    return ''
  }
})()

const WORDS = {
  en: {
    title: 'Can’t reach Folio',
    retry: 'Try again',
    trying: 'Trying…',
    change: 'Change server…',
    status: 'Tries again every 15 seconds, and as soon as you’re back online.',
    window: { minimize: 'Minimize', toggleMaximize: 'Maximize', close: 'Close' },
    causes: {
      dns: '{host} can’t be found. Check the address and your network.',
      offline: 'This computer is offline. Folio opens again once it’s connected.',
      timeout: '{host} didn’t answer in time. It may be busy or restarting.',
      refused: '{host} refused the connection. Folio may be down or restarting.',
      cert: '{host}’s certificate isn’t trusted on this computer.',
      other: 'Check your network connection.',
    },
  },
  'zh-CN': {
    title: '无法连接 Folio',
    retry: '重试',
    trying: '正在重试…',
    change: '更换服务器…',
    status: '每 15 秒自动重试，网络恢复后会立即重试。',
    window: { minimize: '最小化', toggleMaximize: '最大化', close: '关闭' },
    causes: {
      dns: '找不到 {host}。请检查地址和网络。',
      offline: '这台电脑没有联网。联网后 Folio 会重新打开。',
      timeout: '{host} 没有及时响应，可能正忙或正在重启。',
      refused: '{host} 拒绝了连接，Folio 可能已停止或正在重启。',
      cert: '这台电脑不信任 {host} 的证书。',
      other: '请检查网络连接。',
    },
  },
  ja: {
    title: 'Folio に接続できません',
    retry: '再試行',
    trying: '再試行しています…',
    change: 'サーバーを変更…',
    status: '15 秒ごとに、またオンラインに戻るとすぐに再試行します。',
    window: { minimize: '最小化', toggleMaximize: '最大化', close: '閉じる' },
    causes: {
      dns: '{host} が見つかりません。アドレスとネットワークを確認してください。',
      offline: 'このコンピューターはオフラインです。接続すると Folio がまた開きます。',
      timeout: '{host} から時間内に応答がありませんでした。混雑しているか再起動中かもしれません。',
      refused: '{host} に接続を拒否されました。Folio が停止しているか再起動中かもしれません。',
      cert: '{host} の証明書はこのコンピューターで信頼されていません。',
      other: 'ネットワーク接続を確認してください。',
    },
  },
}

/** Chromium's error (net::ERR_…) as one of the causes above. */
function cause(code) {
  if (/NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED/.test(code)) return 'dns'
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED|ADDRESS_UNREACHABLE/.test(code)) return 'offline'
  if (/TIMED_OUT/.test(code)) return 'timeout'
  if (/CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_CLOSED|EMPTY_RESPONSE/.test(code)) return 'refused'
  if (/CERT_/.test(code)) return 'cert'
  return 'other'
}

const language = navigator.language.toLowerCase()
const lang = language.startsWith('zh') ? 'zh-CN' : language.startsWith('ja') ? 'ja' : 'en'
const words = WORDS[lang]
const $ = id => document.getElementById(id)
document.documentElement.lang = lang
$('title').textContent = words.title
$('body').textContent = words.causes[cause(error)].replace('{host}', host || 'Folio')
$('status').textContent = words.status
if (error) {
  $('detail').textContent = error
  $('detail').hidden = false
}
const button = $('retry')
const label = $('retry-label')
label.textContent = words.retry
const change = $('change')
change.textContent = words.change

const retry = () => {
  if (!target) return
  button.setAttribute('aria-busy', 'true')
  button.disabled = true
  label.textContent = words.trying
  location.replace(target)
}
button.addEventListener('click', retry)
change.addEventListener('click', () => void window.folioDesktop?.settings.changeServer())
// The window's buttons (preload.cjs lends them).
for (const control of document.querySelectorAll('[data-action]')) {
  control.setAttribute('aria-label', words.window[control.dataset.action])
  control.title = words.window[control.dataset.action]
  control.addEventListener('click', () => window.folioDesktop?.window[control.dataset.action]())
}
button.focus()
window.addEventListener('online', retry)
setInterval(() => { if (navigator.onLine) retry() }, 15000)
