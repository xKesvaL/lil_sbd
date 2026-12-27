import { describe, expect, it } from "vite-plus/test";
import {
  buildCopyFromTemplates,
  DEFAULT_COPY_TEMPLATES,
  normalizeCopyTemplatesConfig,
  renderCopyTemplateString,
} from "./copy-templates";

describe("Configurable Copy Templates & Placeholders", () => {
  it("renders placeholders cleanly and collapses double spaces around empty tokens", () => {
    const solo = renderCopyTemplateString(
      "{{artist}} - {{song}}{{collab}} ({{bpm}} BPM) | {{link}}",
      {
        artist: "LIL SBD",
        song: "INDUZAAG",
        collab: "",
        bpm: "200",
        link: "https://lilsbd.com/listen/induzaag",
      },
    );
    expect(solo).toBe("LIL SBD - INDUZAAG (200 BPM) | https://lilsbd.com/listen/induzaag");

    const collab = renderCopyTemplateString(
      "{{artist}} - {{song}}{{collab}} ({{bpm}} BPM)",
      {
        artist: "LIL SBD",
        song: "PHONKYZAAG",
        collab: " w/ @guest",
        bpm: "205",
      },
    );
    expect(collab).toBe("LIL SBD - PHONKYZAAG w/ @guest (205 BPM)");
  });

  it("applies custom shared Settings copy templates and leaves per-platform overrides un-prefilled", () => {
    const rendered = buildCopyFromTemplates({
      templates: {
        title: "{{song}} by {{artist}} ({{bpm}} BPM)",
        caption: "New {{genre}} cut: {{song}}{{collab}} — {{link}}\n{{release_status}}",
        hookOverlay: "{{bpm}} BPM · {{song}}",
        hashtags: "#{{genre_tag}} #zaagkick #{{artist_tag}} #{{song_tag}}",
      },
      values: {
        artist: "LIL SBD",
        song: "INDUZAAG",
        bpm: "200",
        genre: "Uptempo Hardcore",
        link: "https://lilsbd.com/listen/induzaag",
        collab: "",
        releaseStatus: "Out now",
        cta: "Out everywhere — https://lilsbd.com/listen/induzaag",
      },
    });

    expect(rendered.title).toBe("INDUZAAG by LIL SBD (200 BPM)");
    expect(rendered.caption).toBe(
      "New Uptempo Hardcore cut: INDUZAAG — https://lilsbd.com/listen/induzaag\nOut now",
    );
    expect(rendered.hookOverlayText).toBe("200 BPM · INDUZAAG");
    expect(rendered.hashtags).toEqual(["#uptempohardcore", "#zaagkick", "#lilsbd", "#induzaag"]);
    expect(rendered.platformCopy).toEqual({});
  });

  it("falls back cleanly to built-in defaults when custom templates are blank", () => {
    const rendered = buildCopyFromTemplates({
      templates: normalizeCopyTemplatesConfig({
        title: "   ",
        caption: "",
      }),
      values: {
        artist: "LIL SBD",
        song: "INDUZAAG",
        bpm: "200",
        genre: "Uptempo Hardcore",
        link: "https://lilsbd.com/listen/induzaag",
        collab: "",
        releaseStatus: "Out now",
        cta: "Out everywhere — https://lilsbd.com/listen/induzaag",
      },
    });

    expect(DEFAULT_COPY_TEMPLATES.title).toContain("{{artist}}");
    expect(rendered.title).toBe("LIL SBD - INDUZAAG (200 BPM)");
    expect(rendered.caption).toBe(
      "INDUZAAG (200 BPM). Out everywhere — https://lilsbd.com/listen/induzaag",
    );
    expect(rendered.hashtags).toContain("#lilsbd");
  });
});
