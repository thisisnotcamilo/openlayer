import { Layer } from 'effect'

import { GitCliLive } from './git-cli.service'
import { GithubAccessLive } from './github-access.service'

export const GithubRuntimeLive = Layer.provideMerge(GithubAccessLive, GitCliLive)
