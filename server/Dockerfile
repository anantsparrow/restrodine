# Restrodine API and operator CLI. Build from the repo root: docker build -f server/Dockerfile .
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/api ./cmd/api \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/restrodine ./cmd/restrodine
# The print agent restaurants download from Devices > Printers.
RUN for t in windows/amd64/.exe darwin/arm64/ darwin/amd64/ linux/amd64/ linux/arm64/; do \
      os=${t%%/*}; rest=${t#*/}; arch=${rest%%/*}; ext=${rest#*/}; \
      CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags="-s -w" -o /agents/restrodine-print-$os-$arch$ext ./cmd/restrodine-print; \
    done

FROM alpine:3.22
RUN apk add --no-cache ca-certificates tzdata wget && adduser -D -u 10001 app && mkdir -p /data/media && chown -R app /data
COPY --from=build /out/api /out/restrodine /usr/local/bin/
COPY --from=build /agents/ /usr/local/share/restrodine/agents/
USER app
ENV API_ADDR=:8890 MEDIA_DIR=/data/media APP_ENV=production AGENT_DIR=/usr/local/share/restrodine/agents
EXPOSE 8890
HEALTHCHECK --interval=15s --timeout=3s --retries=4 CMD wget -qO- http://127.0.0.1:8890/healthz || exit 1
CMD ["api"]
