import {
  ADAPTATION_CREDIT,
  UPSTREAM_AUTHOR,
  UPSTREAM_NAME,
  UPSTREAM_URL,
} from "@/lib/brand";

/**
 * Attribution: the original Rescript project first, then this adaptation.
 * The Rescript licence (PolyForm Noncommercial) also requires its notice in
 * LICENSE; this is the in-app credit.
 */
export default function Credits({
  className = "",
  onNavigate,
}: {
  className?: string;
  onNavigate?: () => void;
}) {
  return (
    <span className={className}>
      Built on{" "}
      <a
        href={UPSTREAM_URL}
        target="_blank"
        rel="noopener noreferrer"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onNavigate}
        className="font-medium underline decoration-neutral-300 underline-offset-2 transition hover:text-neutral-900 hover:decoration-neutral-500 dark:decoration-neutral-600 dark:hover:text-neutral-100"
      >
        {UPSTREAM_NAME}
      </a>{" "}
      by {UPSTREAM_AUTHOR} and contributors. {ADAPTATION_CREDIT}.
    </span>
  );
}
