FROM node:22-alpine
WORKDIR /app
RUN npm install -g tsx@4
COPY fault-server.ts ./fault-server.ts
COPY checkout-service/server.ts ./checkout-service/server.ts
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=5s --retries=10 --start-period=5s CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["tsx", "checkout-service/server.ts"]
