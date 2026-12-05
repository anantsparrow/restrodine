# Restrodine API and operator CLI. Build from the repo root: docker build -f server/Dockerfile .
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/api ./cmd/api \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/restrodine ./cmd/restrodine

FROM alpine:3.22
RUN apk add --no-cache ca-certificates tzdata wget && adduser -D -u 10001 app && mkdir -p /data/media && chown -R app /data
COPY --from=build /out/ /usr/local/bin/
USER app
ENV API_ADDR=:8890 MEDIA_DIR=/data/media APP_ENV=production
EXPOSE 8890
HEALTHCHECK --interval=15s --timeout=3s --retries=4 CMD wget -qO- http://127.0.0.1:8890/healthz || exit 1
CMD ["api"]
