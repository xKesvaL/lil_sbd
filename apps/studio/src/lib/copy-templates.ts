import type { CopyTemplatesConfig, PlatformCopyVariants } from "@lilsbd/db/schema";

export interface CopyTemplatePlaceholderDef {
  key: string;
  token: string;
  label: string;
  description: string;
}

export const COPY_TEMPLATE_PLACEHOLDERS: CopyTemplatePlaceholderDef[] = [
  {
    key: "artist",
    token: "{{artist}}",
    label: "Artist Name",
    description: "Your stage name from Settings (e.g. LIL SBD)",
  },
  {
    key: "song",
    token: "{{song}}",
    label: "Song Name",
    description: "Track title (or video topic in Creator mode)",
  },
  {
    key: "bpm",
    token: "{{bpm}}",
    label: "BPM",
    description: "Detected or catalog BPM (e.g. 200)",
  },
  {
    key: "genre",
    token: "{{genre}}",
    label: "Genre",
    description: "Track genre tag or artist genre",
  },
  {
    key: "link",
    token: "{{link}}",
    label: "Link",
    description: "Track /listen smart link, /download link, or bio link",
  },
  {
    key: "collab",
    token: "{{collab}}",
    label: "Collab Credit",
    description: 'Collaborator credit (e.g. " w/ @artist"), empty if solo',
  },
  {
    key: "release_status",
    token: "{{release_status}}",
    label: "Release Status",
    description: '"Out now", "Free download", "Drops in 3 days", or "Dropping soon"',
  },
  {
    key: "cta",
    token: "{{cta}}",
    label: "Smart CTA",
    description: "Release-aware call to action + link",
  },
  {
    key: "hashtags",
    token: "{{hashtags}}",
    label: "Hashtags",
    description: "Rendered hashtags line (if you want tags inline in your caption)",
  },
  {
    key: "artist_tag",
    token: "{{artist_tag}}",
    label: "Artist Tag",
    description: "Hashtag-safe artist name without # (e.g. lilsbd)",
  },
  {
    key: "genre_tag",
    token: "{{genre_tag}}",
    label: "Genre Tag",
    description: "Hashtag-safe primary genre without # (e.g. uptempohardcore)",
  },
  {
    key: "song_tag",
    token: "{{song_tag}}",
    label: "Song Tag",
    description: "Hashtag-safe song title without # (e.g. induzaag)",
  },
];

export const DEFAULT_COPY_TEMPLATES: Required<CopyTemplatesConfig> = {
  title: "{{artist}} - {{song}}{{collab}} ({{bpm}} BPM)",
  caption: "{{song}}{{collab}} ({{bpm}} BPM). {{cta}}",
  hookOverlay: "{{song}} · {{bpm}} BPM",
  hashtags: "#{{genre_tag}} #musicproducer #{{artist_tag}}",
};

export interface CopyTemplateContextValues {
  artist: string;
  song: string;
  bpm: string;
  genre: string;
  link: string;
  collab: string;
  releaseStatus: string;
  cta: string;
  isFreeDownload?: boolean;
  notes?: string;
}

export interface RenderedTemplateCopy {
  title: string;
  caption: string;
  hookOverlayText: string;
  hashtags: string[];
  platformCopy: PlatformCopyVariants;
}

export function slugifyHashtagToken(raw: string | null | undefined, maxLen = 24): string {
  return (raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, maxLen);
}

export function buildDefaultHashtagsList(stageName: string, genre?: string | null): string[] {
  const artistTag = slugifyHashtagToken(stageName, 24);
  const genreTokens = (genre ?? "")
    .toLowerCase()
    .split(/[/,&|]+/)
    .map((part) => slugifyHashtagToken(part, 22))
    .filter((t) => t.length >= 3);

  const tags: string[] = [];
  for (const g of genreTokens.slice(0, 2)) {
    tags.push(`#${g}`);
  }
  if (tags.length === 0) {
    tags.push("#newmusic", "#electronicmusic");
  }
  tags.push("#musicproducer");
  if (artistTag.length >= 2) {
    tags.push(`#${artistTag}`);
  }
  return normalizeHashtagList(tags).slice(0, 4);
}

