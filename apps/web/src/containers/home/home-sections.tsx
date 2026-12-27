import {
  // IconArrowRight,
  // IconBooks,
  IconBrandInstagram,
  IconBrandSoundcloud,
  IconBrandSpotify,
  IconBrandTiktok,
  IconBrandYoutube,
  IconExternalLink,
  IconMail,
  IconMusic,
  IconPlayerPlay,
  // IconSparkles,
} from "@tabler/icons-react";
import type { ComponentType, SVGProps } from "react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@lilsbd/ui/components/accordion";
import { Badge } from "@lilsbd/ui/components/badge";
import { buttonVariants } from "@lilsbd/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@lilsbd/ui/components/card";
import { listenProviderOrder, providerConfig, type Song } from "@lilsbd/catalog/providers";
import { socials } from "#/lib/socials.ts";
import { trackWebEvent } from "#/lib/posthog";
import { latestSong, sortedSongs } from "@lilsbd/catalog/songs";
import { cn } from "@lilsbd/ui/lib/utils";

type SectionHeadingProps = {
  eyebrow?: string;
  title: string;
  description?: string;
  align?: "left" | "center";
};

type SocialLink = {
  href: string;
  label: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
};

const socialLinks: SocialLink[] = [
  {
    href: socials.instagram,
    label: "Instagram",
    Icon: IconBrandInstagram,
  },
  {
    href: socials.tiktok,
    label: "TikTok",
    Icon: IconBrandTiktok,
  },
  {
    href: socials.spotify,
    label: "Spotify",
    Icon: IconBrandSpotify,
  },
  {
    href: socials.youtube,
    label: "YouTube",
    Icon: IconBrandYoutube,
  },
  {
    href: socials.soundcloud,
    label: "SoundCloud",
    Icon: IconBrandSoundcloud,
  },
];

// const featureCards = [
//   {
//     title: () => "Zaag pressure",
//     description: () => "Hard kicks and aggressive energy, but arranged so the track still has movement and shape.",
//     Icon: IconSparkles,
//   },
//   {
//     title: () => "A clearer direction",
//     description: () => "The project leans into weight, tension, and identity instead of empty loudness for its own sake.",
//     Icon: IconMusic,
//   },
//   {
//     title: () => "Useful for producers too",
//     description: () => "A free course gives producers a serious way into the same process without turning the site into a sales funnel.",
//     Icon: IconBooks,
//   },
// ] as const;

// const focusItems = [
//   () => "Uptempo hardcore where the kicks serve the track instead of swallowing it whole",
//   () => "Energy made for late sets, not for sitting quietly in the background",
//   () => "A stronger musical backbone under the aggression",
//   () => "A free resource for producers who care about technique",
// ] as const;

// const courseItems = [
//   () => "Kick building from simple starts to usable results",
//   () => "Sound design for harder drops, leads, and textures",
//   () => "Mixing choices that keep aggression clean and focused",
//   () => "Samples, workflow, and what actually matters in the session",
// ] as const;

const faqItems = [
  {
    value: "sound",
    question: () => "What kind of sound is Lil SBD after?",
    answer: () => "Fast, heavy uptempo hardcore with zaag kicks, but without dropping the parts that make a track feel alive. The aim is impact with tension, structure, and actual intent behind it.",
  },
  // {
  //   value: "course",
  //   question: () => "Is the course only for uptempo producers?",
  //   answer: () => "No. It is built from a hard-music perspective, but most of the kick work, sound design, sample choices, and mixing ideas still apply across EDM.",
  // },
  {
    value: "contact",
    question: () => "Can I reach out directly?",
    answer: () => "Yes. Use the email below if you want the most direct route for bookings, collabs, or questions. The socials are there for the rest.",
  },
] as const;

