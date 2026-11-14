import type { SourceKind } from "./types";

const EXT: Record<string, SourceKind> = {};
const add = (kind: SourceKind, exts: string[]) => exts.forEach((e) => (EXT[e] = kind));

add("document", [
  "pdf", "docx", "pptx", "xlsx", "html", "htm", "xhtml", "md", "csv", "asciidoc", "adoc",
  "png", "jpg", "jpeg", "tif", "tiff", "bmp", "webp",
  "txt", "text", "json", "xml", "yaml", "yml",
]);
add("audio", ["mp3", "wav", "m4a", "aac", "ogg", "oga", "opus", "flac", "wma"]);
add("video", ["mp4", "mov", "mkv", "avi", "webm", "m4v", "wmv", "mpeg", "mpg"]);

export function kindFromFilename(filename: string, mime?: string | null): SourceKind | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (EXT[ext]) return EXT[ext];
  if (mime?.startsWith("audio/")) return "audio";
  if (mime?.startsWith("video/")) return "video";
  if (mime === "application/pdf" || mime?.startsWith("text/") || mime?.startsWith("image/")) return "document";
  return null;
}

export const ACCEPT = Object.keys(EXT)
  .map((e) => `.${e}`)
  .join(",");

export const KIND_LABEL: Record<SourceKind, string> = {
  document: "Documento",
  audio: "Áudio",
  video: "Vídeo",
  web: "Site",
};
