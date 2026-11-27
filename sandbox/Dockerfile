# Specstar agent sandbox.
# The daemon mounts one directory: a git-less export of one commit, at /work.
# The default run uses --network none. It does not publish ports or mount the Docker socket.
# The image does not copy the target repository or the host home directory.
FROM debian:bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git python3 nodejs \
  && curl -fsSL https://opencode.ai/v2/install | bash \
  && ln -sf /root/.opencode/bin/opencode /usr/local/bin/opencode \
  && rm -rf /var/lib/apt/lists/* \
  && if ! command -v node >/dev/null 2>&1; then ln -s "$(command -v nodejs)" /usr/local/bin/node; fi

WORKDIR /work

# Overridden per container by `docker run -e SPECSTAR_SANDBOX_PORT=...`.
ENV SPECSTAR_SANDBOX_PORT=0
ENV PORT=0

# Default command is a no-op so `docker build` stays useful without a bind mount.
CMD ["sh", "-c", "printf '%s\\n' \"$SPECSTAR_SANDBOX_PORT\""]
