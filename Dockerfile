FROM node:22-alpine

WORKDIR /app

# Copy app source (zero external npm dependencies required)
COPY package.json ./
COPY server ./server
COPY public ./public

# Pre-create data directory for broker config & daily scrip master cache
RUN mkdir -p /app/data && chown -R node:node /app/data

# Run as non-root user for security
USER node

ENV NODE_ENV=production
ENV PORT=4000
ENV DATA_PROVIDER=yahoo

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/api/health || exit 1

CMD ["node", "server/index.js"]
