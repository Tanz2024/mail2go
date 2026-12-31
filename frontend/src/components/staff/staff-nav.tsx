"use client";

import { BrandMark } from "@/components/ui/brand-mark";
import { organization } from "@/lib/organization";
import { useServerFeature } from "@/lib/services/features";
import { tk } from "@/lib/staff/i18n";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ComponentType } from "react";
import {
  ClipboardTextIcon,
  ListIcon,
  BarcodeIcon,
  UsersThreeIcon,
  ClockCounterClockwiseIcon,
  CubeIcon,
  FileArrowUpIcon,
  HouseSimpleIcon,
  PackageIcon,
  QrCodeIcon,
  SignOutIcon,
  WifiSlashIcon,
  XIcon,
  ShieldCheckIcon,
  HandPalmIcon,
  type IconProps,
} from "@phosphor-icons/react";
import { cn } from "@/lib/cn";
import { useData, useViewer } from "@/lib/demo/hooks";
import { logout } from "@/lib/services/api-client";
import { useStaffHref } from "@/lib/staff/routes";
import { useOnline, useTyping } from "@/lib/staff/device";
import { LanguageToggle, useT } from "@/components/staff/staff-language";
import { useAdminAccess } from "@/lib/services/use-admin-access";
import { visibleAdminSections } from "@/components/admin/admin-ui";
import { closeQuickTour, ReplayTourButton } from "@/components/onboarding/quick-tour";

/** Stable onboarding targets on the primary task links (see QuickTour). */
const TOUR: Record<string, string> = { "/register": "register", "/parcels": "parcels", "/scan": "scan" };

/** Ownership-claims queue: live API only (claims don't exist in the demo simulator). */
function ClaimsLink({ className, onClick }: { className?: string; onClick?: () => void }) {
  const live = useServerFeature("claims", !!useViewer());
  const pathname = usePathname();
  const { t } = useT();
  if (!live) return null;
  return (
    <Link href="/staff/claims" onClick={onClick} aria-current={pathname.startsWith("/staff/claims") ? "page" : undefined} className={className}>
      <HandPalmIcon className="size-[18px]" aria-hidden /> {t("Ownership claims")}
    </Link>
  );
}

/** Shown only to staff with at least one explicit admin permission (API mode). */
function AdminLink({ className, onClick }: { className?: string; onClick?: () => void }) {
  const { access } = useAdminAccess();
  const pathname = usePathname();
  const { t } = useT();
  const first = visibleAdminSections(access)[0];
  if (!first) return null;
  return (
    <Link href={first.href} onClick={onClick} aria-current={pathname.startsWith("/staff/admin") ? "page" : undefined} className={className}>
      <ShieldCheckIcon className="size-[18px]" aria-hidden /> {t("Administration")}
    </Link>
  );
}

type NavItem = { path: string; label: string; icon: ComponentType<IconProps> };

/** Primary tasks: the phone's bottom bar, and the top of the desktop sidebar. */
const PRIMARY: NavItem[] = [
  { path: "", label: tk("Work queue"), icon: HouseSimpleIcon },
  { path: "/register", label: tk("Add parcel"), icon: PackageIcon },
  { path: "/scan", label: tk("Hand over parcel"), icon: QrCodeIcon },
  { path: "/parcels", label: tk("All parcels"), icon: CubeIcon },
];

/** Less frequent work, grouped by how often staff use it. */
const SECONDARY: NavItem[] = [
  { path: "/collections", label: tk("Collection history"), icon: ClipboardTextIcon },
  { path: "/activity", label: tk("Activity"), icon: ClockCounterClockwiseIcon },
  { path: "/import", label: tk("Import CSV"), icon: FileArrowUpIcon },
  { path: "/bulk-scan", label: tk("Batch barcode intake"), icon: BarcodeIcon },
  { path: "/proxy-requests", label: tk("Pickup requests"), icon: UsersThreeIcon },
];
const RECORDS = SECONDARY.slice(0, 2);
const EXCEPTIONS = SECONDARY.slice(4);
const TOOLS = SECONDARY.slice(2, 4);

/** Every staff destination, in sidebar order. */
export const STAFF_NAV = [...PRIMARY, ...SECONDARY].map((i) => ({ href: `/staff${i.path}`, label: i.label }));

/** The organisation and the collection point this staff member is working at. */
export function useStaffPlace() {
  const data = useData();
  const staff = data.staff[0];
  const centre = data.centres.find((c) => c.id === staff?.collectionCentreId) ?? data.centres[0];
  return { name: organization().name || data.university.name, site: centre?.name ?? "" };
}

