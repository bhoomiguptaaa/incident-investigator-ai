export function PageSkeleton({
  cards = 4,
  blocks = 3,
}: {
  cards?: number;
  blocks?: number;
}) {
  return (
    <main className="mx-auto flex max-w-6xl animate-pulse flex-col gap-8 px-6 py-10" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <div className="flex flex-col gap-2">
        <div className="h-8 w-56 rounded bg-slate-800" />
        <div className="h-4 w-80 max-w-full rounded bg-slate-800/70" />
      </div>
      {cards > 0 ? (
        <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {Array.from({ length: cards }, (_, index) => (
            <div key={index} className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
              <div className="h-3 w-20 rounded bg-slate-800" />
              <div className="mt-2 h-7 w-16 rounded bg-slate-800" />
              <div className="mt-2 h-3 w-24 rounded bg-slate-800/70" />
            </div>
          ))}
        </section>
      ) : null}
      <section className="flex flex-col gap-3">
        {Array.from({ length: blocks }, (_, index) => (
          <div
            key={index}
            className="rounded-lg border border-slate-800 bg-slate-900/30 p-4"
          >
            <div className="h-4 w-40 rounded bg-slate-800" />
            <div className="mt-3 h-28 w-full rounded bg-slate-900" />
          </div>
        ))}
      </section>
    </main>
  );
}
