// Sets the artifact bucket's CORS rule so browsers and the desktop webview can PUT and GET presigned
// URLs. Garage has no CLI for CORS, only the S3 PutBucketCors call. Safe to re-run.
import { GetBucketCorsCommand, PutBucketCorsCommand, S3Client } from '@aws-sdk/client-s3'

function required(name: string): string {
	const value = process.env[name]
	if (!value) throw new Error(`${name} is required`)
	return value
}

const bucket = required('S3_BUCKET')
const origins = required('S3_CORS_ORIGINS').split(/\s+/).filter(Boolean)
const client = new S3Client({
	endpoint: required('S3_ENDPOINT'),
	region: required('S3_REGION'),
	forcePathStyle: true,
	credentials: { accessKeyId: required('S3_ACCESS_KEY_ID'), secretAccessKey: required('S3_SECRET_ACCESS_KEY') },
})

const rule = {
	AllowedOrigins: origins,
	AllowedMethods: ['GET', 'HEAD', 'PUT'],
	AllowedHeaders: ['*'],
	ExposeHeaders: ['ETag'],
	MaxAgeSeconds: 3600,
}
await client.send(new PutBucketCorsCommand({ Bucket: bucket, CORSConfiguration: { CORSRules: [rule] } }))

const applied = await client.send(new GetBucketCorsCommand({ Bucket: bucket }))
const appliedOrigins = applied.CORSRules?.flatMap((candidate) => candidate.AllowedOrigins ?? []) ?? []
if (origins.some((origin) => !appliedOrigins.includes(origin))) {
	throw new Error(`bucket ${bucket} reports CORS origins ${appliedOrigins.join(' ')}, expected ${origins.join(' ')}`)
}
console.log(`bucket ${bucket}: CORS allows GET, HEAD, PUT from ${origins.join(' ')}`)
