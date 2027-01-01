// The page the window shows when the server doesn't answer (window.mjs): it says why in words, and
// goes back to where it was going on Try again (or Enter), when the network comes back, and every
// 15 seconds. Change server… leaves this server for Connect (main.mjs).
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
    status: 'Tries again on its own when you’re back online.',
    window: { minimize: 'Minimize', toggleMaximize: 'Maximize', close: 'Close' },
    causes: {
      dns: '{host} can’t be found. Check the address and your network.',
      offline: 'This computer is offline.',
      timeout: '{host} didn’t answer in time.',
      refused: '{host} refused the connection.',
      cert: '{host}’s certificate isn’t trusted on this computer.',
      other: 'Check your network connection.',
    },
  },
  'zh-CN': {
    title: '无法连接 Folio',
    retry: '重试',
    trying: '正在重试…',
    change: '更换服务器…',
    status: '网络恢复后会自动重试。',
    window: { minimize: '最小化', toggleMaximize: '最大化', close: '关闭' },
    causes: {
      dns: '找不到 {host}。请检查地址和网络。',
      offline: '这台电脑没有联网。',
      timeout: '{host} 没有及时响应。',
      refused: '{host} 拒绝了连接。',
      cert: '这台电脑不信任 {host} 的证书。',
      other: '请检查网络连接。',
    },
  },
  ja: {
    title: 'Folio に接続できません',
    retry: '再試行',
    trying: '再試行しています…',
    change: 'サーバーを変更…',
    status: 'オンラインに戻ると自動で再試行します。',
    window: { minimize: '最小化', toggleMaximize: '最大化', close: '閉じる' },
    causes: {
      dns: '{host} が見つかりません。アドレスとネットワークを確認してください。',
      offline: 'このコンピューターはオフラインです。',
      timeout: '{host} から時間内に応答がありませんでした。',
      refused: '{host} に接続を拒否されました。',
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
  if (/CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_CLOSED/.test(code)) return 'refused'
  if (/CERT_/.test(code)) return 'cert'
  return 'other'
}

const language = navigator.language.toLowerCase()
const lang = language.startsWith('zh') ? 'zh-CN' : language.startsWith('ja') ? 'ja' : 'en'
const words = WORDS[lang]
document.documentElement.lang = lang
document.getElementById('title').textContent = words.title
const body = document.getElementById('body')
body.textContent = words.causes[cause(error)].replace('{host}', host || 'Folio')
if (error) body.title = error
document.getElementById('status').textContent = words.status
const button = document.getElementById('retry')
const label = document.getElementById('retry-label')
label.textContent = words.retry
const change = document.getElementById('change')
change.textContent = words.change

const retry = () => {
  if (!target) return
  button.setAttribute('aria-busy', 'true')
  label.textContent = words.trying
  location.replace(target)
}
button.addEventListener('click', retry)
change.addEventListener('click', () => void window.folioDesktop?.settings.changeServer())
// The window's buttons (preload.cjs lends them).
for (const control of document.querySelectorAll('[data-action]')) {
  control.setAttribute('aria-label', words.window[control.dataset.action])
  control.addEventListener('click', () => window.folioDesktop?.window[control.dataset.action]())
}
button.focus()
window.addEventListener('online', retry)
setInterval(() => { if (navigator.onLine) retry() }, 15000)
