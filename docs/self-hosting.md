# Self-hosting and exposure

Two ways to put an instance online. **A (Cloudflare Tunnel)** needs no port forwarding or public IP. **B** is a plain A record plus Caddy ACME.

## A: Cloudflare Tunnel

1. Create the tunnel:

   ```bash
   cloudflared tunnel login
   cloudflared tunnel create nixre
   ```

2. `~/.cloudflared/config-nixre.yml`:

   ```yaml
   tunnel: <tunnel-id>
   credentials-file: /home/<user>/.cloudflared/<tunnel-id>.json
   ingress:
     - hostname: git.example.com
       service: http://localhost:3000
     - hostname: ssh.example.com
       service: ssh://localhost:3022
     - service: http_status:404
   ```

3. DNS: `cloudflared tunnel route dns nixre git.example.com` (and `ssh.…`), or add proxied CNAMEs to `<tunnel-id>.cfargotunnel.com` by hand.

4. Run as a user service (`sudo loginctl enable-linger $USER` so it survives logout):

   ```ini
   [Unit]
   Description=cloudflared tunnel for nixre
   After=network-online.target
   Wants=network-online.target

   [Service]
   ExecStart=/usr/local/bin/cloudflared --no-autoupdate --config %h/.cloudflared/config-nixre.yml tunnel run
   Restart=on-failure
   RestartSec=5

   [Install]
   WantedBy=default.target
   ```

   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now cloudflared-nixre
   ```

5. Cloudflare SSL/TLS mode **Full** is enough.

New proxied records can hit stale NXDOMAIN caches for a few minutes. Flush DNS (`ipconfig /flushdns` on Windows) or restart the browser.

### SSH clients

Install `cloudflared` and add to `~/.ssh/config`:

```sshconfig
Host git.example.com
    ProxyCommand cloudflared access ssh --hostname ssh.example.com
```

Then `git clone git@git.example.com:<space>/<repo>.git`.

## B: Direct exposure

1. **DNS**: A record `git` → your public IPv4 (`curl ifconfig.me`), TTL 300s.
2. **Router**: forward TCP `80` and `443` to the server. On a Sunrise Connect Box 3: `http://192.168.1.1` → Advanced settings → Security → Port forwarding. If the option is missing you are on DS-Lite; ask your ISP for a public IPv4 dual-stack profile.
3. **Caddy**:

   ```caddyfile
   git.yourdomain.com {
       handle /api/v1/internal/* {
           respond 404
       }
       handle /api/* {
           reverse_proxy 127.0.0.1:3001
       }
       handle /git/* {
           reverse_proxy 127.0.0.1:3001
       }
       handle {
           root * /opt/nixre/ui/dist
           try_files {path} /index.html
           file_server
       }
   }
   ```

   `sudo systemctl restart caddy`. It completes ACME itself.

## Proxy identity and domains

- Set `TRUSTED_PROXY_CIDRS` on core, and for tunnels `NIXRE_TRUSTED_EDGE_CIDRS` on Caddy. Otherwise every visitor shares one rate-limit bucket. Never trust shared app subnets.
- Private AI/STT origins need approval via `NIXRE_AI_PRIVATE_ORIGINS`.
- New custom domains stay parked until TXT proof or admin approval. `NIXRE_RESERVED_DOMAINS` protects your own hostnames.
