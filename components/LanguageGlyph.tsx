import { Globe } from "lucide-react";
import { TRANSCRIPT_LANGUAGES, type TranscriptLanguage } from "@/lib/languages";

/**
 * A language's script sample (Aa अ, म, ا …) set in a rounded tile, in place of
 * the old flag emoji. Auto-detect has no script, so it draws a globe.
 */
export default function LanguageGlyph({
  id,
  size = "md",
  className = "",
}: {
  id: TranscriptLanguage;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const glyph = TRANSCRIPT_LANGUAGES[id].glyph;
  const box =
    size === "lg"
      ? "h-10 w-10 rounded-xl"
      : size === "sm"
        ? "h-6 w-6 rounded-md"
        : "h-8 w-8 rounded-lg";
  const text =
    glyph.length > 2
      ? size === "lg"
        ? "text-[12px]"
        : size === "sm"
          ? "text-[8px]"
          : "text-[10px]"
      : size === "lg"
        ? "text-[17px]"
        : size === "sm"
          ? "text-[11px]"
          : "text-[14px]";
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center font-semibold leading-none tracking-tight ${box} ${text} ${className}`}
    >
      {glyph ? (
        glyph
      ) : (
        <Globe size={size === "lg" ? 18 : size === "sm" ? 12 : 15} strokeWidth={1.75} />
      )}
    </span>
  );
}
