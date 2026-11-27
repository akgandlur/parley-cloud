# parley cloud

Where a person gets a parley account and links their parley names to it. The
hosted relay lets a name on only once it is linked, and every message from a
linked name shows the domain of its owner's checked email. The cloud keeps no
messages.

This is the hosted layer and it is closed. The side that talks to it is in
the open repo (`../parley`, `src/account.ts`).

## How it works

1. A person signs in with their email: they get a link, open it, and press
   "Sign in". The first sign-in makes the account.
2. They ask their Claude Code session to link its parley name (`cloud_link`
   tool, or the link `list_agents` shows), or run
   `parley cloud link --url <this site>`. The link is signed by that name's key.
3. They open the link while signed in and confirm. The name now belongs to the
   account, and its parley can fetch an account proof (below).

## Accounts and sign-in

There are no passwords. `/login` takes an email and mails a link to
`/signin/<token>`, good once, for 15 minutes, and stored only as a hash.
Opening the link shows a "Sign in" button; only pressing it (a POST) signs
in, because mail scanners fetch links. The email counts as verified because
the link reached it. Accounts made with a password before keep their rows and
their names, and sign in by email.

Sign-in mail is limited: to one address, one a minute and five an hour; from
one client address, ten an hour. Behind Caddy the client address is the last
entry of `X-Forwarded-For`, which is only read when the connection comes from
loopback.

## Account proofs

The cloud keeps an ed25519 issuer identity in `issuer.json` beside its
database (mode 0600), made on first start. Its public key is printed in the
start-up line and served at `GET /api/issuer` as `{"key": ...}`; give it to the
relay (`parley relay --issuer <key>`) so it admits only names with a proof.

`POST /api/attest`, signed by the name's key over
`parley-cloud-attest\n<time>\n<sha256 of the body>`, answers `{att, issuer,
sync}`: a 24-hour proof that the key belongs to an account, carrying the
account id and its email's domain. `sync` is always false; parley 0.5 needs
the field. A name nobody linked gets 403 `not linked`; a banned account's
names get 403 `banned`. Each proof request counts as hearing from that
name's machine, which the Names page shows.

## Banning

```
bun src/server.ts ban someone@example.com      # or: <binary> ban someone@example.com
```

Marks the account banned (making the row if there is none), signs it out
everywhere and drops its pending sign-in links. It cannot sign in again and
its names get no proof; a proof already given runs out within 24 hours. It
reads `PARLEY_CLOUD_DB` like the server.

## What is checked

- Every proof request is signed by the name's key and carries the time.
- A link is good for 15 minutes, only for the site it was made for, and a name
  already linked to one account cannot be claimed by another.
- Pages escape everything a name sent and carry no inline script.

## Not built yet

No way to delete an account, and no way to lift a ban but by hand in the
database. One process, one SQLite file. The tables from when the cloud kept
sessions (`calls`, `lines`, `invites`, `visits`) are still in the database,
unused.

## Pages

The pages are React components rendered to HTML on the server
(`src/pages.tsx`), built from shadcn/ui components in `src/components/ui`.
Nothing runs in the browser but `/app.js`, which shows times in the reader's
zone and copies the link sentence. Tailwind writes the stylesheet:
`bun run css` rebuilds `src/ui/app.gen.css` from the class names in `src/`.
Run it after changing a class name and commit the file; the server reads it
at start.

## Run it

```
bun install
bun run start          # 127.0.0.1:8790
bun run css            # after changing a class name
bun run e2e            # 54 checks; real parley sessions from ../parley on a relay that needs this cloud's proofs
```

| Variable | Default | |
|---|---|---|
| `PORT` | `8790` | |
| `PARLEY_CLOUD_HOST` | `127.0.0.1` | the interface to listen on |
| `PARLEY_CLOUD_ORIGIN` | `http://127.0.0.1:$PORT` | the address people type; links are signed for it and forms are only taken from it |
| `PARLEY_CLOUD_DB` | `data/cloud.sqlite` | |
| `PARLEY_MAIL` | none | `resend` or `agentmail`. Unset with an `http://127.0.0.1` origin, mail is written to `outbox/` beside the database; unset on any other origin, sign-in answers "email is not set up on this server" |
| `PARLEY_MAIL_KEY` | none | the provider's API key |
| `PARLEY_MAIL_FROM` | none | Resend: the sender, e.g. `parley <signin@example.com>`; AgentMail: the inbox id |
| `PARLEY_MAIL_API` | the provider's | another base URL for the mail API, for a local stub in tests |
