import type { MailEvent } from './events';

// Who gets a letter (role of a recipient): the author of the report, the owner of the reported asset, an admin, or
// the new user of a welcome letter.
export type Audience = 'author' | 'owner' | 'admin' | 'user';

export interface Letter {
  audience: Audience;
  subject: string;
  // Paragraphs of plain text; html is made from the same text.
  paragraphs: string[];
  link: { label: string; url: string } | null;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

// Same labels as REPORT_REASONS in frontend/src/api/reports.ts.
const REASON_LABELS: Record<string, string> = {
  inappropriateContent: 'Inappropriate content',
  copyright: 'Copyright infringement',
  spam: 'Spam or misleading',
  brokenFile: 'Broken or harmful file',
  other: 'Something else',
};

// identity suspends an account at this many confirmed violations (MAX_CONFIRMED_VIOLATIONS in its user.model.ts).
export const SUSPEND_AT = 5;

function reasonLabel(reason: string): string {
  return REASON_LABELS[reason] ?? reason;
}

// The letters one event makes, one per role. Asset Store sends the recipients with their roles.
export function lettersFor(event: MailEvent, siteUrl: string): Letter[] {
  if (event.type === 'userRegistered') {
    return [
      {
        audience: 'user',
        subject: 'Welcome on board!',
        paragraphs: [
          'Welcome to Asset Store, your account is ready.',
          'Browse the catalogue for 2D, 3D and sound assets, download what you need and leave a review. Have something of your own? Publish it and share it with everyone.',
          'If you did not create this account, you can ignore this e-mail.',
        ],
        link: { label: 'Open Asset Store', url: siteUrl },
      },
    ];
  }
  if (event.type === 'emailVerification') {
    return [
      {
        audience: 'user',
        subject: 'Confirm your e-mail',
        paragraphs: [
          'Confirm your e-mail address to finish creating your Asset Store account. The link works once, for 24 hours.',
          'If you did not create this account, you can ignore this e-mail.',
        ],
        // The token is after "#", so it never reaches a server in a URL.
        link: { label: 'Confirm e-mail', url: `${siteUrl}/verify-email#token=${event.verification.token}` },
      },
    ];
  }
  const { report } = event;
  const asset = `“${report.assetName}”`;
  const reason = reasonLabel(report.reason);
  const assetLink = report.assetId ? { label: 'Open the asset', url: `${siteUrl}/assets/${report.assetId}` } : null;

  switch (event.type) {
    case 'reportCreated':
      return [
        {
          audience: 'author',
          subject: `We received your report: ${report.assetName}`,
          paragraphs: [
            `Thank you for reporting ${asset} (${reason}).`,
            'An admin will review it. We will e-mail you again when it is decided.',
          ],
          link: assetLink,
        },
        {
          audience: 'admin',
          subject: `New report: ${report.assetName}`,
          paragraphs: [`${asset} was reported for: ${reason}.`, 'It is waiting for your decision.'],
          link: { label: 'Review the report', url: `${siteUrl}/admin/reports/${report.id}` },
        },
      ];

    case 'reportResolved': {
      const owner = event.assetOwner;
      const ownerParagraphs = [
        `Your asset ${asset} was reported for: ${reason}. An admin reviewed the report and confirmed the violation.`,
      ];
      if (owner) {
        ownerParagraphs.push(
          owner.status === 'SUSPENDED'
            ? `You now have ${owner.confirmedViolations} confirmed violations, so your account has been suspended.`
            : `You now have ${owner.confirmedViolations} of ${SUSPEND_AT} confirmed violations. At ${SUSPEND_AT} the account is suspended.`,
        );
      }
      return [
        {
          audience: 'author',
          subject: `Your report was accepted: ${report.assetName}`,
          paragraphs: [`Thank you. An admin reviewed your report of ${asset} (${reason}) and accepted it.`],
          link: null,
        },
        {
          audience: 'owner',
          subject: `A report on your asset was accepted: ${report.assetName}`,
          paragraphs: ownerParagraphs,
          link: assetLink,
        },
      ];
    }

    case 'reportRejected':
      return [
        {
          audience: 'author',
          subject: `Your report was reviewed: ${report.assetName}`,
          paragraphs: [
            `An admin reviewed your report of ${asset} (${reason}) and found no violation, so the asset stays.`,
            'Thank you for helping us keep Asset Store safe.',
          ],
          link: assetLink,
        },
       {
          audience: 'owner',
          subject: `A report on your asset was rejected: ${report.assetName}`,
          paragraphs: [
            `Your asset ${asset} was reported for: ${reason}.`,
            `An admin reviewed the report and rejected it. Your asset remains available on Asset Store.`
          ],
          link: assetLink,
        }
      ];
  }
}

// Our sender has no reputation yet, so mail can land in spam; every letter asks to fix that once.
const FOOTER = 'This is an automatic message from Asset Store. If you found it in spam, please mark it as "Not spam" so the next ones arrive in your inbox.';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function render(letter: Letter, username: string): RenderedEmail {
  const greeting = `Hi ${username},`;
  const text = [
    greeting,
    ...letter.paragraphs,
    ...(letter.link ? [`${letter.link.label}: ${letter.link.url}`] : []),
    '--',
    FOOTER,
  ].join('\n\n');

  const paragraph = (value: string) => `<p style="margin:0 0 16px">${escapeHtml(value)}</p>`;
  const html = [
    '<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.5;color:#1f2328;max-width:560px">',
    paragraph(greeting),
    ...letter.paragraphs.map(paragraph),
    letter.link
      ? `<p style="margin:0 0 24px"><a href="${escapeHtml(letter.link.url)}" style="color:#0969da">${escapeHtml(letter.link.label)}</a></p>`
      : '',
    `<p style="margin:0;font-size:12px;color:#59636e">${escapeHtml(FOOTER)}</p>`,
    '</div>',
  ].join('');

  return { subject: letter.subject, text, html };
}
