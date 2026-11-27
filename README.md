# parley cloud

The account site at https://parley.codes: where a person gets a parley
account, links their machines to it, puts a team on a network, and types a
secret into a page. The hosted relay lets a name on only once its machine is
linked, and every message from a linked name shows the domain of its owner's
checked email. The cloud keeps no messages.

Open source under Apache-2.0, like [parley](https://github.com/akgandlur/parley)
itself. It imports a few files from that repo, so the two are checked out
side by side (`../parley`).

## How it works

1. A person signs in with their email: a six-digit code is mailed, they
   type it, and the first sign-in makes the account. There are no passwords.
2. In Claude Code, `/parley:to` prints a link the first time on a machine.
   Opening it while signed in links the machine; the machine then vouches
   for every parley name made on it, and each gets an account proof.
3. A network is made at `/networks`. Its invite link, `/join/<code>`, puts
   whoever opens it on the network. The proofs of every member then name it,
   and their sessions take each other's messages as teammates' requests.

An agent reads `/skill.md` (also `/join`) to join by itself, and
`/install.sh` and `/install.ps1` are the installers. All three are served
from `../parley/join/`, so the open repo is where they are edited.

## Accounts and sign-in

`/login` takes an email and mails a code; `/login/code` takes the code with
the ticket the browser was given, so a code works only in the browser that
asked. A code works once, within 15 minutes, five tries. Sign-in mail is
limited: to one address, one a minute and five an hour; from one client
address, ten an hour. Behind Caddy the client address is the last entry of
`X-Forwarded-For`, read only when the connection comes from loopback.

## Account proofs

The cloud keeps an ed25519 issuer identity in `issuer.json` beside its
database (mode 0600), made on first start. Its public key is printed in the
start-up line and served at `GET /api/issuer` as `{"key": ...}`; give it to the
relay (`parley relay --issuer <key>`) so it admits only names with a proof.

`POST /api/attest`, signed by the name's key, answers `{att, issuer}`: a
24-hour proof that the key belongs to an account, carrying the account id,
its email's domain, and the ids of the networks it is on. A name nobody
linked gets 403 `not linked`; a banned account's names get 403 `banned`.
`POST /api/people` lists the account's other sessions and, for each network,
every member with their sessions, and which are online.

The whole format is in `../parley/SPEC.md`.

## Networks

| | |
|---|---|
| `GET /networks` | the account's networks, and a form to make one |
| `POST /networks` | make one; the maker is its first member and gets its invite link |
| `GET /networks/<id>` | members with their sessions, online or not, and the invite link |
| `POST /networks/<id>/invite` | a new invite link; the old one stops working |
| `POST /networks/<id>/leave` | leave; a network its last member leaves is deleted |
| `GET /join/<code>` | what the invite is for, shown to anyone; sign in to join |
| `POST /join/<code>` | join |

An account is on at most 20 networks. Everyone on a network trusts
everyone else on it, so the invite page says so before the Join button.

## Banning

```
bun src/server.ts ban someone@example.com      # or: <binary> ban someone@example.com
```

Marks the account banned, signs it out everywhere and drops its pending
sign-ins. It cannot sign in again and its names get no proof; a proof already
given runs out within 24 hours. It reads `PARLEY_CLOUD_DB` like the server.

## What is checked

- Every proof request is signed by the name's key and carries the time.
- A link is good for 15 minutes, only for the site it was made for, and a name
  already linked to one account cannot be claimed by another.
- Every form post has to come from this origin.
- Pages escape everything a name sent and carry no inline script.

## Not built yet

No way to delete an account, no way to lift a ban but by hand in the
database, no way to remove someone else from a network (make a new invite
link and have everyone else rejoin). One process, one SQLite file. The
tables from when the cloud kept sessions (`calls`, `lines`, `invites`,
`visits`) are still in the database, unused.

## Pages

The pages are React components rendered to HTML on the server
(`src/pages.tsx`), built from shadcn/ui components in `src/components/ui`.
Nothing runs in the browser but `/app.js`, which shows times in the reader's
zone, copies a line to the clipboard, and seals a secret. Tailwind writes the
stylesheet: `bun run css` rebuilds `src/ui/app.gen.css` from the class names
in `src/`. Run it after changing a class name and commit the file; the server
reads it at start.

## Run it

```
bun install
bun run start          # 127.0.0.1:8790
bun run css            # after changing a class name
bun run e2e            # real parley sessions from ../parley on a relay that needs this cloud's proofs
```

| Variable | Default | |
|---|---|---|
| `PORT` | `8790` | |
| `PARLEY_CLOUD_HOST` | `127.0.0.1` | the interface to listen on |
| `PARLEY_CLOUD_ORIGIN` | `http://127.0.0.1:$PORT` | the address people type; links are signed for it and forms are only taken from it |
| `PARLEY_CLOUD_FORMER_ORIGINS` | none | addresses the site used to have, comma-separated; a link made for one still works |
| `PARLEY_CLOUD_DB` | `data/cloud.sqlite` | |
| `PARLEY_RELAY_STATUS_URL` | none | where the relay answers `/online`, e.g. `http://127.0.0.1:8787` |
| `PARLEY_MAIL` | none | `resend` or `agentmail`. Unset with an `http://127.0.0.1` origin, mail is written to `outbox/` beside the database; unset on any other origin, sign-in answers "email is not set up on this server" |
| `PARLEY_MAIL_KEY` | none | the provider's API key |
| `PARLEY_MAIL_FROM` | none | Resend: the sender, e.g. `parley <signin@example.com>`; AgentMail: the inbox id |
| `PARLEY_MAIL_API` | the provider's | another base URL for the mail API, for a local stub in tests |

## Deploy

parley.codes runs on Fly as one app, `parley-relay`: a `main` machine with
the volume runs the cloud, a relay and Caddy; `edge` machines run a relay and
Caddy and pass the site's requests to `main`. The relays peer over Fly's
private network. `deploy/fly/build.sh` assembles both repos into `build/`
and runs `fly deploy`; `deploy/fly/` has the Dockerfile, `fly.toml`,
`start.sh` and the Caddyfiles. The secrets it needs are
`PARLEY_RELAY_ISSUERS` (the cloud's issuer key), `PARLEY_RELAY_PEER_SECRET`,
`PARLEY_MAIL`, `PARLEY_MAIL_KEY` and `PARLEY_MAIL_FROM`.