function useActive() {
  const pathname = usePathname();
  const href = useStaffHref();
  return (path: string) => (path === "" ? pathname === href("") : pathname.startsWith(href(path)));
}

function initials(name: string) {
  return name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
}

/** Ends the server session (API mode only) and returns to sign-in. */
export function SignOutButton({ className, "aria-label": ariaLabel }: { className?: string; "aria-label"?: string }) {
  const viewer = useViewer();
  const router = useRouter();
  const { t } = useT();
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={async () => {
        if (viewer) {
          await logout();
          router.replace("/staff/login");
        } else {
          router.replace("/demo");
        }
      }}
      className={cn("inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium text-muted hover:bg-bg hover:text-ink", className)}
    >
      <SignOutIcon className="size-[18px]" aria-hidden /> {t("Sign out")}
    </button>
  );
}

function SidebarGroup({ label, items, render }: { label: string; items: NavItem[]; render: (item: NavItem) => React.ReactNode }) {
  return <div className="mt-5"><div className="mx-3 mb-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">{label}</div><nav aria-label={label} className="space-y-0.5">{items.map(render)}</nav></div>;
}

// ------------------------------------------------------------------ desktop

export function StaffSidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const href = useStaffHref();
  const isActive = useActive();
  const demo = usePathname().startsWith("/demo");
  const staff = useData().staff[0];
  const place = useStaffPlace();
  const canChangeCentre = useServerFeature("centres", !!useViewer());
  const { t, bm } = useT();
  const link = ({ path, label, icon: Icon }: NavItem) => {
    const on = isActive(path);
    return (
      <Link key={path} href={href(path)} data-tour={TOUR[path]} aria-current={on ? "page" : undefined} className={cn("flex h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors", on ? "bg-brand-2/[0.08] text-brand-2" : "text-muted hover:bg-bg hover:text-ink")}>
        <Icon className="size-[18px]" weight="regular" aria-hidden /> {t(label)}
      </Link>
    );
  };
  return (
    <aside className={cn("sticky hidden shrink-0 flex-col overflow-y-auto overscroll-contain border-r border-line bg-surface px-3 py-5 transition-[width] duration-200 lg:flex", collapsed ? "w-[4.5rem]" : "w-60", demo ? "top-11 h-[calc(100dvh-44px)]" : "top-0 h-dvh")}>
      <div className={cn("flex items-center", collapsed ? "justify-center" : "justify-between px-3")}>
        {!collapsed && <Link href={href("")} className="text-[22px] font-semibold tracking-[-0.045em] text-brand"><BrandMark /></Link>}
        <button type="button" onClick={onToggle} aria-label={collapsed ? t("Open menu") : t("Close menu")} title={collapsed ? t("Open menu") : t("Close menu")} className="grid size-10 place-items-center rounded-lg text-muted hover:bg-bg hover:text-ink focus-visible:outline-2 focus-visible:outline-brand-2">
          <ListIcon className="size-5" aria-hidden />
        </button>
      </div>
      {!collapsed && <p className="mx-3 mt-0.5 text-xs text-muted">{[place.name, place.site].filter(Boolean).join(" · ")}</p>}
      <nav aria-label={t("Staff")} className="mt-6 space-y-0.5">{PRIMARY.map(({ path, label, icon: Icon }) => collapsed ? <Link key={path} href={href(path)} data-tour={TOUR[path]} aria-current={isActive(path) ? "page" : undefined} aria-label={t(label)} title={t(label)} className={cn("mx-auto flex size-10 items-center justify-center rounded-lg transition-colors", isActive(path) ? "bg-brand-2/[0.08] text-brand-2" : "text-muted hover:bg-bg hover:text-ink")}><Icon className="size-[18px]" weight="regular" aria-hidden /></Link> : link({ path, label, icon: Icon }) )}</nav>
      {collapsed ? <nav aria-label={t("Staff records")} className="space-y-0.5">{SECONDARY.map(({ path, label, icon: Icon }) => <Link key={path} href={href(path)} aria-current={isActive(path) ? "page" : undefined} aria-label={t(label)} title={t(label)} className={cn("mx-auto flex size-10 items-center justify-center rounded-lg transition-colors", isActive(path) ? "bg-brand-2/[0.08] text-brand-2" : "text-muted hover:bg-bg hover:text-ink")}><Icon className="size-[18px]" weight="regular" aria-hidden /></Link>)}</nav> : <>
        <SidebarGroup label={t("Records")} items={RECORDS} render={link} />
        <SidebarGroup label={t("Exceptions")} items={EXCEPTIONS} render={link} />
        <ClaimsLink className="flex h-10 shrink-0 items-center gap-3 rounded-lg px-3 text-sm font-medium text-muted hover:bg-bg hover:text-ink" />
        <SidebarGroup label={t("Tools")} items={TOOLS} render={link} />
        <AdminLink className="mt-5 flex h-10 shrink-0 items-center gap-3 rounded-lg px-3 text-sm font-medium text-muted hover:bg-bg hover:text-ink" />
      </>}
      <div className="mt-auto border-t border-line pt-4">
        <div className={cn("flex items-center gap-3", collapsed ? "justify-center" : "px-2")}>
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-2/10 text-xs font-semibold text-brand-2">{initials(staff?.name ?? "")}</span>
          {!collapsed && <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{staff?.name}</p>
            <p className="text-xs text-muted">{t("Parcel officer")}</p>
          </div>}
        </div>
        {!collapsed && canChangeCentre && <Link href="/staff/centre" className="mt-3 flex items-center justify-between px-2 text-xs font-medium text-brand-2 hover:underline">{t("Change centre")}</Link>}
        {!collapsed && <div className="mt-3 flex items-center justify-between px-2">
          <span className="text-xs font-medium text-muted">{t("Language")}</span>
          <LanguageToggle />
        </div>}
        {!collapsed && <ReplayTourButton role="staff" locale={bm ? "ms" : "en"} className="mt-2 inline-flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-sm font-medium text-muted hover:bg-bg hover:text-ink focus-visible:outline-2 focus-visible:outline-brand-2" />}
        {collapsed ? <SignOutButton aria-label={t("Sign out")} className="mx-auto mt-2 size-10 justify-center px-0 [&>svg+*]:hidden" /> : <SignOutButton className="mt-2 w-full" />}
      </div>
    </aside>
  );
}

