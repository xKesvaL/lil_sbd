import { IconArrowRight } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { Button } from "@lilsbd/ui/components/button";

export const HomeCourse = () => {
  return (
    <section className="kcontainer section grid grid-cols-2 gap-8 md:gap-12 lg:gap-20 items-center">
      <div className="flex flex-col gap-4 bg-background/50 backdrop-blur-md p-6 border">
        <h2 className="text-4xl font-bold">{"A free course for hard music producers"}</h2>
        <p className="text-lg max-w-prose">{"My free course on how to make hard dance music. It covers everything from kick design to mixing, and is built for any hard music producer, even electronic producers. It's 100% free."}</p>
        <Button nativeButton={false} className="w-fit" render={<Link to="/course" />}>
          {"Start the course"}
          <IconArrowRight />
        </Button>
      </div>
    </section>
  );
};
