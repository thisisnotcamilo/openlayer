# Run Claude through Amazon Bedrock

Use this guide when your team must send Claude Code sessions to Amazon Bedrock instead of the Anthropic API. openlayer adds no Bedrock settings of its own: each session reads your Claude Code settings on the host, so [Anthropic's Bedrock setup](https://code.claude.com/docs/en/amazon-bedrock) applies unchanged.

## Before you start

- An AWS account with the use case form for Anthropic models submitted in the Bedrock console. You submit it once per account.
- An IAM role or user with `bedrock:InvokeModel`, `bedrock:InvokeModelWithResponseStream`, `bedrock:ListInferenceProfiles`, and `bedrock:GetInferenceProfile`.
- AWS credentials on the host that runs your sessions, from `aws configure`, `aws sso login`, or the `AWS_*` variables. For a host other than this one, first [run a remote daemon](remote-daemons.md).

## 1. Set the Bedrock variables

On the host, add an `env` block to `~/.claude/settings.json`:

```json
{
  "env": {
    "CLAUDE_CODE_USE_BEDROCK": "1",
    "AWS_REGION": "us-east-1",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "us.anthropic.claude-opus-4-8",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "us.anthropic.claude-sonnet-4-6",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "us.anthropic.claude-haiku-4-5-20251001-v1:0"
  }
}
```

To use Bedrock for one repository only, put the block in that repository's `.claude/settings.json` instead.

To have Claude Code write the block, run `claude` on the host and type `/setup-bedrock`.

You can also export the variables in the daemon's environment. The desktop app does not read `~/.zshrc`; see [how the desktop app reads your shell](../reference/environment-variables.md#how-the-desktop-app-reads-your-shell). The settings file avoids that limit.

## 2. Pin the model aliases

openlayer passes the model you pick to Claude Code as it is. Bedrock does not accept the Anthropic API IDs behind versioned entries such as **OPUS 4.8** or **HAIKU 4.5**, so pick an alias and pin it:

| In the **Model** menu | Pin with |
|---|---|
| **OPUS** | `ANTHROPIC_DEFAULT_OPUS_MODEL` |
| **SONNET** | `ANTHROPIC_DEFAULT_SONNET_MODEL` |
| **HAIKU** | `ANTHROPIC_DEFAULT_HAIKU_MODEL` |
| **FABLE** | `ANTHROPIC_DEFAULT_FABLE_MODEL` |

- Pin every alias you use. An unpinned alias falls back to Claude Code's built-in default, which can lag the newest release or be missing from your account.
- Pin `ANTHROPIC_DEFAULT_HAIKU_MODEL` even if you never pick **HAIKU**. Without it, background work such as session titles runs on Sonnet.
- Set each pin to an inference profile ID, such as `us.anthropic.claude-opus-4-8`, or an application inference profile ARN. Read [Anthropic's model configuration](https://code.claude.com/docs/en/model-config) for current IDs and for `modelOverrides`, which maps versioned entries to your own profiles.

## 3. Check that it works

1. On the host, run `claude` and type `/status`. It shows Amazon Bedrock as the provider, your region, and your pinned model.
2. Start a new task in openlayer with **Claude Code** and an alias you pinned. Settings changes apply only to sessions that start after them.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Sessions still call the Anthropic API | `CLAUDE_CODE_USE_BEDROCK` is not set where the session reads it | Set it to `"1"` in the `env` block, then start a new session |
| `The provided model identifier is invalid` | You picked a versioned entry, and Bedrock has no model with that ID | Pick **OPUS**, **SONNET**, **HAIKU**, or **FABLE**, and pin it |
| Bedrock says on-demand throughput is not supported | A pin is a base model ID | Use an inference profile ID, such as one that starts with `us.` |
| A pinned model is not available | Your account cannot call that model in `AWS_REGION` | Grant model access in the Bedrock console, or change the region |
| Exports in your shell do not reach desktop app sessions | The app reads a login shell once, at startup | Move the variables to `~/.claude/settings.json`, or see [how the desktop app reads your shell](../reference/environment-variables.md#how-the-desktop-app-reads-your-shell) |

## Related pages

- [Route models through an LLM gateway](llm-gateways.md)
- [Anthropic's Bedrock documentation](https://code.claude.com/docs/en/amazon-bedrock), for SSO refresh, service tiers, and the Mantle endpoint.
