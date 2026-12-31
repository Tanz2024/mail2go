"use client";

import { UserCheckIcon, XIcon } from "@phosphor-icons/react";
import { useId, useMemo, useState } from "react";
import type { Student } from "@/lib/types";
import { useData } from "@/lib/demo/hooks";
import { searchStudents } from "@/lib/services/mock";
import { Input } from "@/components/ui/form";
import { cn } from "@/lib/cn";
import { useT } from "@/components/staff/staff-language";

/** Accessible combobox that suggests students by name, ID or email. */
export function StudentPicker({
  id,
  value,
  onChange,
  invalid,
}: {
  id: string;
  value: Student | null;
  onChange: (s: Student | null) => void;
  invalid?: boolean;
}) {
  const data = useData();
  const { t } = useT();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const listId = useId();
  const results = useMemo(() => searchStudents(data.students, q), [data.students, q]);

  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-success/30 bg-success-bg px-3.5 py-2.5">
        <UserCheckIcon className="size-5 shrink-0 text-brand" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold [overflow-wrap:anywhere]">{value.name}</p>
          <p className="truncate text-sm text-muted">
            {[value.studentNumber, value.residence].filter(Boolean).join(" · ")}
          </p>
        </div>
        <button type="button" onClick={() => onChange(null)} className="grid size-11 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface" aria-label={t("Change student")}>
          <XIcon className="size-4" />
        </button>
      </div>
    );
  }

  const pick = (s: Student) => {
    onChange(s);
    setQ("");
    setOpen(false);
  };

  return (
    <div className="relative">
      <Input
        id={id}
        role="combobox"
        aria-expanded={open && results.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-invalid={invalid || undefined}
        aria-activedescendant={open && results[hi] ? `${listId}-${results[hi].id}` : undefined}
        value={q}
        placeholder={t("Name or student ID")}
        enterKeyHint="search"
        autoComplete="off"
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setHi(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 200)}
        onKeyDown={(e) => {
          if (!results.length) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setHi((h) => (h + 1) % results.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setHi((h) => (h - 1 + results.length) % results.length);
          } else if (e.key === "Enter" && open) {
            e.preventDefault();
            pick(results[hi]);
          } else if (e.key === "Escape") setOpen(false);
        }}
      />
      {open && q.trim().length >= 2 && (
        <ul id={listId} role="listbox" className="mt-1.5 max-h-72 w-full overflow-auto rounded-lg border border-line bg-surface p-1">
          {results.length === 0 ? (
            <li className="px-3 py-2.5 text-sm text-muted">{t("No matching student. Register as unmatched below.")}</li>
          ) : (
            results.map((s, i) => (
              <li
                key={s.id}
                id={`${listId}-${s.id}`}
                role="option"
                aria-selected={i === hi}
                // Keep input focus on mouse; pick on click so touch taps work too.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(s)}
                onMouseEnter={() => setHi(i)}
                className={cn("min-h-12 cursor-pointer rounded-lg px-3 py-2", i === hi && "bg-bg")}
              >
                <p className="text-[15px] font-medium">{s.name}</p>
                <p className="text-xs text-muted">
                  {[s.studentNumber, s.residence].filter(Boolean).join(" · ")}
                </p>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
