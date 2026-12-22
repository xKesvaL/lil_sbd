import type { CampaignType, ContentPillar, SocialPlatform } from "@lilsbd/db/schema";

export interface RolloutBlueprintStep {
  dayOffset: number; // relative to releaseDate (e.g. -10 = 10 days before)
  titleSuffix: string;
  pillar: ContentPillar;
  platforms: SocialPlatform[];
  audioTimestamp: string;
  onScreenHookEn: string;
  onScreenHookFr: string;
  captionEn: string;
  captionFr: string;
  ctaEn: string;
  ctaFr: string;
  shotList: string[];
}

export const CAMPAIGN_ROLLOUT_BLUEPRINTS: Record<
  Exclude<CampaignType, "free_bootleg_drop">,
  {
    label: string;
    description: string;
    steps: RolloutBlueprintStep[];
  }
> = {
  single_release: {
    label: "Full Track Release Blitz (8 High-Impact Posts)",
    description:
      "A 3-week structured rollout from first studio teaser and A/B poll to Release Day showcase and post-release behind-the-scenes breakdown.",
    steps: [
      {
        dayOffset: -10,
        titleSuffix: "Studio Teaser — First Preview",
        pillar: "behind_the_scenes",
        platforms: ["tiktok", "instagram_reels"],
        audioTimestamp: "0:40 - 0:55 (1st Drop)",
        onScreenHookEn: "Working on something new for the next release ({title} — {bpm} BPM)",
        onScreenHookFr: "En train de préparer un nouveau son ({title} — {bpm} BPM)",
        captionEn:
          "First test of the main section for {title}. Focused on keeping the musical tension intact before the impact hits.",
        captionFr:
          "Premier test de la section principale de {title}. L'idée : garder une vraie tension musicale avant l'impact.",
        ctaEn: "Should I drop this one next? Let me know in the comments.",
        ctaFr: "Je sors celui-ci en prochain ? Dites-moi en commentaire.",
        shotList: [
          "Film DAW screen playing 2 bars of buildup into 4 bars of the drop",
          "Capture studio monitors / live reaction",
        ],
      },
      {
        dayOffset: -7,
        titleSuffix: "Version A vs. Version B Poll",
        pillar: "meme_relatable",
        platforms: ["tiktok", "instagram_reels", "instagram_story"],
        audioTimestamp: "0:45 - 0:55 (Switch)",
        onScreenHookEn: "Version A or Version B for {title}?",
        onScreenHookFr: "Version A ou Version B pour {title} ?",
        captionEn:
          "Finalizing the master for {title}. Which variation hits harder for you—A or B?",
        captionFr:
          "Derniers réglages sur le master de {title}. Quelle version cogne le plus selon toi — A ou B ?",
        ctaEn: "Vote A or B in the comments.",
        ctaFr: "Vote A ou B en commentaire.",
        shotList: [
          "Play 4 bars of Version A with 'A' on screen",
          "Play 4 bars of Version B with 'B' on screen",
        ],
      },
      {
        dayOffset: -4,
        titleSuffix: "High-Energy Tempo Test",
        pillar: "drop_showcase",
        platforms: ["tiktok", "instagram_reels", "youtube_shorts"],
        audioTimestamp: "1:10 - 1:25 (2nd Section)",
        onScreenHookEn: "Testing {title} ({bpm} BPM) at full volume before release",
        onScreenHookFr: "Test de {title} ({bpm} BPM) à plein volume avant la sortie",
        captionEn:
          "Testing how {title} translates on a real system before it drops in 4 days.",
        captionFr:
          "Test de {title} sur un vrai système avant sa sortie dans 4 jours.",
        ctaEn: "Out this week — follow so you don't miss the release.",
        ctaFr: "Sortie cette semaine — abonne-toi pour ne rien rater.",
        shotList: [
          "Sync the buildup pause with movement or studio energy",
          "Cut right as the main hook lands",
        ],
      },
      {
        dayOffset: -1,
        titleSuffix: "24h Countdown & Cover Art Reveal",
        pillar: "release_promo",
        platforms: ["instagram_story", "instagram_carousel"],
        audioTimestamp: "0:35 - 0:55 (Buildup + Hook)",
        onScreenHookEn: "{title} drops tomorrow at midnight.",
        onScreenHookFr: "{title} sort demain à minuit.",
        captionEn:
          "Tomorrow. {title} goes live on Spotify, SoundCloud, Apple Music, and YouTube Music.",
        captionFr:
          "Demain. {title} arrive sur Spotify, SoundCloud, Apple Music et YouTube Music.",
        ctaEn: "Check the link in bio at midnight.",
        ctaFr: "Lien en bio dès minuit.",
        shotList: [
          "Slide 1: High-res cover artwork of {title}",
          "Slide 2: 15-second audio snippet video with animated border",
        ],
      },
      {
        dayOffset: 0,
        titleSuffix: "RELEASE DAY — Official Showcase",
        pillar: "release_promo",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts", "instagram_story"],
        audioTimestamp: "0:42 - 1:02 (Climax)",
        onScreenHookEn: "{title} IS OUT NOW EVERYWHERE ({bpm} BPM)",
        onScreenHookFr: "{title} EST DISPONIBLE PARTOUT ({bpm} BPM)",
        captionEn:
          "{title} is officially live on all streaming platforms.\n\nNo filler—just the track at full energy. Turn it up.",
        captionFr:
          "{title} est officiellement dispo sur toutes les plateformes.\n\nZéro remplissage. Pousse le volume.",
        ctaEn: "Stream {title} now on Spotify, SoundCloud & Apple Music — link in bio.",
        ctaFr: "Écoute {title} maintenant sur Spotify, SoundCloud & Apple Music — lien en bio.",
        shotList: [
          "Open with the cover art + 'OUT NOW' badge for 1.5s",
          "Cut straight into the strongest 12 seconds of the track",
          "End card with Spotify / SoundCloud / Apple Music badges",
        ],
      },
      {
        dayOffset: 2,
        titleSuffix: "Second Section Switch (Hook Clip)",
        pillar: "drop_showcase",
        platforms: ["tiktok", "instagram_reels", "youtube_shorts"],
        audioTimestamp: "1:15 - 1:32 (2nd Switch)",
        onScreenHookEn: "The second half switch on {title} ({bpm} BPM)",
        onScreenHookFr: "Le switch de la deuxième partie sur {title} ({bpm} BPM)",
        captionEn:
          "The first section sets the pace, the second half takes over. {title} is out now everywhere.",
        captionFr:
          "La première partie pose la cadence, la deuxième retourne tout. {title} est dispo partout.",
        ctaEn: "Full track in bio — add it to your playlist.",
        ctaFr: "Son complet en bio — ajoute-le à ta playlist.",
        shotList: [
          "Start 3 seconds before the 2nd switch",
          "Zoom on the energy shift at the transition",
        ],
      },
      {
        dayOffset: 5,
        titleSuffix: "Inside the Mix & Sound Design of {title}",
        pillar: "sound_design_tutorial",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:42 - 0:55 (Solo vs. Mix)",
        onScreenHookEn: "How I built the main groove in {title}",
        onScreenHookFr: "Comment j'ai construit le groove principal de {title}",
        captionEn:
          "A quick look inside the project file of {title}. Clean balance and transient control do most of the heavy lifting.",
        captionFr:
          "Petit tour dans le projet de {title}. L'équilibre et le contrôle des transitoires font l'essentiel du travail.",
        ctaEn: "Stream {title} — link in bio.",
        ctaFr: "Écoute {title} — lien en bio.",
        shotList: [
          "Solo the main instrument/drum bus in the DAW and toggle processing on/off",
          "Play it in full mix context",
        ],
      },
      {
        dayOffset: 9,
        titleSuffix: "Layer-by-Layer Stem Breakdown",
        pillar: "behind_the_scenes",
        platforms: ["instagram_carousel", "tiktok", "instagram_reels"],
        audioTimestamp: "0:40 - 1:00 (Stems to Full Mix)",
        onScreenHookEn: "5 layers that make up the hook of {title}",
        onScreenHookFr: "Les 5 couches qui composent le drop de {title}",
        captionEn:
          "From raw drum punch to the final lead and atmosphere layers on {title}. Less clutter, heavier impact.",
        captionFr:
          "Du punch brut jusqu'aux couches de lead et d'atmosphère sur {title}. Moins de pistes inutiles, plus d'impact.",
        ctaEn: "Save this breakdown & stream {title} via the link in bio.",
        ctaFr: "Enregistre ce breakdown & écoute {title} via le lien en bio.",
        shotList: [
          "Unmute Drums -> Bass -> Lead -> Vocal -> Full Master every 2 bars",
        ],
      },
    ],
  },
  ep_rollout: {
    label: "EP / Multi-Track Project Rollout (4 Posts)",
    description:
      "Build momentum across an EP or album with tracklist teasers, contrast showcases, and release-day promos.",
    steps: [
      {
        dayOffset: -7,
        titleSuffix: "EP Tracklist & Aesthetic Reveal",
        pillar: "release_promo",
        platforms: ["instagram_carousel", "instagram_story", "tiktok"],
        audioTimestamp: "All Tracks — 4s Quick Cuts",
        onScreenHookEn: "{title} — Rapid-fire preview of the new project",
        onScreenHookFr: "{title} — Aperçu rapide du nouveau projet",
        captionEn:
          "Every track on {title} explores a different side of the project—from heavy energy to melodic tension.",
        captionFr:
          "Chaque titre de {title} explore une facette différente du projet.",
        ctaEn: "Which snippet is your favorite? Comment 1, 2, or 3.",
        ctaFr: "Quel extrait préfères-tu ? Commente 1, 2 ou 3.",
        shotList: ["Show EP artwork + 4-second cut for each track"],
      },
      {
        dayOffset: -3,
        titleSuffix: "Two Sides of {title}",
        pillar: "drop_showcase",
        platforms: ["tiktok", "instagram_reels"],
        audioTimestamp: "0:45 - 1:05",
        onScreenHookEn: "Two sides of my sound on {title}",
        onScreenHookFr: "Les deux facettes de mon son sur {title}",
        captionEn: "Contrasting the heaviest moment and the most melodic moment on {title}.",
        captionFr: "Contraste entre le moment le plus intense et le plus mélodique sur {title}.",
        ctaEn: "Full project drops in 3 days — link in bio.",
        ctaFr: "Le projet complet sort dans 3 jours — lien en bio.",
        shotList: ["Play 6s of the heaviest section, then 6s of the melodic climax"],
      },
      {
        dayOffset: 0,
        titleSuffix: "EP OUT NOW — Full Project Showcase",
        pillar: "release_promo",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts", "instagram_story"],
        audioTimestamp: "0:42 - 1:00",
        onScreenHookEn: "{title} IS LIVE ON ALL PLATFORMS",
        onScreenHookFr: "{title} EST DISPO SUR TOUTES LES PLATEFORMES",
        captionEn: "{title} is out now everywhere. Thank you to everyone listening and sharing.",
        captionFr: "{title} est dispo partout. Merci à tous ceux qui écoutent et partagent.",
        ctaEn: "Listen to {title} on Spotify, SoundCloud & Apple Music — link in bio.",
        ctaFr: "Écoute {title} sur Spotify, SoundCloud & Apple Music — lien en bio.",
        shotList: ["EP cover showcase + main highlight + streaming badges"],
      },
      {
        dayOffset: 4,
        titleSuffix: "Inside the Mastering & Consistency of {title}",
        pillar: "sound_design_tutorial",
        platforms: ["instagram_reels", "tiktok"],
        audioTimestamp: "0:50 - 1:05",
        onScreenHookEn: "How I kept mix consistency across {title}",
        onScreenHookFr: "Comment j'ai gardé une cohérence de mix sur tout {title}",
        captionEn: "Getting multiple tracks to hit at the same perceived loudness without squashing the transients.",
        captionFr: "Obtenir le même impact perçu sur plusieurs titres sans écraser les transitoires.",
        ctaEn: "Full EP in bio.",
        ctaFr: "EP complet en bio.",
        shotList: ["Show LUFS/spectrum meter across two tracks + master chain"],
      },
    ],
  },
  course_promo: {
    label: "Artist Story & Creator Brand Series (3 Posts)",
    description:
      "Build your personal artist brand with talking-head storytelling, studio behind-the-scenes, and creative process clips.",
    steps: [
      {
        dayOffset: 0,
        titleSuffix: "The Story Behind {title}",
        pillar: "behind_the_scenes",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "Talking Head + Track Bed",
        onScreenHookEn: "The real story behind how {title} came together",
        onScreenHookFr: "La vraie histoire derrière la création de {title}",
        captionEn:
          "Every release has a turning point in the studio. Here is the exact moment {title} clicked.",
        captionFr:
          "Chaque sortie a un déclic en studio. Voici le moment précis où {title} a pris forme.",
        ctaEn: "Listen to {title} — link in bio.",
        ctaFr: "Écoute {title} — lien en bio.",
        shotList: [
          "10-second direct-to-camera story with studio mic",
          "Cut into the final track playback",
        ],
      },
      {
        dayOffset: 3,
        titleSuffix: "Studio Gear & Setup Breakdown",
        pillar: "behind_the_scenes",
        platforms: ["instagram_carousel", "instagram_story"],
        audioTimestamp: "Studio Tour",
        onScreenHookEn: "The exact studio setup used to finish {title}",
        onScreenHookFr: "Le setup studio exact utilisé pour finir {title}",
        captionEn:
          "No massive studio required—just the tools I actually reach for every day.",
        captionFr:
          "Pas besoin d'un studio géant — juste les outils que j'utilise vraiment chaque jour.",
        ctaEn: "Drop a comment if you want details on any part of the chain.",
        ctaFr: "Commente si tu veux des détails sur une partie du setup.",
        shotList: [
          "3-5 clean shots of desk, monitors, DAW, and headphones",
        ],
      },
      {
        dayOffset: 6,
        titleSuffix: "60-Second Studio Workflow Breakdown",
        pillar: "sound_design_tutorial",
        platforms: ["tiktok", "instagram_reels", "youtube_shorts"],
        audioTimestamp: "0:00 - 0:45",
        onScreenHookEn: "One production detail in {title} most listeners miss",
        onScreenHookFr: "Un détail de prod dans {title} que peu remarquent",
        captionEn: "Quick look at the arrangement choice that made the transition land.",
        captionFr: "Aperçu rapide du choix d'arrangement qui fait fonctionner la transition.",
        ctaEn: "Stream {title} via the link in bio.",
        ctaFr: "Écoute {title} via le lien en bio.",
        shotList: ["Close-up DAW screen recording with brief voiceover"],
      },
    ],
  },
  evergreen_growth: {
    label: "Weekly Consistency Sprint (4 Balanced Posts)",
    description:
      "A balanced 1-week creator + music sprint mixing 2 Track Showcases, 1 Studio BTS, and 1 Artist Brand Story.",
    steps: [
      {
        dayOffset: 0,
        titleSuffix: "Monday: Studio BTS & Process",
        pillar: "behind_the_scenes",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        audioTimestamp: "0:42 - 0:55",
        onScreenHookEn: "Inside the session for {title} ({bpm} BPM)",
        onScreenHookFr: "Dans la session de {title} ({bpm} BPM)",
        captionEn: "Quick look inside the project and sound selection on {title}.",
        captionFr: "Aperçu rapide du projet et du choix sonore sur {title}.",
        ctaEn: "Full catalog in bio.",
        ctaFr: "Catalogue complet en bio.",
        shotList: ["DAW session playback + live studio reaction"],
      },
      {
        dayOffset: 2,
        titleSuffix: "Wednesday: Performance / Energy Cut",
        pillar: "drop_showcase",
        platforms: ["tiktok", "instagram_reels"],
        audioTimestamp: "1:10 - 1:25",
        onScreenHookEn: "{bpm} BPM — {title} live energy",
        onScreenHookFr: "{bpm} BPM — énergie live de {title}",
        captionEn: "Full energy playback of {title}.",
        captionFr: "Énergie maximale sur {title}.",
        ctaEn: "Stream {title} on Spotify & SoundCloud — link in bio.",
        ctaFr: "Écoute {title} sur Spotify & SoundCloud — lien en bio.",
        shotList: ["Fast cut synced to the main drop"],
      },
      {
        dayOffset: 4,
        titleSuffix: "Friday: Section Switch Showcase",
        pillar: "drop_showcase",
        platforms: ["tiktok", "instagram_reels", "youtube_shorts"],
        audioTimestamp: "0:40 - 0:58",
        onScreenHookEn: "Second half energy on {title}",
        onScreenHookFr: "Deuxième partie de {title}",
        captionEn: "Tension first, impact second. {title} is streaming everywhere.",
        captionFr: "La tension d'abord, l'impact ensuite. {title} est dispo partout.",
        ctaEn: "Full track in bio.",
        ctaFr: "Son complet en bio.",
        shotList: ["Buildup -> Transition -> Main Section"],
      },
      {
        dayOffset: 6,
        titleSuffix: "Sunday: Artist Diary / Weekly Recap",
        pillar: "behind_the_scenes",
        platforms: ["instagram_carousel", "instagram_story"],
        audioTimestamp: "N/A",
        onScreenHookEn: "What I worked on in the studio this week",
        onScreenHookFr: "Ce sur quoi j'ai travaillé en studio cette semaine",
        captionEn: "Quick studio recap and what's coming next.",
        captionFr: "Petit récap studio et ce qui arrive ensuite.",
        ctaEn: "Follow for the next release — link in bio.",
        ctaFr: "Abonne-toi pour la prochaine sortie — lien en bio.",
        shotList: ["3 slides/clips from the week + 1 CTA card"],
      },
    ],
  },
};
