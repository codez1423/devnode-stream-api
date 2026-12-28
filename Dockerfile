FROM node:20-alpine
WORKDIR /app
COPY server.mjs ./
COPY public ./public
EXPOSE 7860
CMD ["node", "server.mjs"]
