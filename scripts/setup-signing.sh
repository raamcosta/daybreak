#!/bin/bash
# Creates the "Daybreak Local Signing" certificate in the login keychain, once per Mac.
# install-mac.sh signs with it, so every build looks like the same app to macOS
# and keeps its permissions (Accessibility, notifications).
set -euo pipefail

name="Daybreak Local Signing"
if security find-identity -p codesigning | grep -q "\"$name\""; then
  echo "\"$name\" is already in the keychain."
  exit 0
fi

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cat >"$dir/cert.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $name
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$dir/cert.cnf" \
  -keyout "$dir/key.pem" -out "$dir/cert.pem" 2>/dev/null
# -legacy: the keychain can't read the newer PKCS#12 encryption.
openssl pkcs12 -export -legacy -inkey "$dir/key.pem" -in "$dir/cert.pem" \
  -out "$dir/id.p12" -passout pass:daybreak -name "$name"
security import "$dir/id.p12" -k ~/Library/Keychains/login.keychain-db -P daybreak \
  -T /usr/bin/codesign -T /usr/bin/security
echo "Added \"$name\". macOS lists it as not trusted; codesign uses it anyway."
