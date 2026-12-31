import { brandVariables, contrastWithWhite, organization, terms } from "../../../frontend/src/lib/organization";

/** Email-safe design primitives. Dynamic values are escaped before insertion. */
export const escapeEmailHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));

/** Heading and button colours, following UNIMAIL_BRAND_COLOR. */
export function emailColors() {
  const vars = brandVariables(organization());
  return { brand: vars["--brand"] ?? "#0756B5", strong: vars["--brand-2"] ?? "#06458F" };
}

/** The product name as text: many mail programs block pictures, so the logo is not used here. */
export function emailWordmark() {
  const org = organization();
  if (org.appName !== "Mail2Go") return escapeEmailHtml(org.appName);
  const accent = org.accentColor && contrastWithWhite(org.accentColor) >= 3 ? org.accentColor : "#C99A00";
  return `Mail<span style="color:${accent}">2</span><span style="color:${emailColors().strong}">Go</span>`;
}

/** Who sent this: the organisation if it is named, otherwise the product. */
export function emailSender() {
  const org = organization();
  return org.name ? `${org.name} · ${org.appName}` : `${org.appName} Parcel Services`;
}

export function renderBrandedEmail(input: { subject: string; body: string; action?: { label: string; url: string }; preheader?: string; status?: { label: string; background: string; foreground: string } }) {
  const e = escapeEmailHtml;
  const { brand } = emailColors();
  const paragraphs = input.body.split("\n\n").map((p) => `<p style="margin:0 0 16px">${e(p).replace(/\n/g, "<br>")}</p>`).join("");
  const status = input.status ? `<span style="display:inline-block;background:${input.status.background};color:${input.status.foreground};border-radius:999px;padding:6px 10px;font-size:12px;font-weight:700">${e(input.status.label)}</span>` : "";
  const action = input.action ? `<p style="margin:24px 0"><a href="${e(input.action.url)}" style="display:inline-block;background:${brand};color:#fff;text-decoration:none;font-weight:700;padding:13px 20px;border-radius:9px">${e(input.action.label)}</a></p>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${e(input.subject)}</title><style>@media(prefers-color-scheme:dark){.m2g-card{background:#202124!important;color:#f5f5f5!important}.m2g-muted{color:#c7c7c7!important}.m2g-border{border-color:#4b4b4b!important}}@media(max-width:600px){.m2g-pad{padding-left:18px!important;padding-right:18px!important}}</style></head><body style="margin:0;background:#f7f6f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#17152b"><span style="display:none!important;max-height:0;overflow:hidden">${e(input.preheader ?? input.subject)}</span><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:24px 12px"><table role="presentation" class="m2g-card" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:auto;background:#fff;border:1px solid #ddd8e0;border-radius:16px"><tr><td class="m2g-pad" style="padding:24px 28px 8px;font-size:24px;font-weight:800;color:${brand}">${emailWordmark()}</td></tr><tr><td class="m2g-pad" style="padding:16px 28px 0"><h1 style="margin:0 0 14px;font-size:24px;line-height:1.25">${e(input.subject)}</h1>${status}${paragraphs}${action}<p class="m2g-muted m2g-border" style="margin:24px 0 0;padding-top:16px;border-top:1px solid #eeeaf0;color:#5c5568;font-size:12px;line-height:1.5">${e(terms("Sent by your campus parcel service."))} Please do not reply with passwords, pickup codes or security tokens.</p></td></tr><tr><td class="m2g-pad" style="padding:18px 28px 24px;color:#5c5568;font-size:12px">${e(emailSender())}</td></tr></table></td></tr></table></body></html>`;
}
