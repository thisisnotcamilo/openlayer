# Connecting GitHub

An instance reaches GitHub through one GitHub App. An admin installs the App on the team's GitHub account from the instance settings and picks the repositories. With the App, people start tasks from GitHub issues, the agent reads and acts on pull requests, and the session shows checks and reviews as they change.

GitHub sends webhooks to the API origin, so `https://<instance-host>:8445/webhooks/github` must be reachable from the internet over HTTPS. Without that, installation and issue import still work, but pull request checks and reviews do not update live. GitHub Enterprise Server is not supported: the install link always points at github.com.

## Register the App

1. On GitHub, open the account that will own the App: **Settings**, **Developer settings**, **GitHub Apps**, **New GitHub App**. For an organization, the path starts at the organization's **Settings**.
2. Fill in **GitHub App name** and **Homepage URL** (any page, for example `https://<instance-host>`).
3. Leave **Callback URL** empty and **Request user authorization (OAuth) during installation** off. openlayer never signs users in with GitHub.
4. **Setup URL**: `https://<instance-host>:8445/integrations/github/callback`, exactly. Turn **Redirect on update** on.
5. **Webhook**: turn **Active** on. **Webhook URL**: `https://<instance-host>:8445/webhooks/github`. **Webhook secret**: a random value, for example from `openssl rand -hex 32`. Keep it for step 9.
6. **Repository permissions**:

   | Permission | Access | Used for |
   | --- | --- | --- |
   | Checks | Read-only | check runs on the session's pull request |
   | Commit statuses | Read-only | commit statuses on the pull request |
   | Contents | Read and write | merging pull requests; openlayer requires it for every pull request change |
   | Issues | Read and write | issue import and the link back from the issue to the task |
   | Metadata | Read-only | the repository list (GitHub requires it) |
   | Pull requests | Read and write | the pull request panel, and the agent's changes to the pull request |

   Leave every organization and account permission at **No access**.
7. **Subscribe to events**: **Check run**, **Pull request**, **Pull request review**, **Pull request review comment**, and **Pull request review thread**. GitHub always sends installation events; they need no box.
8. **Where can this GitHub App be installed?**: **Any account** when the instance installs it on a GitHub account other than the owner. Otherwise **Only on this account**. Click **Create GitHub App**.
9. On the App's **General** page, note the **App ID** and the **Client ID**. The slug is the last part of the App's public link, `https://github.com/apps/<slug>`. Under **Private keys**, click **Generate a private key**. GitHub downloads a `.pem` file.

## Configure the instance

1. Convert the key to PKCS#8 and print it as one line with `\n` escapes. The API accepts only PKCS#8, and GitHub's key is PKCS#1 (`BEGIN RSA PRIVATE KEY`).

   ```sh
   openssl pkcs8 -topk8 -nocrypt -in <downloaded>.pem | awk 'NF {printf "%s\\n", $0}'
   ```

2. Set these in the secrets file. Put the private key in double quotes.

   ```sh
   GITHUB_APP_ID=<App ID>
   GITHUB_APP_CLIENT_ID=<Client ID>
   GITHUB_APP_SLUG=<slug>
   GITHUB_APP_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----\n"
   GITHUB_APP_WEBHOOK_SECRET=<webhook secret from step 5>
   ```

   On a single host, edit `deploy/openlayer.env`, then run `deploy/vm/openlayer-compose up --detach --wait`. In a VM, `sudoedit /etc/openlayer/openlayer.env`, then `systemctl reload openlayer`.
3. Delete the downloaded `.pem` file.
4. In `https://<instance-host>/settings/instance`, as an admin: **Integrations**, GitHub, **Connect GitHub**, and install the App on the account and repositories you choose. GitHub returns to the settings page.

Only an admin can install the App.

To rotate the private key, generate a new one on the App's page, repeat steps 1 to 3, then delete the old key on GitHub. To rotate the webhook secret, change it on the App's page and in the secrets file at the same time.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| The API does not start and logs `GITHUB_APP_PRIVATE_KEY` | The key is not PKCS#8, or the line breaks are lost: repeat step 1 and keep the double quotes |
| The API does not start and names another `GITHUB_APP_*` variable | `GITHUB_APP_ID` is set, so every other `GITHUB_APP_*` variable must be set too |
| Settings say GitHub is not configured on this server | `GITHUB_APP_ID` is empty, or the change was not applied |
| After the installation, the browser does not return to the settings page | The Setup URL differs, often `http` or a trailing slash |
| **Recent Deliveries** on the App's **Advanced** page show 401 | The webhook secret on GitHub and in the secrets file differ |
| **Recent Deliveries** show a timeout or a TLS error | GitHub cannot reach the API origin from the internet |

`openlayer-compose logs api | grep -i github` in the VM shows each setup callback and webhook delivery.
