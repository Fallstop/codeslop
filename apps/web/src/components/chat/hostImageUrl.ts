import { createContext } from "react";

/**
 * Where markdown loads host media, when the page has no
 * environment to ask. The guest page sets it to its own route.
 */
export const HostImageUrlContext = createContext<
  ((path: string, kind: "image" | "audio" | "video") => string | null) | null
>(null);