function SectionHeading({ eyebrow, title, description, align = "left" }: SectionHeadingProps) {
  return (
    <div className={cn("flex flex-col gap-3", align === "center" && "items-center text-center")}>
      {eyebrow ? (
        <Badge
          variant="outline"
          className="border-primary/35 bg-background/40 px-3 py-1 text-[0.7rem] tracking-[0.28em] uppercase"
        >
          {eyebrow}
        </Badge>
      ) : null}
      <div className="space-y-3">
        <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">{title}</h2>
        {description ? (
          <p className="max-w-3xl text-base leading-7 text-muted-foreground md:text-lg">
            {description}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function getPreferredSongLink(song: Song | null | undefined) {
  if (!song) {
    return null;
  }

  for (const provider of listenProviderOrder) {
    const href =
      "spotify" in song.links
        ? song.links[provider]
        : provider === "soundcloud" || provider === "youtube"
          ? song.links[provider]
          : undefined;

    if (href) {
      return { href, provider, ...providerConfig[provider] };
    }
  }

  return null;
}

export function HomeSections() {
  const musicHighlights = [
    {
      eyebrow: "Start here",
      title: "Newest release",
      description: "The best place for a first listen if you want to get a feel of what I do, today.",
      song: latestSong,
    },
    {
      eyebrow: "Harder",
      title: "On the harder side",
      description: "Here's one song that leans into being as hard as possible, but still feels like me.",
      song: sortedSongs.find((song) => song.slug === "hardcore-power") ?? sortedSongs[1] ?? null,
    },
    {
      eyebrow: "More than zaag",
      title: "For the balance",
      description: "A song that shows that it's more than just zaag.",
      song:
        sortedSongs.find((song) => song.slug === "more-than-friends") ??
        sortedSongs.find((song) => song.slug === "kino") ??
        sortedSongs[2] ??
        null,
    },
  ] as const;

  return (
    <>
      {/* <section id="about" className="kcontainer section">
        <div className="grid gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))_minmax(0,1.2fr)]">
          {featureCards.map(({ title, description, Icon }) => (
            <Card key={title()} className="border border-border/60 bg-card/40 backdrop-blur-sm">
              <CardHeader>
                <div className="flex size-11 items-center justify-center rounded-full border border-primary/35 bg-primary/12 text-primary">
                  <Icon className="size-5" />
                </div>
                <CardTitle className="text-xl">{title()}</CardTitle>
                <CardDescription className="leading-7">{description()}</CardDescription>
              </CardHeader>
            </Card>
          ))}

          <Card className="border border-primary/20 bg-linear-to-br from-primary/12 via-card/60 to-card/60 backdrop-blur-sm">
            <CardHeader>
              <CardTitle className="text-xl">{"Core of the project"}</CardTitle>
              <CardDescription className="leading-7">
                {"The project is built around a few things that matter more than trend chasing."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="space-y-3 text-sm leading-7 text-muted-foreground">
                {focusItems.map((item) => (
                  <li key={item()} className="flex gap-3">
                    <span className="mt-2 size-2 shrink-0 rounded-full bg-primary" />
                    <span>{item()}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </section> */}

      <section id="music" className="kcontainer section pt-0">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <SectionHeading
              eyebrow={"Music"}
              title={"Where to start listening"}
              description={"If you never heard of me before, here's where to start:"}
            />

            {getPreferredSongLink(latestSong) ? (
              <a
                href={getPreferredSongLink(latestSong)?.href}
                target="_blank"
                rel="noreferrer"
                onClick={() => {
                  const link = getPreferredSongLink(latestSong);
                  if (link) {
                    trackWebEvent("web_streaming_link_click", {
                      provider: link.provider,
                      track_slug: latestSong?.slug,
                      track_title: latestSong?.title,
                      placement: "home_music",
                    });
                  }
                }}
                className={cn(buttonVariants({ size: "lg" }), "w-full lg:w-auto")}
              >
                <IconPlayerPlay />
                {"Start with the music"}
              </a>
            ) : null}
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            {musicHighlights.map((highlight) => {
              const primaryLink = getPreferredSongLink(highlight.song);

              return (
                <Card
                  key={highlight.title}
                  className="overflow-hidden border border-border/60 bg-card/40 backdrop-blur-sm pt-0"
                >
                  <div className="relative aspect-8/7 overflow-hidden">
                    {highlight.song?.artworkUrl ? (
                      <img
                        src={highlight.song.artworkUrl}
                        alt={highlight.song.title}
                        className="size-full object-cover aspect-square"
                        loading="lazy"
                      />
                    ) : (
                      <div className="size-full bg-linear-to-br from-primary/30 via-card to-background" />
                    )}
                    <div className="absolute inset-0 bg-linear-to-t from-background via-background/30 to-transparent" />
                    <div className="absolute left-5 top-5">
                      <Badge variant="secondary" className="bg-background/75 backdrop-blur-sm">
                        {highlight.eyebrow}
                      </Badge>
                    </div>
                  </div>

                  <CardHeader className="gap-3">
                    <CardTitle className="text-xl">{highlight.title}</CardTitle>
                    <CardDescription className="leading-7">{highlight.description}</CardDescription>
                  </CardHeader>
                  <CardContent className="mt-auto flex items-end justify-between gap-4">
                    <div>
                      <p className="font-medium">
                        {highlight.song?.title ?? "Latest release"}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {highlight.song?.album ?? highlight.song?.artists.join(" & ")}
                      </p>
                    </div>
                    {primaryLink ? (
                      <a
                        href={primaryLink.href}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() =>
                          trackWebEvent("web_streaming_link_click", {
                            provider: primaryLink.provider,
                            track_slug: highlight.song?.slug,
                            track_title: highlight.song?.title,
                            placement: "home_music",
                          })
                        }
                        className={cn(
                          buttonVariants({ variant: "outline", size: "sm" }),
                          "shrink-0 rounded-full border-border/70 bg-background/65 backdrop-blur-sm",
                        )}
                      >
                        <IconExternalLink className="size-4" />
                        {primaryLink.label()}
                      </a>
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      </section>

      {/* Course section commented out */}
      {/* <section id="course" className="kcontainer section pt-0">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] lg:gap-10">
          <div className="space-y-5 rounded-[2rem] border border-border/60 bg-card/45 p-6 backdrop-blur-sm md:p-8">
            <SectionHeading
              eyebrow={"See the free course"}
              title={"A free course for hard music producers"}
              description={"A practical course for people who want real production process, not generic advice."}
            />

            <p className="text-base leading-8 text-muted-foreground">{"The course is free and aimed first at hard music producers, but the workflow translates well to anyone making EDM. It covers kicks, sound design, mixing, samples, and the decisions that make a track actually hit instead of just clipping harder."}</p>

            <a href="#contact" className={cn(buttonVariants({ size: "lg" }), "w-full sm:w-auto")}>
              <IconArrowRight />
              {"Ask about the free course"}
            </a>
          </div>

          <div className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {courseItems.map((item) => (
                <Card
                  key={item()}
                  size="sm"
                  className="border border-border/60 bg-background/40 backdrop-blur-sm"
                >
                  <CardContent className="flex gap-3 pt-4">
                    <span className="mt-1 size-2.5 shrink-0 rounded-full bg-primary" />
                    <p className="leading-7 text-muted-foreground">{item()}</p>
                  </CardContent>
                </Card>
              ))}
            </div>

            <Card className="border border-primary/20 bg-linear-to-br from-primary/10 via-card/60 to-card/60 backdrop-blur-sm">
              <CardHeader>
                <CardTitle>{"Who it is for"}</CardTitle>
                <CardDescription>{"Clear on who it is for and what it actually covers."}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 text-sm leading-7 text-muted-foreground">
                <p>{"It is built for hard music first, but producers from other EDM styles will still get value out of the sound design, kick work, and mixing logic."}</p>
                <p>{"It stays focused on production. No artist-growth filler, no vague mindset talk, just the technical side and the choices behind the sound."}</p>
              </CardContent>
            </Card>
          </div>
        </div>
      </section> */}

      <section className="kcontainer section pt-0">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-10">
          <SectionHeading
            title={"FAQ"}
            description={"The obvious questions people tend to have before they decide to stay, listen, or reach out."}
          />

          <Accordion className="border-border/60 bg-card/45 backdrop-blur-sm">
            {faqItems.map((item) => (
              <AccordionItem key={item.value} value={item.value}>
                <AccordionTrigger className="px-5 py-4 text-base">
                  {item.question()}
                </AccordionTrigger>
                <AccordionContent className="px-5 pb-5 text-sm leading-7 text-muted-foreground">
                  <p>{item.answer()}</p>
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </div>
      </section>

      <section id="contact" className="kcontainer section pt-0">
        <div className="rounded-[2rem] border border-border/60 bg-card/45 p-6 backdrop-blur-sm md:p-8">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <SectionHeading
              title={"Bookings, socials, and direct contact"}
              description={"For bookings, collabs, or general questions, drop a DM on Instagram or send an email."}
            />

            <div className="flex flex-wrap items-center gap-3">
              <a
                href={socials.mailto}
                onClick={() =>
                  trackWebEvent("web_contact_click", { channel: "email", label: "Email Lil SBD" })
                }
                className={cn(buttonVariants({ size: "lg" }), "w-full sm:w-auto")}
              >
                <IconMail />
                {"Email Lil SBD"}
              </a>
              <a
                href="#top"
                className={cn(
                  buttonVariants({ variant: "outline", size: "lg" }),
                  "w-full sm:w-auto",
                )}
              >
                <IconMusic />
                {"Start with the music"}
              </a>
            </div>
          </div>

          <div className="mt-6 flex items-center gap-3 rounded-[1.25rem] border border-primary/25 bg-primary/8 px-4 py-3 text-sm">
            <IconMail className="size-4.5 shrink-0 text-primary" />
            <a
              href={socials.mailto}
              className="font-medium text-foreground underline-offset-4 hover:underline"
            >
              {socials.email}
            </a>
          </div>

          <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {socialLinks.map(({ href, label, Icon }) => (
              <a
                key={label}
                href={href}
                target="_blank"
                rel="noreferrer"
                onClick={() =>
                  trackWebEvent("web_contact_click", { channel: "social", label })
                }
                className="flex items-center justify-between gap-3 rounded-[1.5rem] border border-border/60 bg-background/55 px-4 py-4 transition-colors hover:bg-background/75"
              >
                <span className="flex items-center gap-3">
                  <span className="flex size-10 items-center justify-center rounded-full border border-primary/30 bg-primary/10 text-primary">
                    <Icon className="size-5" />
                  </span>
                  <span className="font-medium">{label}</span>
                </span>
                <IconExternalLink className="size-4 text-muted-foreground" />
              </a>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
