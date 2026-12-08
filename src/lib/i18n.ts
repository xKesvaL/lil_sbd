// i18n/lib.ts
import type { Locale } from "@/paraglide/runtime";
import type { FileRoutesByTo } from "../routeTree.gen";

type RoutePath = keyof FileRoutesByTo;

const excludedPaths = ["admin", "docs", "api"] as const;

type PublicRoutePath = Exclude<RoutePath, `${string}${(typeof excludedPaths)[number]}${string}`>;

type TranslatedPathname = {
  pattern: string;
  localized: Array<[Locale, string]>;
};

function toUrlPattern(path: string) {
  return (
    path
      // catch-all
      .replace(/\/\$$/, "/:path(.*)?")
      // optional parameters: {-$param}
      .replace(/\{-\$([a-zA-Z0-9_]+)\}/g, ":$1?")
      // named parameters: $param
      .replace(/\$([a-zA-Z0-9_]+)/g, ":$1")
      // remove trailing slash
      .replace(/\/+$/, "")
  );
}

function toLocalizedUrlPattern(locale: Locale, path: string) {
  const localizedPath = toUrlPattern(path);

  if (locale === "en") {
    return localizedPath || "/";
  }

  return `/${locale}${localizedPath}`;
}

function createTranslatedPathnames(
  input: Record<PublicRoutePath, Record<Locale, string>>,
): TranslatedPathname[] {
  return Object.entries(input).map(([pattern, locales]) => ({
    pattern: toUrlPattern(pattern),
    localized: Object.entries(locales).map(
      ([locale, path]) =>
        [locale as Locale, toLocalizedUrlPattern(locale as Locale, path)] satisfies [
          Locale,
          string,
        ],
    ),
  }));
}

export const translatedPathnames = createTranslatedPathnames({
  "/": {
    en: "/",
    de: "/",
    fr: "/",
  },
  // "/course": {
  "/download": {
    en: "/download",
    de: "/download",
    fr: "/telecharger",
  },
  "/listen/$slug": {
    en: "/listen/$slug",
    de: "/listen/$slug",
    fr: "/listen/$slug",
  },
  "/presskit": {
    en: "/presskit",
    de: "/presskit",
    fr: "/presskit",
  },
  "/presskit/download": {
    en: "/presskit/download",
    de: "/presskit/download",
    fr: "/presskit/download",
  },
  // "/course": {
  //   en: "/course",
  //   de: "/kurs",
  //   fr: "/cours",
  // },
  // "/course/$chapterSlug": {
  //   en: "/course/$chapterSlug",
  //   de: "/kurs/$chapterSlug",
  //   fr: "/cours/$chapterSlug",
  // },
  // "/course/$chapterSlug/$lessonSlug": {
  //   en: "/course/$chapterSlug/$lessonSlug",
  //   de: "/kurs/$chapterSlug/$lessonSlug",
  //   fr: "/cours/$chapterSlug/$lessonSlug",
  // },
});
