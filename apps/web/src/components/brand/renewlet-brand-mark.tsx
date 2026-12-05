import type { ReactNode } from "react";

import Link from "@/components/router-link";
import { cn } from "@/lib/utils";

export type RenewletBrandMarkSize = "sm" | "md" | "lg";

const brandMarkFrameClasses: Record<RenewletBrandMarkSize, string> = {
  sm: "h-10 w-10 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.08),0_6px_14px_-8px_rgba(15,23,42,0.22)]",
  md: "h-12 w-12 rounded-xl shadow-[0_1px_3px_rgba(15,23,42,0.08),0_8px_18px_-10px_rgba(15,23,42,0.24)]",
  lg: "h-14 w-14 rounded-2xl shadow-[0_2px_4px_rgba(15,23,42,0.08),0_10px_22px_-12px_rgba(15,23,42,0.26)]",
};

type RenewletBrandMarkProps = {
  size?: RenewletBrandMarkSize | undefined;
  href?: string | undefined;
  ariaLabel?: string | undefined;
  interactive?: boolean | undefined;
  className?: string | undefined;
  id?: string | undefined;
  "aria-label"?: string | undefined;
  "data-testid"?: string | undefined;
};

export function RenewletBrandMark({
  size = "md",
  href,
  ariaLabel = "Renewlet",
  interactive = Boolean(href),
  className,
  "aria-label": nonInteractiveLabel,
  ...props
}: RenewletBrandMarkProps) {
  const markClassName = cn(
    "inline-flex shrink-0 items-center justify-center overflow-hidden bg-brand-mark text-brand-mark-foreground ring-1 ring-border/80 dark:ring-white/15",
    interactive &&
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
    brandMarkFrameClasses[size],
    className,
  );
  const logo = (
    <img
      src="/icon-192.png"
      alt=""
      aria-hidden="true"
      width={192}
      height={192}
      decoding="async"
      className="h-full w-full object-cover"
    />
  );

  if (href) {
    return (
      <Link href={href} aria-label={ariaLabel} className={markClassName} {...props}>
        {logo}
      </Link>
    );
  }

  return (
    <span
      aria-hidden={nonInteractiveLabel ? undefined : true}
      aria-label={nonInteractiveLabel}
      className={markClassName}
      {...props}
    >
      {logo}
    </span>
  );
}

type RenewletBrandLockupProps = {
  title: ReactNode;
  subtitle?: ReactNode | undefined;
  markSize?: RenewletBrandMarkSize | undefined;
  className?: string | undefined;
  markClassName?: string | undefined;
  textClassName?: string | undefined;
  titleClassName?: string | undefined;
  subtitleClassName?: string | undefined;
};

export function RenewletBrandLockup({
  title,
  subtitle,
  markSize = "md",
  className,
  markClassName,
  textClassName,
  titleClassName,
  subtitleClassName,
}: RenewletBrandLockupProps) {
  return (
    <div className={cn("flex min-w-0 items-center gap-3", className)}>
      <RenewletBrandMark size={markSize} className={markClassName} />
      <div className={cn("min-w-0", textClassName)}>
        <h1 className={cn("truncate font-bold text-foreground", titleClassName)}>{title}</h1>
        {subtitle ? (
          <p className={cn("truncate text-xs text-muted-foreground", subtitleClassName)}>{subtitle}</p>
        ) : null}
      </div>
    </div>
  );
}
