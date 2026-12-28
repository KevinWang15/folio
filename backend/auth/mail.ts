import type { Locale } from '#shared/locale.ts'
import { createTransport } from 'nodemailer'
import { z } from 'zod'

export interface SignupMessage {
  to: string
  subject: string
  text: string
  html: string
}

export type SignupMailer = (message: SignupMessage) => Promise<void>

export const emailAddress = z.email().max(200)

const verificationCopy = {
  en: {
    subject: 'Verify your email to join Folio', welcome: 'Welcome to Folio', action: 'Verify email',
    info: 'Choose a username and password to create your private Markdown workspace.',
    note: 'This link works once and expires in 24 hours. If you didn’t request it, you can ignore this email.',
  },
  'zh-CN': {
    subject: '验证邮箱，加入 Folio', welcome: '欢迎使用 Folio', action: '验证邮箱',
    info: '设置用户名和密码，创建你的私人 Markdown 工作区。',
    note: '此链接仅可使用一次，24 小时后失效。如果你没有申请注册，请忽略此邮件。',
  },
  ja: {
    subject: 'Folio のメールアドレス確認', welcome: 'Folio へようこそ', action: 'メールアドレスを確認',
    info: 'ユーザー名とパスワードを設定して、自分専用の Markdown ワークスペースを作成しましょう。',
    note: 'リンクは 1 回のみ使用でき、24 時間後に無効になります。心当たりがない場合は、このメールを無視してください。',
  },
} satisfies Record<Locale, Record<string, string>>

export function signupMessage(to: string, site: string, token: string, locale: Locale = 'en'): SignupMessage {
  // Fragments stay out of proxy logs. Fetching the page cannot consume a link.
  const link = `${site}/signup#${token}`
  const { subject, welcome, action, info, note } = verificationCopy[locale]
  return {
    to, subject,
    text: `${info}\n\n${action}: ${link}\n\n${note}`,
    html: `<div lang="${locale}" style="font:16px/1.6 system-ui,sans-serif;color:#17253b;max-width:520px;margin:auto">
      <h1 style="font-size:24px">${welcome}</h1><p>${info}</p>
      <p><a href="${link}" style="display:inline-block;background:#2563eb;color:white;padding:10px 18px;border-radius:8px;text-decoration:none">${action}</a></p>
      <p>${note}</p><p style="font-size:13px;word-break:break-all">${link}</p></div>`,
  }
}

export function readSignupMailer(site: string, env: NodeJS.ProcessEnv = process.env): SignupMailer | undefined {
  if (env.FOLIO_SIGNUP_ENABLED !== 'true') return undefined
  if (env.NODE_ENV === 'production' && !site.startsWith('https://')) {
    throw new Error('Public sign-up requires an HTTPS site URL in production')
  }
  const from = env.FOLIO_EMAIL_FROM?.trim()
  if (!from || !emailAddress.safeParse(from).success) throw new Error('Set FOLIO_EMAIL_FROM to a valid sender address')

  if (env.FOLIO_EMAIL === 'engagelab') {
    const user = env.ENGAGE_LAB_USERNAME?.trim()
    const key = env.ENGAGE_LAB_API_KEY?.trim()
    if (!user || !key) throw new Error('EngageLab requires ENGAGE_LAB_USERNAME and ENGAGE_LAB_API_KEY')
    const authorization = 'Basic ' + Buffer.from(`${user}:${key}`).toString('base64')
    return async ({ to, subject, text, html }) => {
      const response = await fetch('https://email.api.engagelab.cc/v1/mail/send', {
        method: 'POST',
        signal: AbortSignal.timeout(15_000),
        redirect: 'error',
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [to], body: { subject, content: { text, html } } }),
      })
      await response.body?.cancel()
      if (!response.ok) throw new Error('EngageLab rejected mail')
    }
  }

  if (env.FOLIO_EMAIL !== 'smtp') throw new Error('Set FOLIO_EMAIL to smtp or engagelab')
  const host = env.FOLIO_SMTP_HOST?.trim()
  if (!host) throw new Error('Set FOLIO_SMTP_HOST')
  const security = env.FOLIO_SMTP_SECURITY || (env.FOLIO_SMTP_PORT === '465' ? 'tls' : 'starttls')
  if (!['tls', 'starttls', 'none'].includes(security)) throw new Error('FOLIO_SMTP_SECURITY must be tls, starttls or none')
  const port = Number(env.FOLIO_SMTP_PORT || (security === 'tls' ? 465 : security === 'starttls' ? 587 : 25))
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid FOLIO_SMTP_PORT')
  const user = env.FOLIO_SMTP_USERNAME?.trim()
  const pass = env.FOLIO_SMTP_PASSWORD
  if (Boolean(user) !== Boolean(pass)) throw new Error('Set both SMTP credentials or neither')
  if (security === 'none' && (user || env.NODE_ENV === 'production')) throw new Error('SMTP requires TLS in production or with credentials')
  const transport = createTransport({
    host, port,
    secure: security === 'tls',
    requireTLS: security === 'starttls',
    ignoreTLS: security === 'none',
    ...(user && pass && { auth: { user, pass } }),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  })
  return async message => { await transport.sendMail({ from, ...message }) }
}
