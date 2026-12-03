#!/usr/bin/env node

// ../../packages/session-sdk-auth/src/client.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { join as join2 } from "node:path";

// ../../packages/session-sdk-base/src/channels.ts
var ALL_CHANNELS = ["prod", "local"];
function isChannel(value) {
  return value !== undefined && ALL_CHANNELS.includes(value);
}
var SOURCE_DEFAULTS = {
  local: {
    api: "http://localhost:8700",
    sync: "http://localhost:8888",
    app: "http://localhost:3000"
  }
};
function parseChannels(raw) {
  if (!raw)
    return {};
  const parsed = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("OPENLAYER_CHANNELS must be a JSON object keyed by channel");
  }
  for (const key of Object.keys(parsed)) {
    if (!isChannel(key))
      throw new Error(`OPENLAYER_CHANNELS has unknown channel "${key}"`);
  }
  return parsed;
}
var BUILT_CHANNELS = parseChannels("");
function setBuiltChannel(channel, origins) {
  BUILT_CHANNELS[channel] = origins;
}
function getChannelConfig(channel, env = process.env, built = BUILT_CHANNELS) {
  const base = { ...SOURCE_DEFAULTS[channel], ...built[channel] };
  const api = env.OPENLAYER_API_URL || base.api;
  const sync = env.OPENLAYER_SYNC_URL || base.sync;
  const app = env.OPENLAYER_APP_URL || base.app;
  if (!api || !sync || !app) {
    const missing = [
      api ? undefined : "OPENLAYER_API_URL",
      sync ? undefined : "OPENLAYER_SYNC_URL",
      app ? undefined : "OPENLAYER_APP_URL"
    ].filter((name) => name !== undefined);
    throw new Error(`The ${channel} channel isn't configured in this build. Set ${missing.join(", ")}.`);
  }
  return { channel, api, sync, app };
}
// ../../packages/session-sdk-base/src/files.ts
import { randomUUID } from "node:crypto";
import { appendFile, link, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}
function sleepUnref(ms, signal) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref();
    if (signal?.aborted)
      done();
    else
      signal?.addEventListener("abort", done, { once: true });
  });
}
async function readJsonFile(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}
async function writeJsonFileAtomic(path, data) {
  await mkdir(dirname(path), { recursive: true, mode: 448 });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 384 });
  await rename(tmp, path);
}
var LOCK_STALE_MS = 30000;
var LOCK_TIMEOUT_MS = 15000;
var LOCK_POLL_MS = 100;
async function withFileLock(lockPath, fn) {
  await mkdir(dirname(lockPath), { recursive: true, mode: 448 });
  const start = Date.now();
  while (!await createLock(lockPath)) {
    const info = await stat(lockPath).catch(() => null);
    const age = Date.now() - (info?.mtimeMs ?? Date.now());
    if (age > LOCK_STALE_MS || await holderGone(lockPath))
      await unlink(lockPath).catch(() => {});
    else if (Date.now() - start > LOCK_TIMEOUT_MS)
      throw new Error(`openlayer: lock timed out: ${lockPath}`);
    else
      await sleepUnref(LOCK_POLL_MS);
  }
  try {
    if (!sweptLocks.has(lockPath)) {
      sweptLocks.add(lockPath);
      await removeAbandonedPendingLocks(lockPath);
    }
    return await fn();
  } finally {
    await unlink(lockPath).catch(() => {});
  }
}
async function createLock(lockPath) {
  const pending = `${lockPath}.${process.pid}.${randomUUID()}${PENDING_SUFFIX}`;
  await writeFile(pending, String(process.pid), { mode: 384 });
  try {
    await link(pending, lockPath);
    return true;
  } catch (err) {
    if (err.code === "EEXIST")
      return false;
    throw err;
  } finally {
    await unlink(pending).catch(() => {});
  }
}
var PENDING_SUFFIX = ".tmp";
var sweptLocks = new Set;
async function removeAbandonedPendingLocks(lockPath) {
  const prefix = `${basename(lockPath)}.`;
  for (const name of await readdir(dirname(lockPath)).catch(() => [])) {
    if (!name.startsWith(prefix) || !name.endsWith(PENDING_SUFFIX))
      continue;
    const pid = Number.parseInt(name.slice(prefix.length), 10);
    if (processGone(pid))
      await unlink(join(dirname(lockPath), name)).catch(() => {});
  }
}
async function holderGone(lockPath) {
  return processGone(Number.parseInt(await readFile(lockPath, "utf8").catch(() => ""), 10));
}
function processGone(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid)
    return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err.code === "ESRCH";
  }
}
var logChain = Promise.resolve();
function logLine(path, line) {
  logChain = logChain.then(async () => {
    try {
      const info = await stat(path).catch(() => null);
      if (info && info.size > 5 * 1024 * 1024)
        await rename(path, `${path}.1`).catch(() => {});
      await mkdir(dirname(path), { recursive: true, mode: 448 });
      await appendFile(path, line.endsWith(`
`) ? line : `${line}
`, { mode: 384 });
    } catch {}
  });
}
// ../../packages/session-sdk-base/src/rpc.ts
class RpcError extends Error {
  status;
  code;
  data;
  constructor(message, status, code, data) {
    super(message);
    this.name = "RpcError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

class LoginRequiredError extends Error {
  constructor(message) {
    super(message);
    this.name = "LoginRequiredError";
  }
}
function timeout(ms, signal) {
  return signal ? AbortSignal.any([AbortSignal.timeout(ms), signal]) : AbortSignal.timeout(ms);
}
function isErrorBody(json) {
  return typeof json === "object" && json !== null;
}
async function rpcCall(call) {
  const { api, plane, path, body, cred, signal, timeoutMs = 15000, onDone } = call;
  const headers = new Headers({ "content-type": "application/json" });
  if (cred && plane === "api")
    headers.set("authorization", `Bearer ${cred}`);
  if (cred && plane === "daemon")
    headers.set("x-daemon-authorization", cred);
  const data = JSON.stringify(body ?? {});
  const start = Date.now();
  const done = (outcome) => onDone?.(outcome, Date.now() - start, Buffer.byteLength(data));
  const res = await fetch(`${api}/rpc/${plane}/v1/${path}`, {
    method: "POST",
    headers,
    body: data,
    signal: timeout(timeoutMs, signal)
  }).catch((err) => {
    done(err instanceof Error ? err.message : String(err));
    throw err;
  });
  const json = await res.json().catch(() => null);
  done(res.status);
  if (!res.ok) {
    const err = isErrorBody(json) ? json : undefined;
    throw new RpcError(err?.message ?? `HTTP ${res.status}`, res.status, err?.code, err?.data);
  }
  return json;
}
function isTokenRefused(err) {
  return err instanceof RpcError && (err.status === 401 || err.status === 403 && err.code === "UNAUTHORIZED");
}
function classifyRpcError(err, plane) {
  if (err instanceof LoginRequiredError)
    return { kind: "login-required" };
  if (!(err instanceof RpcError))
    return { kind: "retry-forever" };
  const { status } = err;
  if (status === 408 || status === 425 || status === 429 || status === 502 || status === 503 || status === 504) {
    return { kind: "retry-forever" };
  }
  if (status === 500)
    return { kind: "retry-limited", maxAttempts: 5 };
  if (plane === "daemon" && isTokenRefused(err))
    return { kind: "login-required" };
  if (status === 403 || status === 404)
    return { kind: "stop-binding" };
  return { kind: "skip" };
}
function isRetry(action) {
  return action.kind === "retry-forever" || action.kind === "retry-limited";
}
function isTransient(err) {
  if (err instanceof LoginRequiredError)
    return false;
  if (!(err instanceof RpcError))
    return true;
  return err.status === 408 || err.status === 425 || err.status === 429 || err.status >= 500;
}

// ../../packages/session-sdk-base/src/outbox.ts
function backoffMs(b, n) {
  const first = b.initialBackoffMs ?? 500;
  const max = b.maxBackoffMs ?? 30000;
  return Math.min(max, first * 2 ** Math.min(n - 1, 16));
}
var live = new Set;
function resumeAll() {
  for (const member of [...live])
    member.resume();
}

class Outbox {
  queue = [];
  opts;
  byteTotal = 0;
  pauseReason;
  stopped = false;
  running = false;
  lastFailure;
  member = {
    pause: (reason) => this.pause(reason),
    resume: () => this.resume()
  };
  constructor(opts) {
    this.opts = opts;
    live.add(this.member);
  }
  get length() {
    return this.queue.length;
  }
  get items() {
    return this.queue;
  }
  get failure() {
    return this.lastFailure;
  }
  get isPaused() {
    return this.pauseReason !== undefined;
  }
  get isStopped() {
    return this.stopped;
  }
  push(item) {
    if (this.stopped)
      return;
    this.queue.push(item);
    this.byteTotal += item.sizeBytes;
    this.enforceCap();
    this.kick();
  }
  pause(reason) {
    if (this.pauseReason !== undefined)
      return;
    this.pauseReason = reason;
    this.opts.onPause?.(reason);
  }
  resume() {
    if (this.pauseReason === undefined)
      return;
    this.pauseReason = undefined;
    this.opts.onResume?.();
    this.kick();
  }
  async drain(ms) {
    const waitForEmpty = (async () => {
      while (this.queue.length > 0 && !this.stopped && this.pauseReason === undefined) {
        await sleepUnref(50);
      }
    })();
    await Promise.race([waitForEmpty, sleepUnref(ms)]);
  }
  close() {
    this.halt("closed");
  }
  enforceCap() {
    const maxItems = this.opts.maxItems ?? 5000;
    const maxBytes = this.opts.maxBytes ?? 50 * 1024 * 1024;
    let i = 1;
    for (let item = this.queue[i];item && (this.queue.length > maxItems || this.byteTotal > maxBytes); item = this.queue[i]) {
      if (item.keep) {
        i++;
        continue;
      }
      this.queue.splice(i, 1);
      this.byteTotal -= item.sizeBytes;
      this.opts.onDrop?.(item);
    }
  }
  kick() {
    if (!this.running)
      this.runLoop().catch(() => {});
  }
  async runLoop() {
    this.running = true;
    try {
      for (let item = this.queue[0];item && !this.stopped && this.pauseReason === undefined; item = this.queue[0]) {
        const done = await this.attempt(item);
        if (done && this.queue[0] === item) {
          this.queue.shift();
          this.byteTotal -= item.sizeBytes;
        }
      }
    } finally {
      this.running = false;
    }
  }
  async attempt(item) {
    for (let attempts = 1;!this.stopped && this.pauseReason === undefined; attempts++) {
      try {
        await this.opts.send(item);
        this.lastFailure = undefined;
        return true;
      } catch (err) {
        const action = (this.opts.classify ?? classifyRpcError)(err, item.plane);
        const reason = errorMessage(err);
        this.lastFailure = reason;
        const note = (what) => this.opts.log?.(`outbox #${item.id} ${what}: ${reason}`);
        if (action.kind === "retry-forever" || action.kind === "retry-limited" && attempts <= action.maxAttempts) {
          const ms = backoffMs(this.opts, attempts);
          note(`retry in ${ms}ms`);
          await sleepUnref(ms);
          continue;
        }
        if (action.kind === "login-required") {
          note("pause all for login");
          for (const member of [...live])
            member.pause("login required");
          return false;
        }
        if (action.kind === "stop-binding") {
          note("stop");
          this.halt(reason, this.opts.onStopBinding);
          return false;
        }
        note("skip");
        this.opts.onSkip?.(item, err);
        return true;
      }
    }
    return false;
  }
  halt(reason, notify) {
    if (this.stopped)
      return;
    this.stopped = true;
    live.delete(this.member);
    this.queue.length = 0;
    this.byteTotal = 0;
    notify?.(reason);
  }
}
// ../../packages/session-sdk-base/src/text.ts
import { createHash } from "node:crypto";
function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}
function cutUtf8(s, maxBytes) {
  const buf = Buffer.from(s, "utf8");
  if (buf.byteLength <= maxBytes)
    return s;
  let end = maxBytes;
  while (end > 0 && ((buf[end] ?? 0) & 192) === 128)
    end--;
  const removed = buf.byteLength - end;
  return `${buf.subarray(0, end).toString("utf8")}…[truncated ${removed} bytes]`;
}
// ../../packages/session-sdk-auth/src/client.ts
var CREDS_VERSION = 3;
function authPaths(dir) {
  return {
    config: join2(dir, "config.json"),
    host: (channel) => join2(dir, `host-${channel}.json`),
    session: (channel) => join2(dir, `session-${channel}.json`),
    lock: (channel) => join2(dir, `session-${channel}.json.lock`)
  };
}
function createSessionClient(opts) {
  const paths = () => authPaths(opts.dir());
  const notSignedIn = `Not signed in to openlayer. ${opts.loginHint}`;
  const stashKey = Symbol.for(opts.stashKey);
  function rpc(channel, plane, path, body, cred, signal) {
    return rpcCall({
      api: getChannelConfig(channel).api,
      plane,
      path,
      body,
      cred,
      signal,
      onDone: (outcome, ms, bytes) => opts.log(`${plane} ${path} ${outcome} ${ms}ms ${bytes}B`)
    });
  }
  async function resolveChannel() {
    const envChannel = process.env.OPENLAYER_CHANNEL;
    if (isChannel(envChannel))
      return envChannel;
    const saved = await readJsonFile(paths().config);
    if (isChannel(saved?.channel))
      return saved.channel;
    return "prod";
  }
  async function saveChannel(channel) {
    await writeJsonFileAtomic(paths().config, { channel });
  }
  const hostIds = new Map;
  function hostId(channel) {
    const file = paths().host(channel);
    let id = hostIds.get(file);
    if (!id) {
      id = withFileLock(`${file}.lock`, async () => {
        const existing = await readJsonFile(file);
        if (existing && typeof existing.hostId === "string" && existing.hostId.length > 0)
          return existing.hostId;
        const made = randomUUID2();
        await writeJsonFileAtomic(file, { hostId: made });
        return made;
      }).finally(() => hostIds.delete(file));
      hostIds.set(file, id);
    }
    return id;
  }
  function stash() {
    const saved = Reflect.get(globalThis, stashKey);
    if (saved)
      return saved;
    const fresh = {};
    Reflect.set(globalThis, stashKey, fresh);
    return fresh;
  }
  function getPat() {
    const s = stash();
    if (s.pat === undefined) {
      const fromEnv = process.env.OPENLAYER_PAT;
      if (fromEnv !== undefined) {
        s.pat = fromEnv;
        delete process.env.OPENLAYER_PAT;
      }
    }
    return s.pat;
  }
  async function readCreds(channel) {
    const creds = await readJsonFile(paths().session(channel));
    return creds?.version === CREDS_VERSION ? creds : null;
  }
  async function identity(channel) {
    if (getPat())
      return { channel, source: "pat" };
    const creds = await readCreds(channel);
    if (!creds)
      return null;
    return {
      channel,
      source: "device",
      email: creds.email,
      userId: creds.userId
    };
  }
  async function apiRpc(channel, path, body, signal) {
    const pat = getPat();
    const bearer = pat ?? (await readCreds(channel))?.session;
    if (!bearer)
      throw new LoginRequiredError(notSignedIn);
    try {
      return await rpc(channel, "api", path, body, bearer, signal);
    } catch (err) {
      if (!(err instanceof RpcError) || err.status !== 401)
        throw err;
      throw new LoginRequiredError(pat ? "OPENLAYER_PAT was rejected (401). Set a valid OPENLAYER_PAT." : `The openlayer login ended (signed out or expired). ${opts.loginHint}`);
    }
  }
  async function mintDaemonToken(channel, host, signal) {
    const minted = await apiRpc(channel, "auth/daemon/token/create", { hostId: host }, signal);
    return minted.token;
  }
  async function remintPatDaemonToken(channel, signal) {
    if (!getPat())
      throw new LoginRequiredError("OPENLAYER_PAT not set");
    const token = await mintDaemonToken(channel, await hostId(channel), signal);
    const s = stash();
    if (!s.patDaemonTokens)
      s.patDaemonTokens = {};
    s.patDaemonTokens[channel] = token;
    return token;
  }
  async function daemonToken(channel, signal) {
    if (getPat())
      return stash().patDaemonTokens?.[channel] ?? remintPatDaemonToken(channel, signal);
    const creds = await readCreds(channel);
    if (!creds)
      throw new LoginRequiredError(notSignedIn);
    return creds.daemonToken;
  }
  async function remintDaemonToken(channel, signal) {
    if (getPat())
      return remintPatDaemonToken(channel, signal);
    const before = await readCreds(channel);
    if (!before)
      throw new LoginRequiredError(notSignedIn);
    const token = await mintDaemonToken(channel, before.daemonHostId, signal);
    return withFileLock(paths().lock(channel), async () => {
      const current = await readCreds(channel);
      if (!current)
        throw new LoginRequiredError(notSignedIn);
      if (current.daemonToken !== before.daemonToken)
        return current.daemonToken;
      await writeJsonFileAtomic(paths().session(channel), { ...current, daemonToken: token });
      return token;
    });
  }
  async function withDaemonToken(channel, signal, request) {
    try {
      return await request(await daemonToken(channel, signal));
    } catch (err) {
      if (!isTokenRefused(err))
        throw err;
      return request(await remintDaemonToken(channel, signal));
    }
  }
  function daemonCall(channel, path, body, signal) {
    return withDaemonToken(channel, signal, (token) => rpc(channel, "daemon", path, body, token, signal));
  }
  function prepare(channel, body, signal) {
    return apiRpc(channel, "automation/run/prepare", body, signal);
  }
  return {
    paths,
    loginHint: opts.loginHint,
    log: opts.log,
    rpc,
    resolveChannel,
    saveChannel,
    hostId,
    getPat,
    readCreds,
    identity,
    apiRpc,
    daemonToken,
    remintDaemonToken,
    withDaemonToken,
    daemonCall,
    prepare
  };
}
// ../../packages/session-sdk-auth/src/login.ts
import { spawn } from "node:child_process";
import { unlink as unlink2 } from "node:fs/promises";
var LOGOUT_STOPS_MIRRORING = "Its daemon token is revoked with the session, so mirroring stops until you sign in again.";
var CANCEL_MESSAGE = "login cancelled";
var TIMEOUT_MESSAGE = "the code expired";
var SLOW_DOWN_TIMEOUT_MESSAGE = "timed out after one or more slow_down responses. This is often caused by clock drift " + "in WSL or VM environments. Please sync or restart the VM clock and try again.";
var MINIMUM_INTERVAL_MS = 1000;
var DEFAULT_POLL_INTERVAL_SECONDS = 5;
var SLOW_DOWN_INTERVAL_INCREMENT_MS = 5000;
function abortableSleep(ms, signal, cancelMessage) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error(cancelMessage));
      return;
    }
    const onAbort = () => {
      clearTimeout(timeout);
      reject(new Error(cancelMessage));
    };
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timeout.unref();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
async function pollDeviceCodeFlow(options) {
  const deadline = typeof options.expiresInSeconds === "number" ? Date.now() + options.expiresInSeconds * 1000 : Number.POSITIVE_INFINITY;
  let intervalMs = Math.max(MINIMUM_INTERVAL_MS, Math.floor((options.intervalSeconds ?? DEFAULT_POLL_INTERVAL_SECONDS) * 1000));
  let slowDownResponses = 0;
  if (options.waitBeforeFirstPoll) {
    const remainingMs = deadline - Date.now();
    if (remainingMs > 0)
      await abortableSleep(Math.min(intervalMs, remainingMs), options.signal, CANCEL_MESSAGE);
  }
  while (Date.now() < deadline) {
    if (options.signal.aborted)
      throw new Error(CANCEL_MESSAGE);
    const result = await options.poll();
    if (result.status === "complete")
      return result.value;
    if (result.status === "failed")
      throw new Error(result.message);
    if (result.status === "slow_down") {
      slowDownResponses += 1;
      intervalMs = typeof result.intervalSeconds === "number" && Number.isFinite(result.intervalSeconds) && result.intervalSeconds > 0 ? Math.max(MINIMUM_INTERVAL_MS, Math.floor(result.intervalSeconds * 1000)) : Math.max(MINIMUM_INTERVAL_MS, intervalMs + SLOW_DOWN_INTERVAL_INCREMENT_MS);
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0)
      break;
    await abortableSleep(Math.min(intervalMs, remainingMs), options.signal, CANCEL_MESSAGE);
  }
  throw new Error(slowDownResponses > 0 ? SLOW_DOWN_TIMEOUT_MESSAGE : TIMEOUT_MESSAGE);
}
function refusal(err) {
  const data = err.data;
  const reason = typeof data === "object" && data !== null && "reason" in data ? data.reason : undefined;
  if (reason === "not_a_member")
    return "this account is not a member of this server's team. Ask an admin of this instance to invite you";
  return typeof reason === "string" ? `the sign-in was refused (${reason})` : err.message;
}
function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "linux" ? "xdg-open" : undefined;
  if (!cmd)
    return;
  try {
    const child = spawn(cmd, [url], { detached: true, stdio: "ignore" });
    child.unref();
    child.on("error", () => {});
  } catch {}
}
function createDeviceLogin(client, opts = {}) {
  const logins = new Map;
  function pendingLogin(channel) {
    return logins.get(channel);
  }
  function abortLogin(channel) {
    logins.get(channel)?.controller.abort();
    logins.delete(channel);
  }
  async function startDeviceLogin(channel, ui) {
    abortLogin(channel);
    const login = { controller: new AbortController };
    logins.set(channel, login);
    const signal = login.controller.signal;
    const paths = client.paths();
    try {
      const approved = await approve(channel, login, ui);
      const creds = await credsFor(channel, approved, signal);
      await withFileLock(paths.lock(channel), async () => {
        signal.throwIfAborted();
        await writeJsonFileAtomic(paths.session(channel), creds);
      });
      await client.saveChannel(channel);
      signal.throwIfAborted();
      return creds;
    } catch (err) {
      if (signal.aborted)
        return;
      throw err;
    } finally {
      if (logins.get(channel) === login)
        logins.delete(channel);
    }
  }
  async function approve(channel, login, ui) {
    const signal = login.controller.signal;
    const device = await client.rpc(channel, "api", "auth/device/begin", { client: "plugin" }, undefined, signal).catch((err) => {
      throw err instanceof RpcError ? new Error(`could not start: HTTP ${err.status}`) : err;
    });
    signal.throwIfAborted();
    login.url = device.verificationUriComplete;
    login.code = device.userCode;
    ui.showCode(device.verificationUriComplete, device.userCode);
    if (!opts.noBrowser?.())
      openBrowser(device.verificationUriComplete);
    return pollDeviceCodeFlow({
      intervalSeconds: device.intervalSeconds,
      expiresInSeconds: (device.expiresAt - Date.now()) / 1000,
      waitBeforeFirstPoll: true,
      signal,
      poll: async () => {
        try {
          const poll = await client.rpc(channel, "api", "auth/device/poll", { client: "plugin", deviceCode: device.deviceCode }, undefined, signal);
          if (poll.status === "complete")
            return { status: "complete", value: poll.result };
          return poll.status === "slow_down" ? { status: "slow_down", intervalSeconds: poll.intervalSeconds } : { status: "pending" };
        } catch (err) {
          if (err instanceof RpcError && err.code === "LOGIN_REJECTED")
            return { status: "failed", message: refusal(err) };
          if (err instanceof RpcError && err.code === "IDENTITY_PROVIDER_UNAVAILABLE")
            return { status: "pending" };
          throw err;
        }
      }
    });
  }
  async function credsFor(channel, approved, signal) {
    const session = sessionOf(approved);
    const daemonHostId = await client.hostId(channel);
    const daemon = await client.rpc(channel, "api", "auth/daemon/token/create", { hostId: daemonHostId }, session, signal);
    return {
      version: CREDS_VERSION,
      channel,
      email: approved.me.user.email,
      userId: approved.me.user.id,
      session,
      daemonToken: daemon.token,
      daemonHostId
    };
  }
  async function logout(channel) {
    abortLogin(channel);
    const paths = client.paths();
    await withFileLock(paths.lock(channel), async () => {
      const creds = await client.readCreds(channel);
      if (creds) {
        await client.rpc(channel, "api", "auth/session/end", {}, creds.session).catch((err) => {
          if (err instanceof RpcError && err.status === 401)
            return;
          throw new Error(`the API did not end the session (${errorMessage(err)}). The saved login is kept, so you can sign out again once the API answers. Deleting it now would leave the session and its daemon token active.`, { cause: err });
        });
      }
      await unlink2(paths.session(channel)).catch(() => {});
    });
  }
  return { pendingLogin, abortLogin, startDeviceLogin, logout };
}
function sessionOf(approved) {
  if (approved.session === null)
    throw new Error("the API answered the device login without a session");
  return approved.session;
}
// src/config.ts
import { homedir } from "node:os";
import { join as join3 } from "node:path";
function openlayerHome() {
  return process.env.OPENLAYER_HOME || join3(homedir(), ".openlayer", "openlayer");
}
function pluginDir() {
  return join3(openlayerHome(), "claude-code");
}
function artifactsDir(taskId) {
  return join3(openlayerHome(), "artifacts", taskId);
}
function bindingsDir(channel) {
  return join3(pluginDir(), "bindings", channel);
}
function claimsDir() {
  return join3(pluginDir(), "claims");
}
function linksPath() {
  return join3(pluginDir(), "task-links.jsonl");
}
function pendingAttachPath() {
  return join3(pluginDir(), "pending-attach.json");
}
function socketPath(claudePid) {
  return join3(pluginDir(), "run", `${claudePid}.sock`);
}
function discoveredServerPath() {
  return join3(pluginDir(), "server.json");
}
async function readDiscoveryDocument(url) {
  const discoveryUrl = `${url}/.well-known/openlayer`;
  const res = await fetch(discoveryUrl, { redirect: "manual", signal: AbortSignal.timeout(5000) });
  if (!res.ok)
    throw new Error(`${discoveryUrl} answered HTTP ${res.status}`);
  const doc = await res.json().catch(() => null);
  const host = new URL(url).host;
  const origin = (field) => {
    const value = doc?.[field];
    const parsed = typeof value === "string" && URL.canParse(value) ? new URL(value) : undefined;
    if (!parsed)
      throw new Error(`${discoveryUrl} is not an openlayer discovery document: no ${field}`);
    if (parsed.hostname !== new URL(url).hostname)
      throw new Error(`${discoveryUrl} names ${field} on ${parsed.host}, not on ${host}`);
    return parsed.origin;
  };
  return { url, api: origin("apiOrigin"), sync: origin("syncOrigin"), app: origin("appOrigin") };
}
async function discoverServer(env = process.env) {
  const configured = env.OPENLAYER_URL?.trim().replace(/\/+$/, "");
  const cached = await readJsonFile(discoveredServerPath());
  const url = configured || cached?.url;
  if (!url)
    return;
  try {
    const server = await readDiscoveryDocument(url);
    setBuiltChannel("prod", server);
    await writeJsonFileAtomic(discoveredServerPath(), server);
  } catch (err) {
    log(`discovery: ${errorMessage(err)}`);
    if (cached?.url === url)
      setBuiltChannel("prod", cached);
  }
}
function logFilePath() {
  return join3(pluginDir(), "logs", "claude-code-openlayer.log");
}
function log(line) {
  logLine(logFilePath(), `${new Date().toISOString()} ${process.pid} ${line}`);
}
async function guard(name, fn) {
  try {
    return await fn();
  } catch (err) {
    log(`${name}: ${errorMessage(err)}`);
    return;
  }
}
var client2 = createSessionClient({
  dir: pluginDir,
  log,
  loginHint: "Run /openlayer login.",
  stashKey: "openlayer.claude-code.v1"
});
var login2 = createDeviceLogin(client2, {
  noBrowser: () => process.env.OPENLAYER_CLAUDE_NO_BROWSER === "1"
});
var FLUSH_MS = 5000;
var HEARTBEAT_MS = 15000;
var CODING_AGENT = "claude-code";

