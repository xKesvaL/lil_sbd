import {
  IconArrowLeft,
  IconArrowRight,
  IconClock,
  IconDownload,
  IconExternalLink,
  IconPlayerPlay,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { MdxContent } from "#/components/mdx-content.tsx";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button, buttonVariants } from "@lilsbd/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@lilsbd/ui/components/card";
import {
  accessibleCourseChapters,
  type CourseChapterNode,
  type CourseLessonNode,
  courseLandingChapter,
} from "#/lib/course.ts";

function StatusBadge({ status }: { status: "published" | "coming-soon" | "draft" }) {
  if (status === "published") {
    return <Badge>{"Live"}</Badge>;
  }

  if (status === "coming-soon") {
    return <Badge variant="outline">{"Coming soon"}</Badge>;
  }

  return <Badge variant="secondary">{"Draft"}</Badge>;
}

function CourseHeading({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
      <div className="space-y-4">
        {eyebrow ? (
          <Badge
            variant="outline"
            className="border-primary/35 bg-background/40 px-3 py-1 text-[0.7rem] uppercase tracking-[0.28em]"
          >
            {eyebrow}
          </Badge>
        ) : null}
        <div className="space-y-4">
          <h1 className="max-w-4xl text-4xl font-semibold tracking-tight md:text-5xl">{title}</h1>
          {description ? (
            <p className="max-w-3xl text-base leading-8 text-muted-foreground md:text-lg">
              {description}
            </p>
          ) : null}
        </div>
      </div>

      {actions ? <div className="flex flex-wrap gap-3">{actions}</div> : null}
    </div>
  );
}

