FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js points.json ./
COPY lib ./lib
COPY scripts ./scripts
COPY seed ./seed
COPY public ./public
# /data belongs to the app user, so a new Docker volume is writable
RUN mkdir -p /data && chown node:node /data
ENV DATA_DIR=/data PORT=3000
USER node
EXPOSE 3000
CMD ["node", "server.js"]
