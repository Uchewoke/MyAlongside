// Add a podcast episode by pasting a new entry at the TOP of EPISODES.
// `url` is the episode's YouTube link (watch, youtu.be, or shorts URL all work).

export const CHANNEL_URL = "https://www.youtube.com/channel/UCI4goavbwqwTQ15HVEaauaw";

export interface Episode {
  title: string;
  url: string;
  date?: string; // e.g. "12 June 2026"
  description?: string;
}

export const EPISODES: Episode[] = [
  {
    title: "Grief after suicide",
    url: "https://youtu.be/uV8Ev8krEMA",
    date: "25 October 2026",
    description: "You don't have to face life's hardest moments alone.",
  },
  {
    title: "Rebuilding Your Identity After Divorce",
    url: "https://youtu.be/zE8p1nh_vXk",
    date: "25 October 2026",
    description: "You don't have to face life's hardest moments alone.",
  },
  {
    title: "Losing a spouse",
    url: "https://youtu.be/_De5Vpw1imY",
    date: "25 October 2026",
    description: "You don't have to face life's hardest moments alone.",
  },
 {
    title: "Why Personal Crises Have No Manual",
    url: "https://youtu.be/EznfswrkHdI",
    date: "25 October 2026",
    description: "You don't have to face life's hardest moments alone.",
  },
  {
    title: "LONELINESS AFTER RETIREMENT",
    url: "https://youtu.be/UpixIWk8-7k",
    date: "25 October 2026",
    description: "You don't have to face life's hardest moments alone.",
  },
  {
    title: "Your darkest moments are your credentials",
    url: "https://youtu.be/20s3YWkObaE",
    date: "25 October 2026",
    description: "You don't have to face life's hardest moments alone.",
  },
  {
    title: "When You Don't Know Who Your Father Is | Identity, Family & Belonging",
    url: "https://youtu.be/omLq6Se8cmU",
    date: "25 October 2026",
    description: "You don't have to face life's hardest moments alone.",
  }, 
  {
    title: "About MyAlongside.com",
    url: "https://www.youtube.com/watch?v=tp9W3fWGKsI",
    date: "25 October 2026",
    description: "You don't have to face life's hardest moments alone.",
  },
];


export function getYouTubeId(url: string): string | null {
  const match = url.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/)([\w-]{11})/);
  return match ? match[1] : null;
}
