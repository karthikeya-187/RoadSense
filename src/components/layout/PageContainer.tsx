import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export type PageContainerVariant = "reading" | "standard" | "wide";

const CONTAINER_MAX_WIDTH: Record<PageContainerVariant, string> = {
  reading: "max-w-3xl",
  standard: "max-w-6xl",
  wide: "max-w-7xl",
};

export interface PageContainerProps {
  variant?: PageContainerVariant;
  className?: string;
  children: ReactNode;
}

export function PageContainer({ variant = "standard", className, children }: PageContainerProps) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8 lg:px-8",
        CONTAINER_MAX_WIDTH[variant],
        className,
      )}
    >
      {children}
    </div>
  );
}
