FROM node:24.23.0-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build npm run db:generate
COPY extensions/cloud/package.json extensions/cloud/package-lock.json ./extensions/cloud/
RUN npm ci --ignore-scripts --prefix extensions/cloud
COPY src ./src
COPY public ./public
COPY extensions/cloud/*.js ./extensions/cloud/
COPY extensions/cloud/api ./extensions/cloud/api
COPY extensions/cloud/messages ./extensions/cloud/messages
COPY extensions/cloud/rate ./extensions/cloud/rate
COPY extensions/cloud/storage ./extensions/cloud/storage
COPY extensions/cloud/sql ./extensions/cloud/sql
COPY extensions/cloud/scripts ./extensions/cloud/scripts
COPY extensions/cloud/public ./extensions/cloud/public
RUN mkdir -p /app/storage && chown node:node /app/storage
ENV NODE_ENV=production PORT=3000 UPLOAD_ROOT=/app/storage
USER node
EXPOSE 3000
CMD ["node", "extensions/cloud/server.js"]
