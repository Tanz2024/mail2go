"use client";

import { SkeletonRows } from "@/components/ui/skeleton";
import { useEffect, useMemo, useRef, useState } from "react";
import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react";
import { useData, useViewer } from "@/lib/demo/hooks";
import { pageActivity, pageCollections, type ActivityRow, type CollectionRow, type Page } from "@/lib/domain/history";
import { fetchActivityPage, fetchCollectionsPage } from "@/lib/services/api-client";
import { useT } from "./staff-language";

type Kind = "collections" | "activity";
type Row<K extends Kind> = K extends "collections" ? CollectionRow : ActivityRow;
type Params = { q: string; filter: string; page: number };

/**
 * One page of history. Live: fetched from the server (debounced search, stale
 * responses ignored). Demo: computed locally with the same pure paging rules.
 */
export function useHistoryPage<K extends Kind>(kind: K, params: Params) {
  const live = !!useViewer();
  const data = useData();
  const centre = data.staff[0]?.collectionCentreId;
  const [remote, setRemote] = useState<Page<Row<K>> | null>(null);
  const [loading, setLoading] = useState(live);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const seq = useRef(0);

  const local = useMemo(() => {
    if (live) return null;
    const opts = { q: params.q, page: params.page };
    return (kind === "collections" ? pageCollections(data, centre, { ...opts, method: params.filter }) : pageActivity(data, centre, { ...opts, action: params.filter })) as Page<Row<K>>;
  }, [live, kind, data, centre, params.q, params.filter, params.page]);

  useEffect(() => {
    if (!live) return;
    const mine = ++seq.current;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading state for an external fetch
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const page = kind === "collections"
          ? await fetchCollectionsPage({ q: params.q, method: params.filter, page: params.page })
          : await fetchActivityPage({ q: params.q, action: params.filter, page: params.page });
        if (mine !== seq.current) return;
        setRemote(page as Page<Row<K>>);
        setError(null);
      } catch (e) {
        if (mine === seq.current) setError(e instanceof Error ? e.message : "Something went wrong.");
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    }, params.q ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [live, kind, params.q, params.filter, params.page, nonce]);

  return { page: live ? remote : local, loading: live && loading, error: live ? error : null, retry: () => setNonce((n) => n + 1) };
}

export function Pager({ page, onPage, label }: { page: Page<unknown>; onPage: (p: number) => void; label: string }) {
  const { t } = useT();
  if (page.total === 0) return null;
  const btn = "inline-flex min-h-11 items-center gap-1 rounded-lg border border-line bg-surface px-3 text-sm font-medium disabled:opacity-40";
  return (
    <nav aria-label={label} className="mt-4 flex items-center justify-between gap-3">
      <button type="button" className={btn} disabled={page.page <= 1} onClick={() => onPage(page.page - 1)}>
        <CaretLeftIcon className="size-4" aria-hidden /> {t("Previous")}
      </button>
      <p className="text-center text-sm text-muted" aria-live="polite">
        {t("Page {page} of {pages}", { page: page.page, pages: page.pageCount })} · {t("{n} results", { n: page.total })}
      </p>
      <button type="button" className={btn} disabled={page.page >= page.pageCount} onClick={() => onPage(page.page + 1)}>
        {t("Next")} <CaretRightIcon className="size-4" aria-hidden />
      </button>
    </nav>
  );
}

export function HistoryLoading() {
  return <SkeletonRows rows={4} />;
}
