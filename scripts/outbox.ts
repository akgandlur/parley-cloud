// A local cloud (no PARLEY_MAIL, an http://127.0.0.1 origin) writes its mail
// to <data dir>/outbox/ instead of sending it.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Mail } from '../src/mail';

export function lastMail(outbox: string, to: string): Mail {
  const all = existsSync(outbox) ? readdirSync(outbox).sort() : [];
  const mail = all.map((f) => JSON.parse(readFileSync(join(outbox, f), 'utf8')) as Mail).filter((m) => m.to === to).at(-1);
  if (!mail) throw new Error(`no mail to ${to} in ${outbox}`);
  return mail;
}

export function linkIn(text: string): string {
  const link = /https?:\/\/\S+\/signin\/[\w-]+/.exec(text)?.[0];
  if (!link) throw new Error('this mail carries no sign-in link');
  return link;
}

export async function signInByMail(origin: string, outbox: string, email: string): Promise<string> {
  const form = { origin, 'content-type': 'application/x-www-form-urlencoded' };
  const asked = await fetch(`${origin}/login`, { method: 'POST', headers: form, body: new URLSearchParams({ email }) });
  if (asked.status !== 200) throw new Error(`asking for a sign-in link answered ${asked.status}`);
  const done = await fetch(linkIn(lastMail(outbox, email).text), { method: 'POST', redirect: 'manual', headers: form });
  const cookie = done.headers.get('set-cookie')?.split(';')[0];
  if (done.status !== 303 || !cookie) throw new Error(`the sign-in link answered ${done.status}`);
  return cookie;
}
