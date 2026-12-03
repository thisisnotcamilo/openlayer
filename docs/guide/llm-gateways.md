# Route models through an LLM gateway

Use this guide when model traffic must pass through your own gateway or proxy, for example because hosts must not hold provider keys. openlayer does not proxy model calls: the agent calls the model from the host that runs the session, so every setting here goes on that host.

## Before you start

- The gateway URL and the credential it expects.
- A shell on the host that runs your sessions. For a host other than this one, first [run a remote daemon](remote-daemons.md).

## 1. Point Claude Code at the gateway

Each Claude Code session reads the `env` block of `~/.claude/settings.json` and inherits the daemon's environment. Add the gateway to the settings file:

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "https://llm-gateway.internal.example.com",
    "ANTHROPIC_AUTH_TOKEN": "<gateway-token>"
  }
}
```

Claude Code sends `ANTHROPIC_AUTH_TOKEN` as `Authorization: Bearer <token>`. To add headers to every request, set `ANTHROPIC_CUSTOM_HEADERS` to `Name: Value` pairs, one per line:

```json
{
  "env": {
    "ANTHROPIC_CUSTOM_HEADERS": "X-Team: platform\nX-Cost-Center: 1234"
  }
}
```

You can export the same variables in the daemon's environment instead. They override the defaults openlayer sets for each session. The desktop app reads its environment differently; see [how the desktop app reads your shell](../reference/environment-variables.md#how-the-desktop-app-reads-your-shell).

For every option, read Anthropic's [LLM gateway documentation](https://code.claude.com/docs/en/gateways) and [environment variables](https://code.claude.com/docs/en/env-vars).

## 2. Point Codex at the gateway

The gateway must serve the OpenAI Responses API. Set the two required variables in the daemon's environment:

```sh
export CODELAYER_CODEX_BASE_URL="https://llm-gateway.internal.example.com/v1"
export CODELAYER_CODEX_API_KEY="<gateway-token>"
```

With these set, Codex needs no `openlayer agents auth codex login`. The URL must use HTTPS unless it points to a loopback address. For a plain-HTTP gateway, run a forwarder on the host and point the URL at its loopback address. The optional variables are in [Set up Codex](codex.md#2-use-your-own-responses-endpoint).

## 3. Send other traffic through a proxy

The daemon and Claude Code both read the standard proxy variables. Set them in the daemon's environment:

```sh
export HTTPS_PROXY="http://proxy.internal.example.com:3128"
export HTTP_PROXY="http://proxy.internal.example.com:3128"
export NO_PROXY="localhost,127.0.0.1,.internal.example.com"
```

Claude Code does not support SOCKS proxies. For custom certificate authorities and mTLS, read Anthropic's [network configuration](https://code.claude.com/docs/en/network-config).

To stop Claude Code from sending update checks, telemetry, and error reports, set `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.

The daemon itself must still reach your openlayer instance. See [outbound network access](../reference/daemon.md#outbound-network-access).

## Check that it works

Restart the daemon, or quit and reopen the desktop app. Start a new session with each agent, and find its requests in your gateway logs.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Claude Code sessions still call the Anthropic API | `ANTHROPIC_BASE_URL` is not where the session reads it | Set it in `~/.claude/settings.json` or the daemon's environment, then start a new session |
| `CODELAYER_CODEX_BASE_URL must use HTTPS unless it points to a loopback host.` | The URL is plain HTTP to another host | Use HTTPS, or a loopback forwarder |
| New values have no effect | The daemon read its environment when it started | Restart the daemon, or quit and reopen the desktop app |
