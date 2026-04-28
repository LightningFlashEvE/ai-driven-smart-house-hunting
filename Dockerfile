FROM node:22-bookworm

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

RUN mkdir -p /app/data

EXPOSE 3000

VOLUME ["/app/data"]

CMD ["npm", "start"]
