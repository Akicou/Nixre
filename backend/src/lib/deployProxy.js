// Central deploy proxy — one HTTP listener that routes public traffic to
// deployed app containers living on core's docker network, and records every
// request into deploy_http_logs (the preserve-failed-requests data source).
//
// Routing order per Host header:
//   1. exact custom domain rows (deploy_domains)
//   2. vanity `<service.name>.<DEPLOY_BASE_DOMAIN>` when the name is unique
//      among currently serving services
//   3. deterministic `svc-<id>.<DEPLOY_BASE_DOMAIN>`
// Unmatched hosts get a plain "nothing routed" page, never panel traffic.
//
// HTTP request logging happens here because this is the only hop every
// response crosses regardless of how the user fronts it (host Caddy,
// Cloudflare Tunnel, direct port).

import http from 'node:http';
import net from 'node:net';
import ipaddr from 'ipaddr.js';
import { resolveRoute } from './deployPure.js';
import { reservedDomainSet, reservedDomainReason } from './domainVerify.js';

const LOG_FLUSH_MS = 2000;
const LOG_BUFFER_CAP = 10_000;
const ROUTE_CACHE_MS = 5000;
const WS_HEADER_MAX_BYTES = 16_384;

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function connectionNominatedHeaders(headers) {
  const nominated = new Set();
  const raw = headers?.connection;
  if (!raw) return nominated;
  const list = Array.isArray(raw) ? raw : [raw];
  for (const item of list) {
    for (const token of String(item).split(',')) {
      const name = token.trim().toLowerCase();
      if (name) nominated.add(name);
    }
  }
  return nominated;
}

function stripHopByHop(headers, { keepUpgrade = false } = {}) {
  const nominated = connectionNominatedHeaders(headers);
  const out = {};
  for (const [rawKey, value] of Object.entries(headers || {})) {
    const key = String(rawKey).toLowerCase();
    if (keepUpgrade && key === 'upgrade') {
      out[key] = value;
      continue;
    }
    if (HOP_BY_HOP_HEADERS.has(key) || nominated.has(key)) continue;
    out[key] = value;
  }
  return out;
}

function normalizeRemoteIp(raw) {
  const ip = String(raw || '').trim();
  if (!ip) return '';
  if (ip.startsWith('::ffff:')) {
    const v4 = ip.slice(7);
    if (net.isIP(v4) === 4) return v4;
  }
  return ip;
}

function isTrustedProxy(remoteAddress) {
  const ip = normalizeRemoteIp(remoteAddress);
  if (!ip || !net.isIP(ip)) return false;
  let parsed;
  try {
    parsed = ipaddr.parse(ip);
    if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) {
      parsed = parsed.toIPv4Address();
    }
  } catch {
    return false;
  }
  const configured = process.env.DEPLOY_TRUSTED_PROXIES;
  if (configured == null || configured.trim() === '') {
    return parsed.range() === 'loopback';
  }
  const rawList = configured.trim().toLowerCase();
  if (rawList === 'none' || rawList === 'false') return false;
  for (const entry of configured.split(',').map(s => s.trim()).filter(Boolean)) {
    if (entry.toLowerCase() === 'loopback') {
      if (parsed.range() === 'loopback') return true;
      continue;
    }
    try {
      if (entry.includes('/')) {
        const cidr = ipaddr.parseCIDR(entry);
        if (parsed.kind() === cidr[0].kind() && parsed.match(cidr)) return true;
      } else {
        let target = ipaddr.parse(entry);
        if (target.kind() === 'ipv6' && target.isIPv4MappedAddress()) {
          target = target.toIPv4Address();
        }
        if (parsed.kind() === target.kind() && parsed.toString() === target.toString()) {
          return true;
        }
      }
    } catch {
      /* ignore malformed entry */
    }
  }
  return false;
}

