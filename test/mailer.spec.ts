import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeMailer, resetDb, testEnv } from './helpers/db';

vi.mock('../src/config/env', async () => ({ env: (await import('./helpers/db.js')).testEnv }));
vi.mock('../src/db/prisma', async () => ({ prisma: (await import('./helpers/db.js')).db }));

import { app } from '../src/app';
import { isDeliverable } from '../src/deliverable';
import { smtpOptions } from '../src/mailer';
import { MAX_ATTEMPTS } from '../src/models/email.model';
import { sendEmails } from '../src/worker';

const author = { userId: randomUUID(), email: 'author@mail.cz', username: 'author', role: 'author' };
const owner = { userId: randomUUID(), email: 'owner@mail.cz', username: 'owner', role: 'owner' };
const admin = { userId: randomUUID(), email: 'admin@mail.cz', username: 'admin', role: 'admin' };

describe('assetStore-mailer', () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    url = `http://127.0.0.1:${address.port}`;
  });
  afterAll(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  beforeEach(resetDb);

  function event(type: string, extra: Record<string, unknown> = {}) {
    return {
      type,
      report: { id: randomUUID(), assetId: randomUUID(), assetName: 'Low-poly <b>tree</b>', reason: 'copyright' },
      recipients: [author, owner, admin],
      ...extra,
    };
  }

  function post(body: unknown, key = testEnv.apiKey) {
    return fetch(`${url}/v1/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
  }

  async function deliver(now = new Date()) {
    const { mailer, sent } = fakeMailer();
    await sendEmails(mailer, now);
    return sent;
  }

  it('M-01: a new report e-mails the author and the admins, escaped, with a link and the spam hint', async () => {
    const body = event('reportCreated');
    const response = await post(body);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ queued: true, emails: 2 });

    const sent = await deliver();
    expect(sent.map((email) => email.to).sort()).toEqual(['admin@mail.cz', 'author@mail.cz']);
    const toAuthor = sent.find((email) => email.to === author.email);
    expect(toAuthor?.subject).toBe('We received your report: Low-poly <b>tree</b>');
    expect(toAuthor?.text).toContain('Copyright infringement');
    expect(toAuthor?.text).toContain('Not spam');
    expect(toAuthor?.html).toContain('Low-poly &lt;b&gt;tree&lt;/b&gt;');
    expect(toAuthor?.html).not.toContain('<b>tree</b>');
    expect(sent.find((email) => email.to === admin.email)?.text)
      .toContain(`https://site.example.test/admin/reports/${body.report.id}`);
    expect(db.email.rows.every((row) => row.status === 'sent')).toBe(true);
  });

  it('M-02: the same event twice is stored and sent once', async () => {
    const body = event('reportCreated');
    await post(body);
    expect(await (await post(body)).json()).toEqual({ queued: false, emails: 0 });
    expect(await deliver()).toHaveLength(2);
    expect(await deliver()).toHaveLength(0);
  });

  it('M-03: an accepted report tells the owner the violation count, or that the account is suspended', async () => {
    await post(event('reportResolved', { assetOwner: { status: 'ACTIVE', confirmedViolations: 2 } }));
    let sent = await deliver();
    expect(sent.map((email) => email.to).sort()).toEqual(['author@mail.cz', 'owner@mail.cz']);
    expect(sent.find((email) => email.to === owner.email)?.text).toContain('2 of 5 confirmed violations');

    await post(event('reportResolved', { assetOwner: { status: 'SUSPENDED', confirmedViolations: 5 } }));
    sent = await deliver();
    expect(sent.find((email) => email.to === owner.email)?.text).toContain('your account has been suspended');
  });

  it('M-04: a rejected report e-mails author and owner; an admin who reported gets one e-mail', async () => {
    await post(event('reportRejected'));
    expect((await deliver()).map((email) => email.to)).toEqual([author.email, owner.email]);

    const adminAuthor = { ...admin, role: 'author' };
    await post(event('reportCreated', { recipients: [adminAuthor, admin] }));
    const sent = await deliver();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toContain('We received your report');
  });

  it('M-05: wrong key 401, bad body 400, unknown route 404', async () => {
    expect((await post(event('reportCreated'), 'wrong')).status).toBe(401);
    expect((await fetch(`${url}/v1/events`, { method: 'POST' })).status).toBe(401);
    expect((await post(event('reportDeleted'))).status).toBe(400);
    expect((await post(event('reportResolved'))).status).toBe(400); // assetOwner missing
    expect((await post(event('reportCreated', { recipients: [{ ...author, email: 'not-an-address' }] }))).status).toBe(400);
    expect((await post(event('reportCreated', { recipients: [{ ...author, role: 'boss' }] }))).status).toBe(400);
    expect((await post(event('reportCreated', { recipients: Array(101).fill(author) }))).status).toBe(400);
    expect((await post(event('reportCreated', { recipients: [{ ...author, email: `${'a@'.repeat(20_000)}x` }] }))).status).toBe(400);
    expect((await fetch(`${url}/nope`)).status).toBe(404);
    expect(db.event.rows).toHaveLength(0);
  });

  it('M-06: a refused e-mail is retried later and given up after the last attempt', async () => {
    await post(event('reportRejected', {recipients: [author]}));
    let now = new Date();
    const { mailer, sent, failNext } = fakeMailer();
    failNext(1);
    await sendEmails(mailer, now);
    expect(db.email.rows[0]).toMatchObject({ status: 'pending', attempts: 1, lastError: expect.stringContaining('421') });
    expect((db.email.rows[0]?.nextAttemptAt as Date).getTime()).toBe(now.getTime() + 60_000);
    await sendEmails(mailer, new Date(now.getTime() + 30_000)); // not due yet
    expect(sent).toHaveLength(0);
    now = db.email.rows[0]?.nextAttemptAt as Date;
    await sendEmails(mailer, now);
    expect(sent).toHaveLength(1);
    expect(db.email.rows[0]).toMatchObject({ status: 'sent', attempts: 2 });

    await post(event('reportRejected', {recipients: [author]}));
    failNext(100);
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const pending = db.email.rows.find((row) => row.status === 'pending');
      now = new Date(Math.max(now.getTime(), (pending?.nextAttemptAt as Date).getTime()));
      await sendEmails(mailer, now);
    }
    expect(db.email.rows[1]).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
  });

  it('M-07: two workers at the same time send each e-mail once', async () => {
    await post(event('reportCreated'));
    const now = new Date();
    const first = fakeMailer();
    const second = fakeMailer();
    await Promise.all([sendEmails(first.mailer, now), sendEmails(second.mailer, now)]);
    expect(first.sent.length + second.sent.length).toBe(2);
  });

  it('M-09: reserved addresses of demo accounts get no e-mail, the others still do', async () => {
    const demoAdmin = { userId: randomUUID(), email: 'demo_admin@demo.assetstore.test', username: 'demo_admin', role: 'admin' };
    const seedAdmin = { userId: randomUUID(), email: 'seed@mail.example.com', username: 'seed', role: 'admin' };
    const response = await post(event('reportCreated', { recipients: [author, admin, demoAdmin, seedAdmin] }));
    expect(await response.json()).toEqual({ queued: true, emails: 2 });
    expect((await deliver()).map((email) => email.to).sort()).toEqual(['admin@mail.cz', 'author@mail.cz']);

    for (const address of ['a@x.test', 'a@x.EXAMPLE', 'a@x.invalid', 'a@localhost', 'a@example.org', 'a@example.com.']) {
      expect(isDeliverable(address), address).toBe(false);
    }
    for (const address of ['a@gmail.com', 'a@email.cz', 'a@myexample.com', 'a@test.cz']) {
      expect(isDeliverable(address), address).toBe(true);
    }
  });

  it('M-10: a new user gets one welcome e-mail with a link to the site, also when identity sends it twice', async () => {
    const user = { userId: randomUUID(), email: 'new@mail.cz', username: 'new_<user>', role: 'user' };
    const body = { type: 'userRegistered', user: { id: user.userId }, recipients: [user] };
    expect(await (await post(body)).json()).toEqual({ queued: true, emails: 1 });
    expect(await (await post(body)).json()).toEqual({ queued: false, emails: 0 });

    const sent = await deliver();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'new@mail.cz', subject: 'Welcome on board!' });
    expect(sent[0]?.text).toContain('Hi new_<user>,');
    expect(sent[0]?.text).toContain(testEnv.siteUrl);
    expect(sent[0]?.html).toContain('new_&lt;user&gt;');
    expect((await post({ type: 'userRegistered', user: { id: 'x' }, recipients: [user] })).status).toBe(400);
  });

  it('M-11: a verification e-mail carries the token after "#"; every new link is a new e-mail', async () => {
    const user = { userId: randomUUID(), email: 'new@mail.cz', username: 'new', role: 'user' };
    const body = { type: 'emailVerification', verification: { id: randomUUID(), token: 'abc-DEF_123' }, recipients: [user] };
    expect(await (await post(body)).json()).toEqual({ queued: true, emails: 1 });
    expect(await (await post(body)).json()).toEqual({ queued: false, emails: 0 });
    const again = { ...body, verification: { id: randomUUID(), token: 'xyz' } };
    expect(await (await post(again)).json()).toEqual({ queued: true, emails: 1 });
    expect((await deliver())[0]?.text).toContain(`${testEnv.siteUrl}/verify-email#token=abc-DEF_123`);
    expect((await post({ ...body, verification: { id: randomUUID(), token: 'a b' } })).status).toBe(400);
  });

  it('M-08: SMTP_URL becomes nodemailer options with short timeouts; /health says how mail goes', async () => {
    expect(smtpOptions('smtps://AKIA123:a%2Bb%2Fc%3D@email-smtp.eu-central-1.amazonaws.com:465')).toMatchObject({
      host: 'email-smtp.eu-central-1.amazonaws.com', port: 465, secure: true,
      auth: { user: 'AKIA123', pass: 'a+b/c=' }, connectionTimeout: 10_000, socketTimeout: 30_000,
    });
    expect(smtpOptions('smtp://mail.example.test')).toMatchObject({ port: 587, secure: false, auth: undefined });
    expect(() => smtpOptions('http://mail.example.test')).toThrow('smtp://');
    expect(await (await fetch(`${url}/health`)).json())
      .toEqual({ service: 'mailer', status: 'ok', database: 'ok', mailer: 'log' });
  });
});
