# Log in

The CLI built for this openlayer instance targets it with no flag. `--local` targets a local development stack.

Check the CLI and whether it already has a working session:

```bash
openlayer --version
openlayer api sync v2 online-hosts --limit 1
```

If this prints `Not logged in`, run the login in a tmux window, because it waits for a browser:

```bash
tmux new-window -d -n hl-login 'openlayer login; echo EXIT=$?; sleep 600'
sleep 4; tmux capture-pane -p -t hl-login | grep -v '^$' | tail -10
```

Give the user the verification URL and code from the output. When they confirm, capture the pane again. If it shows that the account is not a member of this server's team, tell the user to ask an admin for an invite, then run the login again.

You are done when the pane shows `Login successful.` and `EXIT=0`.
