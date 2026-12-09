import {
  IconBrandApple,
  IconBrandSoundcloud,
  IconBrandSpotify,
  IconBrandYoutube,
} from "@tabler/icons-react";
import type { ComponentType, SVGProps } from "react";
import { IconBrandYoutubeMusic } from "./icons/icon-brand-youtube-music";

export const listenProviderOrder = [
  "spotify",
  "soundcloud",
  "youtubeMusic",
  "appleMusic",
  "youtube",
] as const;

export type ListenProvider = (typeof listenProviderOrder)[number];

type PlatformSong = Record<ListenProvider, string>;

type BootlegSong = Record<Extract<ListenProvider, "youtube" | "soundcloud">, string>;

export interface Song {
  slug: string;
  title: string;
  artists: string[];
  releaseDate: Date;
  artworkUrl?: string;
  links: PlatformSong | BootlegSong;
  urlWAV: string;
  urlMP3: string;
  album?: string;
  /** Set to `false` to hide this track from the free download page. Defaults to downloadable. */
  downloadable?: boolean;
}

type ProviderConfig = {
  label: () => string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
  className: string;
};

export const providerConfig: Record<ListenProvider, ProviderConfig> = {
  spotify: {
    label: () => "Spotify",
    Icon: IconBrandSpotify,
    className:
      "bg-[#1ed760] text-[#03150b] hover:text-[#03150b] hover:bg-[#34e26f] focus-visible:ring-[#1ed760]/40",
  },
  soundcloud: {
    label: () => "SoundCloud",
    Icon: IconBrandSoundcloud,
    className:
      "bg-linear-to-r from-[#ff6a00] to-[#ff8f1f] text-white hover:from-[#ff7a1a] hover:to-[#ffa43d] focus-visible:ring-[#ff7a1a]/40",
  },
  youtubeMusic: {
    label: () => "YouTube Music",
    Icon: IconBrandYoutubeMusic,
    className: "bg-[#f30045] text-white hover:bg-[#ff245f] focus-visible:ring-[#f30045]/40",
  },
  appleMusic: {
    label: () => "Apple Music",
    Icon: IconBrandApple,
    className:
      "bg-linear-to-r from-[#fa243c] to-[#fb5c74] text-white hover:from-[#ff3d56] hover:to-[#ff7288] focus-visible:ring-[#fb5c74]/40",
  },
  youtube: {
    label: () => "YouTube",
    Icon: IconBrandYoutube,
    className: "bg-[#ff0000] text-white hover:bg-[#ff1a1a] focus-visible:ring-[#ff0000]/40",
  },
};
