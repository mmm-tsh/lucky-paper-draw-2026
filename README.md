# Lucky Paper Draw

A Korean-language lucky paper draw website with a public draw page and a protected admin dashboard.

## Features

- Public draw page at `/draw`; admin dashboard at `/admin`.
- Butter-yellow, cream and pastel design using the supplied hero photo (`public/lucky-main.jpeg`).
- Admin password authentication with server-side sessions and rate-limited login attempts.
- Add, edit and remove up to 100 prize ranks; set rank label, gift label and quantity.
- Quantity-based weighted random draw without participant names.
- Batch inventory deduction inside a SQLite transaction.
- One-at-a-time reveal; the server prevents another batch until every paper in the active batch is revealed.
- Persistent inventory and draw history in SQLite.
- Admin-only inventory, records and CSV export.

## Run locally

Requires Node.js 20 or newer.

1. Copy `.env.example` to `.env`.
2. Set `ADMIN_PASSWORD` to a unique password of at least 12 characters.
3. Set `SESSION_SECRET` to a random secret of at least 32 characters.
4. Install and start:

```bash
npm install
npm start
```

Open `http://localhost:3000/draw` for the public page and `http://localhost:3000/admin` for administration.

## Deployment notes

Deploy this as a Node.js web service, not as a static-only site. Configure `ADMIN_PASSWORD`, `SESSION_SECRET`, and `NODE_ENV=production` in the host's environment settings. Use HTTPS. Mount a persistent disk at the app's `data/` directory so the SQLite database and sessions survive restarts and redeployments. Back up `data/lucky-draw.sqlite` regularly.

The public draw URL is `/draw`; share that URL with participants. Keep `/admin` private and do not share the admin password. The dashboard and all admin APIs require a valid server-side session.

## Operational behavior

Starting a batch reserves and deducts all papers immediately. The batch is then revealed one paper at a time. The server refuses to start another batch or modify prize settings while a batch is still active. Once the final paper is revealed, the next batch can begin. This prevents inventory from being drawn twice even if multiple visitors attempt to draw at the same time.

The app uses SQLite and is suitable for a small-to-medium event deployment on a single persistent Node.js instance. For a multi-instance or high-traffic deployment, replace SQLite with a shared transactional database such as PostgreSQL and use a shared session store.