export function normalizeHashtagList(tags: string[]): string[] {
  const cleaned = tags
    .map((t) => t.trim().replace(/\s+/g, ""))
    .map((t) => t.replace(/^#+/, ""))
    .filter((t) => t.length >= 1)
    .map((t) => `#${t.toLowerCase()}`);
  return Array.from(new Set(cleaned)).slice(0, 8);
}

export function parseHashtagsFromString(raw: string, fallback: string[]): string[] {
  const tokens = raw
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && t !== "#");
  const normalized = normalizeHashtagList(tokens);
  return normalized.length > 0 ? normalized : normalizeHashtagList(fallback);
}

export function renderCopyTemplateString(
  template: string,
  values: Record<string, string>,
): string {
  const replaced = template.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_match, rawKey: string) => {
    const key = rawKey.toLowerCase();
    return key in values ? values[key]! : "";
  });

  return replaced
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function normalizeCopyTemplatesConfig(
  raw?: CopyTemplatesConfig | null,
): CopyTemplatesConfig {
  if (!raw) return {};
  const clean = (val: string | undefined, max: number): string | undefined => {
    if (val === undefined) return undefined;
    const trimmed = val.trim();
    return trimmed ? trimmed.slice(0, max) : "";
  };
  return {
    ...(raw.title !== undefined ? { title: clean(raw.title, 200) } : {}),
    ...(raw.caption !== undefined ? { caption: clean(raw.caption, 1000) } : {}),
    ...(raw.hookOverlay !== undefined ? { hookOverlay: clean(raw.hookOverlay, 160) } : {}),
    ...(raw.hashtags !== undefined ? { hashtags: clean(raw.hashtags, 300) } : {}),
  };
}

/**
 * Renders shared post copy (`All (Shared)`) strictly from the user's configured
 * Copy Templates and placeholder values — zero AI calls.
 * Per-platform overrides (`platformCopy`) are intentionally left empty so YouTube Shorts,
 * Instagram Reels, and TikTok stay un-prefilled and inherit the shared copy unless edited per post.
 */
export function buildCopyFromTemplates(params: {
  templates?: CopyTemplatesConfig | null;
  values: CopyTemplateContextValues;
  isCreatorBrandMode?: boolean;
}): RenderedTemplateCopy {
  const { templates, values, isCreatorBrandMode = false } = params;
  const primaryGenreWord = values.genre.split(/[/,&|]/)[0]?.trim() || values.genre || "Music";
  const artistTag = slugifyHashtagToken(values.artist, 24) || "artist";
  const genreTag = slugifyHashtagToken(primaryGenreWord, 22) || "newmusic";
  const songTag = slugifyHashtagToken(values.song, 24) || "track";

  const baseTokens: Record<string, string> = {
    artist: values.artist.trim(),
    song: values.song.trim(),
    bpm: values.bpm.trim(),
    genre: primaryGenreWord,
    link: values.link.trim(),
    collab: values.collab,
    release_status: values.releaseStatus.trim(),
    cta: values.cta.trim(),
    artist_tag: artistTag,
    genre_tag: genreTag,
    song_tag: songTag,
    notes: values.notes?.trim() ?? "",
  };

  const defaultHashtags = buildDefaultHashtagsList(values.artist, values.genre);
  const hashtagsTemplate = templates?.hashtags?.trim();
  const hashtags = hashtagsTemplate
    ? parseHashtagsFromString(renderCopyTemplateString(hashtagsTemplate, baseTokens), defaultHashtags)
    : defaultHashtags;

  const tokensWithHashtags: Record<string, string> = {
    ...baseTokens,
    hashtags: hashtags.join(" "),
  };

  const defaultTitleTemplate = isCreatorBrandMode
    ? "{{song}}"
    : DEFAULT_COPY_TEMPLATES.title;
  const defaultCaptionTemplate = isCreatorBrandMode
    ? values.notes?.trim()
      ? values.link.trim()
        ? "{{notes}}\n\n{{link}}"
        : "{{notes}}"
      : values.link.trim()
        ? "{{song}} — {{link}}"
        : "{{song}}"
    : DEFAULT_COPY_TEMPLATES.caption;
  const defaultHookTemplate = isCreatorBrandMode
    ? "{{song}}"
    : DEFAULT_COPY_TEMPLATES.hookOverlay;

  const titleRaw = renderCopyTemplateString(
    templates?.title?.trim() || defaultTitleTemplate,
    tokensWithHashtags,
  );
  const title = (titleRaw || values.song || values.artist || "New Post").slice(0, 100);

  const captionRaw = renderCopyTemplateString(
    templates?.caption?.trim() || defaultCaptionTemplate,
    tokensWithHashtags,
  );
  const caption = (captionRaw || title).slice(0, 600);

  const hookRaw = renderCopyTemplateString(
    templates?.hookOverlay?.trim() || defaultHookTemplate,
    tokensWithHashtags,
  );
  const hookOverlayText = hookRaw.slice(0, 90);

  return {
    title,
    caption,
    hookOverlayText,
    hashtags,
    platformCopy: {},
  };
}
