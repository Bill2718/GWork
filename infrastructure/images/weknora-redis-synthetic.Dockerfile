# Synthetic WeKnora POC only. Keep the official Redis source image unchanged.
FROM redis:7.4.12-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe

ARG TARGETARCH

RUN set -eu; \
    case "$TARGETARCH" in \
      arm64) \
        alpine_arch=aarch64; \
        zlib_sha256=279972bab4f817182d9617984880bc29471f1d3016f92265be10d71e6f95ca74; \
        libcrypto_sha256=36392036421de3d71fc815ed771e9c2291bc45c7a336e9651e9dd87d408dee99; \
        libssl_sha256=7c8f76f087ef0cd74c15c1f64d575fd4e28e05c5db3a6343859b9d098676cb2d ;; \
      amd64) \
        alpine_arch=x86_64; \
        zlib_sha256=a271d6491037f7037010ac98b40f7d2b81c733f425b20294ee771b6ed7571038; \
        libcrypto_sha256=931ac2f8cd696a47221b6317f650eb5e0ed5bf8f04d34ae7b9573027801d3544; \
        libssl_sha256=678f241a05f34858762790eac31599def62e3963702d13c62b0aa4720681fea1 ;; \
      *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    zlib_file="/tmp/zlib-1.4-r0.apk"; \
    libcrypto_file="/tmp/libcrypto3-3.5.9-r2.apk"; \
    libssl_file="/tmp/libssl3-3.5.9-r2.apk"; \
    wget -q -O "$zlib_file" "https://dl-cdn.alpinelinux.org/alpine/v3.22/main/${alpine_arch}/zlib-1.4-r0.apk"; \
    wget -q -O "$libcrypto_file" "https://dl-cdn.alpinelinux.org/alpine/v3.22/main/${alpine_arch}/libcrypto3-3.5.9-r2.apk"; \
    wget -q -O "$libssl_file" "https://dl-cdn.alpinelinux.org/alpine/v3.22/main/${alpine_arch}/libssl3-3.5.9-r2.apk"; \
    echo "$zlib_sha256  $zlib_file" | sha256sum -c -; \
    echo "$libcrypto_sha256  $libcrypto_file" | sha256sum -c -; \
    echo "$libssl_sha256  $libssl_file" | sha256sum -c -; \
    apk verify "$zlib_file" "$libcrypto_file" "$libssl_file"; \
    apk add --no-network "$zlib_file" "$libcrypto_file" "$libssl_file"; \
    apk info -e zlib=1.4-r0 libcrypto3=3.5.9-r2 libssl3=3.5.9-r2; \
    rm "$zlib_file" "$libcrypto_file" "$libssl_file"
