import { useLocale } from '@folio/host'

// Quill's words. Answers from the model come in the language you write in.
const STRINGS = {
  en: {
    ask: 'Ask', page: 'This page', web: 'Web', tools: 'Tools',
    askPlaceholder: 'Ask about your workspace…', send: 'Ask', stop: 'Stop', newChat: 'New chat',
    askHint: 'I search and read your pages, the ones you can open, to answer. Pages I mention show below.',
    summarize: 'Summarise', quiz: 'Quiz me', related: 'Related pages',
    noPage: 'Open a page and I can read it with you.',
    pageOff: 'Reading pages is off in my settings.',
    webPlaceholder: 'Search the web…', search: 'Search', webHint: 'Only your search words go to the web, never your pages.',
    noWeb: 'Your AI gateway has no web search tool for your key.', webOff: 'Web search is off in my settings.',
    toolsHint: 'The MCP tools your AI gateway offers your key. Run one directly, no model involved.',
    run: 'Run', running: 'Running…', noTools: 'Your AI gateway has no MCP tools for your key.',
    connect: 'Connect Ask AI', notReady: 'I need an AI connection first. Connect Ask AI to your workspace gateway in Settings.',
    noGateway: 'This Folio has no MCP endpoint for its AI gateway, so web search and tools aren’t available here.',
    otherProvider: 'Ask AI is connected to another provider. Web search and tools need it connected to your workspace gateway.',
    signedOut: 'Sign in and I can help.', notAllowed: 'AI is not available for your account.',
    thinking: 'Thinking…', searching: 'Searching…', reading: 'Reading…',
    failed: 'That didn’t work: ', close: 'Close', next: 'Next question', again: 'Another quiz',
    score: (right, total) => `${right} of ${total} right.`,
    hello: name => `Hoo! I'm ${name}. Click me if you need me.`,
    sleepy: 'Zzz…', petted: 'Hoo hoo!',
  },
  zh: {
    ask: '提问', page: '本页', web: '网页', tools: '工具',
    askPlaceholder: '问问你的工作区…', send: '提问', stop: '停止', newChat: '新对话',
    askHint: '我会搜索并阅读你能打开的页面来回答。我提到的页面会显示在下方。',
    summarize: '总结', quiz: '考考我', related: '相关页面',
    noPage: '打开一个页面，我就能陪你一起读。', pageOff: '设置里关闭了阅读页面。',
    webPlaceholder: '搜索网页…', search: '搜索', webHint: '只有你的搜索词会发到网上，页面内容不会。',
    noWeb: '你的 AI 网关没有可用的网页搜索工具。', webOff: '设置里关闭了网页搜索。',
    toolsHint: '你的 AI 网关为你的密钥提供的 MCP 工具。可以直接运行，不经过模型。',
    run: '运行', running: '运行中…', noTools: '你的 AI 网关没有可用的 MCP 工具。',
    connect: '连接 Ask AI', notReady: '我需要先连上 AI。请在设置里把 Ask AI 连接到工作区网关。',
    noGateway: '此 Folio 没有为 AI 网关配置 MCP 端点，所以这里不能用网页搜索和工具。',
    otherProvider: 'Ask AI 连接的是其他服务商。网页搜索和工具需要它连接到工作区网关。',
    signedOut: '登录后我就能帮忙。', notAllowed: '你的账号不能使用 AI。',
    thinking: '思考中…', searching: '搜索中…', reading: '阅读中…',
    failed: '没成功：', close: '关闭', next: '下一题', again: '再来一组',
    score: (right, total) => `答对 ${right} / ${total} 题。`,
    hello: name => `咕！我是${name}。需要我就点我。`,
    sleepy: '呼…', petted: '咕咕！',
  },
  ja: {
    ask: '質問', page: 'このページ', web: 'ウェブ', tools: 'ツール',
    askPlaceholder: 'ワークスペースについて質問…', send: '質問', stop: '停止', newChat: '新しい会話',
    askHint: 'あなたが開けるページを検索して読み、答えます。触れたページは下に表示します。',
    summarize: '要約', quiz: 'クイズ', related: '関連ページ',
    noPage: 'ページを開けば一緒に読みます。', pageOff: '設定でページの読み取りがオフです。',
    webPlaceholder: 'ウェブを検索…', search: '検索', webHint: 'ウェブに送るのは検索語だけで、ページは送りません。',
    noWeb: 'AI ゲートウェイにウェブ検索ツールがありません。', webOff: '設定でウェブ検索がオフです。',
    toolsHint: 'AI ゲートウェイがあなたのキーに提供する MCP ツール。モデルを使わず直接実行できます。',
    run: '実行', running: '実行中…', noTools: 'AI ゲートウェイに MCP ツールがありません。',
    connect: 'Ask AI に接続', notReady: 'まず AI に接続してください。設定で Ask AI をワークスペースのゲートウェイに接続します。',
    noGateway: 'この Folio には AI ゲートウェイの MCP エンドポイントがないため、ウェブ検索とツールは使えません。',
    otherProvider: 'Ask AI は別のプロバイダーに接続されています。ウェブ検索とツールには、ワークスペースのゲートウェイへの接続が必要です。',
    signedOut: 'サインインすればお手伝いします。', notAllowed: 'このアカウントでは AI を使えません。',
    thinking: '考え中…', searching: '検索中…', reading: '読んでいます…',
    failed: 'うまくいきませんでした：', close: '閉じる', next: '次の問題', again: 'もう一度',
    score: (right, total) => `${total} 問中 ${right} 問正解。`,
    hello: name => `ホー！${name}です。用があればクリックしてね。`,
    sleepy: 'すやすや…', petted: 'ホーホー！',
  },
}

export const languageOf = locale => locale.startsWith('zh') ? 'zh' : locale.startsWith('ja') ? 'ja' : 'en'
const NAMES = { en: 'English', zh: 'Simplified Chinese', ja: 'Japanese' }

/** Quill's strings for the interface language, and that language's name for the model. */
export function useStrings() {
  const language = languageOf(useLocale())
  return { t: STRINGS[language], language: NAMES[language] }
}
