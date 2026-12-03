# openlayer Sync Architecture

This document describes the synchronization architecture for the openlayer system, including the API contracts, Electric SQL sync, and the interruption system.

## System Overview

```mermaid
flowchart TB
    subgraph "Client Layer"
        UI[openlayer-ui<br/>React + TanStack Router]
        Daemon[openlayer-daemon<br/>Bun + Claude SDK]
    end

    subgraph "API Layer"
        API[openlayer-api<br/>Hono + oRPC]
        Proxy[openlayer-electric-proxy<br/>Hono Auth Proxy]
    end

    subgraph "Data Layer"
        Electric[Electric SQL<br/>Sync Service]
        PG[(PostgreSQL<br/>Database)]
    end

    subgraph "External"
        Zitadel[Zitadel<br/>Identity Provider]
        Claude[Claude Code<br/>SDK]
    end

    UI -->|"Session cookie or bearer<br/>/rpc/api/v1/*"| API
    Daemon -->|"Daemon credential<br/>/rpc/daemon/v1/*"| API

    UI -->|"Session cookie or bearer<br/>Shape Streams"| Proxy
    Daemon -->|"x-daemon-authorization<br/>Shape Streams"| Proxy

    Proxy -->|"Filtered Shapes"| Electric
    Electric -->|"Logical Replication"| PG
    API -->|"Drizzle ORM"| PG
    Proxy -->|"Credential lookup"| PG

    UI -->|"Login UI v2<br/>(login only)"| Zitadel
    API -->|"Code redemption<br/>(login only)"| Zitadel

    Daemon -->|"query() API"| Claude
```

## Contract Architecture

The `openlayer-api-contract` package defines two separate oRPC contract hierarchies:

```mermaid
flowchart LR
    subgraph "contracts/openlayer-api-contract"
        direction TB

        subgraph "OpenlayerApiContract (UI Side)"
            direction TB
            Auth1[auth.user.info]
            Auth2[auth.user.settings.get]
            Auth3[auth.daemon.token.create]
            Sess1[sessions.create]
            Sess2[sessions.launch]
            Sess3[sessions.update]
            Sess4[sessions.continue]
            Sess5[sessions.interrupt]
            Task1[tasks.create/update/archive]
        end

        subgraph "OpenlayerDaemonApiContract (Daemon Side)"
            direction TB
            Host1[hosts.heartbeat]
            DSess1[sessions.update]
            DSess2[sessions.events.create]
        end
    end

    subgraph "apps/openlayer-api"
        direction TB
        APIRouter[apiRouter<br/>/rpc/api/v1/*]
        DaemonRouter[daemonRouter<br/>/rpc/daemon/v1/*]
    end

    Auth1 --> APIRouter
    Sess5 --> APIRouter
    Host1 --> DaemonRouter
    DSess1 --> DaemonRouter
```

## Authentication Flow

Zitadel authenticates the user only at login. After login, the API owns every credential. It issues opaque tokens, stores only the SHA-256 of each token in the `credentials` table (the credential ledger), and reads users and memberships from Postgres. The API and the Electric proxy authenticate every request with `makeAuthenticator` from `@openlayer/identity/authenticate`, which looks the token up in the ledger. No request after login calls Zitadel or verifies a JWT.

| Prefix | Credential | Holder | Accepted by |
|--------|------------|--------|-------------|
| `ols_` | Session | The httpOnly `openlayer_session` cookie on web, a bearer on desktop, CLI and plugins | API (`apiUser`), Electric proxy |
| `olp_` | Personal access token | Scripts calling the API, as a bearer | API (`apiUser`) |
| `olh_` | Daemon credential | openlayer-daemon, in `x-daemon-authorization` | API (`apiDaemon`), Electric proxy |
| `oll_` | Launch token | Created by `auth.daemon.launchToken.create`, redeemed once by the CLI | `auth.daemon.token.exchange` only |

`EDGE_ACCEPTS` in `packages/identity/src/policy.ts` sets which prefixes each edge takes, and the authenticator rejects any other prefix before it queries Postgres. A bearer wins over the cookie, and the API and the proxy ignore the cookie unless the `Origin` header is in the allowlist built from `APP_ORIGIN` and `OPENLAYER_ALLOWED_ORIGINS`. Each lookup joins the user and the membership, so only an active member authenticates, and a disabled user, a removed membership or a role change takes effect on the next request. If Postgres is unavailable, the edge answers 503.

