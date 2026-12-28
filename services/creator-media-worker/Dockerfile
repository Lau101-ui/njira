FROM node:22-bookworm-slim
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg poppler-utils ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm install --no-save prisma@6.19.3
COPY prisma ./prisma
RUN npx prisma generate && npm prune --omit=dev
COPY services/creator-media-worker ./services/creator-media-worker
USER node
CMD ["node", "services/creator-media-worker/worker.mjs"]
