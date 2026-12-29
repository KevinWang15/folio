import { createTransport } from 'nodemailer'
import { z } from 'zod'

export interface MailMessage {
  to: string
  subject: string
  text: string
  html: string
}

/** Sends one message. Folio sends sign-up links and document invitations. */
export type Mailer = (message: MailMessage) => Promise<void>

export const emailAddress = z.email().max(200)

export type MailConfig =
  | { provider: 'engagelab'; from: string; username: string; apiKey: string }
  | {
      provider: 'smtp'
      from: string
      host: string
      port: number
      security: 'tls' | 'starttls' | 'none'
      credentials?: { user: string; pass: string }
    }

export function createMailer(config: MailConfig): Mailer {
  const { from } = config
  if (config.provider === 'engagelab') {
    const authorization = 'Basic ' + Buffer.from(`${config.username}:${config.apiKey}`).toString('base64')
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
  const { host, port, security, credentials } = config
  const transport = createTransport({
    host, port,
    secure: security === 'tls',
    requireTLS: security === 'starttls',
    ignoreTLS: security === 'none',
    ...(credentials && { auth: credentials }),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  })
  return async message => { await transport.sendMail({ from, ...message }) }
}
