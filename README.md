# 🔥 FireFlow - Personal Finance Management System

A full-stack personal finance management application built as a **single-port Next.js + PostgreSQL monorepo** (compatible with CloudNativePG / CNPG, NGINE shared-FQDN subpath deployment, Vault-delivered `OIDC_ISSUER` secrets, F5 OIDC, and air-gapped builds). FireFlow helps users track income and expenses, set collaborative financial goals, manage recurring transactions, and allocate monthly savings.

## 🚀 Features

- **Transaction Management**: Add, categorize, filter, and visualize income and expenses with monthly/yearly breakdowns.
- **Personal & Collaborative Goals**: Set financial targets, invite friends, manage roles (`owner`, `collaborator`, `pending`), and allocate available savings.
- **Recurring Transactions**: Configure daily, weekly, bi-weekly, monthly, or yearly recurring income and expense templates.
- **Server-Side Sessions & OIDC SSO**:
  - Authorization Code Flow with PKCE (`S256`), `state`, and `nonce` via `openid-client`.
  - Reads `OIDC_ISSUER`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET` directly from platform Vault secrets.
  - Uses the platform-fixed onboarding callback path `/api/auth/oidc/callback` (externally `<APP_PUBLIC_URL>/api/auth/oidc/callback`).
  - Opaque PostgreSQL-backed sessions (`__Secure-<app>-session`, `HttpOnly`, `Secure`, `SameSite=Lax`, path-scoped to `APP_BASE_PATH`) paired with timing-safe CSRF token and `Origin` verification.

## 🛠️ Technology Stack

- **Unified Full-Stack Framework**: Next.js 15 (App Router, Standalone output, single port `3000`)
- **Language & UI**: TypeScript, React 18, Tailwind CSS, Radix UI, Chart.js / Recharts
- **Database**: PostgreSQL 17 (`pg` pure-JS connection pool with CNPG private-CA TLS verification via `POSTGRES_SSL_CA_PATH` and self-bootstrapping SQL schema via `instrumentation.ts`)
- **Authentication**: `openid-client` + `jose` for OIDC SSO, `bcryptjs` (pure JS) for local demo/password auth, PostgreSQL `"session"` store

## 📁 Project Structure

```
FireFlowPGDB/
├── app/                          # Next.js App Router UI pages & API route handlers
│   ├── _components/              # Forms, charts, sidebar, and UI components
│   ├── api/                      # Single-port backend API route handlers
│   │   ├── auth/
│   │   │   ├── login/            # GET (OIDC initiate) & POST (password login)
│   │   │   ├── oidc/
│   │   │   │   ├── login/        # GET (OIDC initiate)
│   │   │   │   └── callback/     # GET (/api/auth/oidc/callback - fixed F5 callback)
│   │   │   ├── register/         # POST (local account registration)
│   │   │   ├── session/          # GET (session verification & CSRF bootstrap)
│   │   │   └── logout/           # POST (session revocation & OIDC end_session URL)
│   │   ├── health/               # GET (/api/health readiness & liveness probe)
│   │   ├── users/                # User profile & savings endpoints
│   │   ├── transactions/         # Transaction CRUD, filtering, and analytics
│   │   ├── dashboard/            # Daily & monthly dashboard aggregations
│   │   ├── recurring-transactions/
│   │   ├── friends/              # Friend requests & social graph
│   │   ├── goals/                # Goals, invitations, and savings allocations
│   │   └── goal-participants/    # Goal participant queries & updates
│   ├── allocate/
│   ├── cashflows/
│   ├── friends/
│   ├── goals/
│   ├── login/
│   ├── profile/
│   ├── recurring/
│   └── sign-up/
├── lib/
│   ├── db/
│   │   ├── pool.ts               # pg.Pool with CNPG POSTGRES_SSL_CA_PATH TLS support
│   │   └── schema.ts             # Idempotent CREATE TABLE IF NOT EXISTS bootstrap
│   ├── auth.ts                   # PostgreSQL session & OIDC/local user provisioning
│   ├── api-auth.ts               # Origin, session cookie, and CSRF route guard
│   ├── oidc-config.ts            # OIDC_ISSUER & fixed /api/auth/oidc/callback config
│   ├── oidc.ts                   # PKCE OIDC flow & token verification
│   ├── app-path.ts               # Subpath helper (appPath)
│   ├── origin.ts                 # Canonical public origin & redirect URL builder
│   └── server-session.ts         # Path-scoped __Secure-<app>-session cookie helpers
├── tests/                        # Pool SSL, subpath/origin, and OIDC integration tests
├── k8s/
│   ├── namespace.yaml            # 'fireflow' namespace
│   ├── cnpg-cluster.yaml         # CloudNativePG PostgreSQL 17 Cluster CRD
│   └── app.yaml                  # Unified single-port Deployment, Service & Ingress
├── instrumentation.ts            # Server startup schema initialization hook
├── middleware.ts                 # Subpath-aware session protection middleware
├── Dockerfile                    # Single-port multi-stage production container (port 3000)
├── docker-compose.yml            # Local PostgreSQL 17 + unified FireFlow app stack
└── .env.example
```

## 🚀 Getting Started

### Option 1: Docker Compose (Recommended)

Run PostgreSQL 17 and the unified single-port FireFlow container (`port 3000`):

```bash
docker compose up --build -d
```

- **Application**: [http://localhost:3000/fireflow](http://localhost:3000/fireflow)
- **Health Check**: [http://localhost:3000/fireflow/api/health](http://localhost:3000/fireflow/api/health)
- **OIDC Callback (when `OIDC_ISSUER` is configured)**: `http://localhost:3000/fireflow/api/auth/oidc/callback`

Stop containers:

```bash
docker compose down
```

### Option 2: Local Development

1. Ensure PostgreSQL 17 is running with a `fireflow` database.
2. Copy `.env.example` to `.env` and adjust `DATABASE_URL` (for root-path dev without `/fireflow`, leave `NEXT_PUBLIC_BASE_PATH` unset or set `APP_BASE_PATH=`):
   ```bash
   cp .env.example .env
   ```
3. Install dependencies and start the Next.js server on port `3000`:
   ```bash
   npm ci
   npm run dev
   ```
   *Database tables are created automatically on startup.*

## 🔐 Platform OIDC & Vault Contract

- **Issuer Secret**: The platform injects `OIDC_ISSUER` via Vault secrets (do **not** use `OIDC_ISSUER_URL`), alongside `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and `SESSION_SECRET`.
- **Fixed Callback Path**: The F5 OIDC client is registered at onboarding with `/api/auth/oidc/callback`, resolving under the app's subpath to `<APP_PUBLIC_ORIGIN><APP_BASE_PATH>/api/auth/oidc/callback` (e.g. `https://apps.npd.ngine.htd.gov.sg/fireflow/api/auth/oidc/callback`).

## ☸️ Kubernetes & CloudNativePG Deployment

```bash
kubectl apply -f k8s/namespace.yaml
kubectl apply -f k8s/cnpg-cluster.yaml
kubectl apply -f k8s/app.yaml
```

## 🧪 Running Tests

```bash
npm test
```
