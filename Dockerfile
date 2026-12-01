# Build stage: type-check, bundle the game, the admin portal and the race simulation.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Playwright is only for the local test tools.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN npm ci
COPY . .
RUN npm run build

# Runtime stage: Node runs server/*.ts directly (built-in type stripping) and needs only
# the production npm packages (the Postgres client).
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8787 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY scripts ./scripts
USER node
EXPOSE 8787
CMD ["node", "server/index.ts"]
