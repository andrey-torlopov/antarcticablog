FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS deps
ENV ASTRO_TELEMETRY_DISABLED=1 TZ=UTC
WORKDIR /workspace
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
ENV PATH=/workspace/node_modules/.bin:$PATH
WORKDIR /workspace/app

FROM deps AS tools
RUN apk add --no-cache python3
COPY . .
CMD ["npm","test"]

FROM deps AS dev
COPY . .
EXPOSE 4321
CMD ["npm","run","dev"]

FROM deps AS build
ARG PUBLIC_SITE_URL=""
ARG PUBLIC_CORRECTIONS_URL=""
ARG PUBLIC_ACCOUNTS="0"
ARG ATLAS_MODE="preview"
ENV PUBLIC_SITE_URL=$PUBLIC_SITE_URL PUBLIC_CORRECTIONS_URL=$PUBLIC_CORRECTIONS_URL PUBLIC_ACCOUNTS=$PUBLIC_ACCOUNTS ATLAS_MODE=$ATLAS_MODE
COPY . .
RUN --network=none npm run build

FROM mcr.microsoft.com/playwright:v1.57.0-noble@sha256:3bed4b1a12f2338642f3d8cba28e291deef3c66bd4a964bbeb3e57bbff511dbd AS e2e
WORKDIR /workspace/app
COPY --from=deps /workspace/node_modules/playwright-core /workspace/node_modules/playwright-core
COPY tests ./tests
CMD ["node","tests/acceptance.mjs"]

FROM caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d AS web
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /workspace/app/dist /srv/atlas
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=3s CMD wget -q -O /dev/null http://127.0.0.1:8080/data/manifest.json || exit 1
CMD ["caddy","run","--config","/etc/caddy/Caddyfile","--adapter","caddyfile"]
