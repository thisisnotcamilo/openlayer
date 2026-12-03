import type { AgentOption } from './agents'

export const PERMISSION_MODES = ['default', 'accept_edits', 'auto', 'bypass'] as const
export type PermissionsMode = (typeof PERMISSION_MODES)[number]

export interface LaunchPermissionModeOption {
  value: PermissionsMode
  label: string
  description: string
}

export interface AgentPermissionModeConstraint {
  requiredMode: PermissionsMode
  unavailableReason: string
}

/** CodeLayer handles approvals internally and therefore always launches in bypass mode. */
export function getAgentPermissionModeConstraint(agent: AgentOption): AgentPermissionModeConstraint | null {
  return agent === 'codelayer'
    ? {
        requiredMode: 'bypass',
        unavailableReason: 'CodeLayer sessions always bypass permissions',
      }
    : null
}

export function resolvePermissionsModeForAgent(agent: AgentOption, mode: PermissionsMode): PermissionsMode {
  return getAgentPermissionModeConstraint(agent)?.requiredMode ?? mode
}

// Subset shown in the permission-mode dropdown selector. Bypass is owned by its
// dedicated `BypassButton` + confirmation dialog and is therefore excluded here.
export type PermissionsModeNoBypass = Exclude<PermissionsMode, 'bypass'>

export interface PermissionModeOption {
  value: PermissionsModeNoBypass
  label: string
  description: string
}

export const PERMISSION_MODE_OPTIONS: readonly PermissionModeOption[] = [
  { value: 'default', label: 'Default', description: 'Allow Read only' },
  {
    value: 'accept_edits',
    label: 'Accept Edits',
    description: 'Allow reads, file edits, and common filesystem commands',
  },
  { value: 'auto', label: 'Auto', description: 'Runs without asking, with background safety checks' },
] as const

export const PERMISSION_MODE_LABELS: Record<PermissionsModeNoBypass, string> = Object.fromEntries(
  PERMISSION_MODE_OPTIONS.map((o) => [o.value, o.label]),
) as Record<PermissionsModeNoBypass, string>
