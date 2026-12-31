"use client";

import { ClipboardTextIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { useT } from "@/components/staff/staff-language";
import { PageHeader } from "@/components/staff/staff-nav";
import { HistoryLoading, Pager, useHistoryPage } from "@/components/staff/history-pager";
import { Alert, EmptyState } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";

export default function CollectionsPage() {
  const { t, when } = useT();
  const [query, setQuery] = useState("");
  const [method, setMethod] = useState("");
  const [pageNo, setPageNo] = useState(1);
  const { page, loading, error, retry } = useHistoryPage("collections", { q: query, filter: method, page: pageNo });
  const rows = page?.items ?? [];

  return (
    <>
      <PageHeader title={t("Collections")} subtitle={t("Every handover, with who verified it and where it came from.")} />
      <div className="mb-4 grid gap-2 sm:grid-cols-[minmax(0,1fr)_200px]">
        <Input aria-label={t("Search collections")} value={query} onChange={(e) => { setQuery(e.target.value); setPageNo(1); }} placeholder={t("Tracking, student name or ID")} className="h-12" type="search" />
        <Select aria-label={t("Filter by identity")} value={method} onChange={(e) => { setMethod(e.target.value); setPageNo(1); }} className="h-12">
          <option value="">{t("All identity checks")}</option><option value="student_id_card">{t("Student ID")}</option><option value="authorized_proxy">{t("Authorised proxy")}</option>
        </Select>
      </div>

      {error ? (
        <Alert tone="danger" live title={t("Couldn't load collections.")}>
          {t(error)} <Button variant="secondary" className="mt-2" onClick={retry}>{t("Try again")}</Button>
        </Alert>
      ) : !page && loading ? (
        <HistoryLoading />
      ) : rows.length === 0 ? (
        <EmptyState icon={ClipboardTextIcon} title={t("No collections yet")} />
      ) : (
        <div aria-busy={loading} className={loading ? "opacity-60 transition-opacity" : undefined}>
          {/* Phone: one line per handover, details on tap */}
          <ul className="divide-y divide-line overflow-hidden rounded-xl bg-surface sm:hidden">
            {rows.map(({ record: c, trackingNumber, courier, studentName, studentNumber, staffName }) => (
              <li key={c.id}>
                <details className="group px-4">
                  <summary className="flex min-h-16 cursor-pointer list-none items-center gap-3 py-2.5 [&::-webkit-details-marker]:hidden">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-[15px] font-semibold">{trackingNumber}</span>
                      <span className="block truncate text-[13px] text-muted">{c.proxyName ? `${c.proxyName} ${t("for")} ${studentName}` : studentName}</span>
                    </span>
                    <span className="shrink-0 text-right text-[13px] text-muted">{when(c.collectedAt)}</span>
                  </summary>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 pb-3 text-[13px]">
                    <dt className="text-muted">{t("Identity")}</dt><dd>{c.identityMethod === "authorized_proxy" ? `${t("Authorised proxy")}: ${c.proxyName}` : t("Student ID checked")}</dd>
                    <dt className="text-muted">{t("Student ID")}</dt><dd className="font-mono">{studentNumber}</dd>
                    <dt className="text-muted">{t("Shelf")}</dt><dd className="font-mono">{c.storageLocationLabel}</dd>
                    <dt className="text-muted">{t("Handed over by")}</dt><dd>{staffName || t("Staff")}</dd>
                    <dt className="text-muted">{t("Courier")}</dt><dd>{courier}</dd>
                  </dl>
                </details>
              </li>
            ))}
          </ul>
          <Card className="hidden divide-y divide-line sm:block">
            {rows.map(({ record: c, trackingNumber, courier, studentName }) => (
              <div key={c.id} className="grid grid-cols-[1.2fr_1.2fr_1fr_1fr] items-center gap-4 p-4 text-sm">
                <div>
                  <p className="font-mono font-semibold">{trackingNumber}</p>
                  <p className="text-muted">{courier}</p>
                </div>
                <div>
                  <p className="font-medium">{studentName}</p>
                  <p className="text-muted">{c.identityMethod === "authorized_proxy" ? `${t("Proxy")}: ${c.proxyName}` : t("Student ID checked")}</p>
                </div>
                <p className="text-muted">{c.storageLocationLabel}</p>
                <p className="text-right text-muted">{when(c.collectedAt)}</p>
              </div>
            ))}
          </Card>
          {page && <Pager page={page} onPage={(p) => { setPageNo(p); window.scrollTo({ top: 0 }); }} label={t("Collections pages")} />}
        </div>
      )}
    </>
  );
}
