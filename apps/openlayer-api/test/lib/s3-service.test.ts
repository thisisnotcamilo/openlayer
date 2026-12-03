import { describe, expect, test } from 'vitest'

import { S3Service } from '../../src/lib/s3-service'

const service = new S3Service('openlayer-artifacts', 'garage', 'https://s3.example.test', {
	accessKeyId: 'GKtest',
	secretAccessKey: 'test-secret',
})

const checksumParameters = (url: URL) =>
	[...url.searchParams.keys()].filter((key) => key.toLowerCase().includes('checksum'))

describe('S3Service presigned URLs', () => {
	// Given a browser or daemon that uploads a file body the API never saw,
	// when it PUTs to the presigned URL of an S3-compatible store that validates checksum parameters (Garage),
	// then the URL must not commit to a checksum, or the store answers 400 Invalid digest.
	test('upload URLs carry no checksum the uploaded body would have to match', async () => {
		const url = new URL(await service.getPresignedUploadUrl('task/uploads/a.txt', 'text/plain'))

		expect(checksumParameters(url)).toEqual([])
		expect(url.origin + url.pathname).toBe('https://s3.example.test/openlayer-artifacts/task/uploads/a.txt')
	})

	// Given a download URL handed to a browser, then it must not ask the store for checksum mode either.
	test('download URLs carry no checksum mode', async () => {
		const url = new URL(await service.getPresignedDownloadUrl('task/uploads/a.txt'))

		expect(checksumParameters(url)).toEqual([])
	})

	// Given a download URL that leaks or outlives a revoked grant, then the store refuses it after 15 minutes,
	// and a reader who still has access asks the API, which rechecks it, for a fresh one.
	test('download URLs expire after 15 minutes', async () => {
		const url = new URL(await service.getPresignedDownloadUrl('task/uploads/a.txt'))

		expect(url.searchParams.get('X-Amz-Expires')).toBe('900')
	})
})
