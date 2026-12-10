# Bot WhatsApp — image avec Chromium système (pas de téléchargement Puppeteer).
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    TZ=Europe/Paris \
    PUPPETEER_SKIP_DOWNLOAD=true \
    CHROME_PATH=/usr/bin/chromium \
    TOKENS_DIR=/app/tokens \
    PORT=3000

RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium fonts-noto-color-emoji tzdata ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund
COPY index.js ./

# Session WhatsApp + correspondances d'envoi : À MONTER SUR UN VOLUME.
VOLUME ["/app/tokens"]
EXPOSE 3000
CMD ["node", "index.js"]
