FROM node:24.23.0-bookworm-slim

WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build npm run db:generate
COPY src ./src
COPY public ./public
RUN mkdir -p /app/storage && chown node:node /app/storage

ENV NODE_ENV=production
ENV PORT=3000
ENV UPLOAD_ROOT=/app/storage
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
