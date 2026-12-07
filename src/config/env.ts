import 'dotenv/config';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Environment variable ${name} is not set (see .env.example)`);
  return value;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT) || 3000,
  databaseUrl: required('DATABASE_URL'),
  // Asset Store sends it as "Authorization: Bearer <key>". Required: the service is reachable from the internet.
  apiKey: required('MAILER_API_KEY'),
  // SMTP server as a URL. Empty = e-mails are printed to the log instead of being sent.
  smtpUrl: process.env.SMTP_URL ?? '',
  mailFrom: process.env.MAIL_FROM || 'Asset Store <support@fellor-horo.org>',
  // Links in the e-mails point here.
  siteUrl: (process.env.SITE_URL || 'https://3-125-15-78.sslip.io').replace(/\/+$/, ''),
  // How often the worker looks for e-mails to send, in milliseconds.
  pollMs: Number(process.env.POLL_MS) || 5000,
};
