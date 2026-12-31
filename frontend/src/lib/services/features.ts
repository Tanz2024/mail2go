"use client";

import { useEffect, useState } from "react";
import { authMethods } from "./identity-client";

/** Parts of the product only the PostgreSQL server has. SQLite reports none, so their links stay hidden. */
export type ServerFeature = "claims" | "centres";

let known: Promise<readonly ServerFeature[]> | undefined;
const load = () =>
  (known ??= authMethods().then((r) => {
    if (r.ok) return r.value.features ?? [];
    known = undefined; // ask again next time rather than hiding links for good
    return [];
  }));

export function useServerFeature(feature: ServerFeature, live: boolean): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!live) return;
    let current = true;
    void load().then((list) => { if (current) setOn(list.includes(feature)); });
    return () => { current = false; };
  }, [feature, live]);
  return on;
}
