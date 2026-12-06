#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

TAG="${1:-observable:demo-local}"
VERSION="$(tr -d '[:space:]' < VERSION)"
VCS_REF="$(git rev-parse HEAD 2>/dev/null || echo unknown)"

if [[ -z "${GH_PKG_TOKEN:-}" ]]; then
  if command -v gh >/dev/null 2>&1; then
    GH_PKG_TOKEN="$(gh auth token 2>/dev/null || true)"
    export GH_PKG_TOKEN
  fi
fi

if [[ -z "${GH_PKG_TOKEN:-}" ]]; then
  echo "ERROR: GH_PKG_TOKEN is not set and 'gh auth token' returned empty." >&2
  echo "       Frontend build requires GitHub Packages read access for @ktjn/designed-* packages." >&2
  exit 1
fi

echo "Building single-container demo image: $TAG (version=$VERSION rev=$VCS_REF)"
docker buildx build \
  --platform linux/amd64 \
  --load \
  --file Dockerfile.demo \
  --secret id=gh_pkg_token,env=GH_PKG_TOKEN \
  --build-arg "VERSION=${VERSION}" \
  --build-arg "VCS_REF=${VCS_REF}" \
  --tag "$TAG" \
  .

IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$TAG")"
IMAGE_SIZE="$(docker image inspect --format '{{.Size}}' "$TAG")"
IMAGE_SIZE_GIB="$(awk -v s="$IMAGE_SIZE" 'BEGIN { printf "%.2f", s / (1024*1024*1024) }')"
echo "Built $TAG ($IMAGE_ID, ${IMAGE_SIZE_GIB} GiB uncompressed)"
