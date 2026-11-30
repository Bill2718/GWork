FROM node:24.22.3-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4

WORKDIR /app
RUN npm install --global pnpm@10.34.9
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/harness-adapter/package.json packages/harness-adapter/
RUN pnpm install --frozen-lockfile
COPY packages/harness-adapter/ packages/harness-adapter/
COPY profiles/cloud/sdk-poc.patch.yml profiles/cloud/
RUN pnpm --filter @gwork/harness-adapter build \
    && CI=true pnpm install --prod --frozen-lockfile \
    && node -e 'for (const path of ["/usr/local/lib/node_modules/pnpm", "/usr/local/lib/node_modules/npm", "/usr/local/lib/node_modules/corepack", "/usr/local/bin/pnpm", "/usr/local/bin/pnpx", "/usr/local/bin/npm", "/usr/local/bin/npx", "/usr/local/bin/corepack", "/usr/local/bin/yarn", "/usr/local/bin/yarnpkg"]) { try { require("node:fs").rmSync(path, { recursive: true, force: true }); } catch (error) { if (error.code !== "ENOENT") throw error; } }'

COPY infrastructure/images/verify-dsh-smoke.mjs infrastructure/images/
USER node
CMD ["sh", "-c", "node infrastructure/images/verify-dsh-smoke.mjs && exec node --test --test-reporter=spec packages/harness-adapter/test/sdk.test.mjs"]
