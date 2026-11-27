import { connect, createServer, type Server, type Socket } from "node:net";

/**
 * CONNECT proxy that allows only the configured hosts on port 443.
 * Containers with network = "egress" use this as HTTPS_PROXY.
 */
export async function startEgressProxy(hosts: string[]): Promise<{ port: number; close: () => Promise<void> }> {
  const allow = new Set(hosts.map((host) => host.toLowerCase()));
  const server = createServer((socket) => handle(socket, allow));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "0.0.0.0", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    close: () => closeServer(server),
  };
}

function handle(socket: Socket, allow: Set<string>): void {
  let buffer = Buffer.alloc(0);
  const onData = (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    const end = buffer.indexOf("\r\n\r\n");
    if (end < 0) {
      if (buffer.length > 8192) socket.destroy();
      return;
    }
    socket.off("data", onData);
    const header = buffer.subarray(0, end).toString("utf8");
    const request = header.split("\r\n")[0] ?? "";
    const match = /^CONNECT\s+([^:\s]+):(\d+)\s+HTTP\/1\.[01]$/i.exec(request);
    const host = match?.[1]?.toLowerCase() ?? "";
    if (!match || match[2] !== "443" || !allow.has(host)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      return;
    }
    const rest = buffer.subarray(end + 4);
    const upstream = connect(443, host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (rest.length) upstream.write(rest);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  };
  socket.on("data", onData);
  socket.on("error", () => socket.destroy());
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
