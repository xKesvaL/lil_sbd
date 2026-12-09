import { IconArrowUpRight } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { Button } from "@lilsbd/ui/components/button";
import { accessibleCourseChapters } from "#/lib/course.ts";

export const CourseHero = () => {
  const totalLessons = accessibleCourseChapters.reduce(
    (count, chapter) => count + chapter.lessons.length,
    0,
  );

  return (
    <section className="kcontainer section">
      <div className="flex flex-col gap-4">
        <h1 className="text-5xl lg:text-6xl font-bold max-w-prose">
          {"Hard dance music production for anyone"}
        </h1>
        <p className="text-lg max-w-prose text-muted-foreground">
          {"A free course built around kicks, melody work, vocals, arranging, mixing, and the decisions that make a track hard. It is aimed at hard music producers, but the techniques and process apply across EDM styles."}
        </p>
        <div className="grid grid-cols-3 gap-4 md:gap-8 mt-6">
          <div className="border p-6 bg-background/50 backdrop-blur-md">
            <span className="text-5xl font-bold">{totalLessons}</span>
            <p className="text-muted-foreground text-lg">{"total lessons"}</p>
          </div>
          <div className="border p-6 bg-background/50 backdrop-blur-md">
            <span className="text-5xl font-bold">{accessibleCourseChapters.length}</span>
            <p className="text-muted-foreground text-lg">{"total chapters"}</p>
          </div>
          <div className="border p-6 bg-background/50 backdrop-blur-md">
            <span className="text-5xl font-bold">100%</span>
            <p className="text-muted-foreground text-lg">{"free course"}</p>
          </div>
        </div>

        <Button
          nativeButton={false}
          className="w-fit mt-4 ml-auto"
          render={
            <Link
              to="/course/$chapterSlug"
              params={{ chapterSlug: accessibleCourseChapters[0]?.slug }}
            />
          }
        >
          {"Start with the introduction"}
          <IconArrowUpRight />
        </Button>
      </div>
    </section>
  );
};