function DetailList({ items }: { items: string[] }) {
  return (
    <ul className="space-y-3 text-sm leading-7 text-muted-foreground">
      {items.map((item) => (
        <li key={item} className="flex gap-3">
          <span className="mt-2 size-2 shrink-0 rounded-full bg-primary" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

function ResourceList({
  items,
  icon,
}: {
  items: Array<{
    label: string;
    href: string;
    description?: string;
    format?: string;
  }>;
  icon: ReactNode;
}) {
  return (
    <div className="grid gap-3">
      {items.map((item) => (
        <a
          key={`${item.label}-${item.href}`}
          href={item.href}
          target={item.href.startsWith("http") ? "_blank" : undefined}
          rel={item.href.startsWith("http") ? "noreferrer" : undefined}
          className="flex items-start gap-3 border border-border/60 bg-card/40 p-4 transition-colors hover:border-primary/35 hover:bg-card/65"
        >
          <span className="mt-0.5 text-primary">{icon}</span>
          <span className="min-w-0 flex-1 space-y-1">
            <span className="block text-sm font-medium text-foreground">{item.label}</span>
            {item.description ? (
              <span className="block text-sm leading-6 text-muted-foreground">
                {item.description}
              </span>
            ) : null}
          </span>
          {item.format ? (
            <Badge variant="outline">{item.format}</Badge>
          ) : (
            <IconExternalLink className="size-4 shrink-0" />
          )}
        </a>
      ))}
    </div>
  );
}

function ChapterCard({ chapter }: { chapter: CourseChapterNode }) {
  const lessonCount = chapter.lessons.length;

  return (
    <Card className="border border-border/60 bg-card/45 backdrop-blur-sm">
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-3">
            <Badge variant="outline" className="border-primary/25 bg-primary/8">
              {chapter.displayNumber}
            </Badge>
            <CardTitle className="text-2xl">{chapter.title}</CardTitle>
          </div>
          <StatusBadge status={chapter.status} />
        </div>
        <CardDescription className="leading-7">{chapter.summary}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-5">
        {chapter.goals.length > 0 ? <DetailList items={chapter.goals} /> : null}

        <div className="flex flex-wrap gap-2 text-xs uppercase tracking-[0.2em] text-muted-foreground">
          <span>
            {lessonCount} {"lessons"}
          </span>
        </div>
      </CardContent>

      <CardFooter>
        <Link
          to="/course/$chapterSlug"
          params={{ chapterSlug: chapter.slug }}
          className={`${buttonVariants({ size: "lg" })} w-full justify-between`}
        >
          {"Explore chapter"}
          <IconArrowRight />
        </Link>
      </CardFooter>
    </Card>
  );
}

function LessonCard({ chapter, lesson }: { chapter: CourseChapterNode; lesson: CourseLessonNode }) {
  return (
    <Card className="border border-border/60 bg-card/40 backdrop-blur-sm">
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-3">
            <Badge variant="outline" className="border-primary/25 bg-primary/8">
              {lesson.displayNumber}
            </Badge>
            <CardTitle className="text-xl">{lesson.title}</CardTitle>
          </div>
          <StatusBadge status={lesson.status} />
        </div>
        <CardDescription className="leading-7">{lesson.summary}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {lesson.duration ? (
          <div className="inline-flex items-center gap-2 text-sm text-muted-foreground">
            <IconClock className="size-4" />
            <span>
              {"Duration"}: {lesson.duration}
            </span>
          </div>
        ) : null}

        {lesson.prerequisites.length > 0 ? <DetailList items={lesson.prerequisites} /> : null}
      </CardContent>

      <CardFooter>
        <Link
          to="/course/$chapterSlug/$lessonSlug"
          params={{ chapterSlug: chapter.slug, lessonSlug: lesson.slug }}
          className={`${buttonVariants({ variant: lesson.status === "coming-soon" ? "outline" : "default" })} w-full justify-between`}
        >
          {lesson.status === "coming-soon"
            ? "Coming soon"
            : "Open lesson"}
          <IconArrowRight />
        </Link>
      </CardFooter>
    </Card>
  );
}

function MetaGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(18rem,0.8fr)]">{children}</div>
  );
}

export function CourseLandingPage() {
  const totalLessons = accessibleCourseChapters.reduce(
    (count, chapter) => count + chapter.lessons.length,
    0,
  );

  return (
    <main className="kcontainer section pt-28 md:pt-32">
      <div className="space-y-12">
        <section className="border border-primary/18 bg-linear-to-br from-primary/14 via-card/50 to-card/55 p-6 md:p-8 lg:p-10 backdrop-blur-sm">
          <CourseHeading
            eyebrow={"Course"}
            title={"Hard dance music production for anyone"}
            description={"A free course built around kicks, melody work, vocals, arranging, mixing, and the decisions that make a track hard. It is aimed at hard music producers, but the techniques and process apply across EDM styles."}
            actions={
              <>
                {courseLandingChapter ? (
                  <Link
                    to="/course/$chapterSlug"
                    params={{ chapterSlug: courseLandingChapter.slug }}
                    className={buttonVariants({ size: "lg" })}
                  >
                    {"Start with the introduction"}
                    <IconArrowRight />
                  </Link>
                ) : null}
              </>
            }
          />

          <div className="mt-8 grid gap-4 md:grid-cols-3">
            <Card className="border border-border/50 bg-background/40">
              <CardHeader>
                <CardTitle>{accessibleCourseChapters.length}</CardTitle>
                <CardDescription>{"chapters live or mapped"}</CardDescription>
              </CardHeader>
            </Card>
            <Card className="border border-border/50 bg-background/40">
              <CardHeader>
                <CardTitle>{totalLessons}</CardTitle>
                <CardDescription>{"lessons live or planned"}</CardDescription>
              </CardHeader>
            </Card>
            <Card className="border border-border/50 bg-background/40">
              <CardHeader>
                <CardTitle>{"100% free"}</CardTitle>
                <CardDescription>{"No paywall, no gated tier"}</CardDescription>
              </CardHeader>
            </Card>
          </div>
        </section>

        <section className="space-y-6">
          <CourseHeading
            eyebrow={"Curriculum"}
            title={"What the course covers"}
            description={"The roadmap is split into chapters and lessons so you can either go in order or jump straight to the topic you need."}
          />

          {accessibleCourseChapters.length > 0 ? (
            <div className="grid gap-4 lg:grid-cols-2">
              {accessibleCourseChapters.map((chapter) => (
                <ChapterCard key={chapter.slug} chapter={chapter} />
              ))}
            </div>
          ) : (
            <Card className="border border-dashed border-border/60 bg-card/35">
              <CardHeader>
                <CardTitle>{"The roadmap is still being assembled."}</CardTitle>
              </CardHeader>
            </Card>
          )}
        </section>
      </div>
    </main>
  );
}

export function CourseChapterPage({ chapter }: { chapter: CourseChapterNode }) {
  return (
    <main className="kcontainer section pt-28 md:pt-32">
      <div className="space-y-10">
        <section className="space-y-6">
          <Link
            to="/course"
            className="inline-flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <IconArrowLeft className="size-4" />
            {"Back to course"}
          </Link>

          <CourseHeading
            eyebrow={`${chapter.displayNumber} · ${"Chapter"}`}
            title={chapter.title}
            description={chapter.summary}
          />
        </section>

        <MetaGrid>
          <Card className="border border-border/60 bg-card/40 backdrop-blur-sm">
            <CardHeader>
              <CardTitle>{"Chapter overview"}</CardTitle>
              <CardDescription>{"Use this page as the chapter map before you go into the lesson pages."}</CardDescription>
            </CardHeader>
            <CardContent>
              <MdxContent code={chapter.mdx} />
            </CardContent>
          </Card>

          <div className="space-y-4">
            {chapter.goals.length > 0 ? (
              <Card className="border border-border/60 bg-card/40">
                <CardHeader>
                  <CardTitle>{"Learning goals"}</CardTitle>
                </CardHeader>
                <CardContent>
                  <DetailList items={chapter.goals} />
                </CardContent>
              </Card>
            ) : null}

            {chapter.resources.length > 0 ? (
              <Card className="border border-border/60 bg-card/40">
                <CardHeader>
                  <CardTitle>{"Chapter resources"}</CardTitle>
                </CardHeader>
                <CardContent>
                  <ResourceList
                    items={chapter.resources}
                    icon={<IconExternalLink className="size-4" />}
                  />
                </CardContent>
              </Card>
            ) : null}
          </div>
        </MetaGrid>

        {chapter.lessons.length > 0 ? (
          <section className="space-y-6">
            <CourseHeading
              title={"Lessons"}
              description={"Published lessons are live. Coming-soon lessons stay visible so you can see where the chapter is heading."}
            />
            <div className="grid gap-4 xl:grid-cols-2">
              {chapter.lessons.map((lesson) => (
                <LessonCard key={lesson.slug} chapter={chapter} lesson={lesson} />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </main>
  );
}

export function CourseLessonPage({
  chapter,
  lesson,
  nextLesson,
}: {
  chapter: CourseChapterNode;
  lesson: CourseLessonNode;
  nextLesson: CourseLessonNode | null;
}) {
  const showVideo = lesson.status === "published" && lesson.youtubeId;

  return (
    <main className="kcontainer section pt-28 md:pt-32">
      <div className="space-y-10">
        <section className="space-y-6">
          <Link
            to="/course/$chapterSlug"
            params={{ chapterSlug: chapter.slug }}
            className="inline-flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <IconArrowLeft className="size-4" />
            {"Back to chapter"}
          </Link>

          <CourseHeading
            eyebrow={`${lesson.displayNumber} · ${chapter.title}`}
            title={lesson.title}
            description={lesson.summary}
            actions={<StatusBadge status={lesson.status} />}
          />
        </section>

        <MetaGrid>
          <div className="space-y-4">
            {showVideo ? (
              <div className="overflow-hidden border border-border/60 bg-card/45">
                <div className="aspect-video">
                  <iframe
                    title={lesson.title}
                    src={`https://www.youtube.com/embed/${lesson.youtubeId}`}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                    allowFullScreen
                    className="size-full"
                  />
                </div>
              </div>
            ) : (
              <Card className="border border-dashed border-primary/25 bg-primary/6">
                <CardHeader>
                  <CardTitle>{"This lesson is planned, but not live yet."}</CardTitle>
                  <CardDescription className="leading-7">
                    {"The roadmap stays public on purpose so you can see what is coming and how the chapter is structured."}
                  </CardDescription>
                </CardHeader>
              </Card>
            )}

            <Card className="border border-border/60 bg-card/40 backdrop-blur-sm">
              <CardHeader>
                <CardTitle>{"Lesson notes"}</CardTitle>
              </CardHeader>
              <CardContent>
                <MdxContent code={lesson.mdx} />
              </CardContent>
            </Card>
          </div>

          <div className="space-y-4">
            {lesson.duration ? (
              <Card className="border border-border/60 bg-card/40">
                <CardHeader>
                  <CardTitle>{"Duration"}</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                    <IconClock className="size-4" />
                    <span>{lesson.duration}</span>
                  </div>
                </CardContent>
              </Card>
            ) : null}

            {lesson.prerequisites.length > 0 ? (
              <Card className="border border-border/60 bg-card/40">
                <CardHeader>
                  <CardTitle>{"Before you start"}</CardTitle>
                </CardHeader>
                <CardContent>
                  <DetailList items={lesson.prerequisites} />
                </CardContent>
              </Card>
            ) : null}

            {lesson.toolsUsed.length > 0 ? (
              <Card className="border border-border/60 bg-card/40">
                <CardHeader>
                  <CardTitle>{"Tools used"}</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="flex flex-wrap gap-2">
                    {lesson.toolsUsed.map((tool) => (
                      <Badge
                        key={tool}
                        variant="outline"
                        className="border-border/60 bg-background/35"
                      >
                        {tool}
                      </Badge>
                    ))}
                  </div>
                </CardContent>
              </Card>
            ) : null}

            {lesson.resources.length > 0 ? (
              <Card className="border border-border/60 bg-card/40">
                <CardHeader>
                  <CardTitle>{"Useful links"}</CardTitle>
                </CardHeader>
                <CardContent>
                  <ResourceList
                    items={lesson.resources}
                    icon={<IconExternalLink className="size-4" />}
                  />
                </CardContent>
              </Card>
            ) : null}

            {lesson.downloads.length > 0 ? (
              <Card className="border border-border/60 bg-card/40">
                <CardHeader>
                  <CardTitle>{"Downloads"}</CardTitle>
                </CardHeader>
                <CardContent>
                  <ResourceList
                    items={lesson.downloads}
                    icon={<IconDownload className="size-4" />}
                  />
                </CardContent>
              </Card>
            ) : null}

            {showVideo ? (
              <Button asChild size="lg" className="w-full justify-between">
                <a
                  href={`https://www.youtube.com/watch?v=${lesson.youtubeId}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {"Watch on YouTube"}
                  <IconPlayerPlay />
                </a>
              </Button>
            ) : null}

            {nextLesson ? (
              <Card className="border border-primary/20 bg-linear-to-br from-primary/10 via-card/55 to-card/55">
                <CardHeader>
                  <CardDescription>{"Up next"}</CardDescription>
                  <CardTitle>
                    {nextLesson.displayNumber} {nextLesson.title}
                  </CardTitle>
                </CardHeader>
                <CardFooter>
                  <Link
                    to="/course/$chapterSlug/$lessonSlug"
                    params={{
                      chapterSlug: chapter.slug,
                      lessonSlug: nextLesson.slug,
                    }}
                    className={`${buttonVariants({ variant: nextLesson.status === "coming-soon" ? "outline" : "default" })} w-full justify-between`}
                  >
                    {nextLesson.status === "coming-soon"
                      ? "Coming soon"
                      : "Open lesson"}
                    <IconArrowRight />
                  </Link>
                </CardFooter>
              </Card>
            ) : null}
          </div>
        </MetaGrid>
      </div>
    </main>
  );
}

export function CourseNotFoundPage() {
  return (
    <main className="kcontainer section pt-28 md:pt-32">
      <Card className="border border-dashed border-border/60 bg-card/35">
        <CardHeader>
          <CardTitle className="text-3xl">{"Course page not found"}</CardTitle>
          <CardDescription className="max-w-2xl leading-7">
            {"The chapter or lesson you asked for does not exist yet, or it is still private."}
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Link to="/course" className={buttonVariants()}>
            {"Back to the course"}
            <IconArrowRight />
          </Link>
        </CardFooter>
      </Card>
    </main>
  );
}
