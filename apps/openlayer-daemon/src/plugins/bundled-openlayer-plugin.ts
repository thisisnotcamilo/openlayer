/// <reference path="../bun-file-imports.d.ts" />
import pluginJson from '../../../openlayer-claude-plugin/.claude-plugin/plugin.json' with { type: 'file' }
import orchestrateAutoAdvanceReference from '../../../openlayer-claude-plugin/skills/orchestrate/references/auto-advance.md' with { type: 'file' }
import orchestrateHostsReference from '../../../openlayer-claude-plugin/skills/orchestrate/references/hosts.md' with { type: 'file' }
import orchestrateLaunchSessionReference from '../../../openlayer-claude-plugin/skills/orchestrate/references/launch-session.md' with { type: 'file' }
import orchestrateLaunchTaskReference from '../../../openlayer-claude-plugin/skills/orchestrate/references/launch-task.md' with { type: 'file' }
import orchestrateListTasksReference from '../../../openlayer-claude-plugin/skills/orchestrate/references/list-tasks.md' with { type: 'file' }
import orchestrateLoginReference from '../../../openlayer-claude-plugin/skills/orchestrate/references/login.md' with { type: 'file' }
import orchestrateManagingArtifactsReference from '../../../openlayer-claude-plugin/skills/orchestrate/references/managing-artifacts-and-files.md' with { type: 'file' }
import orchestrateTaskPrsReference from '../../../openlayer-claude-plugin/skills/orchestrate/references/task-prs.md' with { type: 'file' }
import orchestrateSkill from '../../../openlayer-claude-plugin/skills/orchestrate/SKILL.md' with { type: 'file' }
import showMeSkill from '../../../openlayer-claude-plugin/skills/show-me/SKILL.md' with { type: 'file' }
import teleportSecretsReference from '../../../openlayer-claude-plugin/skills/teleport/references/secrets.md' with { type: 'file' }
import teleportSystemdReference from '../../../openlayer-claude-plugin/skills/teleport/references/systemd.md' with { type: 'file' }
import teleportSkill from '../../../openlayer-claude-plugin/skills/teleport/SKILL.md' with { type: 'file' }
import { type BundledPluginFiles, parseBundledFilePath } from './bundled-file'

export const openlayerEmbeddedFiles = {
	'.claude-plugin/plugin.json': parseBundledFilePath(pluginJson),
	'skills/orchestrate/SKILL.md': orchestrateSkill,
	'skills/orchestrate/references/auto-advance.md': orchestrateAutoAdvanceReference,
	'skills/orchestrate/references/hosts.md': orchestrateHostsReference,
	'skills/orchestrate/references/launch-session.md': orchestrateLaunchSessionReference,
	'skills/orchestrate/references/launch-task.md': orchestrateLaunchTaskReference,
	'skills/orchestrate/references/list-tasks.md': orchestrateListTasksReference,
	'skills/orchestrate/references/login.md': orchestrateLoginReference,
	'skills/orchestrate/references/managing-artifacts-and-files.md': orchestrateManagingArtifactsReference,
	'skills/orchestrate/references/task-prs.md': orchestrateTaskPrsReference,
	'skills/show-me/SKILL.md': showMeSkill,
	'skills/teleport/SKILL.md': teleportSkill,
	'skills/teleport/references/secrets.md': teleportSecretsReference,
	'skills/teleport/references/systemd.md': teleportSystemdReference,
} satisfies BundledPluginFiles
