import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeAttestation } from '../../parley/src/attest';
import { newIdentity, type Identity } from '../../parley/src/crypto';
import { writeJson } from '../../parley/src/home';
import { mailerFrom, type MailSettings } from './mail';
import { openDb, type Db, type Machine, type Name, type Network, type NetworkInvite, type SecretRequest, type User } from './db';
import { landingPage, MEDIA } from './landing';
import { APP_CSS, APP_JS, CSS_PATH, joinPage, layout, linkPage, message, namesPage, renameMachinePage, networkPage, networksPage, secretPage, signInCode, signInForm, type Live, type Member, type Talk } from './pages';
import { addressOf, sha256, verifyText } from './verify';
import INSTALL_PS1 from '../../parley/join/install.ps1' with { type: 'text' };
import INSTALL_SH from '../../parley/join/install.sh' with { type: 'text' };
import SKILL from '../../parley/join/skill.md' with { type: 'text' };
import APPLE_ICON from './assets/apple-touch-icon.png' with { type: 'file' };
import ICON_48 from './assets/icon-48.png' with { type: 'file' };
import ICON_512 from './assets/icon-512.png' with { type: 'file' };
import OG_IMAGE from './assets/og.png' with { type: 'file' };

const LOGIN_DAYS = 30;
const LINK_MINUTES = 15;
const CODE_LETTERS = 'abcdefghjkmnpqrstuvwxyz';
const SECRET_HOURS = 24;
const SECRET_OPEN_MAX = 20;
const SECRET_MAILS_A_DAY = 10;
const SECRET_BOX_MAX = 24_000;
const SIGN_IN_MINUTES = 15;
const CODE_TRIES = 5;
const PROOF_SECONDS = 86400;
const SKEW_MS = 5 * 60_000;
const MAX_BODY = 1_000_000;
const NETWORKS_MAX = 20;
const NETWORK_NAME_MAX = 60;

class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const now = () => new Date().toISOString();

const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/;

const domainOf = (email: string) => (email.split('@').at(-1) as string).toLowerCase();

export const dbPathFromEnv = () => process.env.PARLEY_CLOUD_DB ?? join(import.meta.dir, '..', 'data', 'cloud.sqlite');

