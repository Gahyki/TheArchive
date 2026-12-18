# The Archive

A premium file archive, like a small Google Drive, except the files live on
the owner's own machine. Photos and videos from Apple and Android phones
(JPEG, PNG, HEIC/HEIF, WebP, MP4, MOV), PDFs and audio (MP3, M4A, AAC), in
folders; tags for the day a thing was made and who is in it; and a status
that shows whether the owner's machine is on. Selecting a file shows its
details; nothing opens until you press View. Owner and premium accounts get
in; members don't.

This is the console and the api, with the store away: the console signs in,
makes and manages folders and shows the PC as off, and an upload gets the
PC-off answer and files nothing. The store (the file server on the owner's
machine) and the end-to-end tests come in the next PR.

Not deployed yet: everything runs locally, on loopback.

## Layout

- `web/` React + Vite + Tailwind app (TypeScript); `ui-tests/` its Playwright
  tests, against a mock api and store
- `api/` Kotlin Spring Boot api: accounts, folders and files in Postgres,
  grants, the PC status; `api/Dockerfile` its GraalVM native image
- `grant/` the grant format the api signs and the store checks
- `openapi/` the contract: `api.yaml`, `store.yaml`, shared test cases, the
  spec checker
- `scripts/` local dev, checks, the leak guard
- `docs/` [architecture.md](docs/architecture.md) (design, contracts,
  security and leak rules)

## Prerequisites

- Java 25 (Temurin). GraalVM 25 for the api's native image and verify's pin
  check.
- Node 26, for the web.
- Docker, for a throwaway Postgres (and for Biome's lint where its binary
  doesn't run on the host).

These docs run Java and Node through [mise](https://mise.jdx.dev):
`mise exec java@temurin-25.0.5+8.0.LTS -- ...` and `mise exec node@26 -- ...`.
The scripts do that themselves when mise is there.

## Set up

```
mise exec node@26 -- npm ci
cp .env.example .env
scripts/grant-keys.sh --write    # a new grant key pair into .env (mode 600)
```

A local Postgres on loopback, with a random password, gone when it stops:

```
export POSTGRES_PASSWORD=$(openssl rand -hex 16)
docker run --rm -d --name archive-dev-pg -e POSTGRES_PASSWORD -p 127.0.0.1:5432:5432 postgres:17-alpine
```

Then, in `.env`:

- `DATABASE_URL=postgres://postgres:<that password>@127.0.0.1:5432/postgres`
- `ARCHIVE_DEV_ACCOUNT=you@example.com:owner` (or `:premium`): local sign-in,
  until sign-in from app.gahyki.com exists. Unset, every request is refused.
  It admits only browsers on this machine, and only while the api listens on
  loopback; never forward the web or api port while it is set.

## Run

```
scripts/dev.sh              # api :4301, web :4300, both on 127.0.0.1
scripts/dev.sh --preview    # the same, with the built app on :4300 in place of the dev server
```

Open http://127.0.0.1:4300. The api runs its migrations at start. The web
never gets the api's secrets from `.env`.

The web `scripts/dev.sh` runs is Vite's dev server, for this machine only:
its pages, imports and error pages show local paths (file names, `/@fs/`
URLs). It reads only `web/` and `node_modules`.
For a preview, use `--preview`: it builds the app, checks the build holds no
local path (`scripts/check-web-build.sh`) and serves it with `vite preview`,
with the deployed headers and the same `/api` proxy. The built app hides local
paths, not sign-in: while `ARCHIVE_DEV_ACCOUNT` is set, a preview stays on this
machine too (never forward its port; Set up, above).

## Test

```
scripts/verify.sh . local 0                    # leak guard, Gradle build and every Kotlin test
                                               # (throwaway Postgres), pins, web checks and unit tests,
                                               # and no local path in the built app
scripts/ui.sh . local 4400                     # Playwright, mocked api and store (desktop, phone)
```

`ui.sh` runs the committed HEAD in a temp copy.

The api's native image:

```
mise exec java@graalvm-community-25.0.2 -- ./gradlew --no-daemon -Pnative :api:nativeCompile
scripts/api-image.sh local 4430                # builds api/Dockerfile and checks the image starts
```

CI (`.github/workflows/ci.yml`) runs all of the above. The leak guard reads
every commit reachable from HEAD: run it (or verify) before any push, since CI
only runs after one.
