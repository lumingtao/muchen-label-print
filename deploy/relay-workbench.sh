#!/bin/bash
set -euo pipefail
umask 077

state_dir=$(cd "$(dirname "$0")" && pwd)
repo=lumingtao/muchen-label-print
gh=${LABEL_GH:-gh}
node=${LABEL_NODE:-node}
target=${LABEL_SSH_TARGET:?Missing deployment target}

main_commit() {
  "$gh" api "repos/$repo/branches/main" --jq .commit.sha
}

commit=$(main_commit)
[[ "$commit" =~ ^[0-9a-f]{40}$ ]]
if [[ -f "$state_dir/published" ]] && [[ "$(cat "$state_dir/published")" == "$commit" ]]; then
  exit 0
fi
run=$("$gh" run list --repo "$repo" --workflow verify.yml --branch main --event push \
  --commit "$commit" --status success --limit 1 --json databaseId --jq '.[0].databaseId // empty')
if [[ -z "$run" ]]; then exit 0; fi

temporary=$(mktemp -d "$state_dir/.transfer.XXXXXXXX")
trap 'rm -rf "$temporary"' EXIT
"$gh" run download "$run" --repo "$repo" --name "workbench-$commit" --dir "$temporary"
LABEL_ARTIFACT_KEY=$(cat "$state_dir/artifact-key") \
  "$node" "$state_dir/release-archive.mjs" decrypt "$commit" "$temporary/dist.enc" "$temporary/dist.zip"
if [[ "$commit" != "$(main_commit)" ]]; then exit 0; fi

ssh -i "$state_dir/deploy-key" -o IdentitiesOnly=yes -o BatchMode=yes \
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=\"$state_dir/known_hosts\"" \
  -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
  -- "$target" "deploy $commit" < "$temporary/dist.zip"
printf '%s\n' "$commit" > "$temporary/published"
mv "$temporary/published" "$state_dir/published"
