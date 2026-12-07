import express from 'express';
import { env } from './config/env';
import { prisma } from './db/prisma';
import { readEvent } from './events';
import { errorHandler, notFound, requireApiKey } from './http';
import { EventModel } from './models/email.model';
import { emailsFor } from './worker';

export const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

// Kubernetes probes. mailer: smtp = e-mails are sent, log = SMTP_URL is empty and they only go to the log.
app.get('/health', async (_req, res) => {
  const mailer = env.smtpUrl ? 'smtp' : 'log';
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ service: 'mailer', status: 'ok', database: 'ok', mailer });
  } catch (error) {
    console.error(error);
    res.status(503).json({ service: 'mailer', status: 'error', database: 'error', mailer });
  }
});

// POST /v1/events { type, report, assetOwner?, recipients } -> 202 { queued, emails }.
// queued false = the same event was already stored (Asset Store retried). The worker sends the e-mails.
app.post('/v1/events', requireApiKey(env.apiKey), async (req, res) => {
  const event = readEvent(req.body);
  const emails = emailsFor(event);
  const queued = await EventModel.add(event, emails, new Date());
  res.status(202).json({ queued, emails: queued ? emails.length : 0 });
});

app.use(notFound);
app.use(errorHandler);
