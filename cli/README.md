# `nixre` CLI

A single-file, zero-dependency CLI for a Nixre instance: repos, spaces, and the
whole deployment lifecycle (create, env, deploy, logs, domains, rollback) without
touching the web UI. It talks to the same JSON API the UI uses — see
[`skills/nixre/references/deploy-api.md`](../skills/nixre/references/deploy-api.md).

Requires **Node 18+** (uses the built-in `fetch`). No npm install.

## Install

One file, needs **Node 18+** (check with `node --version`). No npm, no build.
Install it **on PATH** so `nixre` is globally available from any directory and
any later shell/agent session (don't leave it in the current directory).

```bash
mkdir -p ~/.local/bin
curl -fsSL https://nixre.dev/nixre.mjs -o ~/.local/bin/nixre
chmod +x ~/.local/bin/nixre

# make sure ~/.local/bin is on PATH (idempotent; also add to ~/.zshrc / ~/.profile if used)
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc; export PATH="$HOME/.local/bin:$PATH";; esac

# or system-wide (all users / agents, no shell-rc changes):
# sudo install -m 755 ~/.local/bin/nixre /usr/local/bin/nixre

# verify from a fresh shell, from another directory
cd / && nixre --version && nixre --help
```

Alternatives:

- no curl: `wget -qO ~/.local/bin/nixre https://nixre.dev/nixre.mjs && chmod +x ~/.local/bin/nixre`
- from the repo: `https://raw.githubusercontent.com/Akicou/Nixre/main/cli/nixre.mjs`
- no write access to `~/.local/bin`: put it in any dir on PATH (`sudo install -m755 nixre /usr/local/bin/nixre`)
- no install at all: save to `/tmp/nixre.mjs` and run `node /tmp/nixre.mjs --help`
- Windows (PowerShell): `irm https://nixre.dev/nixre.mjs -OutFile "$env:USERPROFILE\nixre.mjs"` then `node "$env:USERPROFILE\nixre.mjs" --help`

## Log in

The token is a personal access token (`nxp_…`), minted under **Settings → Access
Tokens** in the Nixre UI (or `POST /api/v1/user/tokens`).

```bash
# non-interactive (agents): saves URL + token after verifying them
nixre login --url https://git.example.com --token nxp_...

# or skip the config file — env vars work for every command
export NIXRE_URL=https://git.example.com
export NIXRE_TOKEN=nxp_...

nixre whoami
nixre doctor      # URL, token, /user, /spaces, deployments overview
```

`login` with no `--token` prompts (hidden input). The config file is
`~/.config/nixre/config.json` (0600); override with:

| Precedence | URL | Token |
|---|---|---|
| 1 | `--url` | `--token` |
| 2 | `NIXRE_URL` | `NIXRE_TOKEN` |
| 3 | config file | config file |

`NIXRE_CONFIG=/path/to/config.json` points at another config file.

## Commands

```
nixre [--url URL] [--token TOKEN] [--json] <command> [subcommand] [options]
```

### Forge

| Command | What it does |
|---|---|
| `nixre spaces ls` | list spaces |
| `nixre repos ls [--space SPACE]` | list repositories |
| `nixre repo create <space>/<name> [--description TEXT] [--public] [--readme] [--branch main]` | create a repo |
| `nixre cat <space>/<repo> <path> [--ref REF]` | print a raw file |

### Deployments

| Command | What it does |
|---|---|
| `nixre deploy ls [--space SPACE]` | all services with status, limits, latest deploy, requests/24h |
| `nixre deploy show <space>/<repo> <service>` | one service: config, domains, latest deployment |
| `nixre deploy create <space>/<repo> <name> --port PORT [options]` | create a service |
| `nixre deploy set <space>/<repo> <service> [options]` | change limits/port/branch/auto-deploy/env/runtime options |
| `nixre deploy rm <space>/<repo> <service> [--yes]` | delete the service and its history |
| `nixre deploy dockerfiles <space>/<repo> [--root-dir DIR] [--ref REF]` | list Dockerfiles in the repo |
| `nixre deploy history <space>/<repo> <service> [--limit N]` | deployment history |
| `nixre deploy run <space>/<repo> <service> [--ref REF] [--no-follow]` | trigger a deploy and follow it to `live`/`failed` (SSE), exit code 2 on failure |
| `nixre deploy logs <space>/<repo> <service> [--deployment latest\|failed\|ID] [--stream build\|runtime\|all] [--tail N] [--follow]` | build/runtime logs or live events |
| `nixre deploy redeploy <space>/<repo> <service> [deployment] [--follow]` | rebuild + redeploy a past deployment |
| `nixre deploy rollback <space>/<repo> <service> [deployment] [--follow]` | re-release a past image (no rebuild) |
| `nixre deploy cancel <space>/<repo> <service> [deployment]` | cancel the running deployment |
| `nixre deploy events <space>/<repo> <service>` | raw SSE event stream |

`deploy create` options:

```
--port N                  container port (required)
--root-dir DIR            build context (default .)
--dockerfile PATH         relative to root-dir (default Dockerfile)
--branch BRANCH           default: repo default branch
--cpu N                   default 1
--memory MB               default 512
--auto-deploy / --no-auto-deploy   default: on
--health-path PATH        health probe path (default /)
--health-timeout MS
--env KEY=VALUE           repeatable
--env-file FILE           .env file (or - for stdin)
--deploy                  trigger the first deploy right away and follow it
```

`deploy set` accepts `--cpu --memory --port --branch --root-dir --dockerfile
--auto-deploy/--no-auto-deploy --desired-state running|stopped --health-path
--health-timeout --env --env-file --rm-env` (runtime options are merged with
the existing ones before the PATCH, since the API replaces that object).

### Environment variables

Values are encrypted at rest and never listed — `env ls` shows names only.

| Command | What it does |
|---|---|
| `nixre deploy env ls <space>/<repo> <service>` | variable names + last update |
| `nixre deploy env get <space>/<repo> <service> KEY --reveal` | print one value |
| `nixre deploy env set <space>/<repo> <service> KEY=VALUE … [--from-file .env] [--rm-env KEY]` | partial merge (PATCH) — other vars untouched |
| `nixre deploy env rm <space>/<repo> <service> KEY` | remove one |

Changes apply on the **next deploy**.

### Domains

| Command | What it does |
|---|---|
| `nixre deploy domain ls <space>/<repo> <service>` | list domains + verification/DNS status |
| `nixre deploy domain add <space>/<repo> <service> HOST [--kind tunnel\|caddy] [--confirm-tls-depth]` | attach a domain; prints DNS rows if not auto-created |
| `nixre deploy domain verify <space>/<repo> <service> HOST [--force]` | verify |
| `nixre deploy domain dns <space>/<repo> <service> HOST` | retry Cloudflare DNS provisioning |
| `nixre deploy domain rm <space>/<repo> <service> HOST` | detach |

Multi-level hosts (`a.b.example.com`) hit the API's `409 TLS_DEPTH_CONFIRMATION`
gate; the CLI explains it and `--confirm-tls-depth` retries with `confirm: true`.

### Repo context from git

Inside a clone whose `origin` points at the instance (`…/git/space/repo.git` or
`ssh://git@…/space/repo.git`) the `<space>/<repo>` argument can be omitted:

```bash
nixre deploy show serper          # uses origin's space/repo
nixre deploy run serper --no-follow
```

## Examples

```bash
# Create a service with a health path, set a secret, deploy, watch it go live
nixre deploy create Lyan/unlimitedserper serper --port 3000 --memory 1536 \
  --health-path /healthz --env-file .env --deploy

# Read why the last deploy failed
nixre deploy logs Lyan/unlimitedserper serper --deployment failed --stream all --tail 80

# Set one env var without touching the rest, then redeploy
nixre deploy env set Lyan/unlimitedserper serper STRIPE_KEY=sk_live_… --rm-env OLD_FLAG
nixre deploy run Lyan/unlimitedserper serper

# Attach a custom domain
nixre deploy domain add Lyan/unlimitedserper serper serper.example.com --kind tunnel

# Machine-readable output
nixre --json deploy ls | jq '.[].name'
```

## Output conventions

- Colors only on a TTY; `NO_COLOR=1` or `--no-color` disables them.
- `--json` prints the raw API object(s) — every command supports it.
- Exit codes: `0` ok, `1` error (reason on stderr), `2` a followed deploy failed
  or was cancelled.
- Errors from the API show the HTTP status and the API's `message`; a few carry
  a `code` (`TLS_DEPTH_CONFIRMATION`) that the CLI turns into a helpful hint.

## Tests

```bash
cd cli && npm test        # node --test (11 tests, in-process mock API — no network)
```
