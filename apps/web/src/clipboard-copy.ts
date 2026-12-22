export const MANUAL_COPY_HINT = "No se ha podido copiar. Anótalo a mano.";

export type ClipboardLike = { writeText?: (text: string) => Promise<void> };

export async function copyTextSafe(
  text: string,
  clipboard: ClipboardLike | null | undefined,
): Promise<"copied" | "manual"> {
  if (!clipboard || typeof clipboard.writeText !== "function") return "manual";
  try {
    await clipboard.writeText(text);
    return "copied";
  } catch {
    return "manual";
  }
}