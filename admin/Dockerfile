FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
ARG API_ORIGIN=http://127.0.0.1:5001
ENV NEXT_TELEMETRY_DISABLED=1
RUN --mount=type=cache,target=/app/.next/cache test -n "$API_ORIGIN" && API_ORIGIN="$API_ORIGIN" npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ARG API_ORIGIN=http://127.0.0.1:5001
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 API_ORIGIN=$API_ORIGIN
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev
COPY --from=build --chown=node:node /app/.next .next
COPY --from=build /app/next.config.mjs /app/local-api.mjs ./
USER node
CMD ["npm", "run", "start"]
