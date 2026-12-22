#!/bin/bash
# Runs the tests in a container, so that they never touch your computer. Needs
# Docker. Arguments go to Playwright: npm test -- app/editor -g "unsaved"
set -euo pipefail
cd "$(dirname "$0")/.."

docker build --tag tapssh-tests --file tests/Dockerfile .
mkdir -p tests/results
exec docker run --rm --init --ipc=host \
  --add-host testbox:127.0.0.1 \
  --tmpfs /full-disk:size=64k,mode=1777 \
  --volume "$PWD/tests/results:/tapssh/tests/results" \
  --env CI \
  tapssh-tests "$@"
