import { randomUUID } from 'node:crypto';
import { prisma } from '../db/prisma';
import { eventKey, type ReportEvent } from '../events';
import type { Email } from '../generated/prisma/client';
import type { RenderedEmail } from '../letters';

// Retries: 1 min, 5 min, 15 min, 1 h, 3 h, 6 h; after the last one the e-mail is "failed".
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000, 6 * 60 * 60_000];
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
// How many e-mails one round of the worker takes.
const BATCH = 20;
// A claimed e-mail is not due again for this long, so a second mailer (a rolling deploy) does not send it too.
// If the process dies between sending and saving "sent", the e-mail goes again after this time.
const CLAIM_MS = 10 * 60_000;

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 500);
}

export interface NewEmail extends RenderedEmail {
  userId: string;
  toAddress: string;
}

export const EventModel = {
  // Stores the event and its e-mails, both or nothing. The same report and type again -> false, nothing stored.
  async add(event: ReportEvent, emails: NewEmail[], now: Date): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const id = randomUUID();
      const { count } = await tx.event.createMany({
        data: [{ id, type: event.type, key: eventKey(event), payload: event as object }],
        skipDuplicates: true,
      });
      if (count === 0) return false;
      await tx.email.createMany({ data: emails.map((email) => ({ ...email, eventId: id, nextAttemptAt: now })) });
      return true;
    });
  },
};

export const EmailModel = {
  async due(now: Date): Promise<Email[]> {
    return prisma.email.findMany({
      where: { status: 'pending', nextAttemptAt: { lte: now } },
      orderBy: { createdAt: 'asc' },
      take: BATCH,
    });
  },

  // Takes the e-mail for this round: true only for the one worker that moved its time on first.
  async claim(email: Email, now: Date): Promise<boolean> {
    const { count } = await prisma.email.updateMany({
      where: { id: email.id, status: 'pending', nextAttemptAt: email.nextAttemptAt },
      data: { nextAttemptAt: new Date(now.getTime() + CLAIM_MS) },
    });
    return count === 1;
  },

  async sent(email: Email, now: Date): Promise<void> {
    await prisma.email.update({
      where: { id: email.id },
      data: { status: 'sent', sentAt: now, attempts: email.attempts + 1, lastError: null },
    });
  },

  // Try again later, or give up after MAX_ATTEMPTS.
  async failed(email: Email, error: unknown, now: Date): Promise<void> {
    const attempts = email.attempts + 1;
    const delay = RETRY_DELAYS_MS[attempts - 1];
    await prisma.email.update({
      where: { id: email.id },
      data: delay === undefined
        ? { status: 'failed', attempts, lastError: errorText(error) }
        : { attempts, lastError: errorText(error), nextAttemptAt: new Date(now.getTime() + delay) },
    });
  },
};
