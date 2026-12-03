# Set up Codex

Use this guide to run sessions with Codex. Sign in to your OpenAI account, or send requests to your own Responses endpoint, such as Azure AI Foundry or Amazon Bedrock.

## Before you start

- The host that runs your sessions. For a host other than this one, first [run a remote daemon](remote-daemons.md).
- The openlayer CLI built for your instance on that host. See [install the CLI](remote-daemons.md#1-install-the-cli).

## 1. Sign Codex in

Skip this step if you use your own endpoint (step 2).

On the host, run:

```sh
openlayer agents auth codex login
```

Choose browser sign-in, or a device code on a host without a browser. To see the sign-in state:

```sh
openlayer agents auth codex status
```

```text
  CodeLayer: not authenticated
  Fold: not authenticated

  To log in, run: openlayer agents auth codex login
```

## 2. Use your own Responses endpoint

Set these variables in the daemon's environment. With the URL and the key set, Codex sessions call your endpoint and need no sign-in.

| Variable | Required | Value |
|---|---|---|
| `CODELAYER_CODEX_BASE_URL` | Yes | The API base, such as `https://<resource>.services.ai.azure.com/openai/v1`, or the full `/responses` URL |
| `CODELAYER_CODEX_API_KEY` | Yes | The key for the endpoint |
| `CODELAYER_CODEX_API_KEY_HEADER` | No | The header that carries the key. Unset sends `Authorization: Bearer <key>` |
| `CODELAYER_CODEX_MODEL` | No | The model name sent to the endpoint. The model you pick still sets the prompts, effort, and cost data |
| `CODELAYER_CODEX_REASONING_SUMMARY` | No | `auto`, `concise`, or `detailed`. Unset requests no reasoning summary |

The URL must use HTTPS, unless it points to a loopback host such as `localhost`, `127.0.0.1`, or `[::1]`. It must not contain a username, password, query string, or fragment.

Values per provider:

| Provider | `CODELAYER_CODEX_BASE_URL` | Also set |
|---|---|---|
| OpenAI | `https://api.openai.com/v1` | Nothing else |
| Azure AI Foundry | `https://<resource>.services.ai.azure.com/openai/v1` | `CODELAYER_CODEX_API_KEY_HEADER=api-key`, the literal string. `CODELAYER_CODEX_MODEL` to your deployment name, if it differs |
| Amazon Bedrock | The Responses API base URL on the model's card in the Bedrock console | `CODELAYER_CODEX_API_KEY` to a Bedrock API key, and `CODELAYER_CODEX_MODEL` to the Bedrock model ID, such as `openai.gpt-5.6-sol`. Leave `CODELAYER_CODEX_REASONING_SUMMARY` unset |

For a gateway inside your network, see [route models through an LLM gateway](llm-gateways.md).

Where to set the variables:

- For the desktop app, see [how the desktop app reads your shell](../reference/environment-variables.md#how-the-desktop-app-reads-your-shell), then quit and reopen the app.
- For a CLI daemon, export them in the shell or service that runs `openlayer daemon launch`, then restart the daemon.

## 3. Start a Codex session

In the composer, open the **Agent** menu and select **Codex**. Pick a model and an effort: **low**, **medium**, **high**, or **xhigh**. GPT-5.6 and GPT-6 models also offer **max**.

## Check that it works

The agent replies in the session. With your own endpoint, the request shows in its logs.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Custom Codex endpoint configuration is incomplete` | One `CODELAYER_CODEX_*` variable is set without both the URL and the key | Set `CODELAYER_CODEX_BASE_URL` and `CODELAYER_CODEX_API_KEY`, or unset all of them |
| `CODELAYER_CODEX_BASE_URL must use HTTPS unless it points to a loopback host.` | The URL is plain HTTP to another host | Use HTTPS, or a forwarder on a loopback address |
| The endpoint rejects the key | The key is in the wrong header | Use the header from the provider table above |
| The endpoint rejects the `reasoning.summary` field | The model does not support summaries | Unset `CODELAYER_CODEX_REASONING_SUMMARY` |
| New values have no effect | The daemon read its environment when it started | Restart the daemon, or quit and reopen the desktop app |
