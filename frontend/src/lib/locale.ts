import { organization } from "./organization";

/** First-visit language, until the visitor picks one (saved as "unimail-locale"). */
export const defaultLocale = () => organization().defaultLanguage;
export const defaultMalay = () => defaultLocale() === "ms";
