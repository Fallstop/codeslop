import { describe, expect, it } from "vite-plus/test";

import { guestHostMediaType, repliesShowMedia } from "./guestAttachments.ts";

describe("guest host media", () => {
  it.each([
    ["![a](/w/a.png)", "/w/a.png", "image/png"],
    ["![demo](/w/demo.mp4)", "/w/demo.mp4", "video/mp4"],
    ["![voice](/w/recording.wav)", "/w/recording.wav", "audio/wav"],
    ["![a](</w/my shot.jpg>)", "/w/my shot.jpg", "image/jpeg"],
    ["![a](file:///w/url%20form.png)", "/w/url form.png", "image/png"],
    ["![a](C:\\w\\win.png)", "C:\\w\\win.png", "image/png"],
    // Shown as a link, in code, or not at all: the guest sees no image, so none loads.
    ["[a](/w/link.png)", "/w/link.png", null],
    ["```\n![a](/w/code.png)\n```", "/w/code.png", null],
    ["![a](/w/a.png)", "/a.png", null],
    ["![a](//host/s/x.png)", "//host/s/x.png", null],
    ["![a](/w/a.svg)", "/w/a.svg", null],
  ])("%j serves %j as %j", (text, path, type) => {
    const served = guestHostMediaType(path) !== null && repliesShowMedia(path, [{ text }]);
    expect(served ? guestHostMediaType(path) : null).toBe(type);
  });
});
