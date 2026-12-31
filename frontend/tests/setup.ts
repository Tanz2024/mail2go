import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";

beforeEach(() => {
  if (typeof window !== "undefined") window.localStorage.clear();
});

// The browser reads the organisation from <html data-org>, which the web server writes (see app/layout.tsx).
if (typeof document !== "undefined") document.documentElement.dataset.org = JSON.stringify({ defaultLanguage: "ms", timeZone: "Asia/Kuala_Lumpur" });
