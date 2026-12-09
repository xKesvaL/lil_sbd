import { createFileRoute } from "@tanstack/react-router";
import { CourseHero } from "#/containers/course/course-hero.tsx";
import { CourseLandingPage } from "#/containers/course/course-pages.tsx";

export const Route = createFileRoute("/course/")({
  head: () => ({
    meta: [
      {
        title: `${"Hard dance music production for anyone"} | ${"Free Course | Lil SBD"}`,
      },
      {
        name: "description",
        content: "Free hard dance music production course from Lil SBD, covering kicks, sound design, vocals, arrangement, mixing, and publishing.",
      },
    ],
  }),
  component: CoursePage,
});

function CoursePage() {
  return (
    <>
      <CourseHero />
      <CourseLandingPage />
    </>
  );
}
