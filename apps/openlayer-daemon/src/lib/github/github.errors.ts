import { Data } from 'effect'

export class GithubUnavailableError extends Data.TaggedError('GithubUnavailableError')<{
	operation: string
}> {}

export class GithubAuthError extends Data.TaggedError('GithubAuthError')<{
	operation: string
	backend: 'gh' | 'token'
}> {}

export class GithubRequestError extends Data.TaggedError('GithubRequestError')<{
	operation: string
	backend: 'gh' | 'token'
}> {}

export type GithubAccessError = GithubUnavailableError | GithubAuthError | GithubRequestError
