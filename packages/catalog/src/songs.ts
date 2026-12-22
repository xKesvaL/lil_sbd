import type { Song } from "./providers";

export type AudioPlayerTrack = {
  id?: string | number;
  url: string;
  title?: string;
  artist?: string;
  artwork?: string;
  images?: string[];
  duration?: number;
  album?: string;
  genre?: string;
  live?: boolean;
  [key: string]: unknown;
};

export const songs: Song[] = [
  {
    slug: "dont-care",
    title: "DON'T CARE",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-11-27"),
    artworkUrl: "/covers/DONT-CARE.png",
    urlWAV: "/songs/dont-care.wav",
    urlMP3: "/songs/dont-care.mp3",
    links: {
      spotify: "https://open.spotify.com/track/3CffY1UUOUqa0QNeI8Cm8h",
      soundcloud: "https://soundcloud.com/lil_sbd/dont-care",
      youtubeMusic: "https://music.youtube.com/watch?v=fqWsyqjclMc",
      appleMusic: "https://music.apple.com/us/song/dont-care/6836069087",
      youtube: "https://www.youtube.com/watch?v=-GVCnijZfnI",
    },
  },
  {
    slug: "intents-2k26-starz-tool",
    title: "INTENTS 2K26 STARZ TOOL",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-10-29"),
    artworkUrl: "/covers/INTENTS-2K26-TOOL.png",
    urlWAV: "/songs/intents-2k26-tool.wav",
    urlMP3: "/songs/intents-2k26-tool.mp3",
    links: {
      spotify: "https://open.spotify.com/track/0CDagpoeCgVqtXThMZDVBd",
      soundcloud: "https://soundcloud.com/lil_sbd/intents-2k26-starz-tool",
      youtubeMusic: "https://music.youtube.com/watch?v=kzxcNp4z7U4&drli=1",
      appleMusic: "https://music.apple.com/us/song/intents-2k26-starz-tool/6824984709",
      youtube: "https://www.youtube.com/watch?v=uHFrIKytg6w",
    },
  },
  {
    slug: "fuck-bouncy",
    title: "FUCK BOUNCY",
    artists: ["LIL SBD", "Nitram"],
    releaseDate: new Date("2026-10-22"),
    artworkUrl: "/covers/FUCK-BOUNCY.png",
    urlWAV: "/songs/fuck-bouncy.wav",
    urlMP3: "/songs/fuck-bouncy.mp3",
    links: {
      spotify: "https://open.spotify.com/track/28NrNCnxibccTRMUmotlFf",
      soundcloud: "https://soundcloud.com/nitramkrach/fuck-bouncy-wav",
      youtubeMusic: "https://music.youtube.com/watch?v=wqDb0k4cpFM&drli=1",
      appleMusic: "https://music.apple.com/us/song/f-k-bouncy-feat-nitram/6823863884",
      youtube: "https://www.youtube.com/watch?v=7MISrgaEYI8",
    },
  },
  {
    slug: "phonkyzaag",
    title: "PHONKYZAAG",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-10-09"),
    artworkUrl: "/covers/PHONKYZAAG.png",
    urlWAV: "/songs/phonkyzaag.wav",
    urlMP3: "/songs/phonkyzaag.mp3",
    links: {
      spotify: "https://open.spotify.com/track/46TYLhbHCAiWFEO9yv6ijK",
      soundcloud: "https://soundcloud.com/lil_sbd/phonkyzaag",
      youtubeMusic: "https://music.youtube.com/watch?v=XGzHYuTOlbU&drli=1",
      appleMusic: "https://music.apple.com/us/song/phonkyzaag/6820182313",
      youtube: "https://www.youtube.com/watch?v=fzPkIPg78xI",
    },
  },
  {
    slug: "get-wrecked-2024-tool",
    title: "GET WRECKED 2024 TOOL (LIL SBD BOOTLEG)",
    artists: ["Dual Damage", "LIL SBD"],
    releaseDate: new Date("2026-09-29"),
    artworkUrl: "/covers/GET-WRECKED-TOOL.png",
    urlWAV: "/songs/get-wrecked-tool.wav",
    urlMP3: "/songs/get-wrecked-tool.mp3",
    links: {
      soundcloud: "https://soundcloud.com/lil_sbd/dual-damage-get-wrecked-lil",
      youtube: "https://www.youtube.com/watch?v=VueG4zPpXMM",
    },
  },
  {
    slug: "induzaag",
    title: "INDUZAAG",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-09-17"),
    artworkUrl: "/covers/INDUZAAG.png",
    urlWAV: "/songs/induzaag.wav",
    urlMP3: "/songs/induzaag.mp3",
    links: {
      spotify: "https://open.spotify.com/track/35g9uCrl9JN140Nr39rhRv",
      soundcloud: "https://soundcloud.com/lil_sbd/induzaag",
      youtubeMusic: "https://music.youtube.com/watch?v=masAv_NvGic",
      appleMusic: "https://music.apple.com/us/song/induzaag/6811643462",
      youtube: "https://www.youtube.com/watch?v=olL8dM5RfFg",
    },
  },
  {
    slug: "party-started",
    title: "PARTY STARTED",
    artists: ["Infliction", "Chapter V", "LIL SBD"],
    releaseDate: new Date("2026-09-04"),
    artworkUrl: "/covers/PARTY-STARTED.png",
    urlWAV: "/songs/party-started.wav",
    urlMP3: "/songs/party-started.mp3",
    links: {
      soundcloud: "https://soundcloud.com/lil_sbd/infliction-party-started-lil",
      youtube: "https://www.youtube.com/watch?v=G-zxaTQghgU",
    },
  },
  {
    slug: "hardcore-power",
    title: "HARDCORE POWER",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-06-25"),
    artworkUrl: "/covers/HARDCORE-POWER.png",
    urlWAV: "/songs/hardcore-power.wav",
    urlMP3: "/songs/hardcore-power.mp3",
    links: {
      appleMusic: "https://music.apple.com/us/song/hardcore-power/6780791187",
      spotify: "https://open.spotify.com/track/02O1UJ5b7hJPu5FLO0cbCL",
      soundcloud: "https://soundcloud.com/lil_sbd/hardcore-power",
      youtubeMusic: "https://music.youtube.com/watch?v=I9eRWDXNknk",
      youtube: "https://www.youtube.com/watch?v=156S9Xze8aE",
    },
  },
  {
    slug: "ascension",
    title: "ASCENSION",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-06-18"),
    artworkUrl: "/covers/DEAD-OPS.png",
    urlWAV: "/songs/ascension.wav",
    urlMP3: "/songs/ascension.mp3",
    links: {
      appleMusic: "https://music.apple.com/us/song/ascension/6777324647",
      soundcloud: "https://soundcloud.com/lil_sbd/ascension?in=lil_sbd/sets/dead-ops-ep",
      spotify: "https://open.spotify.com/track/3yQ5L3oihgzu14Bbgi0B5S",
      youtubeMusic: "https://music.youtube.com/watch?v=dmk7OXcIbvs",
      youtube: "https://www.youtube.com/watch?v=6BRcn6XqyoE",
    },
    album: "DEAD OPS EP",
  },
  {
    slug: "poker-face",
    title: "POKER FACE",
    artists: ["Lady Gaga", "LIL SBD"],
    releaseDate: new Date("2026-06-16"),
    artworkUrl: "/covers/POKER-FACE.png",
    urlWAV: "/songs/poker-face.wav",
    urlMP3: "/songs/poker-face.mp3",
    links: {
      youtube: "https://www.youtube.com/watch?v=YpmI5KBl9F4",
      soundcloud: "https://soundcloud.com/lil_sbd/lady-gaga-poker-face-lil-sbd-uptempo-remix",
    },
  },
  {
    slug: "lock-the-doors",
    title: "LOCK THE DOORS",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-06-11"),
    artworkUrl: "/covers/LOCK-THE-DOORS.png",
    urlWAV: "/songs/lock-the-doors.wav",
    urlMP3: "/songs/lock-the-doors.mp3",
    links: {
      spotify: "https://open.spotify.com/track/4IuXmCMPB6OFbuE9LDtxO6",
      soundcloud: "https://soundcloud.com/lil_sbd/lock-the-doors",
      youtubeMusic: "https://music.youtube.com/watch?v=nzGxeizomMw&drli=1",
      appleMusic: "https://music.apple.com/us/song/lock-the-doors/6772100484",
      youtube: "https://www.youtube.com/watch?v=4Ep1M04PMlY",
    },
    album: "DEAD OPS EP",
  },
  {
    slug: "kino",
    title: "KINO",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-05-28"),
    artworkUrl: "/covers/KINO.png",
    urlWAV: "/songs/kino.wav",
    urlMP3: "/songs/kino.mp3",
    links: {
      spotify: "https://open.spotify.com/track/4Pb0leKqg8EWiWn0O7Q1Cs",
      soundcloud: "https://soundcloud.com/lil_sbd/kino",
      youtubeMusic: "https://music.youtube.com/watch?v=mZSCRoMZFC4",
      appleMusic: "https://music.apple.com/us/song/kino/6771994766",
      youtube: "https://youtu.be/6gpU6_C429A",
    },
    album: "DEAD OPS EP",
  },
  {
    slug: "more-than-friends",
    title: "MORE THAN FRIENDS",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-04-16"),
    artworkUrl: "/covers/MORE-THAN-FRIENDS.png",
    urlWAV: "/songs/more-than-friends.wav",
    urlMP3: "/songs/more-than-friends.mp3",
    links: {
      spotify: "https://open.spotify.com/track/1C2Hkd8XqZNu3V708Lf9Tj",
      soundcloud: "https://soundcloud.com/lil_sbd/more-than-friends",
      youtubeMusic: "https://music.youtube.com/watch?v=Q1U6SSsmxzE",
      appleMusic: "https://music.apple.com/us/song/more-than-friends/6762188183",
      youtube: "https://youtu.be/5KyRxBpREio",
    },
  },
  {
    slug: "got-my-back",
    title: "GOT MY BACK",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-02-26"),
    artworkUrl: "/covers/GOT-MY-BACK.png",
    urlWAV: "/songs/got-my-back.wav",
    urlMP3: "/songs/got-my-back.mp3",
    links: {
      spotify: "https://open.spotify.com/track/0T2AO0GcmNwpCr3Jcd77ej",
      soundcloud: "https://soundcloud.com/lil_sbd/got-my-back",
      youtubeMusic: "https://music.youtube.com/watch?v=k2UGcB_PPHk",
      appleMusic: "https://music.apple.com/us/song/got-my-back/1878913924",
      youtube: "https://youtu.be/0VIha4KsEOw",
    },
  },
  {
    slug: "we-are-damned",
    title: "WE ARE DAMNED",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-02-13"),
    artworkUrl: "/covers/WE-ARE-DAMNED.png",
    urlWAV: "/songs/we-are-damned.wav",
    urlMP3: "/songs/we-are-damned.mp3",
    links: {
      spotify: "https://open.spotify.com/track/4g5vuGKqfsGcTLqpnrnrrA",
      soundcloud: "https://soundcloud.com/lil_sbd/we-are-damned",
      youtubeMusic: "https://music.youtube.com/watch?v=oG2IlqD2C0Q",
      appleMusic: "https://music.apple.com/us/song/we-are-damned/1876450137",
      youtube: "https://youtu.be/6uvgGhsHPvg",
    },
  },
  {
    slug: "top-of-the-world",
    title: "TOP OF THE WORLD",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-01-30"),
    artworkUrl: "/covers/HEAVY-SINGLES.png",
    urlWAV: "/songs/top-of-the-world.wav",
    urlMP3: "/songs/top-of-the-world.mp3",
    links: {
      spotify: "https://open.spotify.com/track/6iMXYux1ScBqWN2lAmf5RP",
      soundcloud: "https://soundcloud.com/lil_sbd/top-of-the-world",
      youtubeMusic: "https://music.youtube.com/watch?v=4W5n_TylSIk",
      appleMusic: "https://music.apple.com/us/song/top-of-the-world/1871851567",
      youtube: "https://youtu.be/jxbquQz5cuc",
    },
    album: "HEAVY SINGLES",
  },
  {
    slug: "caffeine",
    title: "CAFFEINE (THE ASYLUM)",
    artists: ["LIL SBD"],
    releaseDate: new Date("2025-12-19"),
    artworkUrl: "/covers/CAFFEINE.png",
    urlWAV: "/songs/caffeine.wav",
    urlMP3: "/songs/caffeine.mp3",
    links: {
      spotify: "https://open.spotify.com/track/22beoRvDMAXySGuBim15pG",
      soundcloud: "https://soundcloud.com/lil_sbd/caffeine",
      youtubeMusic: "https://music.youtube.com/watch?v=HnjNID3GfUw",
      appleMusic: "https://music.apple.com/us/song/caffeine-the-asylum/1871851566",
      youtube: "https://www.youtube.com/watch?v=ytudBffSOF4",
    },
    album: "HEAVY SINGLES",
  },
  {
    slug: "3-attempts",
    title: "3 ATTEMPTS",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-01-30"),
    artworkUrl: "/covers/HEAVY-SINGLES.png",
    urlWAV: "/songs/3-attempts.wav",
    urlMP3: "/songs/3-attempts.mp3",
    links: {
      spotify: "https://open.spotify.com/track/3vduWEZsxBGoalmMiMDQ7c",
      soundcloud: "https://soundcloud.com/lil_sbd/3-attempts",
      youtubeMusic: "https://music.youtube.com/watch?v=2sZMp4PTgAY",
      appleMusic: "https://music.apple.com/us/song/3-attempts/1871851565",
      youtube: "https://youtu.be/_os2iFQvizE",
    },
    album: "HEAVY SINGLES",
  },
  {
    slug: "squat-day",
    title: "SQUAT DAY",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-01-30"),
    artworkUrl: "/covers/HEAVY-SINGLES.png",
    urlWAV: "/songs/squat-day.wav",
    urlMP3: "/songs/squat-day.mp3",
    links: {
      spotify: "https://open.spotify.com/track/1Lk0xzWBcGg5cSU27Zs53W",
      soundcloud: "https://soundcloud.com/lil_sbd/squat-day",
      youtubeMusic: "https://music.youtube.com/watch?v=IHh1Ywp75Fs",
      appleMusic: "https://music.apple.com/us/song/squat-day/1871851563",
      youtube: "https://youtu.be/o8yD0Nos5HQ",
    },
    album: "HEAVY SINGLES",
  },

  {
    slug: "opener",
    title: "OPENER",
    artists: ["LIL SBD"],
    releaseDate: new Date("2026-01-30"),
    artworkUrl: "/covers/HEAVY-SINGLES.png",
    urlWAV: "/songs/opener.wav",
    urlMP3: "/songs/opener.mp3",
    links: {
      spotify: "https://open.spotify.com/track/24yw8NRGipy3yMF5pgmoZI",
      soundcloud: "https://soundcloud.com/lil_sbd/opener",
      youtubeMusic: "https://music.youtube.com/watch?v=zGCw28R3Tho",
      appleMusic: "https://music.apple.com/us/song/opener/1871851562",
      youtube: "https://youtu.be/496ZjViZQ10",
    },
    album: "HEAVY SINGLES",
  },
  {
    slug: "boom-boom-boom-boom",
    title: "BOOM BOOM BOOM BOOM",
    artists: ["Vengaboys", "LIL SBD"],
    releaseDate: new Date("2025-12-25"),
    artworkUrl: "/covers/BOOM-BOOM-BOOM-BOOM.png",
    urlWAV: "/songs/boom-boom-boom-boom.wav",
    urlMP3: "/songs/boom-boom-boom-boom.mp3",
    links: {
      soundcloud: "https://soundcloud.com/lil_sbd/boom-boom-boom-boom",
      youtube: "https://www.youtube.com/watch?v=afRUR-eJGIs",
    },
  },
  {
    slug: "the-voices",
    title: "THE VOICES",
    artists: ["LIL SBD"],
    releaseDate: new Date("2025-11-20"),
    artworkUrl: "/covers/THE-VOICES.png",
    urlWAV: "/songs/the-voices.wav",
    urlMP3: "/songs/the-voices.mp3",
    links: {
      spotify: "https://open.spotify.com/track/722U9t9cHOyaTb337fGZoc",
      soundcloud: "https://soundcloud.com/lil_sbd/the-voices",
      youtubeMusic: "https://music.youtube.com/watch?v=Uhj_YLb0B7g",
      appleMusic: "https://music.apple.com/us/song/the-voices/1853780753",
      youtube: "https://music.youtube.com/watch?v=Uhj_YLb0B7g",
    },
  },
];

export const songToAudioPlayerTrack = (song: Song): AudioPlayerTrack => {
  return {
    id: song.slug,
    url: song.urlMP3,
    title: song.title,
    artist: song.artists.join(" & "),
    artwork: song.artworkUrl,
    album: song.album,
  };
};

export const toReleaseTimestamp = (song: Song) => song.releaseDate.getTime();

export const compareSongsByReleaseDate = (a: Song, b: Song) => {
  return toReleaseTimestamp(b) - toReleaseTimestamp(a);
};

export const sortedSongs = songs.sort(compareSongsByReleaseDate);

export const audioPlayerTracks = sortedSongs.map(songToAudioPlayerTrack);

export const isDownloadable = (song: Song) => song.downloadable !== false;

/** Songs offered on the free download page, newest first. */
export const downloadableSongs = sortedSongs.filter(isDownloadable);

export function getLatestSong(songList: Song[]) {
  return [...songList].sort(compareSongsByReleaseDate)[0] ?? null;
}

export const latestSong = getLatestSong(songs);
