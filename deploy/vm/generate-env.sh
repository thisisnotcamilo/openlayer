#!/usr/bin/env bash
# Usage: generate-env.sh <template> <env-file>
# Adds each variable of the template that the env file lacks, generating the secrets, and never
# changes a value that is already set: the Zitadel masterkey and the database passwords are frozen
# once the stack has started with them.
set -euo pipefail
template=$1
env_file=$2

hex() { openssl rand -hex "$1"; }
generate() {
	case $1 in
	POSTGRES_SUPERUSER_PASSWORD | OPENLAYER_APP_DATABASE_PASSWORD | ZITADEL_DATABASE_PASSWORD | \
		ELECTRIC_DATABASE_PASSWORD | ELECTRIC_SECRET | ZITADEL_LOGIN_COOKIE_SECRET) hex 24 ;;
	ZITADEL_MASTERKEY) hex 16 ;;
	# Zitadel's default password policy wants an upper case letter, a lower case letter, a digit and a symbol.
	ZITADEL_ADMIN_PASSWORD) printf 'Ol1-%s' "$(hex 16)" ;;
	GARAGE_RPC_SECRET | S3_SECRET_ACCESS_KEY) hex 32 ;;
	S3_ACCESS_KEY_ID) printf 'GK%s' "$(hex 12)" ;;
	ANTHROPIC_API_KEY | LINEAR_CLIENT_ID | LINEAR_CLIENT_SECRET | GITHUB_APP_ID | GITHUB_APP_CLIENT_ID | \
		GITHUB_APP_PRIVATE_KEY | GITHUB_APP_SLUG | GITHUB_APP_WEBHOOK_SECRET | SLACK_APP_ID | SLACK_CLIENT_ID | \
		SLACK_CLIENT_SECRET | SLACK_SIGNING_SECRET | OPENLAYER_ACME_DNS_SERVER | \
		OPENLAYER_ACME_DNS_KEY_NAME | OPENLAYER_ACME_DNS_KEY_ALG | OPENLAYER_ACME_DNS_KEY | OPENLAYER_ACME_DNS_CHALLENGE_NAME) ;;
	*)
		echo "generate-env.sh: no rule for $1; add one before adding it to the template" >&2
		return 1
		;;
	esac
}

umask 077
touch "$env_file"
chmod 600 "$env_file"
added=0
for key in $(grep -oE '^[A-Z][A-Z0-9_]*=' "$template" | tr -d =); do
	grep -q "^$key=" "$env_file" && continue
	value=$(generate "$key")
	printf '%s=%s\n' "$key" "$value" >>"$env_file"
	added=$((added + 1))
done
echo "$env_file: $added variables added"