function computeForwardedHeaders(req) {
  const remote = normalizeRemoteIp(req.socket?.remoteAddress || '');
  const trusted = isTrustedProxy(remote);
  const incomingXff = trusted ? String(req.headers['x-forwarded-for'] || '').trim() : '';
  const xffParts = [];
  if (incomingXff) {
    for (const part of incomingXff.split(',')) {
      const cleaned = part.trim().replace(/[\r\n\0]/g, '');
      if (cleaned) xffParts.push(cleaned);
    }
  }
  if (remote) xffParts.push(remote.replace(/[\r\n\0]/g, ''));
  const rawProto = trusted ? String(req.headers['x-forwarded-proto'] || '').trim().toLowerCase() : '';
  const proto = rawProto === 'https' || rawProto === 'http'
    ? rawProto
    : (req.socket?.encrypted ? 'https' : 'http');
  return {
    xff: xffParts.join(', '),
    proto,
  };
}

// Pure: builds the routing table consumed by resolveRoute from DB rows.
export function buildRoutes(domainRows, serviceRows, baseDomain) {
  const routes = [];
  const reserved = reservedDomainSet();
  for (const row of domainRows || []) {
    // Ownership gate: an unverified domain is attached but parked. Routing it
    // anyway would let any space writer serve their container from a hostname
    // they do not control — including this instance's own.
    if (row.verified !== true || reservedDomainReason(row.domain, { baseDomain, reserved })) continue;
    // Custom domains stay routable even while a service is stopped so the
    // user gets an explicit "not accepting traffic" page instead of 404.
    routes.push({ host: String(row.domain).toLowerCase(), serviceId: row.service_id });
  }
  const base = String(baseDomain || '').toLowerCase().replace(/\.+$/, '');
  if (base) {
    // Count vanity names across ALL services (including stopped ones) so
    // stopping one tenant's service can never reassign its vanity hostname to
    // another tenant.
    const nameCounts = new Map();
    for (const svc of serviceRows || []) {
      const key = String(svc.name || '').toLowerCase();
      nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
    }
    for (const svc of serviceRows || []) {
      const stopped = svc.desired_state !== undefined && svc.desired_state !== 'running';
      const undeployed = Object.hasOwn(svc, 'current_deployment_id') && svc.current_deployment_id == null;
      if (stopped || undeployed) continue;
      const key = String(svc.name || '').toLowerCase();
      // Vanity form only when unambiguous across all services…
      if (nameCounts.get(key) === 1 && !/^svc-\d+$/i.test(key)) {
        routes.push({ host: `${key}.${base}`, serviceId: svc.id });
      }
      // …and the deterministic id form always exists.
      routes.push({ host: `svc-${svc.id}.${base}`, serviceId: svc.id });
    }
  }
  return routes.filter(route => !reserved.has(route.host.replace(/\.+$/, '')));
}