```mermaid
sequenceDiagram
    participant UI as openlayer-ui
    participant API as openlayer-api
    participant Zitadel
    participant PG as PostgreSQL
    participant Daemon as openlayer-daemon

    Note over UI,Zitadel: Browser Login (PKCE)
    UI->>API: auth.login.begin {client, redirectUri, codeChallenge, state}
    API-->>UI: authorizeUrl
    UI->>Zitadel: Sign in on Login UI v2
    Zitadel-->>UI: Redirect with authorization code
    UI->>API: auth.login.complete {code, codeVerifier}
    API->>Zitadel: Redeem code, verify ID token
    API->>PG: Record user, issue ols_ session
    API-->>UI: openlayer_session cookie (web) or ols_ bearer (desktop)

    Note over UI,PG: Every Request
    UI->>API: Request with openlayer_session cookie or Bearer ols_...
    API->>PG: Look up token SHA-256 in credentials
    API->>API: Build principal (userId, role)
    API-->>UI: Authenticated response

    Note over UI,Daemon: Daemon Credential Creation
    UI->>API: auth.daemon.token.create {hostId}
    API->>PG: Issue olh_ daemon credential
    API-->>UI: Daemon credential
    UI->>Daemon: Pass credential at startup

    Note over Daemon,PG: Daemon Authentication
    Daemon->>API: Request with x-daemon-authorization
    API->>PG: Look up token SHA-256 in credentials
    API->>API: Build principal (userId, hostId)
    API-->>Daemon: Authenticated response
```

The CLI and plugins sign in with the device flow (`auth.device.begin`, then `auth.device.poll`) and receive a `ols_` bearer the same way. The CLI can also redeem a `oll_` launch token for a daemon credential with `auth.daemon.token.exchange`, which accepts the launch token in its input and no other credential.

## Electric SQL Sync Flow

```mermaid
flowchart TB
    subgraph "Write Path"
        direction TB
        Mutation[API Mutation]
        TX[Postgres Transaction]
        TXID[Return txid]
    end

    subgraph "Sync Path"
        direction TB
        Replication[Logical Replication]
        Electric[Electric SQL Service]
        Proxy[Electric Proxy]
        Shape[Shape Stream]
    end

    subgraph "Client Collections"
        direction TB
        UICol[UI TanStack DB Collection]
        DaemonCol[Daemon TanStack DB Collection]
    end

    Mutation --> TX
    TX --> TXID
    TX --> Replication
    Replication --> Electric
    Electric --> Proxy
    Proxy -->|"WHERE user_id=$1<br/>(none for team-wide tables)"| Shape
    Shape --> UICol
    Shape --> DaemonCol

    TXID -.->|"awaitTxId()"| UICol
```

## Electric Proxy Authorization

```mermaid
flowchart TB
    Request[Incoming Request]

    subgraph "Auth Middleware"
        direction TB
        PickToken{"Daemon header, bearer,<br/>or cookie from allowed origin?"}
        CheckPrefix{Ledger token prefix?}
        Resolve["makeAuthenticator<br/>accepts ols_ or olh_,<br/>resolves in credential ledger"]
        ExtractCtx[Extract userId + hostId]
    end

    subgraph "Route Handler"
        direction TB
        SetTable[Set table name]
        BuildWhere[Build WHERE clause<br/>for per-user, per-host and shared rows]
        ApplyParams[Apply params to URL]
        ProxyReq[Proxy to Electric]
    end

    Request --> PickToken
    PickToken -->|None| Unauthorized[401 Unauthorized]
    PickToken -->|Token| CheckPrefix
    CheckPrefix -->|No| Unauthorized
    CheckPrefix -->|Yes| Resolve
    Resolve -->|"Postgres unavailable"| Unavailable[503 Service Unavailable]
    Resolve -->|"Unknown, expired, revoked,<br/>or no active membership"| Unauthorized
    Resolve -->|Principal| ExtractCtx
    ExtractCtx --> SetTable
    SetTable --> BuildWhere
    BuildWhere --> ApplyParams
    ApplyParams --> ProxyReq
```

## Interruption System Flow

