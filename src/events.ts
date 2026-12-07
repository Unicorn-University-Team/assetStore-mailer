import { HttpError } from './http';

// What Asset Store tells us about a report (POST /v1/events), with the people to e-mail already resolved
// (Asset Store's identity service knows the addresses; the mailer keeps no users of its own).
export const EVENT_TYPES = ['reportCreated', 'reportResolved', 'reportRejected'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const ROLES = ['author', 'owner', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface Recipient {
  userId: string;
  email: string;
  username: string;
  // author of the report, owner of the reported asset, or an admin
  role: Role;
}

export interface ReportEvent {
  type: EventType;
  report: { id: string; assetId: string | null; assetName: string; reason: string };
  // reportResolved only: the owner's account after the violation was added.
  assetOwner?: { status: string; confirmedViolations: number };
  recipients: Recipient[];
}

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
export function readEvent(body: unknown): ReportEvent {
  const raw = (body ?? {}) as Record<string, unknown>;
  const type = EVENT_TYPES.find((item) => item === raw.type);
  if (!type) throw new HttpError(400, `"type" must be one of: ${EVENT_TYPES.join(', ')}`);

  const report = (raw.report ?? {}) as Record<string, unknown>;
  const event: ReportEvent = {
    type,
    report: {
      id: uuid(report.id, 'report.id'),
      assetId: report.assetId === null || report.assetId === undefined ? null : uuid(report.assetId, 'report.assetId'),
      assetName: text(report.assetName, 'report.assetName', 100),
      reason: text(report.reason, 'report.reason', 40),
    },
    recipients: [],
  };

  if (type === 'reportResolved') {
    const owner = (raw.assetOwner ?? {}) as Record<string, unknown>;
    const confirmedViolations = owner.confirmedViolations;
    if (typeof confirmedViolations !== 'number' || !Number.isSafeInteger(confirmedViolations) || confirmedViolations < 0) {
      throw new HttpError(400, '"assetOwner.confirmedViolations" must be a whole number');
    }
    event.assetOwner = { status: text(owner.status, 'assetOwner.status', 20), confirmedViolations };
  }

  if (!Array.isArray(raw.recipients) || raw.recipients.length > MAX_RECIPIENTS) {
    throw new HttpError(400, `"recipients" must be a list of at most ${MAX_RECIPIENTS}`);
  }
  event.recipients = raw.recipients.map((item: unknown, index) => {
    const recipient = (item ?? {}) as Record<string, unknown>;
    const role = ROLES.find((value) => value === recipient.role);
    if (!role) throw new HttpError(400, `"recipients[${index}].role" must be one of: ${ROLES.join(', ')}`);
    return {
      userId: uuid(recipient.userId, `recipients[${index}].userId`),
      email: email(recipient.email, `recipients[${index}].email`),
      username: text(recipient.username, `recipients[${index}].username`, 50),
      role,
    };
  });
  return event;
}

// A retry of the same event (same report, same type) is stored only once.
export function eventKey(event: ReportEvent): string {
  return `${event.type}:${event.report.id}`;
}
