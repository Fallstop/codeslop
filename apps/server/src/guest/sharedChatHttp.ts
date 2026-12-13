import { CHAT_SHARE_ROUTE } from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { CHAT_PAGE_CSP } from "./chatExportPage.ts";
import { ChatShareService } from "./ChatShareService.ts";

const headers = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow, noarchive",
};

// Keep the capability out of request URLs, referrers, cookies and the application runtime.
const script = `(async()=>{
  const notice=document.getElementById('notice');
  try {
    if(!location.hash) throw Error();
    const response=await fetch(location.pathname,{method:'POST',headers:{authorization:'Bearer '+location.hash.slice(1)},credentials:'omit',cache:'no-store',redirect:'error'});
    if(!response.ok) throw Error();
    const frame=document.createElement('iframe');
    frame.setAttribute('sandbox','allow-popups allow-popups-to-escape-sandbox');
    frame.title='Shared chat';
    frame.srcdoc=await response.text();
    notice.replaceWith(frame);
  } catch {
    notice.textContent='This chat is unavailable. The link may have expired or been revoked.';
  }
})();`;
const viewer = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Shared chat · codeslop</title>
<style>:root{color-scheme:light dark}body{margin:0;font:16px/1.6 system-ui}iframe{display:block;border:0;width:100%;height:100dvh}main{max-width:26em;margin:20vh auto;padding:24px}</style></head>
<body><main id="notice">Opening shared chat…<noscript>Enable JavaScript to open this link.</noscript></main>
<script>${script}</script></body></html>`;

const open = HttpRouter.add(
  "GET",
  CHAT_SHARE_ROUTE,
  Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    const hash = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(script))
      .pipe(Effect.orDie);
    return HttpServerResponse.text(viewer, {
      contentType: "text/html; charset=utf-8",
      headers: {
        ...headers,
        "content-security-policy": `${CHAT_PAGE_CSP}; frame-ancestors 'none'; script-src 'sha256-${Buffer.from(hash).toString("base64")}'; frame-src 'self'; connect-src 'self'`,
      },
    });
  }),
);

const snapshot = HttpRouter.add(
  "POST",
  CHAT_SHARE_ROUTE,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const authorization = request.headers.authorization;
    const chats = yield* ChatShareService;
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    return yield* chats.read(token).pipe(
      Effect.map((html) =>
        HttpServerResponse.uint8Array(html, {
          contentType: "text/html; charset=utf-8",
          headers: {
            ...headers,
            "content-security-policy": `${CHAT_PAGE_CSP}; sandbox; frame-ancestors 'none'`,
          },
        }),
      ),
      Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 404, headers })),
    );
  }),
);

export const layer = Layer.merge(open, snapshot);
