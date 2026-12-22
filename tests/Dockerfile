# The machine the tests run on: Chromium, a real OpenSSH server and the worker.
# `npm test` builds and starts it. The tag has to match the version of
# @playwright/test in package.json.
FROM mcr.microsoft.com/playwright:v1.63.0-noble

COPY tests/setup.sh /tmp/setup.sh
RUN bash /tmp/setup.sh --throwaway

WORKDIR /tapssh
COPY package.json package-lock.json ./
COPY patches patches
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/shared/package.json packages/shared/
COPY tests/package.json tests/
# `cpu-features` wants to compile C++ when it is installed, for which there is no
# compiler here. The result isn't used anyway: a patch replaces it.
RUN npm ci --no-audit --no-fund --ignore-scripts && npx patch-package

COPY . .
RUN npm run build

WORKDIR /tapssh/tests
ENTRYPOINT ["npx", "playwright", "test"]
