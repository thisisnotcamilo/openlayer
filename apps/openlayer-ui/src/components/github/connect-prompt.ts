import type { GetGitHubStatusOutput } from '@openlayer/openlayer-api-contract/api/integrations/github/get-status'

// The ask goes to whoever can act on it; a member gets the GitHub tab's explanation instead.
export const shouldAskToConnectGitHub = (github: GetGitHubStatusOutput): boolean =>
	github.status === 'not_connected' && github.isAdmin
