import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { addressOf } from './verify';

export type User = { id: number; email: string; banned_at?: string | null };

export type Name = {
  address: string;
  public_key: string;
  user_id: number;
  name: string;
  linked_at: string;
  last_seen_at: string | null;
  sync: number;
  machine: string | null;
};

export type SecretRequest = {
  code: string;
  address: string;
  name: string;
  domain: string | null;
  label: string;
  use: string;
  note: string | null;
  pub: string;
  box: string | null;
  expires_at: string;
};

export type Machine = {
  address: string;
  public_key: string;
  user_id: number;
  name: string;
  linked_at: string;
  last_seen_at: string | null;
};

// A group of accounts that work together. Every member's sessions see every
// other's, and take their messages as teammates' requests.
export type Network = {
  id: string;
  name: string;
  created_by: number;
  created_at: string;
};

export type NetworkInvite = {
  code: string;
  network_id: string;
  created_by: number;
  created_at: string;
  revoked_at: string | null;
};

export type Call = {
  id: number;
  user_id: number;
  address: string;
  session: string;
  stamp: string | null;
  role: 'caller' | 'callee' | null;
  peer_address: string | null;
  peer_name: string | null;
  my_name: string | null;
  title: string | null;
  state: string;
  reason: string | null;
  node_state: string | null;
  node_reason: string | null;
  started_at: string | null;
  opened_at: string | null;
  ended_at: string | null;
  last_at: string | null;
  updated_at: string;
  lines: number;
  agreed: number;
  dropped: number;
  open: number;
  minutes: string | null;
  sides: string | null;
};

export type Invite = {
  id: number;
  token: string;
  user_id: number;
  address: string;
  created_at: string;
  revoked_at: string | null;
};

export type Visit = {
  id: number;
  invite_id: number;
  key_hash: string;
  home: string;
  address: string;
  visitor: string;
  title: string;
  items: string;
  created_at: string;
  state: string | null;
  reason: string | null;
  ended_at: string | null;
};

export function openDb(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on;');
  db.exec(`
    create table if not exists users (
      id integer primary key,
      email text not null unique,
      created_at text not null,
      banned_at text
    );
    create table if not exists sign_ins (
      token_hash text primary key,
      code_hash text not null default '',
      tries integer not null default 0,
      email text not null,
      ip text not null,
      next text not null,
      created_at text not null,
      expires_at text not null,
      used_at text
    );
    create index if not exists sign_ins_email on sign_ins (email, created_at);
    create index if not exists sign_ins_ip on sign_ins (ip, created_at);
    create table if not exists logins (
      token_hash text primary key,
      user_id integer not null references users(id) on delete cascade,
      expires_at text not null
    );
    create table if not exists names (
      address text primary key,
      public_key text not null,
      user_id integer not null references users(id) on delete cascade,
      name text not null,
      linked_at text not null,
      last_seen_at text,
      sync integer not null default 0
    );
    create table if not exists machines (
      address text primary key,
      public_key text not null,
      user_id integer not null references users(id) on delete cascade,
      name text not null,
      linked_at text not null,
      last_seen_at text
    );
    create table if not exists calls (
      id integer primary key,
      user_id integer not null references users(id) on delete cascade,
      address text not null,
      session text not null,
      stamp text,
      role text,
      peer_address text,
      peer_name text,
      my_name text,
      title text,
      state text not null default 'dialing',
      reason text,
      node_state text,
      node_reason text,
      started_at text,
      opened_at text,
      ended_at text,
      last_at text,
      updated_at text not null,
      lines integer not null default 0,
      agreed integer not null default 0,
      dropped integer not null default 0,
      open integer not null default 0,
      minutes text,
      unique (user_id, address, session)
    );
    create table if not exists lines (
      call_id integer not null references calls(id) on delete cascade,
      n integer not null,
      raw text not null,
      sig text,
      primary key (call_id, n)
    );
    create table if not exists invites (
      id integer primary key,
      token text not null unique,
      user_id integer not null references users(id) on delete cascade,
      address text not null,
      created_at text not null,
      revoked_at text
    );
    create table if not exists short_links (
      code text primary key,
      query text not null,
      created_at text not null
    );
    create table if not exists secret_requests (
      code text primary key,
      address text not null,
      name text not null,
      domain text,
      label text not null,
      use text not null,
      note text,
      pub text not null,
      box text,
      created_at text not null,
      expires_at text not null
    );
    create index if not exists secret_requests_address on secret_requests (address);
    create table if not exists secret_mails (
      user_id integer not null references users(id) on delete cascade,
      created_at text not null
    );
    create table if not exists networks (
      id text primary key,
      name text not null,
      created_by integer not null references users(id) on delete cascade,
      created_at text not null
    );
    create table if not exists network_members (
      network_id text not null references networks(id) on delete cascade,
      user_id integer not null references users(id) on delete cascade,
      joined_at text not null,
      primary key (network_id, user_id)
    );
    create index if not exists network_members_user on network_members (user_id);
    create table if not exists network_invites (
      code text primary key,
      network_id text not null references networks(id) on delete cascade,
      created_by integer not null references users(id) on delete cascade,
      created_at text not null,
      revoked_at text
    );
    create index if not exists network_invites_network on network_invites (network_id);
    create table if not exists visits (
      id integer primary key,
      invite_id integer not null references invites(id) on delete cascade,
      key_hash text not null unique,
      home text not null,
      address text not null,
      visitor text not null,
      title text not null,
      items text not null,
      created_at text not null,
      state text,
      reason text,
      ended_at text
    );
  `);
  const cols = (table: string) => (db.query(`pragma table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  if (!cols('calls').includes('sides')) db.exec('alter table calls add column sides text');
  if (cols('users').includes('password_hash')) db.exec('alter table users drop column password_hash');
  if (!cols('users').includes('banned_at')) db.exec('alter table users add column banned_at text');
  // Names linked before the switch existed were already sending their sessions.
  if (!cols('names').includes('sync')) {
    db.transaction(() => {
      db.exec('alter table names add column sync integer not null default 0');
      db.exec('update names set sync = 1');
    })();
  }
  if (!cols('names').includes('machine')) db.exec('alter table names add column machine text');
  if (!cols('sign_ins').includes('code_hash')) {
    db.exec('delete from sign_ins');
    db.exec("alter table sign_ins add column code_hash text not null default ''");
    db.exec('alter table sign_ins add column tries integer not null default 0');
  }
  // Ids had another shape before parley 0.7. A linked name stays linked,
  // under the id its key has now.
  db.transaction(() => {
    for (const n of db.query('select address, public_key from names').all() as { address: string; public_key: string }[]) {
      const id = addressOf(n.public_key);
      if (id !== n.address) db.query('update names set address = ? where address = ?').run(id, n.address);
    }
  })();
  return db;
}

export type Db = ReturnType<typeof openDb>;
