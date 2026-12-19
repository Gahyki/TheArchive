# The owner's machine and Vercel (later)

How the Archive is meant to run once it leaves loopback: the web and the api
on Vercel, Postgres on Neon, and the store on the owner's machine behind an
outbound-only tunnel. Nothing here has been run there; "not verified" means
nobody has tried it.

This page says only what each piece needs. How the owner's machine meets
those needs (its disks, its system, its power settings, its tunnel and who
provides it) belongs in the owner's own notes, never in this repo, which is
public (`docs/architecture.md`, Never leak anything about the owner's
machine). Every machine detail here is a placeholder in angle brackets; fill
them in only in files that stay on that machine.

| Placeholder | What it is |
| --- | --- |
| `<ARCHIVE_STORE_DIR>` | the store's data dir on that machine |
| `<APP_DIR>` | where the store's jar and its env file live there |
| `<STORE_HOST>` | the store's public hostname, through the tunnel |
| `<WEB_HOST>` | the web app's hostname on Vercel |

## The shape

```
browser ── https://<WEB_HOST> (static) and /api (JSON) ──> Vercel ──> Neon Postgres
   │                                                         │
   │                         health, complete, delete ───────┤
   │                                                         v
   └── bytes, with a grant ──> https://<STORE_HOST> ── tunnel ──> tunnel client (owner's machine)
                                                                         │ 127.0.0.1:4302
                                                                         v
                                                        store ──> <ARCHIVE_STORE_DIR>
```

The bytes skip Vercel because its functions take request bodies of about
4.5 MB at most, so uploads and playback go from the browser to the store
directly, with a short grant the api signed. The api still calls the store
through the tunnel for `/health`, `complete` and deletes, which are small
JSON calls.

## 1. The data dir

Any folder the store's account can write, on a disk with room for the quota.
Make it a store once:
`ARCHIVE_STORE_DATA_DIR=<ARCHIVE_STORE_DIR> java -jar archive-store.jar init`.
`init` refuses a folder that already holds files.

The store keeps everything under its data dir and refuses to run on a folder
without the `.archive-store` marker `init` writes, and it never creates an
absolute data dir itself. So a data dir on a disk that isn't there (an empty
folder, or no folder) is never filled by mistake: `/health` answers 503,
nothing is written, and the status shows the machine as off until the disk is
back (`store/README.md`).

The store relies on flush-then-rename being durable (`store/README.md`,
Layout); keep the data dir on a file system that keeps that promise.

Quota: set `ARCHIVE_STORE_QUOTA_BYTES` below the free bytes of the data dir's
empty disk (the default is 250 GiB), since the store also keeps 256 MiB of
the disk free.

## 2. The store as a service

Not verified there. The store jar was checked locally: it starts with only
the public key, refuses to start with the private key in its env, and answers
`/health` with `{"status":"ok"}` only.

1. Java 25 and the store jar: build it with
   `./gradlew --no-daemon :store:bootJar` (`store/build/libs/archive-store.jar`)
   and copy it to `<APP_DIR>`.
2. ffmpeg, optional, for playable copies of videos and for JPEG copies of
   HEIC photos; 8.1 or later, since an older one makes one tile of the tiled
   photos phones save, so those copies fail. On `PATH`, or `FFMPEG_PATH`. The
   store checks at start that it has the encoders and decoders it needs and
   says so in its log, an ffmpeg older than 8.1 included; without it those
   files show "No playable copy yet" and keep their originals.
3. The store's env, in a file only the store's account can read
   (`<APP_DIR>/store.env`):

   ```
   HOST=127.0.0.1
   ARCHIVE_STORE_PORT=4302
   ARCHIVE_STORE_DATA_DIR=<ARCHIVE_STORE_DIR>
   ARCHIVE_GRANT_PUBLIC_KEY=<the public half, on one line with \n>
   ARCHIVE_WEB_ORIGINS=https://<WEB_HOST>
   ARCHIVE_STORE_QUOTA_BYTES=<under the disk's free bytes; see above>
   # ARCHIVE_STORE_MAX_FILE_BYTES=5368709120
   ```

   Never `ARCHIVE_GRANT_PRIVATE_KEY`, `DATABASE_URL` or `ARCHIVE_DEV_ACCOUNT`.
   Keep `ARCHIVE_STORE_MAX_FILE_BYTES` the same as the api's
   `ARCHIVE_MAX_FILE_BYTES` (both 5 GiB by default): a file under the api's
   cap but over the store's is refused only once its upload has started. If
   the store says the key isn't a PEM public key, check that the service
   manager kept the `\n`s as written. Without the key the store still
   starts, says in its log that every grant is refused, and serves nothing.
