# Synthetic WeKnora POC only. Keep the official Redis source image unchanged.
FROM redis:7.4.12-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe

ARG TARGETARCH

RUN set -eu; \
    case "$TARGETARCH" in \
      arm64) alpine_arch=aarch64; zlib_sha256=279972bab4f817182d9617984880bc29471f1d3016f92265be10d71e6f95ca74 ;; \
      amd64) alpine_arch=x86_64; zlib_sha256=a271d6491037f7037010ac98b40f7d2b81c733f425b20294ee771b6ed7571038 ;; \
      *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    apk_file="/tmp/zlib-1.4-r0.apk"; \
    wget -q -O "$apk_file" "https://dl-cdn.alpinelinux.org/alpine/v3.22/main/${alpine_arch}/zlib-1.4-r0.apk"; \
    echo "$zlib_sha256  $apk_file" | sha256sum -c -; \
    apk verify "$apk_file"; \
    apk add --no-network "$apk_file"; \
    apk info -e zlib=1.4-r0; \
    rm "$apk_file"
