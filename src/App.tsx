import { useEffect, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";

const transport = new DefaultChatTransport({ api: "/api/chat" });

const RACE_PATTERN = /reading 'state'|Cannot read properties of undefined/;

function messageText(message: { parts: Array<{ type: string }> }): string {
  return message.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("");
}

export function App() {
  const [captured, setCaptured] = useState<string[]>([]);

  // Capture the handled TypeError the SDK logs from makeRequest's finally block.
  // It's swallowed by an internal try/catch + console.error, so it never reaches
  // window.onerror or the hook's onError — we have to watch console.error.
  useEffect(() => {
    const original = console.error;
    console.error = (...args: unknown[]) => {
      const text = args
        .map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a)))
        .join(" ");
      if (RACE_PATTERN.test(text)) {
        setCaptured((prev) => [...prev, text]);
      }
      original(...args);
    };
    return () => {
      console.error = original;
    };
  }, []);

  const { messages, status, sendMessage, resumeStream } = useChat({
    id: "resume-race-repro",
    // The SDK fires resumeStream() once on mount when this is true.
    resume: true,
    transport,
    onError: (error) =>
      setCaptured((prev) => [...prev, `onError: ${error.message}`])
  });

  // Auto-repro on page load: overlap the mount-time resume (resume: true) with
  // a submit. Both call Chat.makeRequest, which share this.activeResponse. The
  // fast resume (300ms) clears it; the slow submit (1500ms) then reads the
  // cleared field in its finally block → TypeError.
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    void sendMessage({ text: "trigger the overlap" });
  }, [sendMessage]);

  const hit = captured.length > 0;

  return (
    <main
      style={{
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
        maxWidth: 820,
        margin: "40px auto",
        padding: "0 16px",
        lineHeight: 1.5
      }}
    >
      <h1 style={{ fontSize: 20 }}>
        Vercel AI SDK — <code>Chat.makeRequest</code> activeResponse race
      </h1>
      <p style={{ color: "#555" }}>
        Reproduces{" "}
        <a href="https://github.com/vercel/ai/issues/15870">vercel/ai#15870</a>:
        two overlapping <code>makeRequest</code> runs race on the shared{" "}
        <code>this.activeResponse</code>; the first to finish clears it, the
        second&rsquo;s <code>finally</code> reads{" "}
        <code>this.activeResponse.state.message</code> (unguarded) and throws.
      </p>

      <div
        data-testid="verdict"
        style={{
          padding: 16,
          borderRadius: 8,
          border: `2px solid ${hit ? "#c0392b" : "#bbb"}`,
          background: hit ? "#fdecea" : "#f6f6f6",
          color: hit ? "#7b241c" : "#333",
          fontWeight: 700
        }}
      >
        {hit
          ? `REPRODUCED — caught ${captured.length} "${"Cannot read properties of undefined (reading 'state')"}" error(s)`
          : "Waiting… the slow submit stream settles ~1.5s after load; the error appears then."}
      </div>

      {hit && (
        <pre
          data-testid="errors"
          style={{
            marginTop: 12,
            padding: 12,
            background: "#1e1e1e",
            color: "#f8c0c0",
            borderRadius: 8,
            overflowX: "auto",
            whiteSpace: "pre-wrap"
          }}
        >
          {captured.join("\n")}
        </pre>
      )}

      <p style={{ marginTop: 24 }}>
        Status: <strong>{status}</strong> · Trigger more overlaps:
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={() => {
            // Two overlapping RESUME streams — the exact #15870 shape.
            void resumeStream();
            void resumeStream();
          }}
        >
          resume + resume (#15870)
        </button>
        <button
          type="button"
          onClick={() => {
            // resume + submit overlap — the #11693 shape.
            void resumeStream();
            void sendMessage({ text: "overlap again" });
          }}
        >
          resume + sendMessage (#11693)
        </button>
      </div>

      <h2 style={{ fontSize: 16, marginTop: 28 }}>Messages</h2>
      <ul>
        {messages.map((m) => (
          <li key={m.id}>
            <strong>{m.role}:</strong> {messageText(m)}
          </li>
        ))}
      </ul>
    </main>
  );
}
