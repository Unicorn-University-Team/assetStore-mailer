import nodemailer from 'nodemailer';
import { env } from './config/env';

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  // 'smtp' sends for real, 'log' only prints (no SMTP_URL set).
  kind: 'smtp' | 'log';
  send(email: OutgoingEmail): Promise<void>;
}

// SMTP when SMTP_URL is set, otherwise the e-mails only go to the log, so the whole flow works locally too.
export function createMailer(): Mailer {
  if (!env.smtpUrl) {
    // In production only the subject: logs should not collect addresses and letters.
    const full = env.nodeEnv !== 'production';
    if (!full) console.warn('SMTP_URL is empty: e-mails are NOT sent, only their subjects are logged');
    return {
      kind: 'log',
      async send(email) {
        console.log(full
          ? `[mail not sent, SMTP_URL is empty] to=${email.to} subject="${email.subject}"\n${email.text}`
          : `[mail not sent, SMTP_URL is empty] subject="${email.subject}"`);
      },
    };
  }
  // Short timeouts: a mail server that does not answer must not hold up the worker for minutes per e-mail
  // (nodemailer's defaults are 2 min to connect and 10 min of silence).
  const transport = nodemailer.createTransport(smtpOptions(env.smtpUrl));
  return {
    kind: 'smtp',
    async send(email) {
      await transport.sendMail({ from: env.mailFrom, ...email });
    },
  };
}

// SMTP_URL (smtp://… with STARTTLS or smtps://… with TLS, user and password URL-encoded) -> nodemailer options.
export function smtpOptions(smtpUrl: string) {
  const url = new URL(smtpUrl);
  const secure = url.protocol === 'smtps:';
  if (!secure && url.protocol !== 'smtp:') throw new Error('SMTP_URL must start with smtp:// or smtps://');
  return {
    host: url.hostname,
    port: Number(url.port) || (secure ? 465 : 587),
    secure,
    auth: url.username ? { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  };
}
