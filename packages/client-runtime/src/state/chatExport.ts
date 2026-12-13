import type { ChatExportPreview, ServerConfig } from "@t3tools/contracts";

export function canExportChat(
  canRead: boolean,
  config: Pick<ServerConfig, "environment"> | undefined,
) {
  return canRead && config?.environment.capabilities.chatExport === true;
}

export function chatExportFile(preview: ChatExportPreview, excluded?: ReadonlySet<number>) {
  const title =
    Array.from(preview.title)
      .slice(0, 50)
      .join("")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "") || "chat";
  const { body } = preview;
  switch (body._tag) {
    case "prompts":
      return {
        name: `${title}-prompts.txt`,
        mime: "text/plain",
        content: body.prompts
          .filter(({ position }) => !excluded?.has(position))
          .map(({ text }) => text)
          .join("\n\n"),
      };
    case "markdown":
      return { name: `${title}.md`, mime: "text/markdown", content: body.text };
    case "html":
      return { name: `${title}.html`, mime: "text/html", content: body.html };
  }
}
