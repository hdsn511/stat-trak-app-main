import type { ReactNode } from 'react'

/** **bold** inside a line. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? (
      <strong key={i} className="font-bold text-[#EFEBE9]">
        {part.slice(2, -2)}
      </strong>
    ) : (
      part
    )
  )
}

const BULLET = /^\s*[-*•]\s+/

/** Consecutive lines grouped into runs of bullets and runs of prose. */
function runs(lines: string[]): { bullets: boolean; lines: string[] }[] {
  const out: { bullets: boolean; lines: string[] }[] = []
  for (const l of lines) {
    const bullets = BULLET.test(l)
    const last = out[out.length - 1]
    if (last && last.bullets === bullets) last.lines.push(l)
    else out.push({ bullets, lines: [l] })
  }
  return out
}

/**
 * Minimal markdown for model narratives: blank-line paragraphs, "- " bullets
 * (including bullets straight under a headline line), and **bold**. Anything
 * else renders as plain text, so odd model output degrades to readable prose.
 */
export default function RichText({ text }: { text: string }) {
  const blocks = text
    .replace(/\r/g, '')
    .trim()
    .split(/\n{2,}/)
    .flatMap((block) => runs(block.split('\n').filter((l) => l.trim())))
  return (
    <div className="flex flex-col gap-[10px]">
      {blocks.map((run, i) =>
        run.bullets ? (
          <ul key={i} className="flex flex-col gap-[5px]">
            {run.lines.map((l, j) => (
              <li key={j} className="flex gap-2">
                <span className="text-[#FF6B3D] shrink-0">▸</span>
                <span>{inline(l.replace(BULLET, ''))}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p key={i}>
            {run.lines.map((l, j) => (
              <span key={j}>
                {j > 0 && <br />}
                {inline(l)}
              </span>
            ))}
          </p>
        )
      )}
    </div>
  )
}
