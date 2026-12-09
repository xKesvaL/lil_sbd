import { createFileRoute } from "@tanstack/react-router";
import { CourseLessonPage, CourseNotFoundPage } from "#/containers/course/course-pages.tsx";
import { findAccessibleCourseChapter, findAccessibleCourseLesson } from "#/lib/course.ts";

export const Route = createFileRoute("/course/$chapterSlug/$lessonSlug")({
  head: ({ params }) => {
    const chapter = findAccessibleCourseChapter(params.chapterSlug);
    const lesson = findAccessibleCourseLesson(params.chapterSlug, params.lessonSlug);

    return {
      meta: [
        {
          title: lesson
            ? `${lesson.displayNumber} ${lesson.title} | ${"Free Course | Lil SBD"}`
            : `${"Course page not found"} | ${"Free Course | Lil SBD"}`,
        },
        {
          name: "description",
          content: lesson?.summary ?? "The chapter or lesson you asked for does not exist yet, or it is still private.",
        },
        ...((lesson?.shouldNoindex ?? chapter?.shouldNoindex)
          ? [{ name: "robots", content: "noindex, nofollow" }]
          : []),
      ],
    };
  },
  component: CourseLessonRoute,
});

function CourseLessonRoute() {
  const { chapterSlug, lessonSlug } = Route.useParams();
  const chapter = findAccessibleCourseChapter(chapterSlug);
  const lesson = findAccessibleCourseLesson(chapterSlug, lessonSlug);

  if (!chapter || !lesson) {
    return <CourseNotFoundPage />;
  }

  const lessonIndex = chapter.lessons.findIndex((entry) => entry.slug === lesson.slug);
  const nextLesson = chapter.lessons[lessonIndex + 1] ?? null;

  return <CourseLessonPage chapter={chapter} lesson={lesson} nextLesson={nextLesson} />;
}
