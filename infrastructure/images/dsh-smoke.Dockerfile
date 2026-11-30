FROM node:24.14.1-bookworm-slim@sha256:b506e7321f176aae77317f99d67a24b272c1f09f1d10f1761f2773447d8da26c

WORKDIR /app
RUN npm install --global pnpm@10.33.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/harness-adapter/package.json packages/harness-adapter/
RUN pnpm install --frozen-lockfile
COPY packages/harness-adapter/ packages/harness-adapter/
COPY profiles/cloud/sdk-poc.patch.yml profiles/cloud/
RUN pnpm --filter @gwork/harness-adapter build

USER node
CMD ["node", "--test", "--test-reporter=spec", "packages/harness-adapter/test/sdk.test.mjs"]
