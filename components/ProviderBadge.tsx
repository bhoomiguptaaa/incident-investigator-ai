export function ProviderBadge({ model }: { model: string }) {
  const isMock = model.toLowerCase().includes("mock");
  if (isMock) {
    return (
      <span
        title="Deterministic mock model, not live Gemini output."
        className="inline-flex items-center rounded-full border border-amber-500/60 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-200"
      >
        Mock provider
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full border border-emerald-500/60 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-200">
      Gemini · {model}
    </span>
  );
}
