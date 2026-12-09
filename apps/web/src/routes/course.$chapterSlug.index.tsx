import { createFileRoute } from "@tanstack/react-router";
import { CourseChapterPage, CourseNotFoundPage } from "#/containers/course/course-pages.tsx";
import { findAccessibleCourseChapter } from "#/lib/course.ts";

export const Route = createFileRoute("/course/$chapterSlug/")({
  head: ({ params }) => {
    const chapter = findAccessibleCourseChapter(params.chapterSlug);

    return {
      meta: [
        {
          title: chapter
            ? `${chapter.displayNumber} ${chapter.title} | ${"Free Course | Lil SBD"}`
            : `${"Course page not found"} | ${"Free Course | Lil SBD"}`,
        },
        {
          name: "description",
          content: chapter?.summary ?? "The chapter or lesson you asked for does not exist yet, or it is still private.",
        },
        ...(chapter?.shouldNoindex ? [{ name: "robots", content: "noindex, nofollow" }] : []),
      ],
    };
  },
  component: CourseChapterIndexRoute,
});

function CourseChapterIndexRoute() {
  const { chapterSlug } = Route.useParams();
  const chapter = findAccessibleCourseChapter(chapterSlug);

  if (!chapter) {
    return <CourseNotFoundPage />;
  }

  return <CourseChapterPage chapter={chapter} />;
}
