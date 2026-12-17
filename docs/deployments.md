# Deployments

Run any directory of a repo as a long-lived Docker service. You supply the Dockerfile.

## Flow

1. Repo → **Deployments** → *New service*. One repo can host several services. **Duplicate…** copies config and secrets.
2. Set the root directory, **Detect Dockerfiles**, pick one, then port, CPU/RAM limits and env vars.
3. Pushes to the watched branch auto-deploy. Any ref or sha can be deployed by hand.
4. Builds stream live over SSE. Releases are blue/green: the new container must pass health probes first. A failed build or release leaves the serving container alone and shows a red banner. History supports logs, redeploy and rollback.
5. After a reboot, core recreates containers from stored images.

A space's **Deployments** tab lists all its services with a live activity feed. Layout options: [repository-layouts.md](repository-layouts.md). Runtime options and bind-mount policy: [deployments-runtime.md](deployments-runtime.md).

A Dockerfile is user-supplied code. Deployed apps run on the `nixre-apps` network and cannot reach Postgres.

## Env vars

Edit singly or as a whole `.env` (wizard **Paste .env**, or the service's env tab).

- Names match `[A-Za-z_][a-zA-Z0-9_]*`, no duplicates, max 100.
- `KEY=value`, optional `export`, quotes stripped, comments and blanks ignored.
- Saving replaces the full set and applies on the next deploy.

## Routing traffic

Apps are never port-published. A proxy inside core listens on `DEPLOY_PROXY_PORT` (default `3003`, loopback) and routes by Host header.

- **Cloudflare Tunnel**: point the catch-all ingress at `:3003`. Attach a domain under **Deployments → Domains** and pick *Cloudflare Tunnel*. With `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_TUNNEL_ID` set, core creates and removes the CNAME. The token needs `Zone:Read` + `DNS:Edit` on each zone.
- **Host Caddy/Nginx**: A record to the server, then:

  ```
  app.example.com {
      reverse_proxy 127.0.0.1:3003
  }
  ```

## Observability

- **HTTP logs**: failures at or above `preserve_status_min` (default 400) kept 7 days, others 24 hours.
- **Resources**: CPU/memory caps via `NanoCpus`/`Memory`; `docker stats` sampled about every 10s.
- **Uptime**: probed about every 30s, charted over 24h/7d/30d.

## Config

| Env | Default | Purpose |
| --- | --- | --- |
| `DEPLOY_PROXY_PORT` | `3003` | App traffic listener (`0` disables) |
| `DEPLOY_PROXY_BIND` | `127.0.0.1` | Compose publish binding |
| `DEPLOY_BASE_DOMAIN` | none | Enables `<name>` / `svc-<id>` routing |
| `DEPLOY_HEALTH_TIMEOUT_MS` | `30000` | Max wait for a new release |
| `DEPLOY_PROBE_MS` / `DEPLOY_METRICS_MS` / `DEPLOY_SWEEP_MS` | `30s` / `10s` / `60s` | Probe, stats, reconcile |
| `TUNNEL_METRICS_URL` | none | cloudflared metrics endpoint |
| `TUNNEL_PROBE_MS` | `30s` | Tunnel health sampling |
