# Seetiyo addon server. On start it waits for the database, applies migrations, then
# serves the API with its built-in scheduler. See README.md ("Self-hosting with Docker").
FROM node:26-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY src ./src
COPY drizzle ./drizzle
COPY public ./public
COPY scripts/migrate.mjs ./scripts/
COPY scripts/lib ./scripts/lib

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
