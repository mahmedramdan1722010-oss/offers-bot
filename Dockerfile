FROM node:22-slim
WORKDIR /app
COPY package.json ./
COPY server.js data.json ./
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "server.js"]
