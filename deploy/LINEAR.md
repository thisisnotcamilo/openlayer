# Connecting Linear

An instance reaches Linear through one Linear OAuth app. An admin connects the team's Linear workspace from the instance settings. Linear never calls the instance, so it needs no inbound access.

## Set up the app

1. In Linear, as a workspace admin: **Settings**, **API**, **OAuth applications**, **New OAuth application**.
2. Callback URL: `https://<instance-host>:8445/integrations/linear/callback`, exactly. Turn **Public** on so other workspaces can install it, and leave webhooks off.
3. Set `LINEAR_CLIENT_ID` and `LINEAR_CLIENT_SECRET` in the secrets file. On a single host, edit `deploy/openlayer.env`, then run `deploy/vm/openlayer-compose up --detach --wait`. In a VM, `sudoedit /etc/openlayer/openlayer.env`, then `systemctl reload openlayer`.
4. In `https://<instance-host>/settings/instance`, as an admin: **Integrations**, Linear, **Connect**, and approve.

To rotate the secret, generate a new one in Linear and repeat step 3.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| Linear says the redirect URI is invalid | The callback URL differs, often `http` or a trailing slash |
| Connect answers "Service Unavailable" | The API has no client ID: step 3 did not apply |
| The card shows Needs Reconnection | Linear rejected the token refresh, for example after a secret rotation; reconnect |

`openlayer-compose logs api | grep "Linear OAuth"` in the VM shows each connection attempt.
