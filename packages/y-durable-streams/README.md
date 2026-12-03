# Yjs durable streams transport

`@openlayer/y-durable-streams` syncs the collaborative response editor's Yjs document over durable streams. The root export is the browser provider, `YjsProvider`. `/server` exports `YjsGatewayLive`, the Effect HTTP gateway.

## Provenance and license

The code derives from `@durable-streams/y-durable-streams` 0.2.8 in `durable-streams/durable-streams`, revision `a172acc389351cb3db6deb5cd60e3dec11e7ff39`. The derived files are `src/yjs-provider.ts` and `src/server/{yjs-server,types,index}.ts`.

`LICENSE` keeps the upstream root MIT grant and copyright notice verbatim. At that revision the upstream package manifest and README say Apache-2.0, and no file-level notice settles the difference. This package records MIT on the root grant. Upstream has not clarified it, and the package does not claim dual licensing.

## Changes from upstream

- Replay is append-only from offset `-1`. There is no snapshot discovery, compaction, subscription, raw-stream fallback, or deletion. This is not a drop-in upstream server.
- The gateway is an Effect HTTP handler that owns no listener. The application supplies the HTTP client and storage origin.
- Each document has an `.updates` stream and an `.awareness/default` stream, created with `Stream-TTL: 3600`, an inactivity timeout that reads and writes renew. Only an allow-list of producer headers crosses the gateway: never cookies, credentials, TTL overrides, expiry, or EOF headers.
- A read-only provider makes no document writes. Presence has its own PUT and never creates document content.
- Dynamic headers resolve at each fetch, including bootstrap and retries. The provider never calls `close()`, which would signal EOF to every reader.
- Upstream framing, Yjs origin filtering, update replay, producer batching, and awareness clocks are unchanged.

## Provider

| Option | Meaning |
|---|---|
| `doc`, `awareness` | The `Y.Doc` and `Awareness` to sync. The caller destroys both after it destroys the provider |
| `baseUrl`, `docId` | Where the document's streams live |
| `headers` | Optional headers, each a value, a promise, or a function |
| `fetch` | Optional fetch; a browser passes one that sends its session cookie |
| `contentAccess` | `'read-write'` or `'read-only'` |
| `retainedState` | Optional Yjs update applied to `doc` before the first replay |
| `connect` | `false` to call `connect()` yourself |
| `liveMode` | `'sse'` (default) or `'long-poll'` |

Events: `synced`, `status`, `access`, `awarenessReady`, and `error`. `synced` means replay is done, and for a writer that its full state is published. It does not confirm every later edit; `flush()` drains pending writes. Producer errors arrive through `error`. `destroy()` is final.

On each connection a writer publishes its full state after replay. Failed or uncertain writes reconnect with backoff over the same document. A viewer restarts a missing read at `-1` and never publishes.

A producer-epoch 403 goes to the SDK's auto-claim. A 403 on a document write downgrades the provider to reads and presence. A 401, or a 403 on a read or presence write, stops the transport with `access-lost`.

## Where it runs

The Electric proxy authorizes the public session route, then rewrites it to the gateway's `/v1/yjs/response-editor/docs/:sessionId/response-v1`.
