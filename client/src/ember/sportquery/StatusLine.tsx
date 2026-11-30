/** What the pipeline is doing right now, with the typing dots. */
export default function StatusLine({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 font-martian text-[12px] text-[#A8A09C]" role="status" aria-live="polite">
      <span className="text-[#FF6B3D]">→</span>
      <span>{label}</span>
      <span className="flex gap-1 ml-1" aria-hidden="true">
        {['0s', '0.2s', '0.4s'].map((d) => (
          <span key={d} className="w-[4px] h-[4px] rounded-full bg-[#FF6B3D] animate-tdot" style={{ animationDelay: d }} />
        ))}
      </span>
    </div>
  )
}
