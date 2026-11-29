FROM node:24-bookworm-slim

WORKDIR /app

RUN npm install -g pnpm@11.28.5

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile --ignore-scripts \
    && pnpm rebuild esbuild

# Keep only runtime source; the frontend is served by Cloudflare.
COPY server ./server
COPY shared ./shared
COPY netlify ./netlify
COPY tsconfig.json tsconfig.server.json ./

ENV NODE_ENV=production
ENV PORT=10000

EXPOSE 10000

CMD ["node", "node_modules/tsx/dist/cli.mjs", "server/cloud-server.ts"]
