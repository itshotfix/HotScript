"use client";

import Image from "next/image";
import logo from "@/assets/logo.png";
import logoDark from "@/assets/logo-dark.png";
import { useI18n } from "./I18nProvider";

export default function LogoLoader({
  size = 44,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  const { t } = useI18n();

  return (
    <div
      role="img"
      aria-label={t("common.loading")}
      className={`flex items-center justify-center ${className}`}
      style={{ width: size, height: size }}
    >
      <Image
        src={logo}
        alt="HotScript"
        width={size}
        height={size}
        priority
        className="animate-pulse rounded-[22%] dark:hidden"
      />
      <Image
        src={logoDark}
        alt="HotScript"
        width={size}
        height={size}
        priority
        className="hidden animate-pulse rounded-[22%] dark:block"
      />
    </div>
  );
}