export function startCloud(opts: {
  port: number;
  hostname: string;
  origin: string;
  formerOrigins?: string[];
  dbPath: string;
  mail?: MailSettings;
  relayStatus?: string;
  proofSeconds?: number;
}) {
  const { origin } = opts;
  const proofSeconds = opts.proofSeconds ?? PROOF_SECONDS;
  const db: Db = openDb(opts.dbPath);
  const secure = origin.startsWith('https://');
  const dataDir = dirname(opts.dbPath);
  const mail = mailerFrom(opts.mail ?? {}, origin, dataDir);
  if (!mail) console.error('PARLEY_MAIL is not set: sign-in answers "email is not set up on this server" until it is');
  if (!existsSync(join(dataDir, 'issuer.json'))) writeJson(dataDir, 'issuer.json', newIdentity('parley cloud'), true);
  const issuer = JSON.parse(readFileSync(join(dataDir, 'issuer.json'), 'utf8')) as Identity;

  const page = (title: string, body: Parameters<typeof layout>[0]['body'], user?: User, on?: 'names' | 'networks' | 'auth', status = 200) =>
    new Response(layout({ title, user, on, body }), {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'same-origin',
        'x-content-type-options': 'nosniff',
        'content-security-policy':
          "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      },
    });

  const redirect = (to: string, cookie?: string) =>
    new Response(null, { status: 303, headers: { location: to, ...(cookie ? { 'set-cookie': cookie } : {}) } });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });

  const cookieFor = (token: string, days: number) =>
    `pc=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${secure ? '; Secure' : ''}`;

  function userOf(req: Request): User | undefined {
    const token = /(?:^|;\s*)pc=([\w-]+)/.exec(req.headers.get('cookie') ?? '')?.[1];
    if (!token) return undefined;
    return (
      (db
        .query('select users.id, users.email from logins join users on users.id = logins.user_id where token_hash = ? and expires_at > ? and users.banned_at is null')
        .get(sha256(token), now()) as User | null) ?? undefined
    );
  }

  function signIn(userId: number): string {
    const token = randomBytes(32).toString('base64url');
    db.query('insert into logins (token_hash, user_id, expires_at) values (?, ?, ?)').run(
      sha256(token),
      userId,
      new Date(Date.now() + LOGIN_DAYS * 86400_000).toISOString(),
    );
    return cookieFor(token, LOGIN_DAYS);
  }

  // A form post from another site carries the cookie too.
  function sameSite(req: Request) {
    const from = req.headers.get('origin') ?? req.headers.get('referer') ?? '';
    if (from !== origin && !from.startsWith(`${origin}/`)) {
      throw new Refused(403, `this form was not sent from ${origin}`);
    }
  }

  // Only paths on this site, so a sign-in link cannot bounce someone elsewhere.
  const safeNext = (next: string | null | undefined) =>
    next && next.startsWith('/') && !next.startsWith('//') ? next : '/names';

  const namesOf = (user: User) =>
    db.query('select * from names where user_id = ? order by linked_at').all(user.id) as Name[];

  const machinesOf = (user: User) =>
    db.query('select * from machines where user_id = ? order by linked_at').all(user.id) as Machine[];

  const netsOf = (userId: number) =>
    db.query('select n.* from networks n join network_members m on m.network_id = n.id where m.user_id = ? order by m.joined_at').all(userId) as Network[];

  const netOf = (id: string, userId: number) =>
    (db.query('select n.* from networks n join network_members m on m.network_id = n.id where n.id = ? and m.user_id = ?').get(id, userId) as Network | null) ?? undefined;

  const membersOf = (net: Network): Member[] =>
    (db.query('select u.id, u.email, m.joined_at from network_members m join users u on u.id = m.user_id where m.network_id = ? and u.banned_at is null order by m.joined_at').all(net.id) as { id: number; email: string; joined_at: string }[]).map((u) => ({
      email: u.email,
      joinedAt: u.joined_at,
      names: (db.query('select n.address, n.name, m.name as machine from names n left join machines m on m.address = n.machine where n.user_id = ? order by n.linked_at').all(u.id) as { address: string; name: string; machine: string | null }[]).map((n) => ({ address: n.address, name: n.name, machine: n.machine ?? undefined })),
    }));

  const code = (letters: number) => Array.from({ length: letters }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');

  function inviteFor(net: Network, by: User, renew = false): NetworkInvite {
    const open = db.query('select * from network_invites where network_id = ? and revoked_at is null').get(net.id) as NetworkInvite | null;
    if (open && !renew) return open;
    if (open) db.query('update network_invites set revoked_at = ? where code = ?').run(now(), open.code);
    const made = { code: code(12), network_id: net.id, created_by: by.id, created_at: now(), revoked_at: null };
    db.query('insert into network_invites (code, network_id, created_by, created_at) values (?, ?, ?, ?)').run(made.code, made.network_id, made.created_by, made.created_at);
    return made;
  }

  function linkOf(q: URLSearchParams | FormData) {
    const [key, name, t, sig] = ['key', 'name', 't', 'sig'].map((k) => String(q.get(k) ?? ''));
    const kind = q.get('kind') === 'machine' ? ('machine' as const) : ('name' as const);
    if (!key || !name || !t || !sig) throw new Refused(400, 'this link is incomplete; ask for a new one');
    const purpose = kind === 'machine' ? 'parley-cloud-link-machine' : 'parley-cloud-link';
    if (![origin, ...(opts.formerOrigins ?? [])].some((o) => verifyText(key, `${purpose}\n${o}\n${t}\n${name}`, sig))) {
      throw new Refused(400, `this link was not made for ${origin}, or it was altered; ask for a new one`);
    }
    if (Math.abs(Date.now() - Date.parse(t)) > LINK_MINUTES * 60_000) {
      throw new Refused(400, `this link is more than ${LINK_MINUTES} minutes old; ask for a new one`);
    }
    return { kind, key, name: name.slice(0, 60), t, sig, address: addressOf(key) };
  }

  function signedKey(req: Request, text: string, purpose: 'attest' | 'people' | 'secret'): string {
    const [key, time, sig] = ['x-parley-key', 'x-parley-time', 'x-parley-sig'].map((h) => req.headers.get(h) ?? '');
    if (!key || !verifyText(key, `parley-cloud-${purpose}\n${time}\n${sha256(text)}`, sig ?? '')) {
      throw new Refused(401, 'this request is not signed by a parley name');
    }
    if (Math.abs(Date.now() - Date.parse(time ?? '')) > SKEW_MS) {
      throw new Refused(401, 'this request is too old, or the clock on this machine is off');
    }
    return key;
  }

  function ownerOf(key: string) {
    const name = db.query('select * from names where address = ?').get(addressOf(key)) as Name | null;
    if (!name || name.public_key !== key) return undefined;
    return { name, user: db.query('select id, email, banned_at from users where id = ?').get(name.user_id) as User };
  }

  function machineOf(key: string, claim: unknown): Machine | undefined {
    const { key: machineKey, sig } = (claim ?? {}) as { key?: unknown; sig?: unknown };
    if (typeof machineKey !== 'string' || typeof sig !== 'string') return undefined;
    if (!verifyText(machineKey, `parley-cloud-machine\n${key}`, sig)) return undefined;
    const machine = db.query('select * from machines where address = ?').get(addressOf(machineKey)) as Machine | null;
    return machine && machine.public_key === machineKey ? machine : undefined;
  }

  function attest(req: Request, text: string) {
    const key = signedKey(req, text, 'attest');
    const body = JSON.parse(text) as { name?: unknown; machine?: unknown };
    const said = typeof body.name === 'string' && body.name ? body.name.slice(0, 60) : undefined;
    const machine = machineOf(key, body.machine);
    if (machine) db.query('update machines set last_seen_at = ? where address = ?').run(now(), machine.address);
    if (machine && !ownerOf(key)) {
      const address = addressOf(key);
      if (db.query('select 1 from names where address = ?').get(address)) {
        throw new Refused(409, `the id ${address} is already linked to another name; set parley up under a new name`);
      }
      db.query('insert into names (address, public_key, user_id, name, linked_at, machine) values (?, ?, ?, ?, ?, ?)').run(
        address,
        key,
        machine.user_id,
        said ?? address,
        now(),
        machine.address,
      );
    }
    const owner = ownerOf(key);
    if (!owner) throw new Refused(403, 'not linked');
    if (owner.user.banned_at) throw new Refused(403, 'banned');
    const name = said ?? owner.name.name;
    db.query('update names set last_seen_at = ?, name = ? where address = ?').run(now(), name, owner.name.address);
    const iat = Math.floor(Date.now() / 1000);
    const att = makeAttestation(issuer, { key, sub: String(owner.user.id), domain: domainOf(owner.user.email), kind: 'account', nets: netsOf(owner.user.id).map((n) => n.id), iat, exp: iat + proofSeconds });
    // A 0.5 node refuses an answer without `sync`.
    return { att, issuer: issuer.publicKey, sync: false, machine: machine?.user_id === owner.user.id ? machine.name : undefined };
  }

  async function people(req: Request, text: string) {
    const owner = ownerOf(signedKey(req, text, 'people'));
    if (!owner) throw new Refused(403, 'not linked');
    if (owner.user.banned_at) throw new Refused(403, 'banned');
    const body = JSON.parse(text) as { ids?: unknown };
    const asked = Array.isArray(body.ids) ? body.ids.slice(0, 500).map(String) : [];
    const mine = (
      db.query('select n.address, n.name, m.name as machine from names n left join machines m on m.address = n.machine where n.user_id = ? and n.address != ?').all(owner.user.id, owner.name.address) as {
        address: string;
        name: string;
        machine: string | null;
      }[]
    ).map((n) => ({ address: n.address, name: n.name, machine: n.machine ?? undefined }));
    const nets = netsOf(owner.user.id).map((net) => ({
      id: net.id,
      name: net.name,
      people: membersOf(net)
        .filter((m) => m.email !== owner.user.email)
        .map((m) => ({ email: m.email, names: m.names.map(({ address, name }) => ({ address, name })) })),
    }));
    if (!opts.relayStatus) return { mine, nets };
    const ids = [...new Set([...mine.map((n) => n.address), ...nets.flatMap((n) => n.people.flatMap((p) => p.names.map((s) => s.address))), ...asked])];
    const res = await fetch(`${opts.relayStatus}/online`, { method: 'POST', body: JSON.stringify({ ids }), signal: AbortSignal.timeout(1500) });
    if (!res.ok) throw new Error(`the relay answered ${res.status}`);
    const said = (await res.json()) as { online: string[]; reachable?: string[] };
    return { mine, nets, online: said.online, reachable: said.reachable ?? [] };
  }

  async function askSecret(req: Request, text: string) {
    const owner = ownerOf(signedKey(req, text, 'secret'));
    if (!owner) throw new Refused(403, 'not linked');
    if (owner.user.banned_at) throw new Refused(403, 'banned');
    const body = JSON.parse(text) as { label?: unknown; pub?: unknown; use?: unknown; note?: unknown; email?: unknown };
    const label = String(body.label ?? '');
    const pub = String(body.pub ?? '');
    if (!/^[a-z0-9][a-z0-9._-]{0,59}$/.test(label)) throw new Refused(400, 'a label is lower-case letters, digits, dots and hyphens');
    if (!/^[\w-]{80,100}$/.test(pub)) throw new Refused(400, 'this request has no key to seal the secret to');
    const use = (Array.isArray(body.use) ? body.use : []).slice(0, 10).map((u) => String(u).slice(0, 400));
    db.query('delete from secret_requests where expires_at < ?').run(now());
    const open = db.query('select count(*) as n from secret_requests where address = ?').get(owner.name.address) as { n: number };
    if (open.n >= SECRET_OPEN_MAX) throw new Refused(429, `this session already has ${SECRET_OPEN_MAX} secrets asked for and not yet typed`);
    const email = typeof body.email === 'string' && body.email ? body.email.trim().toLowerCase() : undefined;
    if (email !== undefined) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new Refused(400, 'that is not an email address');
      if (!mail) throw new Refused(503, 'email is not set up on this server; give the link to the person yourself');
      const sent = db.query('select count(*) as n from secret_mails where user_id = ? and created_at > ?').get(owner.user.id, new Date(Date.now() - 86400_000).toISOString()) as { n: number };
      if (sent.n >= SECRET_MAILS_A_DAY) throw new Refused(429, `this account has had ${SECRET_MAILS_A_DAY} of these emails sent in a day; give the link to the person yourself`);
    }
    const note = typeof body.note === 'string' && body.note ? body.note.slice(0, 200) : null;
    const code = Array.from({ length: 10 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
    const expires = new Date(Date.now() + SECRET_HOURS * 3600_000).toISOString();
    const link = `${origin}/s/${code}`;
    if (email !== undefined && mail) {
      await mail({
        to: email,
        subject: `${owner.user.email} is asking you for a secret (${label})`,
        text: [
          `${owner.user.email} is asking you for a secret, through their Claude Code session "${owner.name.name}" (${owner.name.address}).`,
          '',
          `Secret: ${label}`,
          ...(note ? [`Note: ${note}`] : []),
          `Usable by: ${use.length ? use.join('; ') : 'nothing yet'}`,
          '',
          'Type it here:',
          link,
          '',
          `The page seals it in your browser, so parley cannot read it. The link works once, within ${SECRET_HOURS} hours. Do not reply to this mail with the secret. If you do not know ${owner.user.email}, ignore it.`,
          '',
        ].join('\n'),
      }).catch((err: Error) => {
        console.error(new Date().toISOString(), 'could not send a secret request email', err.message);
        throw new Refused(502, 'the email could not be sent; give the link to the person yourself, or try again in a minute');
      });
      db.query('insert into secret_mails (user_id, created_at) values (?, ?)').run(owner.user.id, now());
    }
    db.query('insert into secret_requests (code, address, name, domain, label, use, note, pub, created_at, expires_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      code,
      owner.name.address,
      owner.name.name,
      domainOf(owner.user.email),
      label,
      JSON.stringify(use),
      note,
      pub,
      now(),
      expires,
    );
    return { code, link, expires, mailed: email };
  }

  function takeSecrets(req: Request, text: string) {
    const owner = ownerOf(signedKey(req, text, 'secret'));
    if (!owner) throw new Refused(403, 'not linked');
    const body = JSON.parse(text) as { codes?: unknown };
    const codes = (Array.isArray(body.codes) ? body.codes : []).slice(0, 50).map(String);
    const filled: Record<string, unknown> = {};
    const gone: string[] = [];
    for (const code of codes) {
      const row = db.query('select box, expires_at from secret_requests where code = ? and address = ?').get(code, owner.name.address) as { box: string | null; expires_at: string } | null;
      if (!row || (!row.box && row.expires_at < now())) gone.push(code);
      else if (row.box) filled[code] = JSON.parse(row.box);
      if (!row || row.box || row.expires_at < now()) db.query('delete from secret_requests where code = ? and address = ?').run(code, owner.name.address);
    }
    return { filled, gone };
  }

  async function liveAmong(user: User, ids: string[]): Promise<Live | undefined> {
    if (!opts.relayStatus || !ids.length) return undefined;
    const ask = async (of: string[]) => {
      const res = await fetch(`${opts.relayStatus}/online`, { method: 'POST', body: JSON.stringify({ ids: of }), signal: AbortSignal.timeout(1500) });
      if (!res.ok) throw new Error(`the relay answered ${res.status}`);
      return (await res.json()) as { online: string[]; talks?: Record<string, [string, number][]> };
    };
    try {
      const said = await ask(ids);
      const others = [...new Set(Object.values(said.talks ?? {}).flatMap((peers) => peers.map(([id]) => id)))];
      const online = new Set([...said.online, ...(others.length ? (await ask(others)).online : [])]);
      const holder = db.query('select n.name, n.user_id, u.email, m.name as machine from names n join users u on u.id = n.user_id left join machines m on m.address = n.machine where n.address = ?');
      const talks = new Map<string, Talk[]>();
      for (const [id, peers] of Object.entries(said.talks ?? {})) {
        talks.set(
          id,
          peers.map(([address, at]) => {
            const held = holder.get(address) as { name: string; user_id: number; email: string; machine: string | null } | null;
            const mine = held?.user_id === user.id;
            return { address, at: new Date(at).toISOString(), online: online.has(address), name: held?.name, machine: (mine && held?.machine) || undefined, domain: held && !mine ? domainOf(held.email) : undefined, mine };
          }),
        );
      }
      return { online, talks };
    } catch (err) {
      console.error(new Date().toISOString(), 'could not ask the relay who is online:', err instanceof Error ? err.message : err);
      return undefined;
    }
  }

  const since = (ms: number) => new Date(Date.now() - ms).toISOString();
  const signInsBy = (col: 'email' | 'ip', value: string, ms: number) =>
    (db.query(`select count(*) as n from sign_ins where ${col} = ? and created_at > ?`).get(value, since(ms)) as { n: number }).n;

  function tooMany(email: string, ip: string): string | undefined {
    if (signInsBy('email', email, 60_000) >= 1) return 'A sign-in code went to this address less than a minute ago. Wait a minute before asking for another.';
    if (signInsBy('email', email, 3600_000) >= 5) return 'Five sign-in codes went to this address in the last hour. Try again later.';
    if (signInsBy('ip', ip, 3600_000) >= 10) return 'Too many sign-in codes were asked for from this network in the last hour. Try again later.';
    return undefined;
  }

  async function sendSignIn(email: string, ip: string, next: string): Promise<string> {
    if (!mail) throw new Refused(503, 'email is not set up on this server');
    // The code goes to the inbox and the ticket stays in the browser that asked, so a code read off a screen signs in nobody else.
    const ticket = randomBytes(32).toString('base64url');
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await mail({
      to: email,
      subject: `${code} is your parley sign-in code`,
      text: `Your parley sign-in code is:\n\n${code}\n\nEnter it on the page where you asked to sign in. It works once, within ${SIGN_IN_MINUTES} minutes. If you did not ask to sign in, ignore this email.\n`,
    }).catch((err: Error) => {
      console.error(new Date().toISOString(), 'could not send a sign-in email', err.message);
      throw new Refused(502, 'the sign-in email could not be sent; try again in a minute');
    });
    const at = new Date();
    db.query('delete from sign_ins where created_at < ?').run(since(86400_000));
    db.query('insert into sign_ins (token_hash, code_hash, email, ip, next, created_at, expires_at) values (?, ?, ?, ?, ?, ?, ?)').run(
      sha256(ticket),
      sha256(`${ticket}\n${code}`),
      email,
      ip,
      safeNext(next),
      at.toISOString(),
      new Date(at.getTime() + SIGN_IN_MINUTES * 60_000).toISOString(),
    );
    return ticket;
  }

  const SPENT = 'This sign-in code has expired or has already been used. Ask for a new one.';

  async function route(req: Request, ip: string): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const post = req.method === 'POST';
    if (req.method !== 'GET' && !post) throw new Refused(405, 'only GET and POST are answered here');

    if (path === '/healthz') return json({ ok: true });
    if (path === CSS_PATH) {
      return new Response(APP_CSS, { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable' } });
    }
    if (path === '/app.js') {
      return new Response(APP_JS, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' } });
    }
    if (path === '/skill.md' || path === '/join') {
      return new Response(SKILL, { headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-cache' } });
    }
    if (path === '/install.sh') return new Response(INSTALL_SH, { headers: { 'content-type': 'text/x-shellscript; charset=utf-8', 'cache-control': 'no-cache' } });
    const picture = { '/og.png': OG_IMAGE, '/icon-48.png': ICON_48, '/favicon.ico': ICON_48, '/icon-512.png': ICON_512, '/apple-touch-icon.png': APPLE_ICON }[path];
    if (picture) return new Response(Bun.file(picture), { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
    if (path === '/robots.txt') {
      const rules = ['User-agent: *', 'Allow: /', 'Disallow: /login', 'Disallow: /names', 'Disallow: /networks', 'Disallow: /api/', `Sitemap: ${origin}/sitemap.xml`];
      return new Response(rules.join('\n') + '\n', { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }
    if (path === '/sitemap.xml') {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/</loc></url></urlset>\n`;
      return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }
    if (path === '/install.ps1') return new Response(INSTALL_PS1, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache' } });

    if (path === '/api/attest' && post) {
      const text = await req.text();
      if (text.length > MAX_BODY) throw new Refused(413, 'this request is too large');
      return json(attest(req, text));
    }

    if (path === '/api/people' && post) {
      const text = await req.text();
      if (text.length > MAX_BODY) throw new Refused(413, 'this request is too large');
      return json(await people(req, text));
    }

    if (path === '/api/link' && post) {
      const text = await req.text();
      if (text.length > MAX_BODY) throw new Refused(413, 'this request is too large');
      let query: URLSearchParams;
      try {
        const { kind, key, name, t, sig } = JSON.parse(text) as Record<string, unknown>;
        query = new URLSearchParams({ kind: String(kind), key: String(key), name: String(name), t: String(t), sig: String(sig) });
      } catch {
        throw new Refused(400, 'this request is not JSON');
      }
      linkOf(query);
      const code = Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
      db.query('delete from short_links where created_at < ?').run(new Date(Date.now() - LINK_MINUTES * 60_000).toISOString());
      db.query('insert into short_links (code, query, created_at) values (?, ?, ?)').run(
        code,
        String(query),
        now(),
      );
      return json({ link: `${origin}/l/${code}` });
    }

    if ((path === '/api/secrets' || path === '/api/secrets/take') && post) {
      const text = await req.text();
      if (text.length > MAX_BODY) throw new Refused(413, 'this request is too large');
      return json(path === '/api/secrets' ? await askSecret(req, text) : takeSecrets(req, text));
    }

    if (path === '/api/issuer') return json({ key: issuer.publicKey });
    if (path.startsWith('/api/')) throw new Refused(404, 'there is nothing at this address');

    const short = /^\/l\/([a-z]{8})$/.exec(path);
    if (short && !post) {
      const row = db.query('select query from short_links where code = ?').get(short[1] as string) as { query: string } | null;
      if (!row) throw new Refused(404, 'this link has run out; ask for a new one');
      return redirect(`/link?${row.query}`);
    }

    const typed = /^\/s\/([a-z]{10})$/.exec(path);
    if (typed) {
      const row = db.query('select * from secret_requests where code = ? and expires_at >= ?').get(typed[1] as string, now()) as SecretRequest | null;
      if (!row || row.box) throw new Refused(404, row ? 'this link has been used already; a secret is typed into it once' : 'this link has run out, or was never made; ask for a new one');
      if (!post) return page(`A secret for ${row.name}`, secretPage({ ...row, use: JSON.parse(row.use) as string[] }));
      const text = await req.text();
      if (text.length > SECRET_BOX_MAX) throw new Refused(413, 'this secret is too long to send this way');
      let box: { epk: string; iv: string; ct: string };
      try {
        const { epk, iv, ct } = JSON.parse(text) as Record<string, unknown>;
        box = { epk: String(epk), iv: String(iv), ct: String(ct) };
      } catch {
        throw new Refused(400, 'this request is not JSON');
      }
      if (![box.epk, box.iv, box.ct].every((part) => /^[\w-]+$/.test(part))) throw new Refused(400, 'this was not sealed by the page');
      const done = db.query('update secret_requests set box = ? where code = ? and box is null').run(JSON.stringify(box), row.code);
      if (!done.changes) throw new Refused(404, 'this link has been used already; a secret is typed into it once');
      return json({ ok: true });
    }

    const user = userOf(req);

    if (path === '/signup') return redirect(`/login${url.search}`);

    if (path === '/login') {
      if (!post) return page('Sign in', signInForm({ next: url.searchParams.get('next') ?? '' }), undefined, 'auth');
      sameSite(req);
      const form = await req.formData();
      const email = String(form.get('email') ?? '').trim().toLowerCase();
      const next = String(form.get('next') ?? '');
      const again = (error: string, status = 400) => page('Sign in', signInForm({ error, next, email }), undefined, 'auth', status);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return again('That does not look like an email address.');
      if (db.query('select 1 from users where email = ? and banned_at is not null').get(email)) throw new Refused(403, 'this account has been closed');
      const limited = tooMany(email, ip);
      if (limited) return again(limited, 429);
      return page('Enter verification code', signInCode({ email, ticket: await sendSignIn(email, ip, next) }), undefined, 'auth');
    }

    if (path === '/login/code' && post) {
      sameSite(req);
      const form = await req.formData();
      const ticket = String(form.get('ticket') ?? '');
      const code = String(form.get('code') ?? '').replace(/\D/g, '');
      const open = db
        .query('update sign_ins set tries = tries + 1 where token_hash = ? and used_at is null and expires_at > ? and tries < ? returning email, code_hash, next')
        .get(sha256(ticket), now(), CODE_TRIES) as { email: string; code_hash: string; next: string } | null;
      if (!open) throw new Refused(400, SPENT);
      if (sha256(`${ticket}\n${code}`) !== open.code_hash) {
        return page('Enter verification code', signInCode({ email: open.email, ticket, error: 'That code is not right. Try again.' }), undefined, 'auth', 400);
      }
      db.query('update sign_ins set used_at = ? where token_hash = ?').run(now(), sha256(ticket));
      const account = db
        .query('insert into users (email, created_at) values (?, ?) on conflict (email) do update set email = excluded.email returning id, banned_at')
        .get(open.email, now()) as { id: number; banned_at: string | null };
      if (account.banned_at) throw new Refused(403, 'this account has been closed');
      return redirect(safeNext(open.next), signIn(account.id));
    }

    if (path === '/logout' && post) {
      sameSite(req);
      const token = /(?:^|;\s*)pc=([\w-]+)/.exec(req.headers.get('cookie') ?? '')?.[1];
      if (token) db.query('delete from logins where token_hash = ?').run(sha256(token));
      return redirect('/', cookieFor('', 0));
    }

    if (path === '/') {
      if (user) return redirect('/names');
      const media = new URL(MEDIA).origin;
      return new Response(landingPage(origin), {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'same-origin',
          'x-content-type-options': 'nosniff',
          'content-security-policy': `default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data: ${media}; media-src ${media}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
        },
      });
    }

    const joining = /^\/join\/([a-z]{12})$/.exec(path);
    const inviteOf = (code: string) => {
      const row = db.query('select i.*, n.name, n.created_at as net_created_at, u.email as inviter from network_invites i join networks n on n.id = i.network_id join users u on u.id = i.created_by where i.code = ?').get(code) as (NetworkInvite & { name: string; inviter: string }) | null;
      if (!row || row.revoked_at) throw new Refused(404, 'this invite link is no longer good; ask the person who gave it to you for a new one');
      const members = (db.query('select count(*) as n from network_members where network_id = ?').get(row.network_id) as { n: number }).n;
      return { ...row, members };
    };
    if (joining && !post) {
      const invite = inviteOf(joining[1] as string);
      const member = user ? !!netOf(invite.network_id, user.id) : false;
      return page(`Join ${invite.name}`, joinPage({ code: invite.code, name: invite.name, inviter: invite.inviter, members: invite.members, user, member }), user);
    }

    if (!user) {
      if (post) throw new Refused(401, 'sign in first');
      if (path === '/link') linkOf(url.searchParams);
      return redirect(`/login?next=${encodeURIComponent(path + url.search)}`);
    }

    if (joining && post) {
      sameSite(req);
      const invite = inviteOf(joining[1] as string);
      if (netsOf(user.id).length >= NETWORKS_MAX && !netOf(invite.network_id, user.id)) throw new Refused(429, `an account is on at most ${NETWORKS_MAX} networks`);
      db.query('insert or ignore into network_members (network_id, user_id, joined_at) values (?, ?, ?)').run(invite.network_id, user.id, now());
      return redirect(`/networks/${invite.network_id}`);
    }

    if (path === '/networks') {
      if (!post) {
        const nets = netsOf(user.id).map((n) => ({ ...n, members: (db.query('select count(*) as n from network_members where network_id = ?').get(n.id) as { n: number }).n }));
        return page('Networks', networksPage(nets), user, 'networks');
      }
      sameSite(req);
      const form = await req.formData();
      const name = String(form.get('name') ?? '').trim().slice(0, NETWORK_NAME_MAX);
      if (!name) throw new Refused(400, 'a network needs a name');
      if (netsOf(user.id).length >= NETWORKS_MAX) throw new Refused(429, `an account is on at most ${NETWORKS_MAX} networks`);
      const net: Network = { id: code(8), name, created_by: user.id, created_at: now() };
      db.transaction(() => {
        db.query('insert into networks (id, name, created_by, created_at) values (?, ?, ?, ?)').run(net.id, net.name, net.created_by, net.created_at);
        db.query('insert into network_members (network_id, user_id, joined_at) values (?, ?, ?)').run(net.id, user.id, now());
        inviteFor(net, user);
      })();
      return redirect(`/networks/${net.id}`);
    }

    const netPath = /^\/networks\/([a-z]{8})(?:\/(invite|leave))?$/.exec(path);
    if (netPath) {
      const net = netOf(netPath[1] as string, user.id);
      if (!net) throw new Refused(404, 'you are not on a network with this address');
      const action = netPath[2];
      if (!action && !post) {
        const members = membersOf(net);
        const live = await liveAmong(user, members.flatMap((m) => m.names.map((n) => n.address)));
        return page(net.name, networkPage({ net, members, invite: `${origin}/join/${inviteFor(net, user).code}`, user, live, origin }), user, 'networks');
      }
      if (!post) throw new Refused(404, 'there is nothing at this address');
      sameSite(req);
      if (action === 'invite') {
        inviteFor(net, user, true);
        return redirect(`/networks/${net.id}`);
      }
      if (action === 'leave') {
        db.transaction(() => {
          db.query('delete from network_members where network_id = ? and user_id = ?').run(net.id, user.id);
          if (!(db.query('select 1 from network_members where network_id = ?').get(net.id))) db.query('delete from networks where id = ?').run(net.id);
        })();
        return redirect('/networks');
      }
      throw new Refused(404, 'there is nothing at this address');
    }

    if (path === '/link') {
      const link = linkOf(post ? await req.formData() : url.searchParams);
      const table = link.kind === 'machine' ? 'machines' : 'names';
      const taken = db.query(`select user_id from ${table} where address = ?`).get(link.address) as { user_id: number } | null;
      if (taken && taken.user_id !== user.id) {
        throw new Refused(409, `“${link.name}” (${link.address}) is already linked to another account. It has to be unlinked there first.`);
      }
      if (!post) return page(`Link ${link.name}`, linkPage({ ...link, email: user.email }), user);
      sameSite(req);
      db.query(
        `insert into ${table} (address, public_key, user_id, name, linked_at) values (?, ?, ?, ?, ?)
         on conflict (address) do ${table === 'machines' ? 'nothing' : 'update set name = excluded.name'}`,
      ).run(link.address, link.key, user.id, link.name, now());
      return redirect('/names');
    }

    if (path === '/names' && !post) {
      const names = namesOf(user);
      return page('Sessions', namesPage(names, machinesOf(user), await liveAmong(user, names.map((n) => n.address)), origin), user, 'names');
    }

    const unlink = /^\/names\/([a-z]{3}-[a-z]{3}-[a-z]{3})\/unlink$/.exec(path);
    if (unlink && post) {
      sameSite(req);
      db.query('delete from names where address = ? and user_id = ?').run(unlink[1] as string, user.id);
      return redirect('/names');
    }

    const unlinkMachine = /^\/machines\/([a-z]{3}-[a-z]{3}-[a-z]{3})\/unlink$/.exec(path);
    if (unlinkMachine && post) {
      sameSite(req);
      const address = unlinkMachine[1] as string;
      db.transaction(() => {
        const gone = db.query('delete from machines where address = ? and user_id = ? returning address').get(address, user.id);
        if (gone) db.query('delete from names where machine = ? and user_id = ?').run(address, user.id);
      })();
      return redirect('/names');
    }

    const renaming = /^\/machines\/([a-z]{3}-[a-z]{3}-[a-z]{3})\/rename$/.exec(path);
    if (renaming) {
      const machine = db.query('select * from machines where address = ? and user_id = ?').get(renaming[1] as string, user.id) as Machine | null;
      if (!machine) throw new Refused(404, 'this account has no such machine');
      if (!post) return page('Rename machine', renameMachinePage(machine), user, 'names');
      sameSite(req);
      const name = String((await req.formData()).get('name') ?? '').trim().slice(0, 60);
      if (!name) throw new Refused(400, 'a machine needs a name');
      db.query('update machines set name = ? where address = ?').run(name, machine.address);
      return redirect('/names');
    }

    throw new Refused(404, 'there is nothing at this address');
  }

  const server = Bun.serve({
    port: opts.port,
    hostname: opts.hostname,
    async fetch(req, srv) {
      try {
        const peer = srv.requestIP(req)?.address;
        if (!peer) throw new Error('this connection has no address');
        // Caddy appends the address it saw last; anything before it the client wrote.
        const forwarded = req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim();
        return await route(req, LOOPBACK.test(peer) && forwarded ? forwarded : peer);
      } catch (err) {
        const refused = err instanceof Refused;
        if (!refused) console.error(new Date().toISOString(), req.method, new URL(req.url).pathname, err);
        const status = refused ? err.status : 500;
        const text = refused ? err.message : 'something went wrong on our side';
        const at = new URL(req.url).pathname;
        if (at.startsWith('/api/') || (at.startsWith('/s/') && req.method === 'POST')) return json({ error: text }, status);
        return page(String(status), message(status === 404 ? 'Not found' : 'That did not work', text, { href: '/', label: 'Back to the start' }), userOf(req), undefined, status);
      }
    },
  });

  return { server, db, origin, issuer: issuer.publicKey };
}

if (import.meta.main && process.argv[2] === 'ban') {
  const email = process.argv[3]?.trim().toLowerCase();
  if (!email || !email.includes('@')) throw new Error('ban needs an email: ban <email>');
  const db = openDb(dbPathFromEnv());
  db.transaction(() => {
    const { id } = db
      .query('insert into users (email, created_at, banned_at) values (?, ?, ?) on conflict (email) do update set banned_at = coalesce(users.banned_at, excluded.banned_at) returning id')
      .get(email, now(), now()) as { id: number };
    db.query('delete from logins where user_id = ?').run(id);
    db.query('delete from sign_ins where email = ?').run(email);
  })();
  db.close();
  console.log(`banned ${email}: signed out everywhere, no sign-in links, no account proofs for its names`);
} else if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8790);
  const hostname = process.env.PARLEY_CLOUD_HOST ?? '127.0.0.1';
  const origin = (process.env.PARLEY_CLOUD_ORIGIN ?? `http://127.0.0.1:${port}`).replace(/\/$/, '');
  const cloud = startCloud({
    port,
    hostname,
    origin,
    formerOrigins: (process.env.PARLEY_CLOUD_FORMER_ORIGINS ?? '').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean),
    dbPath: dbPathFromEnv(),
    relayStatus: process.env.PARLEY_RELAY_STATUS_URL?.replace(/\/$/, ''),
    mail: {
      PARLEY_MAIL: process.env.PARLEY_MAIL,
      PARLEY_MAIL_KEY: process.env.PARLEY_MAIL_KEY,
      PARLEY_MAIL_FROM: process.env.PARLEY_MAIL_FROM,
      PARLEY_MAIL_API: process.env.PARLEY_MAIL_API,
    },
  });
  console.log(`parley cloud on ${hostname}:${port}, reached as ${origin}; issuer key ${cloud.issuer}`);
}
