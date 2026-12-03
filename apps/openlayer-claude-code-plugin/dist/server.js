#!/usr/bin/env node

// src/server.ts
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { dirname as dirname6 } from "node:path";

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
// src/config.ts
import { homedir } from "node:os";
import { join as join3 } from "node:path";

// ../../packages/session-sdk-auth/src/client.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { join as join2 } from "node:path";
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

// src/host.ts
import { spawn as spawn2 } from "node:child_process";
import { hostname } from "node:os";

// ../../packages/session-sdk-sessions/src/claims.ts
import { mkdir as mkdir2, readdir as readdir2, rm, stat as stat2, writeFile as writeFile2 } from "node:fs/promises";
import { join as join4 } from "node:path";
var KEEP_MS = 24 * 60 * 60 * 1000;
async function claim(dir, key) {
  await mkdir2(dir, { recursive: true, mode: 448 });
  try {
    await writeFile2(join4(dir, key.replace(/[^\w.-]/g, "_")), "", { flag: "wx", mode: 384 });
    return true;
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "EEXIST")
      return false;
    throw err;
  }
}
async function pruneClaims(dir, now = Date.now()) {
  for (const name of await readdir2(dir).catch(() => [])) {
    const path = join4(dir, name);
    const info = await stat2(path).catch(() => {
      return;
    });
    if (info && now - info.mtimeMs > KEEP_MS)
      await rm(path, { force: true }).catch(() => {});
  }
}
// ../../packages/session-sdk-sessions/src/commands.ts
function sessionCommand(change) {
  if (change.type === "delete")
    return;
  const { value, previousValue } = change;
  const moved = change.type === "insert" || previousValue?.status !== value.status;
  if (!moved)
    return;
  if (value.status === "resuming") {
    const resume = change.type === "update" && previousValue?.status === "lost" ? "lost-resume" : "ordinary";
    return { kind: "continue", sessionId: value.id, prompt: value.prompt ?? null, resume };
  }
  if (value.status === "interrupt_requested")
    return { kind: "interrupt", sessionId: value.id };
  return;
}
// ../../packages/session-sdk-sessions/src/events.ts
import { createHash as createHash2 } from "node:crypto";
var EVENT_LIMITS = {
  contentBytes: 1024 * 1024,
  hiddenBytes: 256 * 1024,
  idChars: 256
};
function systemFields(payload) {
  return { eventType: "system", role: "system", content: JSON.stringify(payload) };
}
function hiddenFields(payload) {
  return { eventType: "system", role: "system", content: cutUtf8(JSON.stringify(payload), EVENT_LIMITS.hiddenBytes) };
}
function fitEvent(event) {
  const fitted = { ...event };
  fitted.content &&= cutUtf8(fitted.content, EVENT_LIMITS.contentBytes);
  fitted.toolResultContent &&= cutUtf8(fitted.toolResultContent, EVENT_LIMITS.contentBytes);
  fitted.toolCallId &&= fitted.toolCallId.slice(0, EVENT_LIMITS.idChars);
  fitted.toolResultForId &&= fitted.toolResultForId.slice(0, EVENT_LIMITS.idChars);
  if (fitted.toolInputJson !== undefined)
    fitted.toolInputJson = cutStrings(fitted.toolInputJson);
  return fitted;
}
function cutStrings(value) {
  if (typeof value === "string")
    return cutUtf8(value, EVENT_LIMITS.contentBytes);
  if (Array.isArray(value))
    return value.map(cutStrings);
  if (typeof value !== "object" || value === null)
    return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cutStrings(item)]));
}
var NAME_UUID_NAMESPACE = Buffer.from("c7b1b7b063e4de4a9c8a2f6b7a4e9d31", "hex");
function eventUuid(name) {
  const hash = createHash2("sha1").update(Buffer.concat([NAME_UUID_NAMESPACE, Buffer.from(name, "utf8")])).digest();
  const bytes = hash.subarray(0, 16);
  bytes[6] = (bytes[6] ?? 0) & 15 | 80;
  bytes[8] = (bytes[8] ?? 0) & 63 | 128;
  const hex = Buffer.from(bytes).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
// ../../packages/session-sdk-sessions/src/inbox.ts
import { createHash as createHash3 } from "node:crypto";

// ../../packages/session-sdk-sessions/src/shape.ts
class ShapeReader {
  opts;
  handle;
  offset = "-1";
  cursor;
  live = false;
  seeded = false;
  rows = new Map;
  constructor(opts) {
    this.opts = { liveTimeoutMs: 60000, fetchTimeoutMs: 20000, ...opts };
  }
  get isSeeded() {
    return this.seeded;
  }
  get current() {
    return this.rows;
  }
  async poll(headers, signal) {
    const url = new URL(this.opts.url);
    url.searchParams.set("offset", this.offset);
    if (this.handle)
      url.searchParams.set("handle", this.handle);
    if (this.live) {
      url.searchParams.set("live", "true");
      if (this.cursor)
        url.searchParams.set("cursor", this.cursor);
    }
    const res = await fetch(url, {
      headers,
      signal: timeout(this.live ? this.opts.liveTimeoutMs : this.opts.fetchTimeoutMs, signal)
    });
    if (res.status === 409) {
      await res.body?.cancel();
      this.refetch(res.headers.get("electric-handle") ?? undefined);
      return [];
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new RpcError(`shape HTTP ${res.status}`, res.status, undefined);
    }
    this.handle = res.headers.get("electric-handle") ?? this.handle;
    this.offset = res.headers.get("electric-offset") ?? this.offset;
    this.cursor = res.headers.get("electric-cursor") ?? this.cursor;
    const messages = res.status === 204 ? [] : await res.json();
    const changes = [];
    for (const m of messages) {
      const change = this.apply(m);
      if (change)
        changes.push(change);
    }
    return changes;
  }
  refetch(handle) {
    this.handle = handle;
    this.offset = "-1";
    this.cursor = undefined;
    this.live = false;
  }
  apply(m) {
    const { control, operation } = m.headers;
    if (control === "up-to-date") {
      this.live = true;
      this.seeded = true;
      return;
    }
    if (control === "must-refetch") {
      this.refetch(undefined);
      return;
    }
    const key = m.key ?? m.value?.id;
    if (!operation || !key)
      return;
    const previousValue = this.rows.get(key);
    const value = operation === "insert" ? m.value : { ...previousValue, ...m.value };
    if (operation === "delete")
      this.rows.delete(key);
    else
      this.rows.set(key, value);
    const type = operation === "insert" && previousValue ? "update" : operation;
    return { type, key, value, previousValue, initial: !this.seeded };
  }
}

// ../../packages/session-sdk-sessions/src/inbox.ts
function follow(name, url, o, handle) {
  const stopper = new AbortController;
  const signal = AbortSignal.any([o.signal, stopper.signal]);
  const shape = new ShapeReader({ url });
  const state = { stopped: false };
  (async () => {
    let failures = 0;
    while (!signal.aborted) {
      try {
        const changes = await o.client.withDaemonToken(o.channel, signal, (token) => shape.poll({ "x-daemon-authorization": token }, signal));
        failures = 0;
        await handle(changes, shape);
      } catch (err) {
        if (signal.aborted)
          return;
        const action = classifyRpcError(err, "daemon").kind;
        if (action === "stop-binding" || action === "skip") {
          o.log(`${name} stopped: ${errorMessage(err)}`);
          state.stopped = true;
          return;
        }
        if (failures === 0)
          o.log(`${name}: ${errorMessage(err)}`);
        failures++;
        await sleepUnref(backoffMs({}, failures), signal);
      }
    }
  })();
  return {
    close: () => stopper.abort(),
    get isStopped() {
      return state.stopped;
    }
  };
}
function claimKey(row) {
  const prompt = createHash3("sha256").update(row.prompt ?? "").digest("hex").slice(0, 16);
  return `${row.id}-${row.status}-${row.updated_at ?? ""}-${prompt}`;
}
var WAITING = new Set(["resuming", "interrupt_requested"]);
function followSessions(o) {
  let caughtUp = false;
  const act = async (change) => {
    const command = sessionCommand(change);
    if (!command || command.kind === "continue" && !command.prompt)
      return;
    const target = await o.target(command.sessionId);
    if (!target || !await o.claim(claimKey(change.value)))
      return;
    if (command.kind === "continue" && command.prompt)
      target.web(command.prompt);
    else if (command.kind === "interrupt")
      target.stop();
  };
  const url = `${getChannelConfig(o.channel).sync}/v1/sessions/${o.hostId}`;
  return follow("inbox", url, o, async (changes, shape) => {
    if (!caughtUp && shape.isSeeded) {
      caughtUp = true;
      const waiting = [...shape.current.values()].filter((row) => WAITING.has(row.status));
      for (const value of waiting)
        await act({ type: "insert", value });
    }
    for (const change of changes)
      if (!change.initial)
        await act(change);
  });
}
function followApprovals(o) {
  const url = `${getChannelConfig(o.channel).sync}/v1/daemon/approvals`;
  return follow("approvals", url, o, async (changes) => {
    for (const { value } of changes) {
      if (value.status !== "pending")
        o.answered(value.id, value.status === "approved", value.comment ?? undefined, value.session_id ?? undefined);
    }
  });
}
// ../../packages/session-sdk-sessions/src/prepare.ts
import { execFile } from "node:child_process";
import { basename as basename2, dirname as dirname2 } from "node:path";
import { promisify } from "node:util";
var execFileAsync = promisify(execFile);
async function git(cwd, ...args) {
  try {
    return (await execFileAsync("git", args, { cwd, timeout: 5000 })).stdout.trim();
  } catch {
    return;
  }
}
async function gitInfo(cwd) {
  const root = await git(cwd, "rev-parse", "--show-toplevel");
  if (!root)
    return;
  const [headSha, branch, remoteUrl] = await Promise.all([
    git(root, "rev-parse", "--verify", "-q", "HEAD"),
    git(root, "symbolic-ref", "--short", "-q", "HEAD"),
    git(root, "remote", "get-url", "origin")
  ]);
  const info = { root, branch: branch ?? "" };
  if (headSha)
    info.headSha = headSha;
  if (remoteUrl)
    info.remoteUrl = stripUserinfo(remoteUrl);
  return info;
}
function stripUserinfo(url) {
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password)
      return url;
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return url;
  }
}
function promptText(text, imageCount) {
  const parts = [text, ...Array.from({ length: imageCount }, () => "[image]")].filter((part) => part.trim());
  return cutUtf8(parts.join(`
`), 1024 * 1024) || "(empty prompt)";
}
function prepareBody(f) {
  const session = {
    hostId: f.hostId,
    sessionName: f.title,
    prompt: f.prompt,
    workingDirectory: f.cwd,
    codingAgent: f.codingAgent,
    permissionsMode: "bypass"
  };
  if (f.model) {
    session.provider = f.model.provider;
    session.model = f.model.id;
  }
  if (f.pick.taskMode === "use")
    return { ...session, taskMode: "use", taskIdOrSlug: f.pick.taskIdOrSlug };
  const task = { name: f.title, workflowType: "freeform", worktreeTiming: "never" };
  if (f.git)
    task.workspaceState = workspaceState(f.git);
  return { ...session, taskMode: "ensure", slug: f.pick.slug, task };
}
function workspaceState(git) {
  const repo = { path: basename2(git.root), sourceRef: "HEAD", branch: git.branch, primary: true };
  if (git.headSha)
    repo.sourceCommit = git.headSha;
  if (git.remoteUrl)
    repo.remoteUrl = git.remoteUrl;
  return { workspaceBaseDirectory: dirname2(git.root), repos: [repo] };
}
function repositoriesReport(git) {
  const repo = { localPath: git.root };
  if (git.remoteUrl)
    repo.remoteUrl = git.remoteUrl;
  if (git.branch)
    repo.branch = git.branch;
  return { repositories: [repo] };
}
// ../../packages/session-sdk-sessions/src/task-pick.ts
import { appendFile as appendFile2, mkdir as mkdir3, readdir as readdir3, readFile as readFile2, readlink, realpath } from "node:fs/promises";
import { basename as basename3, dirname as dirname3, join as join5 } from "node:path";
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(value) {
  return UUID.test(value);
}
async function pickTask(o) {
  if (o.attach === "new")
    return newTask(o.prefix, o.freshId?.() ?? `${Date.now()}`);
  const chosen = o.attach || o.chosen?.trim();
  if (chosen === "new")
    return newTask(o.prefix, o.sessionId);
  if (chosen)
    return { taskMode: "use", taskIdOrSlug: chosen, taskSlug: isUuid(chosen) ? undefined : chosen };
  const link = await taskLink(o.cwd, o.linksPath);
  if (link)
    return { taskMode: "use", taskIdOrSlug: link.taskId, taskSlug: link.slug, auto: true };
  return newTask(o.prefix, o.sessionId);
}
function newTask(prefix, sessionId) {
  const tail = sessionId.replace(/[^a-z0-9]/gi, "").slice(-12).toLowerCase();
  return { taskMode: "ensure", slug: `${prefix}-${tail}` };
}
async function taskLink(cwd, linksPath) {
  const dir = await realpath(join5(cwd, ".openlayer", "tasks")).catch(() => "");
  let links = [];
  for (const name of await readdir3(dir).catch(() => [])) {
    const target = await readlink(join5(dir, name)).catch(() => "");
    const taskId = /\/artifacts\/([^/]+)\/?$/.exec(target)?.[1];
    if (taskId && UUID.test(taskId))
      links.push({ taskId, slug: name });
  }
  if (links.length > 0) {
    const own = new Set((await readFile2(linksPath, "utf8").catch(() => "")).split(`
`));
    links = links.filter((link) => !own.has(linkKey(join5(dir, link.slug), link.taskId)));
  }
  return links.length === 1 ? links[0] : undefined;
}
function linkKey(path, taskId) {
  return JSON.stringify([path, taskId]);
}
async function recordLink(linksPath, path, taskId) {
  const key = linkKey(join5(await realpath(dirname3(path)), basename3(path)), taskId);
  await mkdir3(dirname3(linksPath), { recursive: true, mode: 448 });
  await appendFile2(linksPath, `
${key}
`, { mode: 384 });
}
// ../../packages/session-sdk-tools/src/tools.ts
function formatThread(comment, replies) {
  const lines = [`<comment id="${comment.truncatedId}">`];
  if (comment.previousBlockText || comment.quotedText || comment.nextBlockText) {
    for (const line of comment.previousBlockText?.split(`
`) ?? [])
      lines.push(`  | ${line}`);
    for (const line of comment.quotedText?.split(`
`) ?? [])
      lines.push(`> | ${line}`);
    for (const line of comment.nextBlockText?.split(`
`) ?? [])
      lines.push(`  | ${line}`);
    lines.push("");
  }
  lines.push(`${comment.userName}${comment.isResolved ? " [RESOLVED]" : ""}: ${comment.contentText}`);
  for (const reply of replies.get(comment.id) ?? []) {
    lines.push(`  ${reply.userName}${reply.isResolved ? " [RESOLVED]" : ""}: ${reply.contentText}`);
  }
  lines.push("</comment>");
  return lines.join(`
`);
}
function formatArtifactComments(filename, comments, offset, limit) {
  const page = comments.slice(offset, offset + limit);
  if (page.length === 0)
    return `No comments found on ${filename}`;
  const replies = new Map;
  for (const c of page) {
    if (!c.replyToCommentId)
      continue;
    const list = replies.get(c.replyToCommentId) ?? [];
    list.push(c);
    replies.set(c.replyToCommentId, list);
  }
  const threads = page.filter((c) => !c.replyToCommentId).map((c) => formatThread(c, replies));
  const result = `<comments for="${filename}">
${threads.join(`

`)}
</comments>`;
  const remaining = Math.max(0, comments.length - offset - page.length);
  return remaining > 0 ? `${result}
(${remaining} additional comments not returned)` : result;
}
function escapeXml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}
function formatDiffEntry(tag, c) {
  const author = c.createdByAgent ? `${c.createdByUserId}'s agent` : c.createdByUserId;
  const text = c.isDeleted ? "Comment deleted" : c.contentText;
  return `  <${tag} id="${c.truncatedId}" author="${escapeXml(author)}">${escapeXml(text)}</${tag}>`;
}
function formatDiffComments(threads, offset, limit) {
  const page = threads.slice(offset, offset + limit);
  if (page.length === 0)
    return "No diff comments found for this task";
  const blocks = page.map((t) => {
    const a = t.anchor;
    return [
      `<diff_comment id="${t.root.truncatedId}" repo="${escapeXml(a.repoId)}" path="${escapeXml(a.path)}" patch_hash="${escapeXml(a.patchHash)}" start_side="${a.start.side}" start_line="${a.start.line}" end_side="${a.end.side}" end_line="${a.end.line}" resolved="${t.isResolved}">`,
      formatDiffEntry("comment", t.root),
      ...t.replies.map((r) => formatDiffEntry("reply", r)),
      "</diff_comment>"
    ].join(`
`);
  });
  const result = `<diff_comments>
${blocks.join(`
`)}
</diff_comments>`;
  const remaining = Math.max(0, threads.length - offset - page.length);
  return remaining > 0 ? `${result}
(${remaining} additional threads not returned)` : result;
}
function formatUpdate(result) {
  const messages = [];
  if (result.updated.length > 0)
    messages.push(`Updated ${result.updated.length} comment(s)`);
  if (result.failed.length > 0) {
    messages.push(`Failed: ${result.failed.map((f) => `${f.truncatedId}: ${f.reason}`).join(", ")}`);
  }
  return messages.join(". ") || "No changes made";
}
function validArtifacts(err) {
  if (!(err instanceof RpcError) || typeof err.data !== "object" || err.data === null)
    return;
  const list = err.data.validArtifacts;
  return Array.isArray(list) ? list.map(String) : undefined;
}
function tool(description, params, run) {
  return { description, params, run: (p, taskId, call) => run(p, taskId, call) };
}
function toJsonSchema(params) {
  const string = (p) => ({ type: "string", ...p });
  const properties = Object.fromEntries(Object.entries(params).map(([name, p]) => {
    const { optional: _optional, type, ...rest } = p;
    if (type === "true")
      return [name, { type: "boolean", const: true, description: p.description }];
    if (type === "strings") {
      const { items, ...array } = rest;
      return [name, { type: "array", items: string(items ?? {}), ...array }];
    }
    return [name, { type, ...rest }];
  }));
  const required = Object.entries(params).filter(([, p]) => !p.optional).map(([name]) => name);
  return { type: "object", properties, required, additionalProperties: false };
}
var DIFF_SUFFIX = {
  minLength: 8,
  maxLength: 12,
  pattern: "^[0-9a-fA-F]+$",
  description: "Unique 8-12 character right-hand UUID suffix from get_diff_comments"
};
var paging = (what) => ({
  limit: { type: "integer", minimum: 1, optional: true, description: `Max ${what} to return (default: 20)` },
  offset: { type: "integer", minimum: 0, optional: true, description: `Number of ${what} to skip (default: 0)` }
});
function requireChange(p) {
  if (p.resolved === undefined && p.deleted === undefined) {
    throw new Error("At least one of resolved or deleted must be provided");
  }
}
var TOOLS = {
  get_artifact_comments: tool("Get all comments on an artifact (plan.md, research.md, etc). Returns threaded comments in XML format with truncated IDs for referencing in update/reply tools.", {
    artifact_filename: {
      type: "string",
      description: 'Filename of the artifact, e.g. "plan.md", "research.md"'
    },
    include_resolved: {
      type: "boolean",
      optional: true,
      description: "Include resolved comments (default: true)"
    },
    ...paging("comments")
  }, async (p, taskId, call) => {
    const out = await call("comments/get", {
      taskId,
      artifactFilename: p.artifact_filename,
      includeResolved: p.include_resolved ?? true
    });
    return formatArtifactComments(out.artifactFilename, out.comments, p.offset ?? 0, p.limit ?? 20);
  }),
  update_artifact_comments: tool("Update comments on an artifact - mark as resolved or deleted. Use truncated IDs from get_artifact_comments.", {
    artifact_filename: { type: "string", description: 'Filename of the artifact, e.g. "plan.md"' },
    comment_ids: { type: "strings", minItems: 1, description: "Truncated comment IDs (last 12 chars)" },
    resolved: { type: "boolean", optional: true, description: "Set resolved state for all specified comments" },
    deleted: { type: "boolean", optional: true, description: "Set deleted state for all specified comments" }
  }, async (p, taskId, call) => {
    requireChange(p);
    const body = { taskId, artifactFilename: p.artifact_filename, truncatedCommentIds: p.comment_ids };
    return formatUpdate(await call("comments/update", { ...body, resolved: p.resolved, deleted: p.deleted }));
  }),
  reply_to_artifact_comment: tool("Reply to a comment on an artifact. Use truncated ID from get_artifact_comments.", {
    artifact_filename: { type: "string", description: 'Filename of the artifact, e.g. "plan.md"' },
    comment_id: { type: "string", description: "Truncated comment ID to reply to" },
    content: { type: "string", minLength: 1, description: "Reply text content (markdown supported)" }
  }, async (p, taskId, call) => {
    const out = await call("comments/reply", {
      taskId,
      artifactFilename: p.artifact_filename,
      truncatedCommentId: p.comment_id,
      contentText: p.content
    });
    return `Reply added (id: ${out.commentId.slice(-12)})`;
  }),
  get_diff_comments: tool("Get ordered diff comment threads for the current task, including code anchors and exact short IDs for reply and update tools.", {
    include_resolved: {
      type: "boolean",
      optional: true,
      description: "Include resolved threads (default: false)"
    },
    ...paging("threads")
  }, async (p, taskId, call) => {
    const out = await call("diffComments/get", { taskId, includeResolved: p.include_resolved ?? false });
    return formatDiffComments(out.comments, p.offset ?? 0, p.limit ?? 20);
  }),
  reply_to_diff_comment: tool("Reply to a diff comment thread in the current task. The reply is added to the root thread and reopens it.", {
    thread_id: {
      type: "string",
      ...DIFF_SUFFIX,
      description: "Root or reply ID suffix for the thread to reply to"
    },
    content: { type: "string", minLength: 1, description: "Reply text content (Markdown supported)" }
  }, async (p, taskId, call) => {
    const out = await call("diffComments/reply", {
      taskId,
      truncatedCommentId: p.thread_id,
      contentText: p.content.trim()
    });
    return `Reply added (id: ${out.commentId.slice(-12)})`;
  }),
  update_diff_comments: tool("Resolve, reopen, or soft-delete diff comments in the current task. Resolve a thread only when the user asks you to resolve it or feedback delivery used Send & Resolve. Never resolve a thread just because you replied or changed code. Deletion is limited to comments authored by the driving user.", {
    comment_ids: {
      type: "strings",
      minItems: 1,
      items: DIFF_SUFFIX,
      description: "Comment or thread ID suffixes to update"
    },
    resolved: {
      type: "boolean",
      optional: true,
      description: "Resolve (true) or reopen (false) each matched thread"
    },
    deleted: {
      type: "true",
      optional: true,
      description: "Soft-delete matched comments authored by the driving user"
    }
  }, async (p, taskId, call) => {
    requireChange(p);
    const body = { taskId, truncatedCommentIds: p.comment_ids };
    return formatUpdate(await call("diffComments/update", { ...body, resolved: p.resolved, deleted: p.deleted }));
  }),
  library_researcher: tool("Research documentation for a library or package to answer questions about usage, APIs, and best practices. Use this when you need up-to-date information about a library or dependency.", {
    question: {
      type: "string",
      description: "The specific question you want answered about the library. Be detailed and specific. " + "Good: 'How do I configure authentication middleware in Express.js 5?' " + "Bad: 'express auth'"
    },
    package_name: {
      type: "string",
      description: "The exact name of the npm package, PyPI package, or library to research. " + "Use the canonical package name as it appears in the package registry if possible. " + "Examples: 'react', 'express', 'drizzle-orm', '@tanstack/react-query'"
    },
    language: {
      type: "string",
      description: "The programming language(s) in question. E.g. typescript, python, elixir, java, javascript, C, c++, etc"
    }
  }, async (p, _taskId, call) => {
    const out = await call("agents/research", {
      question: p.question,
      packageName: p.package_name,
      language: p.language
    });
    return out.response;
  })
};
var OPENLAYER_TOOLS = Object.keys(TOOLS);
function toolFailure(name, err) {
  const artifacts = validArtifacts(err);
  if (artifacts)
    return new Error(`Artifact not found. Valid artifacts: ${artifacts.join(", ")}`);
  if (err instanceof RpcError)
    return new Error(`${name} failed: ${err.message}`);
  return err instanceof Error ? err : new Error(String(err));
}
var BIND_WAIT_MS = 15000;
async function settledTarget(target, signal) {
  const deadline = Date.now() + BIND_WAIT_MS;
  let t = target();
  while ("pending" in t && t.pending && Date.now() < deadline && !signal?.aborted) {
    await sleepUnref(100);
    t = target();
  }
  return t;
}
async function runTool(name, params, target, daemonCall, signal) {
  const t = await settledTarget(target, signal);
  if ("reason" in t)
    throw new Error(t.reason);
  const call = (path, body) => daemonCall(t.channel, path, body, signal);
  try {
    return await TOOLS[name].run(params, t.taskId, call);
  } catch (err) {
    throw toolFailure(name, err);
  }
}
// src/mirror.ts
import { watch } from "node:fs";
import { readdir as readdir6, rm as rm3 } from "node:fs/promises";
import { basename as basename6, dirname as dirname5, join as join9 } from "node:path";

