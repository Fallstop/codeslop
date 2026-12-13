import type { ChatAttachment } from "@t3tools/contracts";
import { classifyMarkdownImageSource } from "@t3tools/shared/markdownLinks";
import { chatMarkdownImageSource, parseChatMarkdown } from "@t3tools/shared/markdownPipeline";

import { MAX_MARKDOWN_LENGTH, type ChatEntry } from "./chatExport.ts";

export type ChatMediaSource =
  | { readonly type: "attachment"; readonly file: ChatAttachment }
  | { readonly type: "embed"; readonly path: string | null; readonly alt: string };

const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export const CHAT_PAGE_CSP =
  "default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const STYLE = `
:root{color-scheme:light dark;--paper:#fff;--ink:#222327;--muted:#666b72;--line:#e3e5e8;--well:#f5f6f7;--accent:#146754;--tint:#eff8f5}
@media(prefers-color-scheme:dark){:root{--paper:#18191b;--ink:#ebecee;--muted:#a3a7af;--line:#35373d;--well:#222428;--accent:#79d9b5;--tint:#1b302a}}
*{box-sizing:border-box}
body{margin:0;color:var(--ink);background:var(--paper);font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{max-width:780px;margin:auto;padding:clamp(16px,5vw,40px)}
header,footer,.byline,summary{display:flex;gap:10px;align-items:center}
header,footer{color:var(--muted);font-size:13px;border-bottom:1px solid var(--line);padding-bottom:14px}
header b{font:600 15px ui-monospace,monospace;letter-spacing:-.05em;color:var(--ink)}
header span:last-child,time{margin-left:auto;font-size:12px;color:var(--muted)}
h1,h2,h3,h4,h5,h6{line-height:1.3;letter-spacing:-.025em;margin:1.1em 0 .5em}
h1{font-size:clamp(24px,4vw,32px);margin:26px 0 30px}
article{margin:24px 0}
article h1,article h2{font-size:1.23em}
article h3,article h4{font-size:1.06em}
.byline,summary{font-size:13px;font-weight:600;line-height:1.4;margin-bottom:9px}
.byline:before{content:"";width:8px;height:8px;border-radius:50%;background:var(--accent);flex-shrink:0}
time{font-weight:400;text-align:right}
.prompt,.guest,.task{padding:15px 18px;border-radius:16px;background:var(--well)}
.prompt{margin-left:5%;background:var(--tint)}
.prompt .byline{color:var(--accent)}
.prompt .byline:before{display:none}
.plain{white-space:pre-wrap}
p,ul,ol,blockquote,pre,table{margin:.72em 0}
.content>:first-child{margin-top:0}.content>:last-child{margin-bottom:0}
code,pre{font: .91em/1.55 ui-monospace,SFMono-Regular,Consolas,monospace}
code{background:var(--well);border-radius:4px;padding:.12em .3em}
pre{padding:14px 16px;white-space:pre;overflow:auto;border-radius:10px;background:var(--well);border:1px solid var(--line)}
pre code{padding:0;font-size:inherit}
ul,ol{padding-left:1.4em}li+li{margin-top:.25em}
blockquote{border-left:3px solid var(--line);padding-left:14px;color:var(--muted)}
a{color:var(--accent);text-underline-offset:3px}
hr{border:0;border-top:1px solid var(--line)}
table{display:block;max-width:100%;overflow:auto;border-collapse:collapse;font-size:.9em}
th,td{border:1px solid var(--line);padding:5px 10px;text-align:left}
th{background:var(--well)}
details{margin:18px 0;border:1px solid var(--line);border-radius:12px;padding:14px 16px}
summary{cursor:pointer;margin:0}
summary:before{content:"›";font-size:18px;line-height:1;color:var(--muted)}
details[open]>summary:before{transform:rotate(90deg)}
summary small{color:var(--muted);font-weight:400;margin-left:auto}
details h4{color:var(--muted);font-size:12px;letter-spacing:.02em}
details article{margin:14px 0}
img,video,audio{display:block;max-width:100%;max-height:80vh;margin:12px 0;border-radius:8px}
.file{display:inline-block;font-size:13px;color:var(--muted);border:1px solid var(--line);padding:4px 9px;margin:4px 6px 0 0;border-radius:7px}
footer{border:0;border-top:1px solid var(--line);margin-top:34px;padding-top:16px}
@media(max-width:500px){body{font-size:15px}.prompt{margin-left:0}details{padding:12px}header span:last-child{display:none}}
@media print{body{font-size:11pt}pre,code{white-space:pre-wrap}img,video,pre,tr{break-inside:avoid}summary{break-after:avoid}details::details-content{content-visibility:visible}}
`;

const TAGS = new Set([
  "p",
  "em",
  "strong",
  "b",
  "i",
  "s",
  "del",
  "ul",
  "ol",
  "li",
  "pre",
  "code",
  "blockquote",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "sup",
  "sub",
  "kbd",
  "mark",
  "details",
  "summary",
]);

type ChatNode = ReturnType<typeof parseChatMarkdown>["children"][number];
type Part = string | ChatMediaSource;

function markdown(text: string, out: Array<Part>, workspaceRoot: string | null) {
  const visit = (node: ChatNode, depth: number) => {
    if (node.type === "text") {
      out.push(escape(node.value));
      return;
    }
    if (node.type !== "element" || depth > 100) return;
    const { tagName: tag, properties } = node;
    if (tag === "img") {
      const source = classifyMarkdownImageSource(
        chatMarkdownImageSource(properties)?.classifiedSrc,
        workspaceRoot,
      );
      out.push({
        type: "embed",
        path: source._tag === "WorkspaceFile" ? source.path : null,
        alt: typeof properties.alt === "string" ? properties.alt : "",
      });
      return;
    }
    if (tag === "br" || tag === "hr") {
      out.push(`<${tag}>`);
      return;
    }
    if (tag === "input" && properties.type === "checkbox") {
      out.push(properties.checked ? "☑ " : "☐ ");
      return;
    }
    // Rebuild elements without authored attributes. Only an explicit click may leave the page.
    const href = properties.href;
    const link =
      tag === "a" && typeof href === "string" && /^https?:\/\//i.test(href) && URL.canParse(href);
    if (link) out.push(`<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">`);
    else if (TAGS.has(tag)) out.push(`<${tag}>`);
    for (const child of node.children) visit(child, depth + 1);
    if (link) out.push("</a>");
    else if (TAGS.has(tag)) out.push(`</${tag}>`);
  };
  if (text.length > MAX_MARKDOWN_LENGTH) {
    out.push(`<div class="plain">${escape(text)}</div>`);
    return;
  }
  for (const node of parseChatMarkdown(text).children) visit(node, 0);
}

export function chatPageParts(
  title: string,
  entries: ReadonlyArray<ChatEntry>,
  workspaceRoot: string | null,
) {
  const day = entries[0]?.time.slice(0, 10) ?? "";
  const out: Array<Part> = [
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CHAT_PAGE_CSP}">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex,nofollow"><title>${escape(title)} · codeslop</title>
<style>${STYLE}</style></head><body><main><header><b>codeslop</b> <span>Shared chat</span><span>${day}</span></header>
<h1>${escape(title)}</h1>`,
  ];
  const write = (entry: ChatEntry) => {
    if (entry.kind === "subagent") {
      out.push(
        `<details><summary>${escape(entry.speaker)}<small>${escape(entry.status ?? "")}</small></summary>`,
      );
      if (entry.text) out.push(`<h4>Task</h4><div class="plain">${escape(entry.text)}</div>`);
      for (const child of entry.children) write(child);
      if (entry.result) {
        out.push("<h4>Result</h4>");
        markdown(entry.result, out, workspaceRoot);
      }
      out.push("</details>");
      return;
    }
    const stamp = entry.time.slice(0, 10) === day ? "" : entry.time.slice(0, 10) + " ";
    out.push(`<article class="${entry.kind}"><div class="byline">${escape(entry.speaker)}
<time datetime="${entry.time}">${stamp}${entry.time.slice(11, 16)} UTC</time></div><div class="content">`);
    if (entry.kind === "reply") markdown(entry.text, out, workspaceRoot);
    else out.push(`<div class="plain">${escape(entry.text)}</div>`);
    for (const file of entry.attachments) out.push({ type: "attachment", file });
    out.push("</div></article>");
  };
  for (const entry of entries) write(entry);
  out.push(
    "<footer>Read-only copy · This page does not update with the original chat.</footer></main></body></html>",
  );
  return out;
}

export function mediaMarkup(
  source: ChatMediaSource,
  data: { mime: string; bytes: Uint8Array } | null,
) {
  const label = escape(source.type === "attachment" ? source.file.name : source.alt || "Media");
  if (!data) return `<span class="file">${label} · not embedded</span>`;
  const src = `data:${data.mime};base64,${Buffer.from(data.bytes).toString("base64")}`;
  if (data.mime.startsWith("image/")) return `<img alt="${label}" loading="lazy" src="${src}">`;
  const tag = data.mime.startsWith("video/") ? "video" : "audio";
  return `<${tag} controls preload="metadata" aria-label="${label}" src="${src}"></${tag}>`;
}
