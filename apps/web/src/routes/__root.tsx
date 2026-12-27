import { IconArrowLeft } from "@tabler/icons-react";
import { TanStackDevtools } from "@tanstack/react-devtools";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  type ErrorComponentProps,
  HeadContent,
  Link,
  Scripts,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";
import { audioPlayerTracks, latestSong } from "@lilsbd/catalog/songs";
import { buttonVariants } from "@lilsbd/ui/components/button";
import { Toaster } from "@lilsbd/ui/components/sonner";
import { TooltipProvider } from "@lilsbd/ui/components/tooltip";
import { cn } from "@lilsbd/ui/lib/utils";
import { MiniPlayer } from "#/components/audio/mini-player.tsx";
import { AudioProvider } from "#/components/audio/player.tsx";
import { Footer } from "#/components/layout/footer.tsx";
import { Header } from "#/components/layout/Header.tsx";
import DarkVeil from "#/components/react-bits/dark-veil.tsx";
import { captureWebError } from "#/lib/posthog";
import PostHogProvider from "../integrations/posthog/provider";
import TanStackQueryDevtools from "../integrations/tanstack-query/devtools";
import appCss from "../styles.css?url";

interface MyRouterContext {
  queryClient: QueryClient;
}

const defaultOgImage = latestSong?.artworkUrl ?? "/logo512.png";

export const Route = createRootRouteWithContext<MyRouterContext>()({
  head: () => {
    const title = "Lil SBD | Uptempo Hardcore";
    const description =
      "Lil SBD is an uptempo hardcore artist from eastern France, sharing heavy music and featured releases.";

    return {
      meta: [
        {
          charSet: "utf-8",
        },
        {
          name: "viewport",
          content: "width=device-width, initial-scale=1, viewport-fit=cover",
        },
        {
          name: "mobile-web-app-capable",
          content: "yes",
        },
        {
          name: "apple-mobile-web-app-capable",
          content: "yes",
        },
        {
          name: "apple-mobile-web-app-status-bar-style",
          content: "black-translucent",
        },
        {
          name: "apple-mobile-web-app-title",
          content: "LIL SBD",
        },
        {
          title,
        },
        {
          name: "description",
          content: description,
        },
        {
          name: "theme-color",
          content: "#151124",
        },
        {
          property: "og:type",
          content: "website",
        },
        {
          property: "og:site_name",
          content: "LIL SBD",
        },
        {
          property: "og:title",
          content: title,
        },
        {
          property: "og:description",
          content: description,
        },
        {
          property: "og:image",
          content: defaultOgImage,
        },
        {
          name: "twitter:card",
          content: "summary_large_image",
        },
        {
          name: "twitter:title",
          content: title,
        },
        {
          name: "twitter:description",
          content: description,
        },
        {
          name: "twitter:image",
          content: defaultOgImage,
        },
      ],
      links: [
        {
          rel: "stylesheet",
          href: appCss,
        },
        {
          rel: "icon",
          href: "/favicon.ico",
          sizes: "any",
        },
        {
          rel: "apple-touch-icon",
          href: "/logo192.png",
        },
        {
          rel: "manifest",
          href: "/manifest.json",
        },
      ],
    };
  },
  notFoundComponent: NotFound,
  errorComponent: WebErrorBoundary,
  shellComponent: RootDocument,
});

function WebErrorBoundary({ error, reset }: ErrorComponentProps) {
  useEffect(() => {
    captureWebError(error, { source: "react_error_boundary" });
  }, [error]);

  return (
    <section className="kcontainer section flex min-h-[60vh] flex-col items-start justify-center gap-5">
      <div className="border bg-background/50 px-2.5 py-1 text-xs font-medium tracking-widest uppercase">
        Error
      </div>
      <h1 className="text-4xl font-bold italic md:text-5xl">Something went wrong</h1>
      <p className="max-w-xl text-base text-muted-foreground">
        An unexpected error occurred while loading this page. Try again or return to the homepage.
      </p>
      <div className="mt-2 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => reset()}
          className={buttonVariants({ size: "lg" })}
        >
          Try again
        </button>
        <Link to="/" className={buttonVariants({ size: "lg", variant: "outline" })}>
          <IconArrowLeft data-icon="inline-start" />
          Back to home
        </Link>
      </div>
    </section>
  );
}

function NotFound() {
  return (
    <section className="kcontainer section flex min-h-[60vh] flex-col items-start justify-center gap-5">
      <div className="border bg-background/50 px-2.5 py-1 text-xs font-medium tracking-widest uppercase">
        404
      </div>
      <h1 className="text-5xl font-bold italic md:text-6xl">Page not found</h1>
      <p className="max-w-xl text-lg text-muted-foreground">
        The page you are looking for does not exist or has been moved.
      </p>
      <Link to="/" className={cn(buttonVariants({ size: "lg" }), "mt-2")}>
        <IconArrowLeft data-icon="inline-start" />
        Back to home
      </Link>
    </section>
  );
}

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className="dark scroll-smooth scroll-pt-28 md:scroll-pt-32 lg:scroll-pt-36"
    >
      <head>
        <HeadContent />
      </head>
      <body>
        <PostHogProvider>
          <TooltipProvider>
            <AudioProvider tracks={audioPlayerTracks}>
              <Header />

              <main id="top" className="relative overflow-hidden pt-20">
                <div className="pointer-events-none fixed inset-0 -z-10 transform-gpu opacity-70">
                  <DarkVeil
                    hueShift={0}
                    noiseIntensity={0.02}
                    scanlineIntensity={0.15}
                    speed={1.5}
                    scanlineFrequency={1}
                    warpAmount={5}
                    verticalOffset={0.2}
                  />
                </div>
                {children}
              </main>

              <Footer />
              <MiniPlayer />
              <Toaster theme="dark" richColors position="top-right" />
              <TanStackDevtools
                config={{
                  position: "bottom-right",
                }}
                plugins={[
                  {
                    name: "Tanstack Router",
                    render: <TanStackRouterDevtoolsPanel />,
                  },
                  TanStackQueryDevtools,
                ]}
              />
            </AudioProvider>
          </TooltipProvider>
        </PostHogProvider>
        <Scripts />
      </body>
    </html>
  );
}
