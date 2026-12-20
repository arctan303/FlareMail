FROM golang:1.26-alpine AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/flaremail-bridge ./cmd/flaremail-bridge

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata
WORKDIR /data
COPY --from=builder /out/flaremail-bridge /usr/local/bin/flaremail-bridge
EXPOSE 80 443 465 587 993
VOLUME ["/data"]
ENTRYPOINT ["/usr/local/bin/flaremail-bridge"]
