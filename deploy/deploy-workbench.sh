#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 || ! "$2" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]]; then
  printf 'Usage: bash deploy/deploy-workbench.sh <admin SSH target> <HTTPS hostname>\n' >&2
  exit 2
fi
target=$1
hostname=$2
repository=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$repository"
git fetch origin main
commit=$(git rev-parse --verify FETCH_HEAD^{commit})
verified_run=$(gh run list --repo lumingtao/muchen-label-print --workflow verify.yml \
  --branch main --event push --commit "$commit" --status success --limit 1 \
  --json databaseId --jq '.[0].databaseId // empty')
if [[ -z "$verified_run" ]]; then
  printf 'GitHub verification has not passed for %s\n' "$commit" >&2
  exit 1
fi

umask 077
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/source"
git archive "$commit" | tar -x -C "$stage/source"
(
  cd "$stage/source"
  npm ci
  npm run build
  cd dist
  zip -q "$stage/dist.zip" index.html assets/* .vite/license.md
)

printf 'Publishing verified commit %s to %s\n' "$commit" "$hostname"
ssh -T -o StrictHostKeyChecking=yes -- "$target" \
  "sudo -n /usr/local/libexec/muchen-label-print-publish $commit $hostname" < "$stage/dist.zip"
