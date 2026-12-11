import { MADE_FOR_INDIA } from "@/lib/brand";

/** "Made for India" tagline shown under the HotScript logo / wordmark. */
export default function MadeForIndia({ className = "" }: { className?: string }) {
  return (
    <span
      className={`block whitespace-nowrap text-[10.5px] font-medium leading-none tracking-[0.01em] text-neutral-500 dark:text-neutral-400 ${className}`}
    >
      {MADE_FOR_INDIA}
    </span>
  );
}