```mermaid
sequenceDiagram
    participant User
    participant UI as openlayer-ui
    participant API as openlayer-api
    participant PG as PostgreSQL
    participant Electric as Electric SQL
    participant Daemon as openlayer-daemon
    participant Claude as Claude Code SDK

    Note over User,Claude: User Initiates Interrupt
    User->>UI: Ctrl+X or click Interrupt

    UI->>UI: Optimistic update:<br/>status = 'interrupt_requested'

    UI->>API: POST sessions.interrupt<br/>{sessionId, message?}

    API->>PG: BEGIN TRANSACTION
    API->>PG: UPDATE sessions<br/>SET status='interrupt_requested'<br/>prompt={message}
    API->>PG: SELECT pg_current_xact_id()
    API->>PG: COMMIT
    API-->>UI: {success, transactionId}

    UI->>UI: awaitTxId(transactionId)

    PG->>Electric: Logical Replication
    Electric->>Daemon: Shape Stream Update

    Daemon->>Daemon: subscribeChanges callback
    Daemon->>Daemon: isInterruptRequestedEvent()
    Daemon->>Daemon: Set interruptState.wasInterrupted = true
    Daemon->>Daemon: Check for resume prompt

    Daemon->>Claude: eventIterator.interrupt()
    Daemon->>Daemon: closeInputStream()

    Note over Daemon,Claude: Session Processing Exits

    alt Has Resume Prompt
        Daemon->>API: sessions.events.create<br/>{role: 'user', content: prompt}
        Daemon->>Daemon: runSession() recursive call<br/>with resumeSessionId
    else No Resume Prompt
        Daemon->>API: sessions.update<br/>{status: 'interrupted'}
    end

    Electric->>UI: Shape Stream Update
    UI->>UI: Collection updated<br/>Reflects final status
```

## TanStack DB Collection Pattern

```mermaid
flowchart TB
    subgraph "Collection Creation"
        direction TB
        Schema[Zod Schema<br/>from @openlayer/db]
        ShapeOpts[Shape Options<br/>URL + Headers]
        BackOff[Backoff Config]
        GetKey[getKey: item.id]
    end

    subgraph "electricCollectionOptions()"
        direction TB
        Electric[Electric Sync Config]
    end

    subgraph "createCollection()"
        direction TB
        Collection[TanStack DB Collection]
    end

    subgraph "Collection Cache"
        direction TB
        CacheKey["userId"]
        CacheMap[WeakMap<key, collection>]
    end

    Schema --> Electric
    ShapeOpts --> Electric
    BackOff --> Electric
    GetKey --> Electric
    Electric --> Collection
    Collection --> CacheMap
    CacheKey --> CacheMap
```

## Session State Machine

```mermaid
stateDiagram-v2
    [*] --> draft: Create Session

    draft --> ready_for_launch: Set host
    ready_for_launch --> launching: Launch

    launching --> running: Claude starts
    launching --> failed: Error

    running --> interrupt_requested: User interrupts
    running --> ready_for_input: Awaiting input
    running --> approval_needed: Permission request
    running --> failed: Error

    interrupt_requested --> interrupted: No resume prompt
    interrupt_requested --> resuming: Has resume prompt

    interrupted --> ready_for_input: Can continue
    resuming --> running: Claude resumes

    ready_for_input --> running: User continues
    approval_needed --> running: User approves
    approval_needed --> running: User denies (with message)

    failed --> [*]
```

## Data Flow Summary

| Component | Role | Auth | Data Direction |
|-----------|------|------|----------------|
| openlayer-ui | User interface | Session (`openlayer_session` cookie or `ols_` bearer) | Reads via Electric, Writes via API |
| openlayer-api | Business logic | Credential ledger (sessions, personal access tokens, daemon credentials) | Reads/Writes Postgres |
| openlayer-electric-proxy | Auth filter | Credential ledger (sessions, daemon credentials) | Proxies Electric with WHERE filters |
| Electric SQL | Sync engine | Secret token | Streams from Postgres |
| openlayer-daemon | Session runner | Daemon credential (`olh_`) | Reads via Electric, Writes via API |
| PostgreSQL | Persistence | N/A | Source of truth |

## Key Integration Points

1. **Transaction IDs**: API returns Postgres `txid` so clients can wait for Electric sync completion
2. **Optimistic Updates**: UI updates local collection immediately, reverts on error
3. **Change Subscriptions**: Daemon uses `subscribeChanges()` to react to status updates
4. **Row-Level Security**: Electric proxy applies WHERE clauses based on auth context
5. **Dual Contracts**: Same API server, different auth and procedures for UI vs daemon
