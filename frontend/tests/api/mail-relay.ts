import { createServer } from "node:http";

/**
 * Local capture relay for API tests: the webhook transport delivers here, so "sent" in the outbox
 * means a provider endpoint accepted the message (log-only transports never count as delivered).
 */
export async function startMailRelay() {
  const messages: { to: string; subject: string; text: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => { messages.push(JSON.parse(body)); res.writeHead(202); res.end(); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, messages, close: () => { server.closeAllConnections(); server.close(); } };
}
