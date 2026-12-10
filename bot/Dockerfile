# Bot WhatsApp — Baileys (WebSocket) : pas de navigateur, image légère.
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    TZ=Europe/Paris \
    TOKENS_DIR=/app/tokens \
    PORT=3000

RUN apt-get update \
    && apt-get install -y --no-install-recommends tzdata ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY index.js ./

# Session WhatsApp + correspondances d'envoi : À MONTER SUR UN VOLUME.
VOLUME ["/app/tokens"]
EXPOSE 3000
CMD ["node", "index.js"]
