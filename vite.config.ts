import type { IncomingMessage, ServerResponse } from "node:http";
import react from "@vitejs/plugin-react";
import { defineConfig, type Connect, type Plugin } from "vite";

// ── Tiny dev API that speaks the AI SDK UI-message-stream wire format ────────
//
// The whole point of the repro is the CLIENT race in `Chat.makeRequest`, so the
// server is deliberately dumb: it just streams a fixed message over SSE. The
// only knob that matters is *how long* each stream stays open — the race needs
// two overlapping `makeRequest` runs to finish at DIFFERENT times so one clears
// the shared `this.activeResponse` before the other's `finally` reads it.

const SSE_HEADERS = {
  "content-type": "text/event-stream",
  "cache-control": "no-cache",
  connection: "keep-alive",
  // Required: DefaultChatTransport validates UI message chunks; this marks the
  // stream as the v1 UI-message-stream format.
  "x-vercel-ai-ui-message-stream": "v1",
  "x-accel-buffering": "no"
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function send(res: ServerResponse, chunk: unknown) {
  // UI-message-stream SSE framing: `data: <json>\n\n`, terminated by [DONE].
  res.write(`data: ${JSON.stringify(chunk)}\n\n`);
}

async function streamMessage(
  res: ServerResponse,
  { text, totalMs, label }: { text: string; totalMs: number; label: string }
) {
  res.writeHead(200, SSE_HEADERS);
  send(res, { type: "start" });
  send(res, { type: "text-start", id: "0" });
  send(res, { type: "text-delta", id: "0", delta: `[${label}] ` });
  const words = text.split(" ");
  const step = Math.max(1, Math.floor(totalMs / (words.length + 1)));
  for (const word of words) {
    await sleep(step);
    send(res, { type: "text-delta", id: "0", delta: `${word} ` });
  }
  send(res, { type: "text-end", id: "0" });
  send(res, { type: "finish" });
  res.write("data: [DONE]\n\n");
  res.end();
}

// Resume streams (GET) alternate 300ms / 900ms so two overlapping resumes
// always finish at different times. Submit streams (POST) are fixed at 1500ms
// (longer than any resume) so the submit's finalizer is always the one that
// runs last and reads the already-cleared activeResponse.
let resumeCount = 0;

function apiPlugin(): Plugin {
  return {
    name: "ai-sdk-race-dev-api",
    configureServer(server) {
      const handler: Connect.NextHandleFunction = async (
        req: IncomingMessage,
        res: ServerResponse,
        next
      ) => {
        const url = new URL(req.url ?? "/", "http://localhost");

        // Resume: GET /api/chat/:id/stream  → DefaultChatTransport.reconnectToStream
        if (
          req.method === "GET" &&
          /^\/api\/chat\/[^/]+\/stream$/.test(url.pathname)
        ) {
          const totalMs = resumeCount++ % 2 === 0 ? 300 : 900;
          await streamMessage(res, {
            label: `resume ${totalMs}ms`,
            text: "resumed stream finishes and clears the shared activeResponse",
            totalMs
          });
          return;
        }

        // Submit: POST /api/chat  → DefaultChatTransport.sendMessages
        if (req.method === "POST" && url.pathname === "/api/chat") {
          req.resume(); // drain the request body; we don't need it
          await streamMessage(res, {
            label: "submit 1500ms",
            text: "this slow answer outlives the resume so its finalizer reads a cleared activeResponse and throws",
            totalMs: 1500
          });
          return;
        }

        next();
      };

      server.middlewares.use(handler);
    }
  };
}

export default defineConfig({
  plugins: [react(), apiPlugin()],
  server: { port: 5179 }
});
