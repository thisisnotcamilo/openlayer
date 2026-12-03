# openlayer-rpi-claude-plugin

The source of the `rpi` Claude Code plugin: the Research-Plan-Implement skills that openlayer sessions run. It is not published to a marketplace. The daemon embeds these files and writes them to `plugins/` in its state directory (`~/.openlayer/openlayer/` for the CLI daemon). Edit the skills here, not in that copy.

The daemon embeds only the files that `apps/openlayer-daemon/src/plugins/bundled-rpi-plugin.ts` imports. When you add a file, import it there too. To run a local daemon against this directory instead of the embedded copy, set `OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN=true`.

[Skills and workflows reference](../../docs/reference/skills-workflows.md) lists every skill.
