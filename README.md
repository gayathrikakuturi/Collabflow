# CollabFlow: Real-Time Collaborative Team Task Board

A multi-user Kanban platform where teammates share workspaces and see task moves and audit entries the instant they happen, with no page refresh. Built on a three-service microservices architecture with centralized JWT authentication.

![Node](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/React-Vite-61DAFB?logo=react&logoColor=black)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![WebSocket](https://img.shields.io/badge/Realtime-WebSocket-010101)

> Add a screenshot or GIF here: `docs/demo.gif` (two browser windows side by side showing a task move syncing live).

## Features

- **Authentication:** register and login with bcrypt-hashed passwords and 8-hour JWTs.
- **Workspaces:** create workspaces, invite teammates by email, and use role-based access (`OWNER` / `MEMBER`).
- **Kanban board:** tasks flow through `TODO`, `IN_PROGRESS` and `DONE`, with drag-and-drop or button moves.
- **Live sync:** task changes and activity entries are pushed to every connected teammate over WebSockets.
- **Audit trail:** every action is stored in an append-only `activity_logs` table, enforced by a database trigger.
- **Resilient client:** the WebSocket reconnects automatically and shows a Live/Offline indicator.

## Architecture

```
React + Vite (:5173)
        |
        v
API Gateway (:4000) -- JWT verify, x-user-id injection, REST + WS proxy
        |                         |
        v                         v
Board & Task Service (:4001)   Realtime & Activity Service (:4002)
  workspaces, members, tasks     audit log + WebSocket rooms
        |                         ^
        +-- POST /internal/events +
                  |
                  v
         PostgreSQL (FK-constrained relational schema)
```

| Service | Port | Responsibility |
|---|---|---|
| `gateway` | 4000 | Registration and login, JWT verification, strips and re-injects the `x-user-id` header, proxies REST and WebSocket traffic |
| `board-service` | 4001 | Workspaces, many-to-many membership, task lifecycle, transactions, emits events to the realtime service |
| `realtime-service` | 4002 | Receives internal events, writes audit logs, broadcasts to per-workspace WebSocket rooms, serves activity history |

### Key design decisions

- **Single auth boundary:** only the gateway issues and verifies tokens. It deletes any client-supplied `x-user-id` and sets its own, so downstream services can trust the header. These services must not be exposed publicly.
- **Authorization at the data layer:** every workspace route checks `workspace_members`, and only owners can invite.
- **ACID transactions:** workspace creation (workspace row plus owner membership) is atomic. Task updates use `SELECT ... FOR UPDATE` before `UPDATE` to avoid lost updates.
- **Service-to-service events:** the board service posts to `/internal/events` with a shared `INTERNAL_KEY`. The realtime service persists the log first, then broadcasts.
- **Secure WebSockets:** the handshake verifies the JWT and workspace membership before the socket joins a room.
- **Immutable audit log:** a PostgreSQL trigger rejects `UPDATE` and `DELETE` on `activity_logs`.

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React, Vite, Axios, native WebSocket API, CSS3 |
| Backend | Node.js, Express, `http-proxy-middleware`, `ws` |
| Database | PostgreSQL (foreign keys, check constraints, transactions, triggers) |
| Security | JWT (`jsonwebtoken`), `bcrypt` |

## Getting started

**Prerequisites:** Node.js 18+ and either Docker or a local PostgreSQL 14+.

```bash
# 1. Configure environment
cp .env.example .env          # set JWT_SECRET and INTERNAL_KEY to long random strings

# 2. Start PostgreSQL (Docker)
docker compose up -d

# 3. Install all packages and create the schema
npm run install:all
npm run db:init

# 4. Run gateway, board, realtime and frontend together
npm run dev
```

Open **http://localhost:5173**.

> **Windows note:** if a local PostgreSQL service already uses port 5432, change the compose port mapping to `"5433:5432"` and set
> `DATABASE_URL=postgres://collab:collab@127.0.0.1:5433/collabflow` in `.env`.

### Try the real-time sync

1. Register two accounts (use a private window for the second).
2. Create a workspace with the first account and invite the second account's email.
3. Open the same workspace in both windows and drag a task between columns.
4. The other window updates immediately and the activity feed gains an entry.

## Environment variables

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_SECRET` | Signing secret for access tokens |
| `INTERNAL_KEY` | Shared secret for board-service to realtime-service events |
| `GATEWAY_PORT` / `BOARD_PORT` / `REALTIME_PORT` | Service ports (defaults 4000 / 4001 / 4002) |
| `BOARD_URL` / `REALTIME_URL` | Upstream URLs used by the gateway and board service |

## API reference (via the gateway)

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/auth/register` | Create an account |
| POST | `/api/auth/login` | Sign in and receive a JWT |
| GET / POST | `/api/workspaces` | List or create workspaces |
| GET / POST | `/api/workspaces/:id/members` | List members, or invite by email (owner only) |
| GET / POST | `/api/workspaces/:id/tasks` | List or create tasks |
| PATCH / DELETE | `/api/workspaces/:id/tasks/:taskId` | Update status or title, or delete |
| GET | `/api/activity/:workspaceId` | Latest 50 audit entries |
| WS | `/ws?token=...&workspaceId=...` | Live task and activity stream |

## Database schema

`users` ← `workspace_members` → `workspaces` ← `tasks`, plus `activity_logs` (append-only). See [`db/schema.sql`](db/schema.sql).

## Project structure

```
collabflow/
├── gateway/            # auth, JWT verification, proxying
├── board-service/      # workspaces, members, tasks
├── realtime-service/   # audit log + WebSocket server
├── frontend/           # React + Vite client
├── db/schema.sql
├── scripts/init-db.js
└── docker-compose.yml
```

## Roadmap

- Task editing, assignees and due dates in the UI
- Automated tests (API integration and WebSocket)
- Refresh tokens and rate limiting at the gateway
- Containerize each service and add CI

## Resume summary

> Engineered a full-stack, multi-user Kanban platform using React (Vite), Node.js (Express) and PostgreSQL, structured as three decoupled microservices (API Gateway, Board & Task Service, Realtime Activity Service). Implemented centralized JWT authentication with `x-user-id` header injection, many-to-many workspace access control, ACID transactions and internal service-to-service event webhooks. Integrated a `ws` WebSocket server to sync task updates and an append-only audit log across active team sessions in real time.

## License

MIT