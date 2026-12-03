import { GetObjectCommand, PutObjectCommand, S3Client, type S3ClientConfig } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

export interface IS3Service {
	getPresignedUploadUrl(key: string, contentType: string, expiresInMinutes?: number): Promise<string>
	getPresignedDownloadUrl(key: string, expiresInMinutes?: number): Promise<string>
}

export class S3Service implements IS3Service {
	private client: S3Client
	private bucket: string

	constructor(
		bucket: string,
		region: string,
		endpoint?: string,
		credentials?: { accessKeyId: string; secretAccessKey: string },
	) {
		this.bucket = bucket
		const clientConfig: S3ClientConfig = {
			region,
			// The SDK default puts the CRC32 of an empty body into presigned PUT URLs, and S3-compatible stores
			// such as Garage reject the real upload against it. Clients send bodies the signer never sees.
			requestChecksumCalculation: 'WHEN_REQUIRED',
			responseChecksumValidation: 'WHEN_REQUIRED',
		}
		if (endpoint) {
			clientConfig.endpoint = endpoint
			clientConfig.forcePathStyle = true
		}
		if (credentials) clientConfig.credentials = credentials
		this.client = new S3Client(clientConfig)
	}

	async getPresignedUploadUrl(key: string, contentType: string, expiresInMinutes = 15): Promise<string> {
		return getSignedUrl(
			this.client,
			new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType }),
			{ expiresIn: Math.ceil(expiresInMinutes * 60) },
		)
	}

	// Long enough to load what a viewer opened; a reader who keeps a link past it asks the API again, which rechecks access.
	async getPresignedDownloadUrl(key: string, expiresInMinutes = 15): Promise<string> {
		return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
			expiresIn: expiresInMinutes * 60,
		})
	}
}
