# syntax=docker/dockerfile:1

FROM node:24-alpine AS builder

WORKDIR /app

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/index.html frontend/vite.config.js frontend/tailwind.config.js frontend/postcss.config.js ./
COPY frontend/src ./src

RUN npm run build


FROM nginx:1.27-alpine AS runtime

RUN rm -rf /usr/share/nginx/html/* /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
COPY deploy/nginx/nginx.conf /etc/nginx/nginx.conf
COPY deploy/nginx/snippets /etc/nginx/snippets
COPY deploy/nginx/templates /etc/nginx/bizledger-templates
COPY deploy/nginx/25-bizledger-select-mode.sh /docker-entrypoint.d/25-bizledger-select-mode.sh
RUN sed -i 's/\r$//' /docker-entrypoint.d/25-bizledger-select-mode.sh /etc/nginx/nginx.conf /etc/nginx/snippets/*.conf /etc/nginx/bizledger-templates/*.template \
    && chmod 0755 /docker-entrypoint.d/25-bizledger-select-mode.sh

EXPOSE 80 443
