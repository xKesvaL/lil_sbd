import { IconArrowRight, IconFolderDown } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { buttonVariants } from "@lilsbd/ui/components/button";
import { cn } from "@lilsbd/ui/lib/utils";

export function PressKitIndexPage() {
  return (
    <section className="kcontainer section flex min-h-[55vh] flex-col items-start justify-center gap-6">
      <div className="border bg-background/50 px-2 py-1 text-xs font-medium tracking-widest uppercase">
        {"Press Kit"}
      </div>

      <h1 className="text-5xl font-bold italic md:text-6xl">{"Press Kit"}</h1>

      <p className="max-w-2xl text-lg text-muted-foreground">
        {"Official press files, logos, high-resolution photos, and bios are available in the download drive."}
      </p>

      <Link
        to="/presskit/download"
        className={cn(buttonVariants({ size: "lg" }), "mt-2")}
      >
        <IconFolderDown data-icon="inline-start" />
        {"Open download drive"}
        <IconArrowRight data-icon="inline-end" />
      </Link>
    </section>
  );
}
