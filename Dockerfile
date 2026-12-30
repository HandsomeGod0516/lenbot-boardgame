FROM node:22-alpine
WORKDIR /app
COPY package.json room.js store.js server.js ./
COPY games ./games
COPY public ./public
ENV HOST=0.0.0.0 PORT=3000
USER node
EXPOSE 3000
CMD ["node", "server.js"]