export function createDeployProxy({ pool, engine }) {
  const logBuffer = [];
  const stats = { flushed: 0, dropped: 0 };
  let flushTimer = null;

  const getBaseDomain = () => process.env.DEPLOY_BASE_DOMAIN || '';

  let cachedAt = 0;
  let cachedRoutes = [];

  async function refreshRoutes(force = false) {
    const nowMs = Date.now();
    if (!force && nowMs - cachedAt < ROUTE_CACHE_MS) return cachedRoutes;
    try {
      const [{ rows: domains }, { rows: services }] = await Promise.all([
        pool.query(
          `SELECT d.domain, d.service_id, d.verified FROM deploy_domains d
           JOIN deploy_services s ON s.id = d.service_id`,
        ),
        pool.query(
          `SELECT id, name, desired_state, current_deployment_id FROM deploy_services`,
        ),
      ]);
      cachedRoutes = buildRoutes(domains, services, getBaseDomain());
      cachedAt = nowMs;
    } catch (err) {
      // Fail OPEN, not closed. A transient database error used to wipe the
      // route table, which 404s every deployed app at once. Keeping the last
      // known-good table means a brief DB blip costs staleness (a few
      // seconds), not an outage.
      console.error('deploy proxy route refresh failed, keeping stale routes:', err.message);
      cachedAt = nowMs;
    }
    return cachedRoutes;
  }

  async function flushLogs() {
    if (!logBuffer.length) return;
    const batch = logBuffer.splice(0, logBuffer.length);
    const values = [];
    const params = [];
    batch.forEach((row, i) => {
      const o = i * 6;
      values.push(`($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6})`);
      params.push(
        row.service_id,
        row.method.slice(0, 16),
        String(row.path || '').slice(0, 500),
        row.status_code ?? null,
        row.duration_ms ?? null,
        row.ts,
      );
    });
    try {
      await pool.query(
        `INSERT INTO deploy_http_logs (service_id, method, path, status_code, duration_ms, ts)
         VALUES ${values.join(',')}`,
        params,
      );
      stats.flushed += batch.length;
    } catch (err) {
      stats.dropped += batch.length;
      console.error('deploy proxy http-log flush failed:', err.message);
    }
  }

  /**
   * Drop the query string (and fragment) before a path is persisted.
   *
   * Query strings routinely carry access tokens, password-reset codes and
   * personal data, and these rows are rendered in the HTTP log UI — storing
   * them put secrets into the database and onto the screen.
   */
  function redactPath(url) {
    const raw = String(url || '');
    const cut = raw.search(/[?#]/);
    const path = cut === -1 ? raw : raw.slice(0, cut);
    return path.slice(0, 500);
  }

  function recordLog(service_id, req, statusCode, t0) {
    if (logBuffer.length >= LOG_BUFFER_CAP) {
      logBuffer.shift();
      stats.dropped++;
    }
    logBuffer.push({
      service_id,
      method: req.method,
      path: redactPath(req.url),
      status_code: statusCode ?? null,
      duration_ms: Date.now() - t0,
      ts: Date.now(),
    });
  }

  function page(res, code, title, detailHtml) {
    if (res.headersSent) {
      res.end();
      return;
    }
    res.writeHead(code, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
        `<body style="font-family:system-ui;background:#0f1115;color:#e7e9ee;display:grid;place-items:center;height:95vh;margin:0">` +
        `<div style="text-align:center"><div style="font-size:15px;color:#9aa1ac">${title}</div>` +
        `<div style="margin-top:8px;font-size:13px;color:#6b7280">${detailHtml}</div></div></body>`,
    );
  }

  async function routeHost(hostHeader) {
    const routes = await refreshRoutes();
    const host = String(hostHeader || '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.+$/, '');
    const serviceId = resolveRoute(host, routes);
    if (serviceId == null) return { matched: false, serviceId: null, target: null };
    const target = await engine.findServiceTarget(serviceId);
    return { matched: true, serviceId, target };
  }

  async function handle(req, res) {
    const t0 = Date.now();

    if (req.url === '/_nixre_healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, proxy: true }));
      return;
    }

    const routed = await routeHost(req.headers.host).catch(err => {
      console.error('deploy proxy routing error:', err.message);
      return { matched: false, serviceId: null, target: null };
    });

    if (!routed.matched) {
      const baseDomain = getBaseDomain();
      page(
        res,
        404,
        'No Nixre deployment for this address',
        baseDomain
          ? `Attach the domain to your service in Nixre, or use <code>svc-&lt;id&gt;.${baseDomain}</code>.`
          : 'Attach a custom domain to your service, or set DEPLOY_BASE_DOMAIN for automatic addresses.',
      );
      return;
    }

    if (!routed.target) {
      page(
        res,
        503,
        'This app is not accepting traffic right now',
        'It may be starting up, stopped, or its latest release failed.',
      );
      recordLog(routed.serviceId, req, 503, t0);
      return;
    }

    await pipeToContainer(req, res, routed).catch(() => {});
    recordLog(routed.serviceId, req, res.statusCode ?? null, t0);
  }

  function pipeToContainer(req, res, routed) {
    const { target } = routed;
    return new Promise(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const originalHost = req.headers.host || '';
      const headers = stripHopByHop(req.headers);
      const { xff, proto } = computeForwardedHeaders(req);
      if (xff) headers['x-forwarded-for'] = xff;
      else delete headers['x-forwarded-for'];
      headers['x-forwarded-proto'] = proto;
      headers['x-forwarded-host'] = originalHost;
      headers.host = originalHost;

      const upstream = http.request({
        host: target.ip,
        port: target.port,
        path: req.url,
        method: req.method,
        headers,
      });
      // Idle timeout for app traffic. Configurable because streaming AI
      // gateways legitimately pause between tokens for minutes during long
      // reasoning; the default stays conservative for ordinary web apps.
      const upstreamTimeoutMs = Number(process.env.DEPLOY_PROXY_TIMEOUT_MS || 120_000);
      upstream.setTimeout(upstreamTimeoutMs, () =>
        upstream.destroy(new Error('upstream timeout')),
      );
      upstream.on('error', () => {
        page(res, 502, 'Upstream error', 'The app container dropped the connection.');
        done();
      });
      upstream.on('response', ures => {
        const resHeaders = stripHopByHop(ures.headers);
        res.writeHead(ures.statusCode || 502, resHeaders);
        ures.pipe(res);
        ures.on('end', done);
        ures.on('close', done);
        ures.on('error', () => {
          res.destroy();
          done();
        });
      });
      res.on('close', () => {
        if (!res.writableFinished) upstream.destroy();
        done();
      });
      req.on('error', () => {
        upstream.destroy();
        done();
      });
      req.pipe(upstream);
    });
  }

  /**
   * Flatten request headers into safe `Name: value` strings.
   * Hop-by-hop and Connection-nominated headers are dropped (they describe our
   * connection, not the upstream one) and anything containing CR/LF — i.e. a
   * header-injection attempt — is discarded rather than escaped.
   */
  function safeHeaderLines(headers) {
    // Only headers that describe OUR hop, or that we set ourselves below.
    // `upgrade` and `sec-websocket-*` are deliberately forwarded — a WebSocket
    // proxy that drops them does not proxy WebSockets.
    const nominated = connectionNominatedHeaders(headers);
    const skip = new Set([
      ...HOP_BY_HOP_HEADERS,
      ...nominated,
      'x-forwarded-for',
      'x-forwarded-proto',
      'x-forwarded-host',
      'content-length',
    ]);
    skip.delete('upgrade');
    const out = [];
    for (const [rawKey, rawValue] of Object.entries(headers || {})) {
      const key = String(rawKey).toLowerCase();
      if (skip.has(key)) continue;
      if (!/^[a-z0-9-]+$/.test(key)) continue;
      const values = Array.isArray(rawValue) ? rawValue : [rawValue];
      for (const v of values) {
        const value = String(v ?? '');
        // A newline here would terminate the header block early. Refuse it.
        if (/[\r\n\0]/.test(value)) continue;
        out.push(`${key}: ${value}`);
      }
    }
    return out;
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(err => {
      console.error('deploy proxy handler crashed:', err.message);
      page(res, 500, 'Proxy error', '');
    });
  });

  // Strict WebSocket pass-through for apps that need it.
  server.on('upgrade', (req, socket, head) => {
    const upgradeHeader = String(req.headers.upgrade || '').trim().toLowerCase();
    const method = String(req.method || '').toUpperCase();
    const badUrl = !req.url || /[\r\n\0]/.test(req.url);
    const hasBodyHeaders =
      req.headers['content-length'] !== undefined ||
      req.headers['transfer-encoding'] !== undefined;
    if (method !== 'GET' || upgradeHeader !== 'websocket' || badUrl || hasBodyHeaders) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    let upstream;
    const timer = setTimeout(() => {
      upstream?.destroy(new Error('WebSocket upstream connect timed out'));
      socket.destroy();
    }, 5000);
    timer.unref();
    socket.on('error', () => upstream?.destroy());
    socket.on('close', () => { clearTimeout(timer); upstream?.destroy(); });
    void (async () => {
      const routed = await routeHost(req.headers.host).catch(() => ({ target: null }));
      if (socket.destroyed) return;
      if (!routed.target) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const { xff, proto } = computeForwardedHeaders(req);
      const originalHost = String(req.headers.host || '').replace(/[\r\n\0]/g, '');
      const wsIdleMs = Number(process.env.DEPLOY_WS_IDLE_TIMEOUT_MS || 300_000);

      upstream = net.connect(routed.target.port, routed.target.ip, () => {
        const lines = [
          `GET ${req.url} HTTP/1.1`,
          ...safeHeaderLines(req.headers),
          ...(xff ? [`x-forwarded-for: ${xff}`] : []),
          `x-forwarded-proto: ${proto}`,
          ...(originalHost ? [`x-forwarded-host: ${originalHost}`] : []),
          'connection: Upgrade',
          '',
        ];
        upstream.write(lines.join('\r\n') + '\r\n');
        if (head?.length) upstream.write(head);

        // Inspect upstream HTTP status line BEFORE establishing a bidirectional
        // tunnel. Only 101 Switching Protocols may transition to raw WS piping.
        let headerBuf = Buffer.alloc(0);
        const onHandshakeData = chunk => {
          headerBuf = Buffer.concat([headerBuf, chunk]);
          const endIdx = headerBuf.indexOf('\r\n\r\n');
          if (endIdx === -1) {
            if (headerBuf.length > WS_HEADER_MAX_BYTES) {
              upstream.off('data', onHandshakeData);
              upstream.destroy();
              socket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
              socket.destroy();
            }
            return;
          }
          upstream.off('data', onHandshakeData);
          const headText = headerBuf.subarray(0, endIdx).toString('latin1');
          const statusLine = headText.split('\r\n', 1)[0] || '';
          const match = /^HTTP\/1\.[01]\s+(\d{3})\b/.exec(statusLine);
          const statusCode = match ? Number(match[1]) : 0;
          if (statusCode !== 101) {
            // Non-101 response: forward upstream response one-way and close
            // without ever piping client bytes into the upstream socket.
            if (match) {
              socket.write(headerBuf);
              upstream.pipe(socket);
              upstream.once('end', () => socket.end());
            } else {
              socket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
              socket.destroy();
              upstream.destroy();
            }
            return;
          }
          socket.write(headerBuf);
          if (wsIdleMs > 0) {
            socket.setTimeout(wsIdleMs, () => {
              upstream?.destroy();
              socket.destroy();
            });
            upstream.setTimeout(wsIdleMs, () => {
              upstream?.destroy();
              socket.destroy();
            });
          }
          socket.pipe(upstream);
          upstream.pipe(socket);
        };
        upstream.on('data', onHandshakeData);
      });
      // Connect failures happen BEFORE the connect callback. Always install
      // handlers immediately, including while a client is still handshaking.
      upstream.once('connect', () => clearTimeout(timer));
      upstream.on('error', () => socket.destroy());
      upstream.on('close', () => { clearTimeout(timer); socket.destroy(); });
    })().catch(() => socket.destroy());
  });

  async function listen(port = Number(process.env.DEPLOY_PROXY_PORT || 3003), bindAddress) {
    flushTimer = setInterval(() => void flushLogs(), LOG_FLUSH_MS);
    flushTimer.unref();
    return new Promise(resolve => server.listen(port, bindAddress, () => resolve(server.address())));
  }

  async function stop() {
    if (flushTimer) clearInterval(flushTimer);
    await flushLogs();
    await new Promise(resolve => server.close(resolve));
  }

  return {
    server,
    listen,
    stop,
    handle,
    routeHost,
    refreshRoutes: () => refreshRoutes(true),
    invalidateRoutes: () => (cachedAt = 0),
    stats: () => ({ ...stats, pending: logBuffer.length }),
  };
}