// src/cli.ts
async function main() {
  const [command = "status", arg] = process.argv.slice(2);
  await discoverServer();
  if (arg !== undefined && !isChannel(arg))
    throw new Error(`unknown channel "${arg}": use ${ALL_CHANNELS.join(", ")}`);
  const channel = arg ?? await client2.resolveChannel();
  if (command === "login") {
    const hold = setInterval(() => {}, 60000);
    const creds = await login2.startDeviceLogin(channel, {
      showCode: (url, code) => console.log(`Open ${url}
and check the code is ${code}.`)
    }).finally(() => clearInterval(hold));
    if (!creds)
      return console.log("Login cancelled.");
    console.log(`Signed in to openlayer (${channel}) as ${creds.email}.`);
    return;
  }
  if (command === "logout") {
    await login2.logout(channel);
    console.log(`Signed out of openlayer (${channel}). ${LOGOUT_STOPS_MIRRORING}`);
    return;
  }
  if (command === "status") {
    const who = await client2.identity(channel);
    if (!who)
      return console.log(`Not signed in to openlayer (${channel}).`);
    if (who.source === "pat")
      return console.log(`Using OPENLAYER_PAT (${channel}).`);
    console.log(`Signed in to openlayer (${channel}) as ${who.email}.`);
    return;
  }
  throw new Error(`unknown command "${command}": use login, logout or status`);
}
main().catch((err) => {
  console.error(`openlayer-claude: ${errorMessage(err)}`);
  process.exit(1);
});
