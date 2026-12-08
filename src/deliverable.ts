// Addresses that can never receive mail: reserved names from RFC 2606 / RFC 6761 (.test, .example, .invalid,
// .localhost, example.com/.net/.org) and .local. Demo and seed accounts of Asset Store use them. Sending there only
// bounces, and bounces count against the reputation of our SES account, so such e-mails are not created at all.
const RESERVED_TLDS = new Set(['test', 'example', 'invalid', 'localhost', 'local']);
const RESERVED_DOMAINS = ['example.com', 'example.net', 'example.org'];

export function isDeliverable(address: string): boolean {
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase().replace(/\.$/, '');
  const tld = domain.slice(domain.lastIndexOf('.') + 1);
  if (RESERVED_TLDS.has(tld)) return false;
  return !RESERVED_DOMAINS.some((reserved) => domain === reserved || domain.endsWith(`.${reserved}`));
}
