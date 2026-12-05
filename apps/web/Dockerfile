# Restrodine web (Next.js standalone). Build from the repo root: docker build -f apps/web/Dockerfile .
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /app
COPY apps/web/package.json apps/web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY apps/web/ ./
# Middleware reads these; pass them at build time too so they are present wherever Next inlines env.
ARG APP_HOSTS
ARG API_INTERNAL_URL=http://api:8890
ENV APP_HOSTS=$APP_HOSTS API_INTERNAL_URL=$API_INTERNAL_URL NEXT_TELEMETRY_DISABLED=1 STANDALONE=1
RUN pnpm build

FROM node:22-alpine
WORKDIR /app
RUN adduser -D -u 10001 app
ENV NODE_ENV=production PORT=3400 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=app /app/.next/standalone ./
COPY --from=build --chown=app /app/.next/static ./.next/static
COPY --from=build --chown=app /app/public ./public
USER app
EXPOSE 3400
HEALTHCHECK --interval=15s --timeout=3s --retries=4 CMD wget -qO- http://127.0.0.1:3400/icon.svg >/dev/null || exit 1
CMD ["node", "server.js"]
