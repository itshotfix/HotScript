"use client";

import { useI18n } from "./I18nProvider";

/** Small outlined "Beta" tag for features whose results are still being
 *  proven (Duplicate Takes across languages). Violet so it reads as part of
 *  the duplicate-take colour family rather than a warning. */
export default function BetaBadge({ className = "" }: { className?: string }) {
  const { t } = useI18n();
  return (
    <span
      className={`inline-flex h-[17px] items-center rounded-full border border-[#6E56CF]/35 px-1.5 text-[9.5px] font-semibold uppercase leading-none tracking-[0.06em] text-[#5746AF] dark:border-[#8E7CFF]/40 dark:text-[#BAA7FF] ${className}`}
    >
      {t("common.beta")}
    </span>
  );
}
