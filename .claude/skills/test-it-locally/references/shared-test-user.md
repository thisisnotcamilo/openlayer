# Shared openlayer Test User

Use one password-based test user for local UI and CLI checks. Zitadel only authenticates at sign-in; the person, their membership, and their role live in the stack's Postgres. Self-registration is off, so an operator creates the user with the `openlayer-admin` operator command.

## Operator setup

1. Provision the stack's Zitadel once and restart the API (see [devstack.md](devstack.md), section Zitadel). Until then sign-in answers 503.
2. Choose a dedicated email for the test user, not a personal address, and put it in the root `.env` as `DEVSTACK_LOCAL_USER_EMAIL`.
3. Make the user an administrator of the stack. The stack is one team, so the user shares it with the dev daemon that `devstack daemon-credential` mints:

```bash
set -a
source .env
set +a
test -n "$DEVSTACK_LOCAL_USER_EMAIL" && \
(cd apps/openlayer-api && bun --env-file=../../.env src/openlayer-admin.ts make-admin "$DEVSTACK_LOCAL_USER_EMAIL")
```

4. The command prints `<email> (<user id>): invited; ...` and `Setup link, to set a password: https://auth.<stack>.localhost/ui/v2/login/verify?...`. The link carries a one-time invite code, so treat it as a credential: open it in a browser yourself, and never paste it into a ticket, chat, or committed file. On that Login UI v2 page, continue, choose Password, and set the password. Running `make-admin` again while the password is still unset prints a fresh link.
5. Put the password in the root `.env` as `DEVSTACK_LOCAL_USER_PASSWORD`.
6. Sign in once through the main Test It Locally flow. The first sign-in accepts the invitation and opens `/`.

`make-admin` grants the administrator role. When a test needs a normal member, sign in as the administrator, open Settings > Users (`/settings/users`), and click Invite User. No email is sent: the Create invitation dialog shows an Account setup link to copy, which the invitee opens to set a password. The same credential rules apply to that link.

The user exists only in that stack's Postgres and Zitadel. `devstack down` removes it with the stack's database, so create it again on a new stack.

## Developer setup

The root `.env` holds the values:

```dotenv
DEVSTACK_LOCAL_USER_EMAIL=<test user email>
DEVSTACK_LOCAL_USER_PASSWORD=<test user password>
```

The root `.env` is ignored by Git. Do not add these values to an app-level env file. Confirm only that the keys exist without printing their values:

```bash
cat .env | cut -d= -f1 | grep -E '^DEVSTACK_LOCAL_USER_(EMAIL|PASSWORD)$'
```

When using the values, source `.env` so the shell removes valid wrapping quotes:

```bash
set -a
source .env
set +a
test -n "$DEVSTACK_LOCAL_USER_EMAIL" && test -n "$DEVSTACK_LOCAL_USER_PASSWORD"
```

Do not load credential values with `grep` and `cut`. That keeps wrapping quotes and can send them as part of the email or password.

Follow the login flow in the main Test It Locally skill. Pass credentials to `agent-browser fill` through the environment variables, never as literal text.

## Rotation and repair

- Rotate the password when it appears in output. The operator gets a password reset link with `(cd apps/openlayer-api && bun --env-file=../../.env src/openlayer-admin.ts password-link "$DEVSTACK_LOCAL_USER_EMAIL")`. Admins in the app cannot get one. The link is a credential like the setup link. Then update the root `.env`.
- If sign-in says "No account exists for this sign-in", the email has no openlayer user on this stack: run `make-admin` again.
- If the app says the account is not a member, or it cannot reach the app, check its membership and status in Settings > Users and that Zitadel is provisioned before changing local code.
- If a test changes shared team data, such as instance settings, clean up that data when the test ends so later runs start from a known state.
