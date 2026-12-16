import { HttpError } from './http';

// What Asset Store tells us (POST /v1/events): a report changed, or a new user registered. The people to e-mail come
// already resolved (Asset Store's identity service knows the addresses; the mailer keeps no users of its own).
export const REPORT_EVENT_TYPES = ['reportCreated', 'reportResolved', 'reportRejected'] as const;
export const EVENT_TYPES = [...REPORT_EVENT_TYPES, 'userRegistered', 'emailVerification'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const ROLES = ['author', 'owner', 'admin', 'user'] as const;
export type Role = (typeof ROLES)[number];

export interface Recipient {
  userId: string;
  email: string;
  username: string;
  // author of the report, owner of the reported asset, an admin; or the new user (userRegistered)
  role: Role;
}

export interface ReportEvent {
  type: (typeof REPORT_EVENT_TYPES)[number];
  report: { id: string; assetId: string | null; assetName: string; reason: string };
  // reportResolved only: the owner's account after the violation was added.
  assetOwner?: { status: string; confirmedViolations: number };
  recipients: Recipient[];
}

// Sent by identity right after a registration: a welcome e-mail to the new user.
export interface WelcomeEvent {
  type: 'userRegistered';
  user: { id: string };
  recipients: Recipient[];
}

// Sent by identity to prove that the address belongs to the new user. One id per sent link, so a resend is new mail.
export interface VerificationEvent {
  type: 'emailVerification';
  verification: { id: string; token: string };
  recipients: Recipient[];
}

export type MailEvent = ReportEvent | WelcomeEvent | VerificationEvent;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Simple on purpose (no backtracking); the length is checked before it runs.
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const MAX_RECIPIENTS = 100;

function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new HttpError(400, `"${field}" must be a uuid`);
  return value.toLowerCase();
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw new HttpError(400, `"${field}" must be a text of 1 to ${max} characters`);
  }
  return value;
}

function email(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > 254 || !EMAIL.test(value)) {
    throw new HttpError(400, `"${field}" must be an e-mail address`);
  }
  return value;
}

// Checks the body of POST /v1/events and keeps only the known fields.
export function readEvent(body: unknown): MailEvent {
  const raw = (body ?? {}) as Record<string, unknown>;
  const type = EVENT_TYPES.find((item) => item === raw.type);
  if (!type) throw new HttpError(400, `"type" must be one of: ${EVENT_TYPES.join(', ')}`);
  const recipients = readRecipients(raw.recipients);

  if (type === 'userRegistered') {
    const user = (raw.user ?? {}) as Record<string, unknown>;
    return { type, user: { id: uuid(user.id, 'user.id') }, recipients };
  }

  if (type === 'emailVerification') {
    const verification = (raw.verification ?? {}) as Record<string, unknown>;
    const token = text(verification.token, 'verification.token', 100);
    if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new HttpError(400, '"verification.token" must be base64url');
    return { type, verification: { id: uuid(verification.id, 'verification.id'), token }, recipients };
  }

  const report = (raw.report ?? {}) as Record<string, unknown>;
  const event: ReportEvent = {
    type,
    report: {
      id: uuid(report.id, 'report.id'),
      assetId: report.assetId === null || report.assetId === undefined ? null : uuid(report.assetId, 'report.assetId'),
      assetName: text(report.assetName, 'report.assetName', 100),
      reason: text(report.reason, 'report.reason', 40),
    },
    recipients,
  };

  if (type === 'reportResolved') {
    const owner = (raw.assetOwner ?? {}) as Record<string, unknown>;
    const confirmedViolations = owner.confirmedViolations;
    if (typeof confirmedViolations !== 'number' || !Number.isSafeInteger(confirmedViolations) || confirmedViolations < 0) {
      throw new HttpError(400, '"assetOwner.confirmedViolations" must be a whole number');
    }
    event.assetOwner = { status: text(owner.status, 'assetOwner.status', 20), confirmedViolations };
  }
  return event;
}

function readRecipients(value: unknown): Recipient[] {
  if (!Array.isArray(value) || value.length > MAX_RECIPIENTS) {
    throw new HttpError(400, `"recipients" must be a list of at most ${MAX_RECIPIENTS}`);
  }
  return value.map((item: unknown, index) => {
    const recipient = (item ?? {}) as Record<string, unknown>;
    const role = ROLES.find((role) => role === recipient.role);
    if (!role) throw new HttpError(400, `"recipients[${index}].role" must be one of: ${ROLES.join(', ')}`);
    return {
      userId: uuid(recipient.userId, `recipients[${index}].userId`),
      email: email(recipient.email, `recipients[${index}].email`),
      username: text(recipient.username, `recipients[${index}].username`, 50),
      role,
    };
  });
}

// A retry of the same event (same report and type, or the same new user) is stored only once.
export function eventKey(event: MailEvent): string {
  if (event.type === 'userRegistered') return `${event.type}:${event.user.id}`;
  if (event.type === 'emailVerification') return `${event.type}:${event.verification.id}`;
  return `${event.type}:${event.report.id}`;
}
