#!/usr/bin/env bash
# codesign searches only the keychain search list, and a self-signed identity is invalid for
# codesign until the user trusts it for code signing, so the printed commands are needed.
set -euo pipefail

identity="${CODESIGN_IDENTITY:-openlayer Local Signing}"
output_dir="${1:?usage: $0 <output-dir>}"
login_keychain="$HOME/Library/Keychains/login.keychain-db"

for openssl_bin in /opt/homebrew/opt/openssl@3/bin/openssl "$(command -v openssl)"; do
  [[ -x "$openssl_bin" ]] && break
done
if ! "$openssl_bin" version | grep -q '^OpenSSL 3'; then
  echo "error: OpenSSL 3 is required (found $("$openssl_bin" version)); run: brew install openssl@3" >&2
  exit 1
fi

if security find-certificate -c "$identity" "$login_keychain" >/dev/null 2>&1; then
  echo "error: \"$identity\" is already in the login keychain; fix: keep using it, or delete it in Keychain Access before creating a new one" >&2
  exit 1
fi
if [[ -e "$output_dir/identity.p12" ]]; then
  echo "error: $output_dir/identity.p12 already exists; choose another directory" >&2
  exit 1
fi
umask 077
mkdir -p "$output_dir"
output_dir="$(cd "$output_dir" && pwd)"

# The unencrypted key moves only through pipes, so it never reaches the disk.
key="$("$openssl_bin" genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null)"
printf '%s\n' "$key" | "$openssl_bin" req -x509 -key /dev/stdin -days 3650 \
  -subj "/CN=$identity" -out "$output_dir/cert.pem" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" \
  -addext "basicConstraints=critical,CA:false"

password="$("$openssl_bin" rand -hex 16)"
# macOS security import rejects the PKCS#12 ciphers OpenSSL 3 uses by default.
printf '%s\n' "$key" | "$openssl_bin" pkcs12 -export -legacy \
  -inkey /dev/stdin -in "$output_dir/cert.pem" \
  -name "$identity" -passout "pass:$password" -out "$output_dir/identity.p12"

cat <<EOF
Created "$identity" in $output_dir. Run these three commands once:

security import '$output_dir/identity.p12' -k '$login_keychain' -P '$password' -T /usr/bin/codesign
security add-trusted-cert -r trustRoot -p codeSign -k '$login_keychain' '$output_dir/cert.pem'
security set-key-partition-list -S apple-tool:,apple: -s -l '$identity' '$login_keychain'

-T /usr/bin/codesign puts codesign on the key's access list, so any process running as you can sign with it through codesign.
-S apple-tool:,apple: lets Apple-signed tools such as codesign use the key, so codesign never shows a key access dialog.
The last command asks for your login keychain password in the terminal; do not pass it with -k, which saves it in shell history.
Store $output_dir/identity.p12 and the password above in a password manager, then delete $output_dir.
Every release is signed with this key; losing it changes the app's identity for every installed copy.
EOF