// ------------------------------------------------------------------ phone

function MoreSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const href = useStaffHref();
  const isActive = useActive();
  const staff = useData().staff[0];
  const place = useStaffPlace();
  const { t, bm } = useT();
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    closeQuickTour();
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.querySelector<HTMLElement>("a,button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panel.current) return;
      const focusable = Array.from(panel.current.querySelectorAll<HTMLElement>("a[href],button:not([disabled])"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 lg:hidden" role="presentation">
      <button type="button" aria-label={t("Close menu")} onClick={onClose} className="absolute inset-0 bg-black/40 motion-safe:animate-[fade_150ms_ease-out]" />
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="staff-more-title" className="absolute inset-x-0 bottom-0 max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-2xl bg-surface px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-2 shadow-2xl motion-safe:animate-[sheet_180ms_ease-out]">
        <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-line" aria-hidden />
        <div className="flex items-center gap-3 border-b border-line px-2 pb-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-2/10 text-sm font-semibold text-brand-2">{initials(staff?.name ?? "")}</span>
          <div className="min-w-0 flex-1">
            <p id="staff-more-title" className="truncate font-semibold">{t("More staff tools")}</p>
            <p className="truncate text-sm text-ink">{staff?.name}</p>
            <p className="truncate text-xs text-muted">{t("Parcel officer")} · {place.site}</p>
          </div>
          <button type="button" onClick={onClose} aria-label={t("Close")} className="grid size-11 place-items-center rounded-full text-muted hover:bg-bg"><XIcon className="size-5" aria-hidden /></button>
        </div>
        <nav aria-label={t("More staff pages")} className="py-1">
          {[
            [t("Records"), RECORDS],
            [t("Exceptions"), EXCEPTIONS],
            [t("Tools"), TOOLS],
          ].map(([group, items]) => (
            <div key={group as string} className="mt-2 first:mt-0">
              <p className="px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">{group as string}</p>
              {(items as NavItem[]).map(({ path, label, icon: Icon }) => (
                <Link key={path} href={href(path)} onClick={onClose} aria-current={isActive(path) ? "page" : undefined} className={cn("flex min-h-12 items-center gap-3 rounded-lg px-3 text-[15px] font-medium", isActive(path) ? "text-brand-2" : "text-ink active:bg-bg")}>
                  <Icon className="size-5 text-muted" aria-hidden /> {t(label)}
                </Link>
              ))}
            </div>
          ))}
          <ClaimsLink onClick={onClose} className="mt-2 flex min-h-12 items-center gap-3 rounded-lg px-3 text-[15px] font-medium text-ink active:bg-bg" />
          <AdminLink onClick={onClose} className="mt-2 flex min-h-12 items-center gap-3 rounded-lg px-3 text-[15px] font-medium text-ink active:bg-bg" />
        </nav>
        <div className="flex items-center justify-between border-t border-line pt-3">
          <span className="text-sm text-muted">{t("Language")}</span>
          <LanguageToggle />
        </div>
        <ReplayTourButton role="staff" locale={bm ? "ms" : "en"} onSelect={onClose} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-[15px] font-medium text-ink active:bg-bg" />
        <div><SignOutButton className="w-full text-[15px]" /></div>
      </div>
    </div>
  );
}

function MobileTopBar({ onAccount }: { onAccount: () => void }) {
  const href = useStaffHref();
  const demo = usePathname().startsWith("/demo");
  const staff = useData().staff[0];
  const place = useStaffPlace();
  const { t } = useT();
  return (
    <header className={cn("sticky z-30 border-b border-line/60 bg-bg/85 backdrop-blur-xl lg:hidden", demo ? "top-11" : "top-0")}>
      <div className="flex h-14 items-center justify-between gap-3 px-4">
        <Link href={href("")} className="flex min-h-11 min-w-0 flex-col justify-center">
          <span className="block text-[19px] font-semibold leading-none tracking-[-0.04em] text-brand"><BrandMark /></span>
          <span className="mt-0.5 block truncate text-[12px] text-muted">{place.site}</span>
        </Link>
        <button type="button" onClick={onAccount} aria-label={`${t("Account and more")}, ${initials(staff?.name ?? "")}`} className="grid size-11 place-items-center rounded-full">
          <span className="grid size-9 place-items-center rounded-full bg-brand-2/10 text-xs font-semibold text-brand-2">{initials(staff?.name ?? "")}</span>
        </button>
      </div>
    </header>
  );
}

function BottomNav() {
  const href = useStaffHref();
  const isActive = useActive();
  const typing = useTyping();
  const { t } = useT();
  const item = "flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[12px] font-medium";
  return (
    <nav aria-label={t("Staff tasks")} className={cn("fixed inset-x-0 bottom-0 z-40 border-t border-line/60 bg-surface/85 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden", typing && "hidden")}>
      <ul className="mx-auto flex max-w-lg">
        {PRIMARY.map(({ path, label, icon: Icon }) => {
          const on = isActive(path);
          const mobileLabel = label === "Work queue" ? "Queue" : label === "Add parcel" ? "Add" : label === "Hand over parcel" ? "Pickup" : "Parcels";
          return (
            <li key={path} className="flex flex-1">
              <Link href={href(path)} data-tour={TOUR[path]} aria-current={on ? "page" : undefined} className={cn(item, on ? "text-brand-2" : "text-muted")}>
                <Icon className="size-6" weight="regular" aria-hidden />
                <span className="max-w-[5.5rem] truncate">{t(mobileLabel)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function OfflineBanner() {
  const online = useOnline();
  const { t } = useT();
  if (online) return null;
  return (
    <div role="status" className="flex items-center justify-center gap-2 bg-ink px-4 py-2 text-center text-[13px] font-medium text-surface">
      <WifiSlashIcon className="size-4 shrink-0" aria-hidden /> {t("You're offline. Registering, readiness and handovers are paused until the connection returns.")}
    </div>
  );
}

/** Shared frame for /staff and /demo/staff: sidebar on desktop, top bar + bottom tabs on phones. */
export function StaffShell({ children }: { children: React.ReactNode }) {
  const [more, setMore] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const pathname = usePathname();
  // Close the sheet whenever the route changes.
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setMore(false);
  }
  return (
    <div className="app-theme flex min-h-dvh overflow-x-clip bg-bg text-ink">
      <StaffSidebar collapsed={sidebarCollapsed} onToggle={() => setSidebarCollapsed((value) => !value)} />
      <div className="min-w-0 flex-1">
        <MobileTopBar onAccount={() => setMore(true)} />
        <OfflineBanner />
    <main id="main-content" className="mx-auto w-full max-w-6xl px-4 pb-[calc(88px+env(safe-area-inset-bottom))] pt-5 sm:px-6 lg:pb-10 lg:pt-8">{children}</main>
      </div>
      <BottomNav />
      <MoreSheet open={more} onClose={() => setMore(false)} />
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <header className="mb-4 flex flex-col gap-3 sm:mb-6 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-[30px] font-bold leading-tight tracking-[-0.025em] sm:text-[30px]">{title}</h1>
        {/* Explanations help on larger screens; on phones the task itself is the instruction. */}
        {subtitle && <p className="mt-0.5 hidden text-[15px] text-muted sm:block">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2 sm:shrink-0">{actions}</div>}
    </header>
  );
}
