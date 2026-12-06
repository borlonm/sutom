# Debian (glibc) rather than Alpine: better-sqlite3 ships prebuilt binaries for linux/arm64 + glibc,
# so nothing is compiled natively, neither in GitHub Actions nor on the Raspberry Pi.

# --- Build ---
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# Word lists (browser and server), then compile the game and the server
RUN node utils/nettoyage.js && npm run build

# --- Runtime ---
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    SUTOM_PORT=4200 \
    SUTOM_BDD=/data/sutom.db
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public
COPY --from=build /app/ts ./ts
COPY --from=build /app/data/motsNettoyes.txt ./data/motsNettoyes.txt
COPY --from=build /app/data/motsEntrainement.txt ./data/motsEntrainement.txt

# The SQLite database lives in /data (a volume), apart from the word lists shipped in /app/data.
# The non-root user "node" (uid 1000) is the only one that can write there.
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node

EXPOSE 4200
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.SUTOM_PORT + '/').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

# node directly (not npm) so it receives SIGTERM and closes the database cleanly
CMD ["node", "dist/serveur/server.js"]