4. Run `java -jar <APP_DIR>/archive-store.jar` as a service: under its own
   account, from `<APP_DIR>`, with that env file, started at boot, restarted
   when it fails, and only after the data dir's disk is there (if the disk
   comes later the store answers 503 until it does). Its log may name the
   data dir and ffmpeg's messages; it stays on that machine.

While the machine is off the store is away, and the status says
the machine is off, which is true.

## 3. The tunnel, outbound only

TODO: set up the tunnel.

Not verified. What the tunnel must do:

- Its client, on the owner's machine, connects out and forwards
  `https://<STORE_HOST>` to `http://127.0.0.1:4302`, and nothing else
  (any other hostname gets 404).
- Outbound only: nothing on the machine listens on a network interface (the
  store stays on 127.0.0.1), and no router port forward or firewall rule is
  needed. The tunnel's credentials are a secret: readable only by its own
  account, never in the repo.
- Request bodies of at least 8 MiB: the web sends uploads in 8 MiB chunks
  (the store takes up to 64 MiB).
- Slow answers: `complete` reads the whole file before it answers, and the
  api waits 30 s before it says the upload took too long and is kept. A
  tunnel that gives up on a slow answer sooner cuts that short. How long a
  5 GB video takes there is not measured.
- Range requests (video seeking) pass through, and nothing is cached: the
  store answers `Cache-Control: no-store`.
- With the machine off, the tunnel answers with its own error page. It has no
  `ApiError` body, so the api counts it as off, never as the store's refusal
  (tested with a fake store).

## 4. Vercel and Neon

Not built yet: the Vercel project, its headers for the web (`web/csp.ts`) and
the shared status cache. The api's container image is ready
(`api/Dockerfile`, checked in CI with `scripts/api-image.sh`); how Vercel's
Container runtime passes the port and wants the listener is not verified.

The api's env on Vercel:

- `HOST` and `ARCHIVE_API_PORT` as the runtime needs. The image sets no
  `HOST`, so until a deploy sets one the api listens on its own loopback and
  answers nobody.
- `DATABASE_URL` (Neon, pooled).
- `ARCHIVE_GRANT_PRIVATE_KEY`: the private half, there and nowhere else.
- `ARCHIVE_STORE_URL=https://<STORE_HOST>`.
- `ARCHIVE_WEB_ORIGINS=https://<WEB_HOST>`.
- `ARCHIVE_MAX_FILE_BYTES`, if set, the same as the store's cap.
- No `ARCHIVE_DEV_ACCOUNT`. It couldn't sign anyone in there anyway: local
  sign-in needs an api bound to loopback.
- Later, the OpenID Connect client's settings for app.gahyki.com
  (`docs/architecture.md`, Accounts and access).

## 5. Keys

- Make the pair on a trusted machine: `scripts/grant-keys.sh` prints both.
  The private half goes to Vercel's env only; the public half to the store's
  env. Don't run `scripts/grant-keys.sh --write` on the store's machine: it
  writes the private key into that copy's `.env`.
- To rotate: the new public key in the store's env and restart the store,
  then the new private key on Vercel. Grants in flight are refused once; the
  web asks for new ones (at most twice), and uploads resume.

## 6. Checks once it runs

- On that machine: `curl -s http://127.0.0.1:4302/health` gives
  `{"status":"ok"}`, and its list of listening sockets shows 4302 on
  127.0.0.1 only.
- From another network:
  `curl -s https://<STORE_HOST>/health` gives the same, and
  `curl -si https://<STORE_HOST>/blobs/00000000000000000000000000000000`
  gives 401 `grant_refused`, with no `Server` header and nothing about the
  machine.
- Stop the store: the Archive's status says off within about a minute; start
  it, and it says on within about a minute.

## What the owner decides

- The store's hostname and the web's, and who provides the tunnel.
- Where the data dir lives, and how it is backed up.
- Whether the machine stays on.
- The quota and the per-file cap (the same cap on the api and the store).
- How the code gets to the machine, and how Java 25 and ffmpeg are installed.
- Whether it is fine that anyone can tell when the machine is on. The store's
  hostname is public: the web's CSP names it on every page, the one before
  sign-in too, and every signed-in browser talks to the store directly. When
  the machine is on, the store answers any request, with or without a grant
  (`/health`, a 401 `grant_refused`, or a 404 for a path it doesn't have);
  when it is off, the tunnel's error page does. So the on and off times show to anyone who asks, whether or not
  `/health` needs a grant. Only something in front of the store that turns
  strangers away before the tunnel forwards them would hide that, and since
  browsers talk to the store directly it would ask every browser for a second
  sign-in. `/health` also answers 503 when the store runs without its data
  dir, where other routes still answer 401; a grant on `/health` would hide
  that one detail, at the cost of a contract change.
- Whether to put rate limits on the store's hostname at the tunnel.
