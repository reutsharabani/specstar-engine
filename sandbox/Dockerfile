# Specstar agent sandbox.
# The daemon mounts exactly one directory: the agent's blind git clone at /work.
# It injects a unique SPECSTAR_SANDBOX_PORT and publishes that same port.
# The image does not copy the target repository, the host home directory, or the Docker socket.
FROM debian:bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git python3 nodejs \
  && rm -rf /var/lib/apt/lists/* \
  && if ! command -v node >/dev/null 2>&1; then ln -s "$(command -v nodejs)" /usr/local/bin/node; fi

WORKDIR /work

# Overridden per container by `docker run -e SPECSTAR_SANDBOX_PORT=...`.
ENV SPECSTAR_SANDBOX_PORT=0
ENV PORT=0

# Default command is a no-op so `docker build` stays useful without a bind mount.
CMD ["sh", "-c", "printf '%s\\n' \"$SPECSTAR_SANDBOX_PORT\""]