// ../../packages/session-sdk-artifacts/src/frontmatter.ts
var UNSURE = Symbol("unsure");
var NON_PRINTABLE = /[\x00-\x08\x0B-\x1F\x7F-\x9F\u2028\u2029\uFFFE\uFFFF\p{Cs}]/u;
var OTHER_NUMBER = /^(?:[-+]?(?:0b[01_]+|0x[\da-fA-F_]+|0[0-7_]+|(?:0|[1-9][\d_]*)(?::[0-5]?\d)*(?:\.[\d_]*)?(?:[eE][-+]?\d+)?|\.(?:inf|Inf|INF))|\.[\d_]+(?:[eE][-+]?\d+)?|\.(?:nan|NaN|NAN))$/;
var DATE = /^(\d{4})-(\d\d)-(\d\d)$/;
var DATETIME = /^(\d{4})-(\d\d?)-(\d\d?)(?:[Tt]|[ \t]+)(\d\d?):(\d\d):(\d\d)(?:\.(\d*))?(?:[ \t]*(Z|([-+])(\d\d?)(?::(\d\d))?))?$/;
var ESCAPES = new Map([
  ["\\", "\\"],
  ['"', '"'],
  ["/", "/"],
  ["n", `
`],
  ["t", "\t"],
  ["r", "\r"]
]);
function frontmatter(content) {
  const text = content.replace(/^\uFEFF/, "");
  const open = /^---[ \t]*(?:ya?ml[ \t]*)?\r?\n/i.exec(text);
  if (!open)
    return {};
  const rest = text.slice(open[0].length);
  const close = rest.startsWith("---") ? 0 : rest.indexOf(`
---`);
  const data = new Map;
  let key;
  let list;
  for (const raw of (close < 0 ? rest : rest.slice(0, close)).split(`
`)) {
    const line = raw.replace(/\r$/, "");
    if (NON_PRINTABLE.test(line))
      return {};
    if (/^[ \t]*(?:#.*)?$/.test(line))
      continue;
    const item = /^( *)-(?:[ \t]+(.*))?$/.exec(line);
    if (item) {
      const indent = item[1]?.length ?? 0;
      const value = scalar(item[2] ?? "");
      if (key === undefined || list && list.indent !== indent || value === UNSURE || Array.isArray(value))
        return {};
      if (!list) {
        list = { indent, items: [] };
        data.set(key, list.items);
      }
      list.items.push(value);
      continue;
    }
    const pair = /^([A-Za-z_][\w.-]*):(?:[ \t]+(.*))?$/.exec(line);
    const name = pair?.[1];
    if (!pair || !name || data.has(name) || /^(?:true|false|null)$/i.test(name))
      return {};
    const valueText = (pair[2] ?? "").trim();
    const value = scalar(valueText);
    if (value === UNSURE)
      return {};
    data.set(name, value);
    key = valueText === "" || valueText.startsWith("#") ? name : undefined;
    list = undefined;
  }
  return Object.fromEntries(data);
}
function scalar(raw) {
  const s = raw.trim();
  if (s === "" || s.startsWith("#"))
    return null;
  if (s.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"(?:[ \t]+#.*)?$/.exec(s);
    return m ? unescapeDouble(m[1] ?? "") : UNSURE;
  }
  if (s.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'(?:[ \t]+#.*)?$/.exec(s);
    return m ? (m[1] ?? "").replaceAll("''", "'") : UNSURE;
  }
  if (s.startsWith("["))
    return flowList(s);
  const plain = s.replace(/[ \t]+#.*$/, "");
  if (/^[-?:](?:[ \t]|$)|^[,\]{}&*!|>%@`]|:(?:[ \t]|$)/.test(plain))
    return UNSURE;
  return plainScalar(plain);
}
function unescapeDouble(body) {
  let sure = true;
  const out = body.replace(/\\(u[\da-fA-F]{4}|.)/g, (_, e) => {
    if (e.length === 5)
      return String.fromCharCode(Number.parseInt(e.slice(1), 16));
    const c = ESCAPES.get(e);
    if (c === undefined)
      sure = false;
    return c ?? "";
  });
  return sure ? out : UNSURE;
}
function flowList(s) {
  const inner = /^\[(.*)\](?:[ \t]+#.*)?$/.exec(s)?.[1];
  if (inner === undefined)
    return UNSURE;
  if (inner.trim() === "")
    return [];
  const items = [];
  const next = /[ \t]*("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,"'[\]{}#]+)[ \t]*(,|$)/y;
  while (next.lastIndex < inner.length) {
    const m = next.exec(inner);
    const value = m ? scalar(m[1] ?? "") : UNSURE;
    if (!m || value === UNSURE || Array.isArray(value))
      return UNSURE;
    if (m[2] === "," && next.lastIndex === inner.length)
      return UNSURE;
    items.push(value);
  }
  return items;
}
function plainScalar(s) {
  if (/^(?:~|null|Null|NULL)$/.test(s))
    return null;
  if (/^(?:true|True|TRUE)$/.test(s))
    return true;
  if (/^(?:false|False|FALSE)$/.test(s))
    return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s))
    return Number(s);
  if (OTHER_NUMBER.test(s))
    return UNSURE;
  return timestamp(s) ?? s;
}
function timestamp(s) {
  const m = DATE.exec(s) ?? DATETIME.exec(s);
  if (!m)
    return;
  const n = (i) => Number(m[i] ?? 0);
  const ms = Number((m[7] ?? "").slice(0, 3).padEnd(3, "0"));
  let t = Date.UTC(n(1), n(2) - 1, n(3), n(4), n(5), n(6), ms);
  if (m[9])
    t -= (m[9] === "-" ? -1 : 1) * (n(10) * 60 + n(11)) * 60000;
  return new Date(t).toISOString();
}
// ../../packages/session-sdk-artifacts/src/rules.ts
var TEXT_EXTENSIONS = /\.(md|mdx|txt|json|jsonl)$/i;
var MIME_TYPES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["svg", "image/svg+xml"],
  ["pdf", "application/pdf"],
  ["html", "text/html"],
  ["htm", "text/html"],
  ["json", "application/json"],
  ["css", "text/css"],
  ["js", "text/javascript"],
  ["mjs", "text/javascript"]
]);
var MAX_ARTIFACT_TEXT_BYTES = 10 * 1024 * 1024;
function isTextFile(fileName) {
  return TEXT_EXTENSIONS.test(fileName);
}
function getMimeType(fileName) {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  return MIME_TYPES.get(ext) ?? "application/octet-stream";
}
var ARTIFACT_TRASH_DIRECTORY = ".trash";
function isReservedArtifactTrashSubpath(subpath) {
  return subpath.replaceAll("\\", "/").split("/")[0] === ARTIFACT_TRASH_DIRECTORY;
}
function decoded(name) {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}
function isRefusedSubpath(name) {
  const risky = (s) => s.includes("\\") || s.includes("..") || s.includes("\x00") || s.startsWith("/") || s.endsWith("/") || s.split("/").some((part) => part === "" || part === ".");
  const d = decoded(name);
  return name.length < 1 || name.length > 1024 || risky(name) || risky(d) || d.split("/").length !== name.split("/").length;
}
function isSyncableSubpath(subpath) {
  return !isReservedArtifactTrashSubpath(subpath) && !isRefusedSubpath(subpath);
}
// ../../packages/session-sdk-artifacts/src/sync.ts
import { createHash as createHash4 } from "node:crypto";
import { appendFile as appendFile3, lstat, mkdir as mkdir4, readdir as readdir4, readFile as readFile3, readlink as readlink2, realpath as realpath2, symlink, unlink as unlink3 } from "node:fs/promises";
import { basename as basename4, dirname as dirname4, isAbsolute, join as join6, relative, resolve, sep } from "node:path";
function ohash(s) {
  const wrapped = `'${s.replaceAll("\x00", "")}'`;
  return createHash4("sha256").update(wrapped, "utf8").digest("base64url");
}
var TRIES = 5;
function safeSlug(slug) {
  return slug && /^[a-z0-9][\w.-]*$/i.test(slug) ? slug : undefined;
}
function taskFolder(cwd, slug) {
  return join6(cwd, ".openlayer", "tasks", slug);
}
function artifactsHint(cwd, taskSlug, sessionUrl) {
  const lines = [];
  const slug = safeSlug(taskSlug);
  if (slug) {
    const folder = taskFolder(cwd, slug);
    lines.push(`Your task artifacts directory is: ${folder}`, "", "Files you write there sync to the user's openlayer task, where the user can read them.", "If the user asks you to continue work on a task, design discussion or plan and doesn't mention a file, check here first.", "This directory may be a symlink: list it with `ls -La`, and read and write files through this path, never through the link's target.", "Use the write and edit tools for artifacts.", "", "To show the user an HTML page or an image inline, put its path in a fenced block:", "```task-artifact", `${folder}/page.html`, "```");
  }
  if (sessionUrl) {
    if (lines.length > 0)
      lines.push("");
    lines.push(`The user can follow this session in openlayer at ${sessionUrl}`, "If they ask to see or open the session, open that URL (for example with `open` on macOS or `xdg-open` on Linux).");
  }
  return lines.length > 0 ? lines.join(`
`) : undefined;
}
async function openFolder(host, folder) {
  const { store, cwd, log } = host;
  await mkdir4(store, { recursive: true });
  await mkdir4(dirname4(folder), { recursive: true });
  const st = await lstat(folder).catch(() => {
    return;
  });
  if (st?.isSymbolicLink()) {
    if (basename4(await realpath2(folder).catch(() => "")) !== basename4(store)) {
      log(`relinking ${folder} to ${store}`);
      const mine = basename4(await readlink2(folder)) !== basename4(store);
      await unlink3(folder);
      await linkFolder(host, folder, mine);
    }
  } else if (!st) {
    await linkFolder(host, folder, true);
  } else if (!st.isDirectory()) {
    log(`${folder} is not a folder; task files will not sync`);
    return;
  }
  await excludeFromGit(cwd).catch((err) => log(`info/exclude: ${errorMessage(err)}`));
  return realpath2(folder);
}
async function linkFolder(host, folder, mine) {
  if (mine)
    await host.recordLink?.(folder, basename4(host.store));
  try {
    await symlink(host.store, folder, "dir");
  } catch (err) {
    if (err.code !== "EEXIST")
      throw err;
  }
}
async function excludeFromGit(cwd) {
  if (await git(cwd, "check-ignore", "-q", "--no-index", "--", ".openlayer/tasks") !== undefined)
    return;
  const [prefix, path] = await Promise.all([
    git(cwd, "rev-parse", "--show-prefix"),
    git(cwd, "rev-parse", "--git-path", "info/exclude")
  ]);
  if (prefix === undefined || !path)
    return;
  const file = resolve(cwd, path);
  await mkdir4(dirname4(file), { recursive: true });
  const text = await readFile3(file, "utf8").catch(() => "");
  const line = `/${prefix.replace(/[*?[\\]/g, "\\$&")}.openlayer/tasks/`;
  if (text.split(/\r?\n/).includes(line))
    return;
  await appendFile3(file, `${text && !text.endsWith(`
`) ? `
` : ""}${line}
`);
}
async function subpathOf(path, roots) {
  const under = (p) => {
    for (const root of roots) {
      const rel = relative(root, p);
      if (rel && !rel.startsWith("..") && !isAbsolute(rel))
        return rel.split(sep).join("/");
    }
    return;
  };
  const real = await realpath2(path).catch(() => {
    return;
  });
  return under(resolve(path)) ?? (real ? under(real) : undefined);
}
async function listFolder(folder) {
  const entries = await readdir4(folder, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => relative(folder, join6(e.parentPath, e.name)).split(sep).join("/")).filter(isSyncableSubpath);
}

class ArtifactSync {
  host;
  folder;
  outbox;
  ready;
  queued = new Set;
  refused = new Map;
  seq = 0;
  closed = false;
  constructor(host, folder) {
    this.host = host;
    const log = host.log;
    this.folder = folder;
    this.outbox = new Outbox({
      send: async (item) => {
        const changed = await this.send(item);
        this.queued.delete(item.name);
        if (changed)
          this.push(item.name);
      },
      classify: (err, plane) => {
        const action = classifyRpcError(err, plane);
        return isRetry(action) ? { kind: "retry-limited", maxAttempts: TRIES - 1 } : action;
      },
      onStopBinding: (reason) => host.warn(`artifacts:${reason}`, `openlayer: task files stopped syncing: ${reason}`),
      onSkip: (item, err) => {
        this.queued.delete(item.name);
        if (!isRetry(classifyRpcError(err, "daemon")) && item.read)
          this.refused.set(item.name, item.read);
        log(`task file ${item.name} not synced: ${errorMessage(err)}`);
      },
      onDrop: (item) => this.queued.delete(item.name),
      log,
      ...host.backoff
    });
    this.ready = openFolder(host, folder).then((real) => real ? [folder, real] : undefined, (err) => {
      log(`task folder ${folder}: ${errorMessage(err)}`);
      return;
    });
    this.touched({});
  }
  touched(t) {
    if (this.closed || this.outbox.isStopped)
      return;
    const run = t.path ? this.syncPath(t.path) : this.scan();
    run.catch((err) => this.host.log(`task files: ${errorMessage(err)}`));
  }
  async flush(ms) {
    const end = Date.now() + ms;
    const run = this.scan().then(() => this.outbox.drain(Math.max(0, end - Date.now())));
    await Promise.race([run.catch(() => {
      return;
    }), sleepUnref(ms)]);
  }
  close() {
    this.closed = true;
    this.outbox.close();
  }
  async syncPath(path) {
    const roots = await this.ready;
    const name = roots && await subpathOf(path, roots);
    if (!name)
      return;
    if (isSyncableSubpath(name))
      this.push(name);
    else
      this.host.log(`task file ${name} skipped: .trash, or a name the server refuses`);
  }
  async scan() {
    if (!await this.ready || this.closed)
      return;
    const names = await listFolder(this.folder).catch((err) => {
      this.host.log(`task folder scan: ${errorMessage(err)}`);
      return [];
    });
    const stats = await Promise.all(names.map((name) => lstat(this.pathOf(name)).catch(() => {
      return;
    })));
    const ledger = this.host.ledger();
    names.forEach((name, i) => {
      const st = stats[i];
      const now = st && `${st.mtimeMs}:${st.size}`;
      if (now && ledger[name]?.mtimeSize !== now && this.refused.get(name) !== now)
        this.push(name);
    });
  }
  push(name) {
    if (this.closed || this.queued.has(name))
      return;
    this.queued.add(name);
    this.outbox.push({ id: String(++this.seq), plane: "daemon", sizeBytes: name.length, name });
  }
  pathOf(name) {
    return join6(this.folder, ...name.split("/"));
  }
  async send(item) {
    const path = this.pathOf(item.name);
    const st = await lstat(path).catch(() => {
      return;
    });
    if (!st?.isFile())
      return false;
    const read = `${st.mtimeMs}:${st.size}`;
    item.read = read;
    const bytes = await readFile3(path);
    const text = isTextFile(item.name);
    const hash = text ? ohash(bytes.toString("utf8")) : sha256Hex(bytes);
    const ledger = this.host.ledger();
    const last = ledger[item.name];
    if (hash !== last?.hash) {
      if (text ? bytes.length > MAX_ARTIFACT_TEXT_BYTES : bytes.length === 0) {
        this.refused.set(item.name, read);
        this.host.log(`task file ${item.name} not synced: ${text ? "over 10 MiB" : "empty"}`);
        return false;
      }
      if (text)
        await this.upsert(item.name, path, bytes.toString("utf8"), last ? "Edit" : "Write");
      else
        await this.upload(item.name, bytes, hash);
      this.host.note(item.name);
    }
    ledger[item.name] = { hash, mtimeSize: read };
    this.host.save();
    const after = await lstat(path).catch(() => {
      return;
    });
    return after !== undefined && `${after.mtimeMs}:${after.size}` !== read;
  }
  async upsert(name, path, content, operationType) {
    await this.host.daemonCall(this.host.channel, "artifacts/upsert", {
      taskId: this.host.taskId,
      fileName: name,
      content,
      sessionId: this.host.sessionId,
      operationType,
      operationContents: { path, file_path: path },
      frontmatter: frontmatter(content)
    }, this.host.signal);
  }
  async upload(name, bytes, hash) {
    const contentType = getMimeType(name);
    const { uploadUrl } = await this.host.daemonCall(this.host.channel, "artifacts/createUpload", {
      taskId: this.host.taskId,
      fileName: name,
      contentType,
      contentHash: hash,
      fileSizeBytes: bytes.length
    }, this.host.signal);
    const res = await fetch(uploadUrl, {
      method: "PUT",
      headers: new Headers({ "content-type": contentType }),
      body: bytes,
      signal: timeout(30000 + Math.ceil(bytes.length / 100), this.host.signal)
    });
    await res.arrayBuffer().catch(() => {
      return;
    });
    if (!res.ok)
      throw new Error(`upload of ${name}: HTTP ${res.status}`);
  }
}
// ../../packages/session-sdk-diffs/src/git-output.ts
function parseNameStatus(out) {
  const tokens = out.split("\x00");
  const changes = [];
  for (let i = 0;i < tokens.length; ) {
    const status = tokens[i] ?? "";
    const pair = status.startsWith("R") || status.startsWith("C");
    const path = tokens[i + (pair ? 2 : 1)];
    if (!status || !path)
      break;
    const prevPath = tokens[i + 1];
    if (status.startsWith("R") && prevPath)
      changes.push({ changeType: "renamed", path, prevPath });
    else if (status.startsWith("A") || status.startsWith("C"))
      changes.push({ changeType: "added", path });
    else
      changes.push({ changeType: status.startsWith("D") ? "deleted" : "modified", path });
    i += pair ? 3 : 2;
  }
  return changes;
}
function parseNumstat(out) {
  const stats = new Map;
  const tokens = out.split("\x00");
  for (let i = 0;i < tokens.length; i++) {
    const [added, deleted, ...rest] = (tokens[i] ?? "").split("\t");
    if (added === undefined || deleted === undefined || rest.length === 0)
      continue;
    let path = rest.join("\t");
    if (path === "") {
      path = tokens[i + 2] ?? "";
      i += 2;
    }
    const binary = added === "-" || deleted === "-";
    stats.set(path, { additions: binary ? 0 : Number(added), deletions: binary ? 0 : Number(deleted), binary });
  }
  return stats;
}
// ../../packages/session-sdk-diffs/src/paths.ts
function isEnvironmentPath(filePath) {
  const segments = filePath.split(/[\\/]/);
  const filename = segments.at(-1);
  return segments.some((segment) => segment.startsWith(".env")) || filename?.endsWith(".env") === true;
}
function isPrivateDiffPath(filePath) {
  return isEnvironmentPath(filePath) || filePath.split(/[\\/]/).slice(0, -1).includes(".openlayer");
}
// ../../packages/streams/src/config.ts
var MAX_TASK_DIFF_BODY_BYTES = 8 * 1024 * 1024;

// ../../packages/session-sdk-diffs/src/rows.ts
var MAX_TASK_DIFF_PATCH_BYTES = MAX_TASK_DIFF_BODY_BYTES;
function diffFileRowId(taskId, repoId, path) {
  return `${taskId}:${repoId}:${path}`;
}
function patchFits(patch, maxBytes = MAX_TASK_DIFF_PATCH_BYTES) {
  return Buffer.byteLength(JSON.stringify(patch)) <= maxBytes;
}
// ../../packages/session-sdk-diffs/src/stream-messages.ts
function diffStreamMessage(type, key, operation, timestamp, from, value) {
  const message = {
    type,
    key,
    headers: { operation, timestamp, from }
  };
  if (value !== undefined)
    message.value = value;
  return JSON.stringify(message);
}
function messageBatches(messages, maxBytes) {
  const bodies = [];
  let batch = [];
  let bytes = 1;
  for (const msg of messages) {
    const size = Buffer.byteLength(msg) + 1;
    if (batch.length > 0 && bytes + size > maxBytes) {
      bodies.push(`[${batch.join(",")}]`);
      batch = [];
      bytes = 1;
    }
    batch.push(msg);
    bytes += size;
  }
  if (batch.length > 0)
    bodies.push(`[${batch.join(",")}]`);
  return bodies;
}
// ../../packages/session-sdk-diffs/src/sync.ts
import { execFile as execFile2 } from "node:child_process";
import { cp, mkdir as mkdir5, mkdtemp, rm as rm2 } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join as join7, resolve as resolve2 } from "node:path";
class DiffTargetError extends Error {
  constructor(message) {
    super(message);
    this.name = "DiffTargetError";
  }
}

class GitError extends Error {
  code;
  constructor(message, code) {
    super(message);
    this.name = "GitError";
    this.code = code ?? undefined;
  }
}
var MAX_POST_BYTES = 1e7;
var LIST_MAX_BUFFER = 256 * 1024 * 1024;
var GIT_TIMEOUT_MS = 120000;
var REQUEST_TIMEOUT_MS = 15000;
var MAX_ATTEMPTS = 4;
var PATCH_CONCURRENCY = 4;
var SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
var ENV_GLOBS = ["**/.env*", "**/.env*/**", "**/*.env"];
var WRITE = ["-c", "core.splitIndex=false"];
var FROM = "session-sdk-diffs";
var DIFF = ["diff", "--cached", "-M", "--no-color", "--no-ext-diff", "--no-textconv"];
function git2(cwd, args, opts = {}) {
  const { env, signal, maxBuffer = LIST_MAX_BUFFER } = opts;
  return new Promise((done, fail) => {
    execFile2("git", args, { cwd, env, signal, maxBuffer, timeout: GIT_TIMEOUT_MS, encoding: "buffer" }, (err, stdout, stderr) => {
      if (!err)
        return done(stdout);
      const name = args.find((arg, i) => !arg.startsWith("-") && args[i - 1] !== "-c");
      const detail = stderr.toString("utf8").trim().split(`
`).at(-1) || err.message;
      fail(new GitError(`git ${name}: ${detail}`, err.code));
    });
  });
}
async function isCommit(cwd, sha, signal) {
  if (!SHA.test(sha))
    return false;
  try {
    await git2(cwd, ["rev-parse", "--verify", "-q", `${sha}^{commit}`], { signal });
    return true;
  } catch (err) {
    if (signal?.aborted)
      throw err;
    return false;
  }
}
var NO_STATS = { additions: 0, deletions: 0, binary: false };
async function mapLimit(items, limit, fn) {
  const out = [];
  const queue = items.entries();
  const worker = async () => {
    for (const [i, item] of queue)
      out[i] = await fn(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
function compact(row) {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
}
async function buildDiff(target, opts = {}) {
  const { gitRoot, baseSha, taskId, repoId, sessionId } = target;
  const { signal, maxPatchBytes = MAX_TASK_DIFF_PATCH_BYTES } = opts;
  if (!repoId || repoId.includes(":"))
    throw new DiffTargetError(`repo id ${JSON.stringify(repoId)} is empty or has a ":"`);
  if (!await isCommit(gitRoot, baseSha, signal)) {
    throw new DiffTargetError(`diff base ${JSON.stringify(baseSha)} is not a commit in ${gitRoot}`);
  }
  const paths = await git2(gitRoot, ["rev-parse", "--git-path", "index", "--git-path", "objects"], { signal });
  const [indexFile = "", objectsDir = ""] = paths.toString("utf8").trim().split(`
`).map((line) => resolve2(gitRoot, line));
  const tmp = await mkdtemp(join7(tmpdir(), "pi-hl-diff-"));
  try {
    const env = {
      ...process.env,
      GIT_INDEX_FILE: join7(tmp, "index"),
      GIT_OBJECT_DIRECTORY: join7(tmp, "objects"),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: objectsDir.includes(delimiter) ? JSON.stringify(objectsDir) : objectsDir,
      GIT_TERMINAL_PROMPT: "0"
    };
    await mkdir5(env.GIT_OBJECT_DIRECTORY);
    const run = (args, maxBuffer) => git2(gitRoot, args, { env, signal, maxBuffer });
    const withSparse = (args) => run(args).catch((err) => {
      if (!(err instanceof GitError) || err.code !== 129)
        throw err;
      return run(args.filter((arg) => arg !== "--sparse"));
    });
    const copied = await cp(indexFile, env.GIT_INDEX_FILE, { preserveTimestamps: true }).then(() => true, (err) => {
      if (err.code !== "ENOENT")
        throw err;
      return false;
    });
    if (!copied)
      await run([...WRITE, "read-tree", baseSha]);
    const excludes = [...ENV_GLOBS, "**/.openlayer/**"].map((glob) => `:(exclude,glob)${glob}`);
    await withSparse([...WRITE, "add", "--all", "--sparse", "--", ".", ...excludes]);
    const envSpecs = ENV_GLOBS.map((glob) => `:(glob)${glob}`);
    await withSparse([
      ...WRITE,
      "rm",
      "-r",
      "-f",
      "-q",
      "--cached",
      "--ignore-unmatch",
      "--sparse",
      "--",
      ...envSpecs
    ]);
    const [nameStatus, numstat] = await Promise.all([
      run([...DIFF, "-z", "--name-status", baseSha]),
      run([...DIFF, "-z", "--numstat", baseSha])
    ]);
    const stats = parseNumstat(numstat.toString("utf8"));
    const changes = parseNameStatus(nameStatus.toString("utf8")).filter((c) => !isPrivateDiffPath(c.path) && (c.prevPath === undefined || !isPrivateDiffPath(c.prevPath)));
    const updatedAt = new Date().toISOString();
    const rows = await mapLimit(changes, PATCH_CONCURRENCY, async (change) => {
      const specs = change.prevPath === undefined ? [change.path] : [change.prevPath, change.path];
      const args = [
        "--literal-pathspecs",
        ...DIFF,
        "--binary",
        "--full-index",
        "--src-prefix=a/",
        "--dst-prefix=b/"
      ];
      const patch = await run([...args, baseSha, "--", ...specs], maxPatchBytes).then((out) => out.toString("utf8"), (err) => {
        if (err instanceof GitError && err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
          return;
        throw err;
      });
      const byteLength = patch === undefined ? undefined : Buffer.byteLength(patch);
      let patchRow;
      if (patch !== undefined && patchFits(patch, maxPatchBytes)) {
        const patchHash = sha256Hex(patch);
        patchRow = {
          id: patchHash,
          taskId,
          repoId,
          sessionId,
          patchHash,
          patch,
          byteLength: Buffer.byteLength(patch),
          updatedAt
        };
      }
      const { additions, deletions, binary } = stats.get(change.path) ?? NO_STATS;
      const file = compact({
        id: `${taskId}:${repoId}:${change.path}`,
        taskId,
        repoId,
        repoDisplayName: repoId,
        sessionId,
        path: change.path,
        prevPath: change.prevPath,
        changeType: change.changeType,
        additions,
        deletions,
        binary,
        generated: false,
        patchHash: patchRow?.patchHash,
        patchByteLength: byteLength,
        patchOmittedReason: patchRow ? undefined : "too_large",
        updatedAt
      });
      return { file, patchRow };
    });
    return { files: rows.map((r) => r.file), patches: rows.flatMap((r) => r.patchRow ? [r.patchRow] : []) };
  } finally {
    await rm2(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
function errorKind(err) {
  if (err instanceof LoginRequiredError || err instanceof RpcError && err.status === 401)
    return "login-required";
  if (err instanceof DiffTargetError || err instanceof RpcError && !isTransient(err))
    return "stopped";
  return "transient";
}

class DiffSync {
  target;
  opts;
  abort = new AbortController;
  ready = new Set;
  empty = new Set;
  published;
  timer;
  current = Promise.resolve();
  running = false;
  pending = false;
  closed = false;
  stopped = false;
  token;
  reminted = false;
  reported;
  constructor(target, opts) {
    this.target = target;
    this.opts = opts;
    this.published = new Map(Object.entries(target.published));
  }
  touched() {
    if (this.closed || this.stopped || this.timer)
      return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.kick();
    }, this.opts.debounceMs ?? 1500);
    this.timer.unref();
  }
  async flush(ms) {
    this.clearTimer();
    if (this.closed || this.stopped)
      return;
    await Promise.race([this.kick(), sleepUnref(ms)]);
  }
  close() {
    this.closed = true;
    this.clearTimer();
    this.abort.abort();
  }
  clearTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  kick() {
    this.pending = true;
    if (!this.running)
      this.current = this.loop().catch((err) => this.log(`diffs: ${errorMessage(err)}`));
    return this.current;
  }
  async loop() {
    this.running = true;
    try {
      while (this.pending && !this.closed && !this.stopped) {
        this.pending = false;
        await this.run();
      }
    } finally {
      this.running = false;
    }
  }
  async run() {
    this.token = undefined;
    this.reminted = false;
    try {
      const built = await buildDiff(this.target, {
        maxPatchBytes: this.opts.maxPatchBytes,
        signal: this.abort.signal
      });
      await this.ensure("diff-patches");
      await this.ensure("diff-files");
      const todo = this.plan(built);
      if (todo.patches.length + todo.files.length + todo.deletes.length > 0)
        await this.publish(todo);
      this.reported = undefined;
    } catch (err) {
      if (this.closed)
        return;
      const kind = errorKind(err);
      if (kind === "stopped") {
        this.stopped = true;
        this.clearTimer();
      }
      this.report(kind, errorMessage(err));
    }
  }
  plan(built) {
    const freshPatches = this.empty.has("diff-patches");
    const freshFiles = this.empty.has("diff-files");
    const patchRows = new Map(built.patches.map((row) => [row.patchHash, row]));
    const patches = new Map;
    const files = [];
    const next = new Map;
    for (const file of built.files) {
      const before = this.published.get(file.path);
      const rowHash = sha256Hex(JSON.stringify({ ...file, updatedAt: undefined }));
      next.set(file.path, file.patchHash === undefined ? { rowHash } : { patchHash: file.patchHash, rowHash });
      const patch = file.patchHash === undefined ? undefined : patchRows.get(file.patchHash);
      if (patch && (freshPatches || before?.patchHash !== patch.patchHash))
        patches.set(patch.patchHash, patch);
      if (freshFiles || before?.rowHash !== rowHash)
        files.push(file);
    }
    const deletes = freshFiles ? [] : [...this.published.keys()].filter((path) => !next.has(path));
    return { patches: [...patches.values()], files, deletes, next };
  }
  async ensure(stream) {
    if (this.ready.has(stream))
      return;
    if (await this.send("HEAD", stream) === 404 && await this.send("PUT", stream) === 201)
      this.empty.add(stream);
    this.ready.add(stream);
  }
  async publish(todo) {
    const { taskId, repoId } = this.target;
    const at = new Date().toISOString();
    const max = this.opts.maxPostBytes ?? MAX_POST_BYTES;
    const patches = todo.patches.map((row) => diffStreamMessage("task-diff-patch", row.id, "upsert", at, FROM, row));
    const files = [
      ...todo.files.map((row) => diffStreamMessage("task-diff-file", row.id, "upsert", at, FROM, row)),
      ...todo.deletes.map((path) => diffStreamMessage("task-diff-file", diffFileRowId(taskId, repoId, path), "delete", at, FROM))
    ];
    for (const body of messageBatches(patches, max))
      await this.send("POST", "diff-patches", body);
    for (const body of messageBatches(files, max))
      await this.send("POST", "diff-files", body);
    this.published = todo.next;
    this.empty.clear();
    this.log(`diffs: published ${todo.files.length} files, ${todo.patches.length} patches, ${todo.deletes.length} deletes`);
    try {
      this.opts.onPublished(Object.fromEntries(todo.next));
    } catch (err) {
      this.log(`diffs: onPublished: ${errorMessage(err)}`);
    }
  }
  async send(method, stream, body) {
    let backoffMs = this.opts.retryBaseMs ?? 500;
    for (let attempt = 1;; attempt++) {
      try {
        return await this.request(method, stream, body);
      } catch (err) {
        if (this.closed)
          throw err;
        const status = err instanceof RpcError ? err.status : 0;
        if ((status === 401 || status === 403) && !this.reminted) {
          this.reminted = true;
          this.token = await this.opts.remintDaemonToken().catch((e) => {
            throw new LoginRequiredError(`daemon token re-mint failed: ${errorMessage(e)}`);
          });
          continue;
        }
        if (!isTransient(err) || attempt >= MAX_ATTEMPTS)
          throw err;
        this.log(`diffs: ${errorMessage(err)}; retry in ${backoffMs} ms`);
        await sleepUnref(backoffMs);
        backoffMs *= 2;
      }
    }
  }
  async request(method, stream, body) {
    this.token ??= await this.opts.daemonToken();
    const { syncUrl, taskId } = this.target;
    const url = `${syncUrl.replace(/\/+$/, "")}/v2/streams/tasks/${encodeURIComponent(taskId)}/${stream}`;
    const headers = new Headers({ "x-daemon-authorization": this.token });
    if (method !== "HEAD")
      headers.set("content-type", "application/json");
    const res = await fetch(url, {
      method,
      headers,
      body,
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    });
    const text = await res.text();
    if (res.ok || method === "HEAD" && res.status === 404 || method === "PUT" && res.status === 409)
      return res.status;
    throw new RpcError(`${method} ${stream}: HTTP ${res.status}${text ? ` ${text.slice(0, 200)}` : ""}`, res.status, undefined);
  }
  report(kind, message) {
    this.log(`diffs: ${kind}: ${message}`);
    if (this.reported === kind)
      return;
    this.reported = kind;
    try {
      this.opts.onError?.(kind, message);
    } catch {}
  }
  log(line) {
    try {
      this.opts.log?.(line);
    } catch {}
  }
}
// src/mapper.ts
function createMapperState(sessionId, parentToolUseId) {
  const state = {
    sessionId,
    done: new Set,
    calls: new Map,
    openTools: new Set,
    usageSeen: new Set,
    cloudPrompts: []
  };
  if (parentToolUseId)
    state.parentToolUseId = parentToolUseId;
  return state;
}
function expectCloudPrompt(state, text) {
  state.cloudPrompts.push(normalize(text));
  if (state.cloudPrompts.length > 50)
    state.cloudPrompts.shift();
}
var WRITES = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
function mapLine(line, state) {
  const out = { events: [] };
  const uuid = line.uuid;
  switch (line.type) {
    case "assistant":
      if (uuid)
        mapAssistant(line, uuid, state, out);
      break;
    case "user":
      if (uuid)
        mapUser(line, uuid, state, out);
      break;
    case "system":
      if (uuid)
        mapSystem(line, uuid, state, out);
      break;
    case "custom-title":
      if (typeof line.customTitle === "string" && line.customTitle.trim()) {
        state.customTitle = true;
        out.title = line.customTitle.trim();
      }
      break;
    case "ai-title":
      if (!state.customTitle && typeof line.aiTitle === "string" && line.aiTitle.trim())
        out.title = line.aiTitle.trim();
      break;
    case "permission-mode":
    case "mode":
    case "pr-link":
      if (uuid)
        once(state, `${uuid}:hidden`, out, hiddenFields({ kind: `claude_code_${line.type}`, entry: line }));
      break;
  }
  return out;
}
function mapAssistant(line, uuid, state, out) {
  const message = line.message;
  if (!message)
    return;
  const blocks = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content ?? [];
  if (line.isApiErrorMessage || message.model === "<synthetic>") {
    const text = blocks.flatMap((b) => b.type === "text" ? [b.text] : []).join(`
`).trim();
    if (!text || /interrupted/i.test(text) || text === "No response requested.")
      return;
    out.errorMessage = text;
    once(state, `${uuid}:error`, out, { eventType: "message", role: "assistant", content: `**Error:** ${text}` });
    return;
  }
  blocks.forEach((block, i) => {
    if (block.type === "text" && block.text.trim())
      once(state, `${uuid}:${i}`, out, { eventType: "message", role: "assistant", content: block.text });
    else if (block.type === "thinking" && block.thinking.trim())
      once(state, `${uuid}:${i}`, out, { eventType: "thinking", role: "assistant", content: block.thinking });
    else if (block.type === "tool_use")
      call(state, out, block.id, block.name, block.input ?? {});
  });
  if (message.model)
    out.model = message.model;
  if (!state.parentToolUseId && message.id && !state.usageSeen.has(message.id)) {
    const usage = usageOf(message.id, message.usage, message.model);
    if (usage) {
      state.usageSeen.add(message.id);
      out.usage = usage;
    }
  }
}
function mapUser(line, uuid, state, out) {
  const content = line.message?.content;
  if (line.isCompactSummary) {
    const summary = typeof content === "string" ? content : textOf(content ?? []);
    const payload = { kind: "context_compaction_summary", boundaryEventId: state.boundaryEventId, summary };
    once(state, `${uuid}:summary`, out, systemFields(payload));
    return;
  }
  if (line.isMeta || content === undefined)
    return;
  if (typeof content === "string")
    return mapUserText(content, uuid, state, out);
  const results = content.filter((b) => b.type === "tool_result");
  for (const result of results) {
    const id = result.tool_use_id;
    if (!state.calls.has(id))
      call(state, out, id, "tool", {});
    const text = typeof result.content === "string" ? result.content : textOf(result.content ?? []);
    once(state, `result:${id}`, out, {
      eventType: "tool_result",
      role: "user",
      toolResultForId: id,
      toolResultContent: text.includes("\x00") ? `[binary content, ${text.length} bytes]` : text
    });
    state.openTools.delete(id);
    const sent = state.calls.get(id);
    if (sent?.name === "Bash")
      out.scan = true;
    const path = sent?.input.file_path ?? sent?.input.notebook_path;
    if (sent && WRITES.has(sent.name) && typeof path === "string" && !result.is_error)
      (out.touched ??= []).push(path);
  }
  if (results.length === 0)
    mapUserText(textOf(content), uuid, state, out);
}
function mapUserText(text, uuid, state, out) {
  if (state.parentToolUseId)
    return;
  if (/^\[Request interrupted by user/.test(text))
    return;
  const shell = tag(text, "bash-input");
  if (shell !== undefined) {
    const id = `shell-${uuid}`;
    state.shellCallId = id;
    call(state, out, id, "Bash", { command: shell });
    return;
  }
  const stdout = tag(text, "bash-stdout");
  const stderr = tag(text, "bash-stderr");
  if (stdout !== undefined || stderr !== undefined) {
    const id = state.shellCallId ?? `shell-${uuid}`;
    state.shellCallId = undefined;
    if (!state.calls.has(id))
      call(state, out, id, "Bash", {});
    const body = [stdout, stderr].filter((s) => s?.trim()).join(`
`);
    once(state, `result:${id}`, out, {
      eventType: "tool_result",
      role: "user",
      toolResultForId: id,
      toolResultContent: body
    });
    state.openTools.delete(id);
    out.scan = true;
    return;
  }
  const notice = tag(text, "task-notification");
  if (notice !== undefined) {
    once(state, `${uuid}:hidden`, out, hiddenFields({ kind: "claude_code_task_notification", text: notice }));
    return;
  }
  const stdoutOfCommand = tag(text, "local-command-stdout");
  if (stdoutOfCommand !== undefined) {
    once(state, `${uuid}:hidden`, out, hiddenFields({ kind: "claude_code_local_command_output", text: stdoutOfCommand }));
    return;
  }
  const command = tag(text, "command-name");
  const prompt = command !== undefined ? [command, tag(text, "command-args") ?? ""].join(" ").trim() : text;
  if (!prompt.trim())
    return;
  const i = state.cloudPrompts.indexOf(normalize(prompt));
  if (i >= 0) {
    state.cloudPrompts.splice(i, 1);
    return;
  }
  once(state, `${uuid}:user`, out, { eventType: "message", role: "user", content: prompt });
}
function mapSystem(line, uuid, state, out) {
  if (line.subtype === "compact_boundary") {
    const m = line.compactMetadata ?? {};
    const payload = {
      kind: "context_compaction",
      trigger: m.trigger === "manual" ? "manual" : "auto"
    };
    if (isCount(m.preTokens))
      payload.preTokens = m.preTokens;
    if (isCount(m.postTokens) && m.postTokens > 0) {
      payload.postTokens = m.postTokens;
      out.contextTokens = m.postTokens;
    }
    if (isCount(m.durationMs))
      payload.durationMs = m.durationMs;
    const boundary = once(state, `${uuid}:compaction`, out, systemFields(payload));
    if (boundary)
      state.boundaryEventId = boundary.eventId;
    return;
  }
  once(state, `${uuid}:hidden`, out, hiddenFields({ kind: `claude_code_system_${line.subtype ?? "line"}`, entry: line }));
}
function call(state, out, id, name, input) {
  const sent = once(state, `call:${id}`, out, {
    eventType: "tool_call",
    role: "assistant",
    toolCallId: id,
    toolName: name,
    toolInputJson: input
  });
  if (!sent)
    return;
  state.calls.set(id, { name, input });
  state.openTools.add(id);
}
function findOpenCall(state, tool, input) {
  const open = [...state.openTools].filter((id) => state.calls.get(id)?.name === tool).reverse();
  const key = JSON.stringify(input);
  return open.find((id) => JSON.stringify(state.calls.get(id)?.input) === key) ?? open[0];
}
function mapApprovalCall(state, id, name, input) {
  const out = { events: [] };
  call(state, out, id, name, input);
  return out;
}
function once(state, key, out, fields) {
  if (state.done.has(key))
    return;
  state.done.add(key);
  const event = fitEvent({
    eventId: eventUuid(`${state.sessionId}:${key}`),
    codingAgentSessionId: state.sessionId,
    codingAgentEventId: key,
    ...fields
  });
  if (state.parentToolUseId)
    event.parentToolUseId = state.parentToolUseId;
  out.events.push(event);
  return event;
}
function textOf(blocks) {
  return blocks.flatMap((b) => {
    if (b.type === "text")
      return [b.text];
    if (b.type === "image")
      return ["[image]"];
    if (b.type === "document")
      return ["[document]"];
    return [];
  }).join(`
`);
}
function tag(text, name) {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text);
  return m ? m[1] ?? "" : undefined;
}
function normalize(text) {
  return text.trim().replace(/\s+/g, " ");
}
function isCount(n) {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}
function usageOf(key, usage, model) {
  const n = (k) => int(usage?.[k]);
  const [input, output, cacheRead, cacheWrite] = [
    n("input_tokens"),
    n("output_tokens"),
    n("cache_read_input_tokens"),
    n("cache_creation_input_tokens")
  ];
  if (input + output + cacheRead + cacheWrite === 0)
    return;
  return {
    usageReportKey: key,
    contextWindowTokens: input + cacheRead + cacheWrite + output,
    totalCostUsd: 0,
    modelUsage: {
      [model ?? "unknown"]: {
        input_tokens: input,
        output_tokens: output,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheWrite
      }
    }
  };
}
function int(n) {
  return typeof n === "number" ? Math.max(0, Math.round(n) || 0) : 0;
}

// src/transcript.ts
import { open, readdir as readdir5, readFile as readFile4, stat as stat3 } from "node:fs/promises";
import { homedir as homedir2 } from "node:os";
import { basename as basename5, join as join8 } from "node:path";
async function readLines(path, offset) {
  const handle = await open(path, "r").catch(() => {
    return;
  });
  if (!handle)
    return [];
  try {
    const { size } = await handle.stat();
    if (size <= offset)
      return [];
    const buffer = Buffer.alloc(size - offset);
    await handle.read(buffer, 0, buffer.length, offset);
    const out = [];
    let start = 0;
    for (let i = 0;i < buffer.length; i++) {
      if (buffer[i] !== 10)
        continue;
      const text = buffer.subarray(start, i).toString("utf8");
      start = i + 1;
      if (!text.trim())
        continue;
      try {
        out.push({ line: JSON.parse(text), end: offset + start });
      } catch {
        out.push({ line: {}, end: offset + start });
      }
    }
    return out;
  } finally {
    await handle.close();
  }
}
async function fileSize(path) {
  return (await stat3(path).catch(() => {
    return;
  }))?.size ?? 0;
}
async function subagentFiles(transcriptPath) {
  const dir = join8(transcriptPath.replace(/\.jsonl$/, ""), "subagents");
  const names = (await readdir5(dir).catch(() => [])).filter((n) => /^agent-.+\.jsonl$/.test(n)).sort();
  return Promise.all(names.map(async (name) => {
    const meta = await readFile4(join8(dir, name.replace(/\.jsonl$/, ".meta.json")), "utf8").then((text) => JSON.parse(text)).catch(() => {
      return;
    });
    return {
      name,
      path: join8(dir, name),
      toolUseId: typeof meta?.toolUseId === "string" ? meta.toolUseId : undefined
    };
  }));
}
function transcriptPathFor(cwd, sessionId) {
  const config = process.env.CLAUDE_CONFIG_DIR || join8(homedir2(), ".claude");
  return join8(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
}
function mainKey(transcriptPath) {
  return basename5(transcriptPath);
}

// src/mirror.ts
var SETTLE_MS = 2000;
var FOLLOW_EVERY_MS = 500;
var FOLLOW_MS = 1e4;
var TURN_END_READ_MS = 300;
var ASK_WAITS = 5;
var ASK_WAIT_MS = 200;
var RUNNING_REPEAT_MS = 4 * 60 * 1000;
function stableJson(value) {
  return JSON.stringify(value, (_key, v) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);
}
function bindingPath(channel, sessionId) {
  return join9(bindingsDir(channel), `${sessionId}.json`);
}
async function loadBinding(channel, sessionId, who) {
  const b = await readJsonFile(bindingPath(channel, sessionId));
  if (b?.version !== 1 || !b.cloudSessionId || b.channel !== channel || b.hostId !== await client2.hostId(channel))
    return;
  if (who.source === "device" && b.userId !== who.userId)
    return;
  return b;
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}
function sessionTitle(prompt) {
  const line = prompt.split(`
`).find((l) => l.trim()) ?? "";
  return Array.from(line.trim()).slice(0, 80).join("").trim() || "Claude Code session";
}
function slashCommand(text) {
  const m = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return m?.[1] ? { name: m[1], args: m[2]?.trim() ?? "" } : undefined;
}
function isResting(status) {
  return status === "ready_for_input" || status === "interrupted" || status === "failed";
}
function provesWork(e) {
  if (e.role === "user")
    return e.eventType === "tool_result";
  return e.role === "assistant" && (e.eventType === "message" || e.eventType === "thinking" || e.eventType === "tool_call");
}
function isRefusal(text) {
  return /doesn't want to proceed|does not want to proceed|rejected|denied|declined/i.test(text ?? "");
}

class Mirror {
  host;
  binding;
  state;
  subagents = new Map;
  readEnds;
  outbox;
  abort = new AbortController;
  seq = 0;
  model;
  contextWindow;
  lastStatus;
  turnId;
  halted;
  closing;
  ended = false;
  artifacts;
  diff;
  synced;
  saveTimer;
  runningTimer;
  readTimer;
  followTimer;
  followUntil = 0;
  watcher;
  reading = Promise.resolve();
  approvals = new Map;
  settling;
  constructor(host, binding) {
    this.host = host;
    this.binding = binding;
    this.state = createMapperState(binding.claudeSessionId);
    this.readEnds = { ...binding.cursors };
    this.outbox = this.newOutbox();
    this.watchTranscript();
  }
  watchTranscript() {
    const file = basename6(this.binding.transcriptPath);
    try {
      this.watcher = watch(dirname5(this.binding.transcriptPath), (_event, name) => {
        if (name === file)
          this.scheduleRead();
      });
      this.watcher.unref();
      this.watcher.on("error", () => this.watcher?.close());
    } catch (err) {
      log(`watch: ${errorMessage(err)}`);
    }
  }
  get id() {
    return this.binding.claudeSessionId;
  }
  static async lostRuns(channel, cwd) {
    const files = await readdir6(bindingsDir(channel)).catch(() => []);
    const lost = [];
    for (const file of files) {
      if (!file.endsWith(".json"))
        continue;
      const b = await readJsonFile(join9(bindingsDir(channel), file));
      if (b?.cwd === cwd && b.running && !alive(b.running.pid))
        lost.push(b.claudeSessionId);
    }
    return lost;
  }
  static async find(channel, cloudSessionId, cwd) {
    const files = await readdir6(bindingsDir(channel)).catch(() => []);
    for (const file of files) {
      if (!file.endsWith(".json"))
        continue;
      const b = await readJsonFile(join9(bindingsDir(channel), file));
      if (b?.cloudSessionId === cloudSessionId && b.cwd === cwd)
        return b.claudeSessionId;
    }
    return;
  }
  static async resume(host, sessionId, who, transcriptPath) {
    const saved = await loadBinding(who.channel, sessionId, who);
    if (!saved)
      return;
    log(`resuming ${saved.cloudSessionId} for ${sessionId}`);
    saved.cursors ??= {};
    if (transcriptPath && transcriptPath !== saved.transcriptPath)
      saved.transcriptPath = transcriptPath;
    const m = new Mirror(host, saved);
    if (saved.status && isResting(saved.status))
      m.lastStatus = saved.status;
    m.startLanes();
    if (saved.running && saved.running.pid !== host.claudePid && !alive(saved.running.pid))
      m.endLostRun(saved.running.approvalIds);
    m.scheduleRead(0);
    return m;
  }
  endLostRun(approvalIds) {
    log(`${this.id}: the last turn ended with its process; reporting it interrupted`);
    for (const approvalId of approvalIds) {
      const toolUseId = `lost-${approvalId}`;
      this.approvals.set(toolUseId, { approvalId, answeredBy: "terminal" });
      this.push({ kind: "resolve", toolUseId, decision: "deny" }, "api", true);
    }
    this.pushStatus("interrupted");
  }
  static async bind(host, o) {
    const channel = o.who.channel;
    const [hostId, git] = await Promise.all([client2.hostId(channel), gitInfo(o.cwd)]);
    const cursors = { [mainKey(o.transcriptPath)]: await fileSize(o.transcriptPath) };
    for (const f of await subagentFiles(o.transcriptPath))
      cursors[f.name] = await fileSize(f.path);
    const binding = {
      version: 1,
      channel,
      claudeSessionId: o.sessionId,
      cwd: o.cwd,
      createdAt: new Date().toISOString(),
      hostId,
      taskMode: o.pick.taskMode,
      transcriptPath: o.transcriptPath,
      cursors
    };
    const slug = o.pick.taskMode === "ensure" ? o.pick.slug : o.pick.taskSlug;
    if (slug)
      binding.taskSlug = slug;
    else if (o.pick.taskMode === "use")
      binding.taskId = o.pick.taskIdOrSlug;
    if (git)
      binding.git = git;
    const m = new Mirror(host, binding);
    m.model = o.model;
    const prompt = promptText(o.prompt, o.images);
    expectCloudPrompt(m.state, o.prompt);
    const facts = {
      codingAgent: CODING_AGENT,
      hostId,
      title: sessionTitle(o.prompt),
      prompt,
      cwd: o.cwd,
      model: o.model ? { provider: "anthropic", id: o.model } : undefined,
      git
    };
    const fallback = o.pick.taskMode === "use" && o.pick.auto ? facts : undefined;
    m.push({ kind: "prepare", body: prepareBody({ ...facts, pick: o.pick }), fallback }, "api", true);
    m.pushStatus("running", { ...m.modelFields(), codingAgentSessionId: o.sessionId });
    m.startRunningRepeat();
    if (git)
      m.push({ kind: "rpc", path: "sessions/repositories/report", body: repositoriesReport(git) });
    m.changed();
    return m;
  }
  hint() {
    if (!this.active)
      return;
    return artifactsHint(this.binding.cwd, this.binding.taskSlug, this.binding.sessionUrl);
  }
  toolTarget() {
    if (this.halted)
      return { reason: `openlayer mirroring stopped: ${this.halted}` };
    if (this.binding.off)
      return { reason: "openlayer mirroring is off for this session. Run /openlayer on." };
    const taskId = this.binding.taskId;
    if (!taskId || !this.binding.cloudSessionId)
      return { reason: "openlayer is still linking this session to its task. Try again shortly.", pending: true };
    return { channel: this.binding.channel, taskId };
  }
  get cloudSessionId() {
    return this.binding.cloudSessionId;
  }
  get channel() {
    return this.binding.channel;
  }
  get cwd() {
    return this.binding.cwd;
  }
  get loginRequired() {
    return this.outbox.isPaused;
  }
  info() {
    const b = this.binding;
    const info = { state: this.mirrorState(), queued: this.outbox.length };
    const task = b.taskSlug ?? b.taskId?.slice(0, 8);
    if (task)
      info.task = task;
    if (b.sessionUrl && b.cloudSessionId)
      info.url = b.sessionUrl;
    if (this.synced)
      info.synced = this.synced;
    if (this.halted)
      info.problem = this.halted;
    return info;
  }
  mirrorState() {
    if (this.halted)
      return "stopped";
    if (this.binding.off)
      return "off";
    return this.binding.cloudSessionId ? "mirroring" : "binding";
  }
  get active() {
    return !this.halted && !this.binding.off && !this.ended;
  }
  turnStart(turnId) {
    this.turnId = turnId;
    this.cancelSettle();
    if (this.lastStatus !== "running")
      this.pushStatus("running");
    this.startRunningRepeat();
    this.scheduleRead();
  }
  async turnEnd(reason, contextWindow) {
    this.turnId = undefined;
    this.stopRunningRepeat();
    if (contextWindow && contextWindow !== this.contextWindow) {
      this.contextWindow = contextWindow;
      this.pushUpdate({ contextWindowLimit: contextWindow });
    }
    await this.read();
    await new Promise((r) => setTimeout(r, TURN_END_READ_MS).unref());
    await this.read();
    if (reason === "aborted")
      return this.settle("interrupted");
    if (reason === "error")
      return this.settle("failed", { errorMessage: this.lastError ?? "The model request failed." });
    this.settle("ready_for_input");
  }
  lastError;
  rows() {
    this.scheduleRead();
  }
  toolDone(callId, tool, input, isError, text) {
    this.scheduleRead();
    const key = stableJson(input);
    const toolUseId = callId && this.approvals.has(callId) ? callId : [...this.approvals].find(([, a]) => !a.answeredBy && a.tool === tool && a.inputKey === key)?.[0];
    if (!toolUseId)
      return;
    const approval = this.approvals.get(toolUseId);
    if (!approval || approval.answeredBy)
      return;
    approval.answeredBy = "terminal";
    approval.reply?.({ behavior: "none" });
    approval.reply = undefined;
    const decision = isError && isRefusal(text) ? "deny" : "approve";
    if (approval.approvalId)
      this.push({ kind: "resolve", toolUseId, decision }, "api", true);
    else
      approval.decision = decision;
    this.noteRun();
  }
  async ask(a) {
    if (!this.active || !this.binding.cloudSessionId)
      return { behavior: "none" };
    await this.read();
    let state = this.stateForAgent(a.agentId);
    let found = a.toolUseId ?? findOpenCall(state, a.tool, a.input);
    for (let i = 0;!found && i < ASK_WAITS; i++) {
      await new Promise((r) => setTimeout(r, ASK_WAIT_MS).unref());
      await this.read();
      state = this.stateForAgent(a.agentId);
      found = findOpenCall(state, a.tool, a.input);
    }
    const toolUseId = found ?? `ask-${++this.seq}`;
    this.queue(mapApprovalCall(state, toolUseId, a.tool, a.input));
    const existing = this.approvals.get(toolUseId);
    if (existing?.answeredBy)
      return { behavior: "none" };
    return new Promise((resolve) => {
      this.approvals.set(toolUseId, { ...existing, reply: resolve, tool: a.tool, inputKey: stableJson(a.input) });
      const body = { toolName: a.tool, toolInput: a.input, toolUseId };
      this.push({ kind: "approval", toolUseId, body }, "daemon", true);
    });
  }
  stateForAgent(agentId) {
    if (!agentId)
      return this.state;
    return this.subagents.get(`agent-${agentId}.jsonl`) ?? this.state;
  }
  answered(approvalId, approved, comment) {
    for (const approval of this.approvals.values()) {
      if (approval.approvalId !== approvalId)
        continue;
      if (approval.answeredBy)
        return true;
      approval.answeredBy = "web";
      log(`web ${approved ? "approval" : "denial"} for ${this.binding.cloudSessionId}`);
      const answer = approved ? { behavior: "allow" } : { behavior: "deny", message: comment || "Denied in openlayer." };
      approval.reply?.(answer);
      approval.reply = undefined;
      this.noteRun();
      return true;
    }
    return false;
  }
  web(text) {
    if (!this.active)
      return;
    log(`web message for ${this.binding.cloudSessionId} (${text.length} chars)`);
    this.pushStatus("running");
    this.host.notify("Message from the web app");
    expectCloudPrompt(this.state, text);
    const slash = slashCommand(text);
    const sessionId = this.id;
    if (slash?.name === "compact")
      this.host.act({ kind: "compact", sessionId });
    else if (slash && this.host.hasCommand(slash.name))
      this.host.act({ kind: "command", sessionId, command: slash.name, args: slash.args });
    else
      this.host.act({ kind: "submit", sessionId, text });
  }
  webFailed(reason) {
    this.host.notify(`Could not start the web message: ${reason}`);
    this.pushStatus("ready_for_input");
  }
  stop() {
    if (!this.active)
      return;
    log(`web interrupt for ${this.binding.cloudSessionId}`);
    let denied = false;
    for (const [toolUseId, approval] of this.approvals) {
      if (approval.answeredBy)
        continue;
      approval.answeredBy = "web";
      approval.reply?.({ behavior: "deny", message: "Stopped from openlayer.", interrupt: true });
      approval.reply = undefined;
      if (approval.approvalId)
        this.push({ kind: "resolve", toolUseId, decision: "deny" }, "api", true);
      else
        approval.decision = "deny";
      denied = true;
    }
    if (this.lastStatus === "running" && !this.settling) {
      if (!denied)
        this.host.act({ kind: "abort", sessionId: this.id });
    } else {
      this.cancelSettle();
      this.pushStatus("interrupted");
    }
  }
  setOff(off) {
    const b = this.binding;
    if (!!b.off === off && (off || !this.halted))
      return;
    if (off) {
      this.pushStatus("ready_for_input");
      b.off = true;
      this.closeLanes();
    } else {
      b.off = false;
      if (this.halted || this.outbox.isStopped) {
        this.halted = undefined;
        this.outbox = this.newOutbox();
      }
      this.startLanes();
    }
    this.saveNow();
    this.changed();
  }
  async detach() {
    if (this.binding.cloudSessionId && this.active)
      this.pushStatus("ready_for_input");
    await this.shutdown();
    await rm3(bindingPath(this.binding.channel, this.id), { force: true });
  }
  follow(ms = FOLLOW_MS) {
    this.followUntil = Math.max(this.followUntil, Date.now() + ms);
    if (this.followTimer)
      return;
    this.followTimer = setInterval(() => {
      if (Date.now() > this.followUntil)
        return this.stopFollowing();
      this.read();
    }, FOLLOW_EVERY_MS);
    this.followTimer.unref();
  }
  stopFollowing() {
    clearInterval(this.followTimer);
    this.followTimer = undefined;
  }
  scheduleRead(ms = 100) {
    this.follow();
    if (this.readTimer)
      return;
    this.readTimer = setTimeout(() => {
      this.readTimer = undefined;
      this.read();
    }, ms);
    this.readTimer.unref();
  }
  read() {
    const run = this.reading.then(() => this.readOnce());
    this.reading = run.catch((err) => log(`read: ${errorMessage(err)}`));
    return this.reading;
  }
  async readOnce() {
    const path = this.binding.transcriptPath;
    await this.readFile(mainKey(path), path, this.state);
    for (const f of await subagentFiles(path)) {
      let state = this.subagents.get(f.name);
      if (!state) {
        if (!f.toolUseId)
          continue;
        state = createMapperState(this.id, f.toolUseId);
        this.subagents.set(f.name, state);
      }
      await this.readFile(f.name, f.path, state);
    }
    if (this.settling && this.openTools() === 0)
      this.finishSettle();
  }
  async readFile(key, path, state) {
    for (const { line, end } of await readLines(path, this.readEnds[key] ?? 0)) {
      this.readEnds[key] = end;
      if (!this.active)
        continue;
      const mapped = mapLine(line, state);
      this.queue(mapped, [key, end]);
    }
    if (!this.active)
      this.binding.cursors[key] = this.readEnds[key] ?? 0;
  }
  openTools() {
    let n = this.state.openTools.size;
    for (const s of this.subagents.values())
      n += s.openTools.size;
    return n;
  }
  queue(mapped, cursor) {
    for (const event of mapped.events)
      this.push({ kind: "rpc", path: "sessions/events/create", body: event, cursor }, "daemon");
    const resting = this.lastStatus;
    if (resting && resting !== "running" && !this.turnId && !this.settling && mapped.events.some(provesWork))
      this.pushUpdate({ status: resting });
    if (mapped.usage)
      this.pushUpdate({ ...mapped.usage, contextWindowLimit: this.contextWindow }, false);
    if (mapped.contextTokens)
      this.pushUpdate({ contextWindowTokens: mapped.contextTokens }, false);
    if (mapped.model && mapped.model !== this.model) {
      this.model = mapped.model;
      this.pushUpdate(this.modelFields());
    }
    if (mapped.title)
      this.push({ kind: "rename", title: mapped.title }, "api");
    if (mapped.errorMessage)
      this.lastError = mapped.errorMessage;
    for (const path of mapped.touched ?? [])
      this.touched({ path });
    if (mapped.scan)
      this.touched({});
  }
  touched(t) {
    this.artifacts?.touched(t);
    this.diff?.touched();
  }
  settle(status, extra = {}) {
    this.cancelSettle();
    this.touched({});
    const timer = setTimeout(() => {
      this.state.openTools.clear();
      for (const s of this.subagents.values())
        s.openTools.clear();
      this.finishSettle();
    }, SETTLE_MS);
    timer.unref();
    this.settling = { status, extra, timer };
    if (this.openTools() === 0)
      this.finishSettle();
    else
      this.scheduleRead(250);
  }
  finishSettle() {
    const s = this.settling;
    if (!s)
      return;
    this.cancelSettle();
    this.lastError = undefined;
    this.pushStatus(s.status, s.extra);
  }
  cancelSettle() {
    if (this.settling)
      clearTimeout(this.settling.timer);
    this.settling = undefined;
  }
  startRunningRepeat() {
    this.stopRunningRepeat();
    this.runningTimer = setInterval(() => {
      if (this.lastStatus === "running")
        this.pushUpdate({ status: "running" });
    }, RUNNING_REPEAT_MS);
    this.runningTimer.unref();
  }
  stopRunningRepeat() {
    clearInterval(this.runningTimer);
    this.runningTimer = undefined;
  }
  modelFields() {
    const id = this.model;
    return { model: id, resolvedModel: id, contextWindowLimit: this.contextWindow };
  }
  pushUpdate(fields, keep = true) {
    this.push({ kind: "rpc", path: "sessions/update", body: fields }, "daemon", keep);
  }
  pushStatus(status, extra = {}) {
    this.lastStatus = status;
    if (this.binding.status !== status) {
      this.binding.status = status;
      this.saveSoon();
    }
    this.pushUpdate({ ...extra, status });
    this.noteRun();
  }
  noteRun() {
    const b = this.binding;
    const approvalIds = [...this.approvals.values()].filter((a) => a.approvalId && !a.answeredBy).map((a) => a.approvalId ?? "");
    const running = this.lastStatus === "running" ? { pid: this.host.claudePid, approvalIds } : undefined;
    if (JSON.stringify(running) === JSON.stringify(b.running))
      return;
    b.running = running;
    this.saveNow();
  }
  push(job, plane = "daemon", keep = false) {
    if (this.halted || this.binding.off || this.ended)
      return;
    const sizeBytes = Buffer.byteLength(JSON.stringify("body" in job ? job.body : job));
    this.outbox.push({ ...job, id: String(++this.seq), plane, sizeBytes, keep });
    this.changed();
  }
  newOutbox() {
    return new Outbox({
      send: async (item) => {
        try {
          await this.send(item);
          this.sent(item);
        } finally {
          this.changed();
        }
      },
      log,
      onPause: () => this.changed(),
      onResume: () => this.changed(),
      onStopBinding: (reason) => this.halt(reason),
      onSkip: (item, err) => {
        this.sent(item);
        if (item.kind === "prepare")
          this.halt(`could not start the cloud session: ${errorMessage(err)}`);
        if (item.kind === "approval")
          this.approvalFailed(item.toolUseId);
      },
      onDrop: (item) => log(`queue full: dropped ${item.kind === "rpc" ? item.path : item.kind}`)
    });
  }
  sent(item) {
    const b = this.binding;
    if (!b.cloudSessionId)
      return;
    if (this.outbox.length <= 1)
      Object.assign(b.cursors, this.readEnds);
    else if (item.cursor)
      b.cursors[item.cursor[0]] = Math.max(b.cursors[item.cursor[0]] ?? 0, item.cursor[1]);
    else
      return;
    this.saveSoon();
  }
  async send(item) {
    const b = this.binding;
    if (item.kind === "prepare")
      return this.sendPrepare(item);
    if (!b.cloudSessionId)
      return;
    if (item.kind === "approval")
      return this.sendApproval(b.cloudSessionId, item);
    if (item.kind === "resolve")
      return this.sendResolve(item);
    if (item.kind === "rename")
      return this.sendRename(b.cloudSessionId, item.title);
    const body = { ...item.body, sessionId: b.cloudSessionId };
    const signal = this.abort.signal;
    await client2.withDaemonToken(b.channel, signal, (token) => client2.rpc(b.channel, "daemon", item.path, body, token, signal));
  }
  async sendApproval(sessionId, item) {
    const approval = this.approvals.get(item.toolUseId);
    if (!approval)
      return;
    const out = await client2.daemonCall(this.binding.channel, "approvals/create", { ...item.body, sessionId }, this.abort.signal);
    approval.approvalId = out.approvalId;
    if (approval.decision)
      this.push({ kind: "resolve", toolUseId: item.toolUseId, decision: approval.decision }, "api", true);
    this.noteRun();
  }
  approvalFailed(toolUseId) {
    const approval = this.approvals.get(toolUseId);
    approval?.reply?.({ behavior: "none" });
    this.approvals.delete(toolUseId);
  }
  async sendRename(sessionId, title) {
    const b = this.binding;
    const signal = this.abort.signal;
    await client2.apiRpc(b.channel, "sessions/update", { sessionId, title }, signal);
    if (b.taskMode === "ensure" && b.taskId)
      await client2.apiRpc(b.channel, "tasks/update", { taskId: b.taskId, name: title }, signal);
  }
  async sendResolve(item) {
    const approvalId = this.approvals.get(item.toolUseId)?.approvalId;
    if (!approvalId)
      return;
    const body = { approvalId, decision: item.decision };
    await client2.apiRpc(this.binding.channel, "approvals/resolve", body, this.abort.signal);
    this.approvals.delete(item.toolUseId);
  }
  async sendPrepare(item) {
    const b = this.binding;
    const signal = this.abort.signal;
    await client2.daemonToken(b.channel, signal);
    let out;
    try {
      out = await client2.prepare(b.channel, item.body, signal);
    } catch (err) {
      if (!(err instanceof RpcError) || err.status !== 403 && err.status !== 404)
        throw err;
      const task = b.taskSlug ?? b.taskId;
      if (item.fallback) {
        log(`task link ${task} failed (${err.status}); creating a task`);
        const pick = newTask("claude", b.claudeSessionId);
        item.body = prepareBody({ ...item.fallback, pick });
        item.fallback = undefined;
        b.taskMode = "ensure";
        b.taskSlug = pick.slug;
        b.taskId = undefined;
        return this.sendPrepare(item);
      }
      if (err.status === 404)
        return this.halt(`task ${task} not found. Use /openlayer attach <task> or /openlayer attach new.`);
      return this.halt(`no access to task ${task}`);
    }
    b.cloudSessionId = out.sessionId;
    b.taskId = out.taskId;
    b.userId = out.userId;
    b.sessionUrl = `${getChannelConfig(b.channel).app}/sessions/${out.sessionId}`;
    await this.saveNow();
    log(`bound ${b.claudeSessionId} to ${b.cloudSessionId}`);
    this.host.notify(`Mirroring to ${b.sessionUrl}`);
    this.startLanes();
    this.changed();
  }
  startLanes() {
    const b = this.binding;
    if (!b.taskId || !b.cloudSessionId || !this.active)
      return;
    this.host.bound(b);
    this.startArtifacts(b.taskId, b.cloudSessionId);
    this.startDiff(b.taskId, b.cloudSessionId);
  }
  startArtifacts(taskId, sessionId) {
    const b = this.binding;
    const slug = safeSlug(b.taskSlug);
    if (this.artifacts || !slug)
      return;
    this.artifacts = new ArtifactSync({
      channel: b.channel,
      taskId,
      sessionId,
      cwd: b.cwd,
      store: artifactsDir(taskId),
      signal: this.abort.signal,
      ledger: () => b.artifactLedger ??= {},
      save: () => this.saveSoon(),
      note: (file) => {
        log(`synced task file ${file}`);
        this.synced = basename6(file);
        this.changed();
      },
      warn: (_key, message) => this.host.notify(message),
      log,
      daemonCall: client2.daemonCall,
      recordLink: (path, id) => recordLink(linksPath(), path, id)
    }, taskFolder(b.cwd, slug));
  }
  startDiff(taskId, sessionId) {
    const b = this.binding;
    if (this.diff || b.taskMode !== "ensure" || !b.git?.headSha)
      return;
    const signal = this.abort.signal;
    this.diff = new DiffSync({
      syncUrl: getChannelConfig(b.channel).sync,
      taskId,
      sessionId,
      gitRoot: b.git.root,
      baseSha: b.git.headSha,
      repoId: basename6(b.git.root),
      published: b.diffPublished ?? {}
    }, {
      daemonToken: () => client2.daemonToken(b.channel, signal),
      remintDaemonToken: () => client2.remintDaemonToken(b.channel, signal),
      onPublished: (published) => {
        b.diffPublished = published;
        this.saveSoon();
      },
      onError: (kind, message) => {
        if (kind !== "transient")
          this.host.notify(`Task diff ${kind}: ${message}`);
      },
      log
    });
    this.diff.touched();
  }
  closeLanes() {
    this.artifacts?.close();
    this.diff?.close();
    this.artifacts = undefined;
    this.diff = undefined;
  }
  changed() {
    this.host.changed();
  }
  saveSoon() {
    if (this.saveTimer)
      return;
    this.saveTimer = setTimeout(() => void this.saveNow(), 2000);
    this.saveTimer.unref();
  }
  async saveNow() {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const b = this.binding;
    if (!b.cloudSessionId)
      return;
    await writeJsonFileAtomic(bindingPath(b.channel, b.claudeSessionId), b).catch((err) => log(`save: ${errorMessage(err)}`));
  }
  halt(reason) {
    if (this.halted)
      return;
    this.halted = reason;
    log(`stopped ${this.id}: ${reason}`);
    this.closeLanes();
    for (const approval of this.approvals.values())
      approval.reply?.({ behavior: "none" });
    this.host.notify(`Mirroring stopped: ${reason}`);
    this.changed();
  }
  shutdown(ms = FLUSH_MS) {
    this.closing ??= this.close(ms);
    return this.closing;
  }
  async close(ms) {
    clearTimeout(this.readTimer);
    this.stopFollowing();
    this.watcher?.close();
    this.stopRunningRepeat();
    await Promise.race([this.read(), new Promise((r) => setTimeout(r, Math.min(ms, 1000)).unref())]);
    for (const [toolUseId, approval] of this.approvals) {
      approval.reply?.({ behavior: "none" });
      if (approval.approvalId && !approval.answeredBy)
        this.push({ kind: "resolve", toolUseId, decision: "deny" }, "api", true);
    }
    if (this.settling)
      this.finishSettle();
    else if (this.lastStatus === "running")
      this.pushStatus("interrupted");
    this.ended = true;
    const end = Date.now() + ms;
    await Promise.all([this.outbox.drain(ms), this.artifacts?.flush(ms), this.diff?.flush(ms)]);
    const left = this.outbox.length;
    if (left === 0)
      this.binding.running = undefined;
    await this.saveNow();
    if (left > 0)
      log(`${this.id}: ${left} updates not sent`);
    if (Date.now() > end)
      log(`${this.id}: flush ran out of time`);
    this.outbox.close();
    this.closeLanes();
    this.abort.abort();
  }
}

// src/status.ts
function shorten(text, max) {
  const chars = Array.from(text.split(`
`)[0] ?? "");
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}
function footer(s) {
  if (s.disabled || s.switchedOff)
    return "openlayer: disabled";
  if (s.pending)
    return "openlayer: signing in…";
  if (!s.signedIn)
    return "openlayer: /openlayer login";
  if (s.loginRequired)
    return "openlayer: ⚠ login required";
  const m = s.session;
  if (!m)
    return "openlayer: ready";
  if (m.problem && m.state === "stopped")
    return `openlayer: ⚠ ${shorten(m.problem, 40)}`;
  if (m.state === "off")
    return "openlayer: off";
  if (m.attach)
    return `openlayer: next prompt → ${m.attach === "new" ? "new task" : m.attach}`;
  if (!m.task)
    return "openlayer: ready";
  const line = m.queued > 0 ? `openlayer: ${m.task} ↑${m.queued}` : `openlayer: ${m.task}`;
  return m.synced ? `${line} · ${shorten(m.synced, 30)}` : line;
}
function statusText(s) {
  const lines = [`Channel: ${s.channel}`];
  if (s.disabled)
    lines.push(`Turned off: ${s.disabled}`);
  if (s.switchedOff)
    lines.push("Turned off by OPENLAYER_CLAUDE_DISABLE");
  if (s.signedIn?.source === "pat")
    lines.push("Signed in with OPENLAYER_PAT");
  else if (s.signedIn)
    lines.push(`Signed in as ${s.signedIn.email}`);
  else
    lines.push("Not signed in. Run /openlayer login.");
  if (s.pending?.url)
    lines.push(`Login waiting: open ${s.pending.url}, code ${s.pending.code ?? "…"}`);
  if (s.loginRequired)
    lines.push("openlayer turned down the login; updates wait for /openlayer login.");
  const m = s.session;
  if (m) {
    const state = {
      unbound: "the next prompt links it",
      binding: "linking",
      mirroring: "on",
      off: "off",
      stopped: "stopped"
    };
    lines.push(`Mirroring: ${state[m.state]}`);
    if (m.attach)
      lines.push(`Next prompt joins: ${m.attach === "new" ? "a new task" : m.attach}`);
    if (m.task)
      lines.push(`Task: ${m.task}`);
    if (m.url)
      lines.push(`Session: ${m.url}`);
    if (m.queued)
      lines.push(`Waiting to send: ${m.queued}`);
    if (m.synced)
      lines.push(`Last task file: ${m.synced}`);
    if (m.problem)
      lines.push(`Problem: ${m.problem}`);
  }
  lines.push("Settings come from the environment Claude Code started in (OPENLAYER_CHANNEL, OPENLAYER_TASK, OPENLAYER_PAT); restart Claude Code after changing one.");
  return lines.join(`
`);
}

// src/host.ts
var SWITCHED_OFF = "openlayer is turned off (OPENLAYER_CLAUDE_DISABLE). Unset it and restart Claude Code to mirror.";
var CHANGED_MS = 250;

class Host {
  claudePid;
  current;
  disabled;
  switchedOff = false;
  mirrors = new Map;
  unlinked = new Set;
  offBeforeBind = new Set;
  attachTargets = new Map;
  channels = new Map;
  stop = new AbortController;
  actions = [];
  waiters = new Set;
  lastFooter;
  changedTimer;
  commands = [];
  reportedSkills = new Set;
  warnedSignedOut = false;
  startedChannel = false;
  chains = new Map;
  mirrorHost;
  constructor(claudePid) {
    this.claudePid = claudePid;
    this.mirrorHost = {
      notify: (message) => this.notify(message),
      changed: () => this.changed(),
      bound: (b) => this.startChannel(b.channel, b.hostId),
      act: (action) => this.act(action),
      hasCommand: (name) => this.commands.some((c) => c.name === name),
      claudePid
    };
  }
  async hello(h) {
    const daemon = h.env.OPENLAYER_SESSION_ID || h.env.OPENLAYER_SESSION_URL;
    if (daemon) {
      this.disabled = "the openlayer daemon runs this session and mirrors it";
      log("daemon session: the plugin stays off");
      return { disabled: this.disabled };
    }
    this.switchedOff = (h.env.OPENLAYER_CLAUDE_DISABLE ?? process.env.OPENLAYER_CLAUDE_DISABLE) === "1";
    if (this.switchedOff)
      log("OPENLAYER_CLAUDE_DISABLE: nothing mirrors");
    if (h.pat && !process.env.OPENLAYER_PAT)
      process.env.OPENLAYER_PAT = h.pat;
    client2.getPat();
    for (const key of ["OPENLAYER_TASK", "OPENLAYER_CHANNEL"]) {
      const value = h.env[key];
      if (value && !process.env[key])
        process.env[key] = value;
    }
    const switched = this.current?.sessionId !== h.sessionId;
    this.current = {
      sessionId: h.sessionId,
      cwd: h.cwd,
      transcriptPath: h.transcriptPath,
      interactive: h.interactive
    };
    log(`hello ${h.sessionId}${h.interactive ? "" : " (headless)"}`);
    if (switched)
      await this.resumeCurrent();
    if (!this.startedChannel) {
      this.startedChannel = true;
      pruneClaims(claimsDir());
      this.startSignedIn();
    }
    this.changed();
    if (this.switchedOff)
      return { tools: [] };
    const tools = OPENLAYER_TOOLS.map((name) => ({
      name,
      description: TOOLS[name].description,
      inputSchema: toJsonSchema(TOOLS[name].params)
    }));
    return { tools };
  }
  async event(e) {
    if (this.disabled || this.switchedOff)
      return;
    const m = this.mirrors.get(e.sessionId);
    switch (e.kind) {
      case "prompt":
        return this.prompt(e);
      case "turn-start":
        return m?.turnStart(e.turnId);
      case "turn-end":
        return m?.turnEnd(e.reason, e.contextWindow);
      case "rows":
        return m?.rows();
      case "tool-done":
        return m?.toolDone(e.toolUseId, e.tool, e.input, e.isError, e.text);
      case "session": {
        if (this.current?.sessionId === e.sessionId && e.transcriptPath)
          this.current.transcriptPath = e.transcriptPath;
        return;
      }
      case "web-failed":
        return m?.webFailed(e.reason);
      case "end":
        log(`session ${e.sessionId} ended (${e.reason})`);
        if (e.reason !== "clear" && e.reason !== "resume")
          this.shutdown();
        return;
    }
  }
  async takeActions(ms) {
    if (this.actions.length === 0 && ms > 0) {
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        timer.unref();
        this.waiters.add(done);
      });
    }
    return this.actions.splice(0);
  }
  asks = new Map;
  askSeq = 0;
  approval(a) {
    const id = String(++this.askSeq);
    const m = this.mirrors.get(a.sessionId);
    const answer = this.disabled || this.switchedOff || !m ? Promise.resolve({ behavior: "none" }) : m.ask(a);
    this.asks.set(id, answer);
    answer.then(() => setTimeout(() => this.asks.delete(id), 60000).unref());
    return { id };
  }
  async waitApproval(id, ms) {
    const answer = this.asks.get(id);
    if (!answer)
      return { answer: { behavior: "none" } };
    const timeout = new Promise((r) => setTimeout(() => r(undefined), ms).unref());
    const got = await Promise.race([answer, timeout]);
    return got ? { answer: got } : {};
  }
  async tool(t) {
    if (!OPENLAYER_TOOLS.includes(t.name))
      return { text: `Unknown openlayer tool ${t.name}.`, isError: true };
    const target = () => this.mirrors.get(t.sessionId)?.toolTarget() ?? {
      reason: "This Claude Code session is not linked to an openlayer task yet. Send a prompt first."
    };
    try {
      const text = await this.inOrder(t.sessionId, () => runTool(t.name, t.input, target, client2.daemonCall, this.stop.signal));
      return { text };
    } catch (err) {
      return { text: errorMessage(err), isError: true };
    }
  }
  inOrder(sessionId, fn) {
    const run = (this.chains.get(sessionId) ?? Promise.resolve()).then(fn, fn);
    this.chains.set(sessionId, run.catch(() => {
      return;
    }));
    return run;
  }
  async reportCommands(r) {
    this.commands = r.commands;
    const m = this.mirrors.get(r.sessionId);
    if (m)
      await this.reportSkills(m.channel, m.cwd);
  }
  async reportSkills(channel, cwd) {
    const key = `${channel}:${cwd}`;
    if (this.reportedSkills.has(key) || this.commands.length === 0)
      return;
    this.reportedSkills.add(key);
    const scope = (source) => source === "user" ? "user" : source === "builtin" ? undefined : "plugin";
    const commands = this.commands.filter((c) => c.kind !== "builtin" || c.name === "compact").map((c) => {
      const out = {
        name: c.name
      };
      if (c.description)
        out.description = c.description;
      const s = scope(c.kind);
      if (s)
        out.scope = s;
      return out;
    });
    const body = {
      hostId: await client2.hostId(channel),
      agent: CODING_AGENT,
      workspacePath: cwd,
      commands,
      skills: []
    };
    await guard("skills report", () => client2.daemonCall(channel, "agentCommands/report", body, this.stop.signal));
    log(`reported ${commands.length} commands`);
  }
  async prompt(e) {
    const cur = this.current;
    if (!cur || cur.sessionId !== e.sessionId)
      return;
    if (e.origin !== "user" || this.offBeforeBind.has(e.sessionId))
      return;
    if (!this.mirrors.has(e.sessionId) && !this.unlinked.has(e.sessionId))
      await this.resumeCurrent();
    if (this.mirrors.has(e.sessionId))
      return;
    const who = await client2.identity(await client2.resolveChannel());
    if (!who) {
      if (!this.warnedSignedOut)
        this.notify("Not signed in to openlayer. Run /openlayer login.");
      this.warnedSignedOut = true;
      return;
    }
    cur.transcriptPath ??= transcriptPathFor(cur.cwd, e.sessionId);
    let attach = this.attachTargets.get(e.sessionId);
    this.attachTargets.delete(e.sessionId);
    attach ??= await this.takePendingAttach(cur.cwd);
    const pick = await pickTask({
      prefix: "claude",
      sessionId: e.sessionId,
      cwd: cur.cwd,
      linksPath: linksPath(),
      attach,
      chosen: process.env.OPENLAYER_TASK?.trim() || undefined,
      freshId: () => crypto.randomUUID()
    });
    const m = await Mirror.bind(this.mirrorHost, {
      sessionId: e.sessionId,
      cwd: cur.cwd,
      transcriptPath: cur.transcriptPath,
      who,
      prompt: e.text,
      images: e.images,
      model: e.model,
      pick
    });
    this.mirrors.set(e.sessionId, m);
    this.unlinked.delete(e.sessionId);
    this.changed();
  }
  async resumeCurrent() {
    const cur = this.current;
    if (!cur || this.switchedOff || this.mirrors.has(cur.sessionId))
      return;
    const who = await client2.identity(await client2.resolveChannel()).catch(() => null);
    if (!who)
      return;
    const m = await Mirror.resume(this.mirrorHost, cur.sessionId, who, cur.transcriptPath);
    if (m)
      this.mirrors.set(cur.sessionId, m);
    else
      this.unlinked.add(cur.sessionId);
  }
  async startSignedIn() {
    await guard("start", async () => {
      const channel = await client2.resolveChannel();
      const who = await client2.identity(channel);
      if (!who)
        return;
      this.startChannel(channel, await client2.hostId(channel));
      await this.endLostRuns(channel, who);
    });
  }
  async endLostRuns(channel, who) {
    const cwd = this.current?.cwd;
    if (!cwd || this.switchedOff)
      return;
    for (const sessionId of await Mirror.lostRuns(channel, cwd)) {
      if (this.mirrors.has(sessionId))
        continue;
      const m = await Mirror.resume(this.mirrorHost, sessionId, who, undefined);
      if (m)
        this.mirrors.set(sessionId, m);
    }
  }
  startChannel(channel, hostId) {
    if (this.disabled || this.switchedOff || this.stop.signal.aborted)
      return;
    const running = this.channels.get(channel);
    if (running) {
      if (running.inbox.isStopped)
        running.inbox = this.followInbox(channel, hostId);
      if (running.approvals.isStopped)
        running.approvals = this.followAnswers(channel);
      return;
    }
    const beat = {
      hostId,
      hostName: hostname(),
      capabilities: ["attachedSessionsOnly", `agent:${CODING_AGENT}`],
      canSelfUpdate: false
    };
    const once = () => guard("heartbeat", () => client2.daemonCall(channel, "hosts/heartbeat", beat));
    once();
    const timer = setInterval(once, HEARTBEAT_MS);
    timer.unref();
    this.channels.set(channel, {
      beat: timer,
      inbox: this.followInbox(channel, hostId),
      approvals: this.followAnswers(channel)
    });
    const cwd = this.current?.cwd;
    if (cwd)
      this.reportSkills(channel, cwd);
  }
  followInbox(channel, hostId) {
    return followSessions({
      client: client2,
      channel,
      hostId,
      target: async (cloudSessionId) => {
        const cur = this.current;
        const m = cur && this.mirrors.get(cur.sessionId);
        return m?.cloudSessionId === cloudSessionId ? m : undefined;
      },
      claim: (key) => claim(claimsDir(), key),
      log,
      signal: this.stop.signal
    });
  }
  followAnswers(channel) {
    return followApprovals({
      client: client2,
      channel,
      log,
      signal: this.stop.signal,
      answered: (id, approved, comment) => {
        for (const m of this.mirrors.values())
          if (m.answered(id, approved, comment))
            return;
      }
    });
  }
  async command(args) {
    const [sub = "status", ...rest] = args.trim().split(/\s+/).filter(Boolean);
    const arg = rest.join(" ");
    const sessionId = this.current?.sessionId;
    switch (sub) {
      case "status":
        return statusText(await this.status());
      case "session": {
        const url = sessionId ? this.mirrors.get(sessionId)?.info().url : undefined;
        if (!url)
          return "This session is not linked yet: its next prompt links it.";
        if (process.env.OPENLAYER_CLAUDE_NO_BROWSER === "1")
          return url;
        return await copy(url) ? `${url}
(copied)` : url;
      }
      case "open-session": {
        const url = sessionId ? this.mirrors.get(sessionId)?.info().url : undefined;
        if (!url)
          return "This session is not linked yet: its next prompt links it.";
        if (process.env.OPENLAYER_CLAUDE_NO_BROWSER !== "1")
          openBrowser(url);
        return `Opened ${url}`;
      }
      case "login":
        return this.startLogin(rest[0]);
      case "logout":
        return this.logout(rest[0]);
      case "attach":
        return this.attach(arg);
      case "off":
      case "on":
        return this.setOff(sub === "off");
      default:
        return "Use /openlayer status, session, open-session, login [channel], logout [channel], attach <task|new>, off or on.";
    }
  }
  async channelOf(name) {
    if (name === undefined)
      return client2.resolveChannel();
    return isChannel(name) ? name : undefined;
  }
  async startLogin(name) {
    if (this.disabled)
      return `openlayer is off: ${this.disabled}.`;
    const ch = await this.channelOf(name);
    if (!ch)
      return `Unknown channel. Use ${ALL_CHANNELS.join(", ")}.`;
    const waiting = login2.pendingLogin(ch);
    if (waiting?.url && waiting.code)
      return `A login is waiting: open ${waiting.url} and check the code is ${waiting.code}.`;
    const codeShown = new Promise((resolve) => {
      login2.startDeviceLogin(ch, {
        showCode: (url, code) => resolve(`Signing in to openlayer (${ch}): open ${url} and check the code is ${code}.`)
      }).then((creds) => {
        if (!creds)
          return this.notify("Login cancelled.");
        this.warnedSignedOut = false;
        resumeAll();
        this.startSignedIn().then(() => this.resumeCurrent());
        this.notify(`Signed in to openlayer (${ch}) as ${creds.email}.`);
      }).catch((err) => {
        resolve(`Login failed: ${errorMessage(err)}`);
        this.notify(`Login failed: ${errorMessage(err)}`);
      }).finally(() => this.changed());
      this.changed();
    });
    return Promise.race([
      codeShown,
      new Promise((r) => setTimeout(() => r(`Signing in to openlayer (${ch})…`), 5000).unref())
    ]);
  }
  async logout(name) {
    const ch = await this.channelOf(name);
    if (!ch)
      return `Unknown channel. Use ${ALL_CHANNELS.join(", ")}.`;
    try {
      await login2.logout(ch);
    } catch (err) {
      return `Could not sign out of openlayer (${ch}): ${errorMessage(err)}`;
    }
    this.changed();
    return `Signed out of openlayer (${ch}). ${LOGOUT_STOPS_MIRRORING}`;
  }
  async attach(target) {
    if (this.disabled)
      return `openlayer is off: ${this.disabled}.`;
    if (this.switchedOff)
      return SWITCHED_OFF;
    if (!target)
      return "Use /openlayer attach <task id or slug>, or /openlayer attach new.";
    const what = target === "new" ? "a new task" : `task ${target}`;
    const cur = this.current;
    if (!cur)
      return "No session yet.";
    const m = this.mirrors.get(cur.sessionId);
    if (m) {
      await m.detach();
      this.mirrors.delete(cur.sessionId);
    }
    this.offBeforeBind.delete(cur.sessionId);
    this.attachTargets.set(cur.sessionId, target);
    await this.savePendingAttach(cur.cwd, target);
    this.changed();
    return `The next prompt starts an openlayer session in ${what}.`;
  }
  async savePendingAttach(cwd, target) {
    const saved = await readJsonFile(pendingAttachPath()) ?? {};
    saved[cwd] = target;
    await writeJsonFileAtomic(pendingAttachPath(), saved);
  }
  async takePendingAttach(cwd) {
    const saved = await readJsonFile(pendingAttachPath());
    const target = saved?.[cwd];
    if (!saved || !target)
      return;
    delete saved[cwd];
    await writeJsonFileAtomic(pendingAttachPath(), saved);
    return target;
  }
  async pendingAttach(cwd) {
    return (await readJsonFile(pendingAttachPath()))?.[cwd];
  }
  setOff(off) {
    if (this.disabled)
      return `openlayer is off: ${this.disabled}.`;
    if (this.switchedOff)
      return SWITCHED_OFF;
    const cur = this.current;
    if (!cur)
      return "No session yet.";
    const m = this.mirrors.get(cur.sessionId);
    if (m)
      m.setOff(off);
    else if (off)
      this.offBeforeBind.add(cur.sessionId);
    else
      this.offBeforeBind.delete(cur.sessionId);
    this.changed();
    return off ? "Mirroring is off for this session." : "Mirroring is on for this session.";
  }
  async status() {
    const channel = await client2.resolveChannel();
    const out = { channel };
    if (this.disabled) {
      out.disabled = this.disabled;
      return out;
    }
    const who = await client2.identity(channel).catch(() => null);
    if (who)
      out.signedIn = { email: who.email, source: who.source };
    const pending = login2.pendingLogin(channel);
    if (pending) {
      out.pending = {};
      if (pending.url)
        out.pending.url = pending.url;
      if (pending.code)
        out.pending.code = pending.code;
    }
    if ([...this.mirrors.values()].some((m) => m.loginRequired))
      out.loginRequired = true;
    if (this.switchedOff) {
      out.switchedOff = true;
      return out;
    }
    const cur = this.current;
    if (!cur)
      return out;
    const m = this.mirrors.get(cur.sessionId);
    if (m)
      out.session = m.info();
    else
      out.session = { state: this.offBeforeBind.has(cur.sessionId) ? "off" : "unbound", queued: 0 };
    const attach = this.attachTargets.get(cur.sessionId) ?? (m ? undefined : await this.pendingAttach(cur.cwd));
    if (attach)
      out.session.attach = attach;
    return out;
  }
  hint(sessionId) {
    return this.mirrors.get(sessionId)?.hint();
  }
  act(action) {
    this.actions.push(action);
    for (const wake of [...this.waiters])
      wake();
  }
  notify(message) {
    log(`notice: ${message.split(`
`)[0]}`);
    this.act({ kind: "toast", text: message });
  }
  changed() {
    if (this.changedTimer)
      return;
    this.changedTimer = setTimeout(() => {
      this.changedTimer = undefined;
      guard("footer", async () => {
        const text = footer(await this.status());
        if (text === this.lastFooter)
          return;
        this.lastFooter = text;
        this.act({ kind: "status", text });
      });
    }, CHANGED_MS);
    this.changedTimer.unref();
  }
  closing;
  shutdown(ms = FLUSH_MS) {
    this.closing ??= this.close(ms);
    return this.closing;
  }
  async close(ms) {
    this.stop.abort();
    for (const { beat, inbox, approvals } of this.channels.values()) {
      clearInterval(beat);
      inbox.close();
      approvals.close();
    }
    this.channels.clear();
    await Promise.all([...this.mirrors.values()].map((m) => m.shutdown(ms)));
  }
}
function copy(text) {
  const [bin = "", ...args] = process.platform === "darwin" ? ["pbcopy"] : process.env.WAYLAND_DISPLAY ? ["wl-copy"] : ["xclip", "-selection", "clipboard"];
  return new Promise((resolve) => {
    const child = spawn2(bin, args, { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
    child.stdin.end(text);
  });
}

// src/server.ts
var claudePid = Number(process.env.OPENLAYER_CLAUDE_PID) || process.ppid;
var host = new Host(claudePid);
var path = socketPath(claudePid);
var discovered = discoverServer();
var input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  input += chunk;
  for (let i = input.indexOf(`
`);i >= 0; i = input.indexOf(`
`)) {
    const line = input.slice(0, i).trim();
    input = input.slice(i + 1);
    if (line)
      answerMcp(line);
  }
});
process.stdin.on("end", () => void exit("stdin closed"));
function answerMcp(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined || !msg.method)
    return;
  const reply = (result) => void process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}
`);
  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "openlayer-mirror", version: "0.1.0" },
        instructions: "Mirrors this session to openlayer. It has no tools of its own."
      });
    case "tools/list":
      return reply({ tools: [] });
    case "ping":
      return reply({});
    default:
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `no method ${msg.method}` } })}
`);
  }
}
async function body(req) {
  let text = "";
  for await (const chunk of req)
    text += chunk;
  return text ? JSON.parse(text) : {};
}
function send(res, status, value) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}
async function route(req, res) {
  await discovered;
  const url = new URL(req.url ?? "/", "http://hl");
  switch (`${req.method} ${url.pathname}`) {
    case "POST /hello":
      return send(res, 200, await host.hello(await body(req)));
    case "POST /event": {
      const e = await body(req);
      await host.event(e);
      return send(res, 200, e.kind === "prompt" ? { hint: host.hint(e.sessionId) ?? null } : {});
    }
    case "GET /actions":
      return send(res, 200, await host.takeActions(Math.min(Number(url.searchParams.get("wait")) || 0, 25000)));
    case "POST /approval":
      return send(res, 200, host.approval(await body(req)));
    case "GET /approval":
      return send(res, 200, await host.waitApproval(url.searchParams.get("id") ?? "", Math.min(Number(url.searchParams.get("wait")) || 0, 25000)));
    case "POST /command":
      return send(res, 200, { text: await host.command((await body(req)).args) });
    case "POST /tool":
      return send(res, 200, await host.tool(await body(req)));
    case "POST /commands":
      await host.reportCommands(await body(req));
      return send(res, 200, {});
    case "GET /hint":
      return send(res, 200, { text: host.hint(url.searchParams.get("sessionId") ?? "") ?? null });
    default:
      return send(res, 404, { error: "not found" });
  }
}
var server = createServer((req, res) => {
  route(req, res).catch((err) => {
    log(`${req.method} ${req.url}: ${errorMessage(err)}`);
    if (!res.headersSent)
      send(res, 500, { error: errorMessage(err) });
  });
});
server.requestTimeout = 0;
server.headersTimeout = 0;
mkdirSync(dirname6(path), { recursive: true, mode: 448 });
rmSync(path, { force: true });
server.listen(path, () => {
  chmodSync(path, 384);
  log(`server for Claude Code ${claudePid} on ${path}`);
});
var exiting = false;
async function exit(why) {
  if (exiting)
    return;
  exiting = true;
  log(`exiting: ${why}`);
  await host.shutdown(FLUSH_MS).catch((err) => log(`shutdown: ${errorMessage(err)}`));
  server.close();
  rmSync(path, { force: true });
  process.exit(0);
}
process.on("SIGINT", () => void exit("SIGINT"));
process.on("SIGTERM", () => void exit("SIGTERM"));
process.on("SIGHUP", () => void exit("SIGHUP"));
setInterval(() => {
  if (process.ppid !== claudePid && !process.env.OPENLAYER_CLAUDE_PID)
    exit("Claude Code exited");
}, 2000).unref();
