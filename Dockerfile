FROM node:20-alpine
WORKDIR /app
COPY server.js package.json points.json ./
COPY lib ./lib
COPY seed ./seed
COPY public ./public
ENV DATA_DIR=/data PORT=3000
USER node
EXPOSE 3000
CMD ["node", "server.js"]
