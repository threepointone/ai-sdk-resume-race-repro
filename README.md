# AI SDK `Chat.makeRequest` activeResponse race — minimal repro

A ~120-line Vite + React app that deterministically reproduces
[vercel/ai#15870](https://github.com/vercel/ai/issues/15870) (a.k.a. #11693,
#11024, #8477): `useChat` throwing

```
TypeError: Cannot read properties of undefined (reading 'state')
    at Chat.makeRequest (ai/dist/index.mjs)
```

No Cloudflare, no real model, no deploy — just `npm install && npm run dev`.

## Run it

```bash
npm install
npm run dev
# open http://localhost:5179
```

On load the page turns **red** within ~1.5s and shows the captured error.

## What's happening

`Chat.makeRequest` (the class behind `useChat`) has **no concurrency guard** —
every request shares a single mutable field, `this.activeResponse` — and its
`finally` finalizer reads it with a **bare, unguarded** access:

```js
} finally {
  this.onFinish?.call(this, {
    message: this.activeResponse.state.message,            // ← bare read
    // ...
    finishReason: this.activeResponse?.state.finishReason  // ← adjacent field IS guarded
  });
  this.activeResponse = void 0;                            // ← cleared here
}
```

When two `makeRequest` runs overlap:

1. Call A sets `this.activeResponse = A`, awaits its stream.
2. Call B sets `this.activeResponse = B`, awaits its stream.
3. Whichever finishes **first** runs `finally` → `this.activeResponse = undefined`.
4. The **second** to finish then reads `this.activeResponse.state.message` →
   `undefined.state` → throws.

The error is swallowed by an internal `try/catch` + `console.error`, so it never
reaches `window.onerror` or the hook's `onError` — this app patches
`console.error` to surface it.

## How this app forces the overlap

- **Client** (`src/App.tsx`): `useChat({ resume: true })` makes the SDK fire
  `resumeStream()` once on mount; a `useEffect` fires `sendMessage()` at the same
  time. Two `makeRequest` calls, one shared `activeResponse`.
- **Dev API** (`vite.config.ts`): a tiny Vite middleware that speaks the AI SDK
  UI-message-stream SSE format.
  - `GET /api/chat/:id/stream` (resume) → finishes **fast** (300/900ms).
  - `POST /api/chat` (submit) → finishes **slow** (1500ms).

  Because the streams finish at different times, the fast one clears
  `activeResponse` and the slow one's finalizer reads the cleared field. (The
  loser of *any* overlap throws — durations just need to differ.)

The two buttons trigger the other reported shapes on demand:
`resume + resume` (#15870) and `resume + sendMessage` (#11693).

### StrictMode variant

Swap the render in `src/main.tsx` to wrap `<App />` in `<StrictMode>` to see the
same crash from React's double-invoked mount effects (another commonly reported
trigger).

## The fix (upstream)

Make the finalizer **request-local**: capture the method-local `activeResponse`
and read *that* in `finally` instead of the shared `this.activeResponse`, so a
concurrent run can't clobber it. This also keeps `onFinish` firing with the
correct `message` (optional-chaining alone would pass `message: undefined`).
Open PRs: [#14260](https://github.com/vercel/ai/pull/14260),
[#14714](https://github.com/vercel/ai/pull/14714).

A consumer-side mitigation (serialize resumes; never start a new `resumeStream()`
while one is in flight) shipped in
[cloudflare/agents#1838](https://github.com/cloudflare/agents/pull/1838).

## Versions

Pinned to `ai@6.0.208` + `@ai-sdk/react@3.0.210`, but the bug is present from at
least `6.0.x` through `7.0.0-beta` (any version with `AbstractChat.makeRequest`).
