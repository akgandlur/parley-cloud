import { mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export type Mail = { to: string; subject: string; text: string };
export type Mailer = (mail: Mail) => Promise<void>;
export type MailSettings = {
  PARLEY_MAIL?: string;
  PARLEY_MAIL_KEY?: string;
  PARLEY_MAIL_FROM?: string;
  PARLEY_MAIL_API?: string;
};

async function post(what: string, url: string, key: string, body: object) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`${what} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

// Undefined when this server has no way to send mail.
export function mailerFrom(env: MailSettings, origin: string, dataDir: string): Mailer | undefined {
  const kind = env.PARLEY_MAIL;
  if (!kind) {
    if (!origin.startsWith('http://127.0.0.1')) return undefined;
    const outbox = join(dataDir, 'outbox');
    return async (mail) => {
      mkdirSync(outbox, { recursive: true });
      writeFileSync(join(outbox, `${Date.now()}-${randomBytes(4).toString('hex')}.json`), JSON.stringify(mail, null, 2) + '\n');
    };
  }
  const key = env.PARLEY_MAIL_KEY;
  const from = env.PARLEY_MAIL_FROM;
  if (!key || !from) throw new Error(`PARLEY_MAIL is ${kind}, so PARLEY_MAIL_KEY and PARLEY_MAIL_FROM have to be set too`);
  const api = env.PARLEY_MAIL_API?.replace(/\/$/, '');
  if (kind === 'resend') {
    return (mail) => post('Resend', `${api ?? 'https://api.resend.com'}/emails`, key, { from, to: mail.to, subject: mail.subject, text: mail.text });
  }
  if (kind === 'agentmail') {
    const url = `${api ?? 'https://api.agentmail.to'}/v0/inboxes/${encodeURIComponent(from)}/messages/send`;
    return (mail) => post('AgentMail', url, key, { to: mail.to, subject: mail.subject, text: mail.text });
  }
  throw new Error(`PARLEY_MAIL is ${kind}; it has to be resend or agentmail`);
}
