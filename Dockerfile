FROM node:22-slim AS base
ENV COREPACK_HOME=/usr/local/share/corepack \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# The corepack bundled with Node 22 may not know pnpm's newer signing keys.
RUN npm install -g corepack@latest && corepack enable && corepack prepare pnpm@12.26.0 --activate \
    && chmod -R a+rX "$COREPACK_HOME"
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM base AS run
ENV NODE_ENV=production
RUN pnpm install --frozen-lockfile --prod
COPY src ./src
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8080
CMD ["pnpm", "start"]
