FROM node:22-alpine

WORKDIR /app
COPY server.js seed.json ./
COPY public ./public

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data

# Datenbank (SQLite) liegt im Volume /data
VOLUME ["/data"]
EXPOSE 3000

USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
