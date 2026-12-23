# Native SmartQR setup on Linux

The installer supports Debian, Ubuntu, and Raspberry Pi OS on 64-bit `x86_64` or `aarch64` hosts with systemd. It installs Node.js 22, PostgreSQL, Redis, Nginx, npm dependencies, database migrations, builds all SmartQR workspaces, and enables the `smartqr` and `nginx` services.

From the repository root:

```bash
PUBLIC_ORIGIN=https://your-domain.example bash scripts/linux/setup.sh
```

The default public origin is `https://smartqr.tiengion333.trade`. Set `PUBLIC_ORIGIN` to the hostname users will open. Nginx listens on `127.0.0.1:8080`; configure Cloudflare Tunnel or another reverse proxy to send the public hostname to that local address.

The setup creates `.env.pi` only when it does not exist. Keep that file private. Add Google OAuth and payment credentials there after setup. The installer does not install or configure `cloudflared`.
