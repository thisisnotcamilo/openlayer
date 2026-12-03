# Connecting Slack

An instance reaches Slack through one Slack app. An admin connects the team's Slack workspace from the instance settings, then adds notification automations that post artifact and comment updates into the channels they pick.

Slack sends a request to the API origin each time someone clicks a button in an openlayer message, so `https://<instance-host>:8445/webhooks/slack/interactions` must be reachable from the internet over HTTPS. Without that, messages still post, but Slack shows a warning next to each clicked button. The OAuth redirect needs no inbound access: the browser follows it.

## Create the app

1. In `https://api.slack.com/apps`: **Create New App**, **From scratch**. Name it, pick the workspace that owns it, and click **Create App**.
2. **OAuth & Permissions**, **Redirect URLs**: add `https://<instance-host>:8445/integrations/slack/callback`, exactly, and click **Save URLs**.
3. **OAuth & Permissions**, **Bot Token Scopes**: add `chat:write`, `chat:write.public`, `channels:read`, and `groups:read`. Add no user token scopes.
4. **Interactivity & Shortcuts**: turn **Interactivity** on. **Request URL**: `https://<instance-host>:8445/webhooks/slack/interactions`. Click **Save Changes**.
5. If the instance connects a Slack workspace other than the one that owns the app: **Manage Distribution**, complete the checklist, and click **Activate Public Distribution**.
6. **Basic Information**, **App Credentials**: note the **App ID**, **Client ID**, **Client Secret**, and **Signing Secret**.

The app needs no event subscriptions, slash commands, or bot user beyond the default.

## Configure the instance

1. Set these in the secrets file:

   ```sh
   SLACK_APP_ID=<App ID>
   SLACK_CLIENT_ID=<Client ID>
   SLACK_CLIENT_SECRET=<Client Secret>
   SLACK_SIGNING_SECRET=<Signing Secret>
   ```

   On a single host, edit `deploy/openlayer.env`, then run `deploy/vm/openlayer-compose up --detach --wait`. In a VM, `sudoedit /etc/openlayer/openlayer.env`, then `systemctl reload openlayer`.
2. In `https://<instance-host>/settings/instance`, as an admin: **Integrations**, Slack, **Connect Slack**, and approve in Slack.
3. Turn on **Enable Slack Notifications**, then add an automation: a channel and the events to post. For a private channel, invite the app to it first.

To rotate the client secret or the signing secret, regenerate it in **Basic Information** and repeat step 1.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| Settings say Slack is not configured on this server | `SLACK_CLIENT_ID` is empty, or the change was not applied |
| The API does not start and names a `SLACK_*` variable | `SLACK_CLIENT_ID` is set, so the other three must be set too |
| Slack says `redirect_uri did not match any configured URIs` | The redirect URL differs, often `http` or a trailing slash |
| Slack refuses the install with an app distribution error | The workspace is not the app's own and distribution is off: step 5 |
| The card shows Needs Reconnection | Slack rejected the bot token, for example after the app was removed from the workspace; reconnect |
| A clicked button shows a warning in Slack | Slack cannot reach the interactivity URL, or the signing secret differs |

`openlayer-compose logs api | grep -i slack` in the VM shows each OAuth callback and interaction.
