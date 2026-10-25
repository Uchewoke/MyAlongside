import type { Metadata } from "next";
import { CHANNEL_URL, EPISODES, getYouTubeId } from "./episodes";

export const metadata: Metadata = {
  title: "Podcast — MyAlongside",
  description: "Watch every MyAlongside podcast episode on YouTube.",
};

export default function PodcastPage() {
  return (
    <div>
      <section className="border-b border-stone-100 bg-stone-50 px-6 py-16 text-center">
        <p className="section-label">The MyAlongside Podcast</p>
        <h1 className="mt-3 text-4xl font-bold text-stone-900">Conversations that keep you company</h1>
        <p className="mx-auto mt-4 max-w-xl text-stone-600">
          Honest conversations about getting through life&apos;s hardest moments. Watch every episode on YouTube.
        </p>
        <a
          href={CHANNEL_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-primary mt-6 inline-flex"
        >
          Visit our YouTube channel →
        </a>
      </section>

      <div className="mx-auto max-w-5xl px-6 py-16">
        {EPISODES.length === 0 ? (
          <p className="text-center text-stone-500">New episodes are coming soon.</p>
        ) : (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {EPISODES.map((ep) => {
              const id = getYouTubeId(ep.url);
              return (
                <a
                  key={ep.url}
                  href={ep.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-card transition-all hover:-translate-y-0.5 hover:shadow-card-hover"
                >
                  {id && (
                    <div className="relative aspect-video w-full bg-stone-100">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`https://img.youtube.com/vi/${id}/hqdefault.jpg`}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                      <span className="absolute inset-0 flex items-center justify-center">
                        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/60 text-white transition-colors group-hover:bg-red-600">
                          ▶
                        </span>
                      </span>
                    </div>
                  )}
                  <div className="flex flex-1 flex-col p-5">
                    {ep.date && <p className="mb-2 text-[11px] text-stone-400">{ep.date}</p>}
                    <h2 className="font-bold leading-snug text-stone-900 transition-colors group-hover:text-brand-700">
                      {ep.title}
                    </h2>
                    {ep.description && (
                      <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-stone-500">{ep.description}</p>
                    )}
                    <p className="mt-4 text-xs font-semibold text-brand-600">Watch on YouTube →</p>
                  </div>
                </a>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
