import { env } from './config/env';
import type { ReportEvent } from './events';
import { isDeliverable } from './deliverable';
import { lettersFor, render } from './letters';
import type { Mailer } from './mailer';
import { EmailModel, type NewEmail } from './models/email.model';

// The e-mails of one event: for every letter, the recipients with its role. One e-mail per user: an admin who
// reported the asset gets the author's letter only (letters come author first). Reserved addresses (demo accounts,
// see deliverable.ts) get none.
export function emailsFor(event: ReportEvent): NewEmail[] {
  const emails: NewEmail[] = [];
  const seen = new Set<string>();
  for (const letter of lettersFor(event, env.siteUrl)) {
    for (const user of event.recipients.filter((recipient) => recipient.role === letter.audience)) {
      if (seen.has(user.userId)) continue;
      seen.add(user.userId);
      if (!isDeliverable(user.email)) continue;
      emails.push({ userId: user.userId, toAddress: user.email, ...render(letter, user.username) });
    }
  }
  return emails;
}

// Sends the e-mails that are due. A failed one is retried later with a growing delay.
export async function sendEmails(mailer: Mailer, now = new Date()): Promise<void> {
  for (const email of await EmailModel.due(now)) {
    if (!(await EmailModel.claim(email, now))) continue;
    try {
      await mailer.send({ to: email.toAddress, subject: email.subject, text: email.text, html: email.html });
      await EmailModel.sent(email, now);
    } catch (error) {
      // The user id, not the address: logs should not collect e-mail addresses.
      console.error(`E-mail ${email.id} to user ${email.userId} failed (attempt ${email.attempts + 1}):`, error);
      await EmailModel.failed(email, error, now);
    }
  }
}

// Sends every env.pollMs, one round at a time. Returns a function that stops it and waits for the round in
// progress, so a stopped container does not cut off an e-mail between sending and saving "sent".
export function startWorker(mailer: Mailer): () => Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const round = async () => {
    try {
      await sendEmails(mailer);
    } catch (error) {
      // For example the database is down; the next round tries again.
      console.error('Mailer round failed:', error);
    }
    if (!stopped) timer = setTimeout(() => { running = round(); }, env.pollMs);
  };
  timer = setTimeout(() => { running = round(); }, 0);
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
