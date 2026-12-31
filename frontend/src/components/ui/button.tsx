import Link from "next/link";
import { forwardRef, type ButtonHTMLAttributes, type ComponentProps } from "react";
import { cn } from "@/lib/cn";

type Variant = "primary" | "secondary" | "ghost" | "accent" | "danger" | "success";
type Size = "sm" | "md" | "lg";

const variants: Record<Variant, string> = {
  primary: "bg-brand text-white hover:bg-brand-2 active:bg-brand-active shadow-sm",
  secondary: "bg-surface text-ink border border-line hover:bg-bg",
  ghost: "text-muted hover:bg-ink/5 hover:text-ink",
  accent: "bg-accent text-ink hover:bg-accent/90 shadow-sm",
  danger: "bg-danger text-white hover:bg-danger/90",
  success: "bg-success text-white hover:bg-success/90 shadow-sm",
};
const sizes: Record<Size, string> = {
  // Small buttons stay compact with a mouse but grow to a 44px target on touch screens.
  sm: "h-9 px-3 text-sm rounded-lg gap-1.5 pointer-coarse:h-11",
  md: "h-11 px-4 text-[15px] rounded-lg gap-2",
  lg: "h-13 px-6 text-base rounded-xl gap-2.5",
};

export function buttonClass(variant: Variant = "primary", size: Size = "md", className?: string) {
  return cn(
    "inline-flex select-none items-center justify-center font-semibold transition-[color,background-color,transform] duration-150 motion-safe:active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45 aria-busy:cursor-progress",
    variants[variant],
    sizes[size],
    className,
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  /** Shows a spinner, disables the button and announces the busy state; the label stays for context. */
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, size, className, type = "button", loading, disabled, children, ...props },
  ref,
) {
  return (
    <button ref={ref} type={type} className={buttonClass(variant, size, className)} disabled={disabled || loading} aria-busy={loading || undefined} {...props}>
      {loading && <span aria-hidden className="size-4 shrink-0 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin" />}
      {children}
    </button>
  );
});

export function ButtonLink({
  variant,
  size,
  className,
  ...props
}: ComponentProps<typeof Link> & { variant?: Variant; size?: Size }) {
  return <Link className={buttonClass(variant, size, className)} {...props} />;
}
