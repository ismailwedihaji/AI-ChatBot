type ChartData = { type: 'bar' | 'line'; title?: string; labels: string[]; values: number[] }

// Charts come from the model, so only this exact data shape is ever drawn.
export function parseChart(source: string): ChartData | null {
  try {
    const data = JSON.parse(source)
    const valid = (data?.type === 'bar' || data?.type === 'line') &&
      Array.isArray(data.labels) && Array.isArray(data.values) &&
      data.labels.length === data.values.length && data.values.length > 0 && data.values.length <= 30 &&
      data.values.every((value: unknown) => typeof value === 'number' && Number.isFinite(value))
    if (!valid) return null
    return {
      type: data.type,
      title: typeof data.title === 'string' ? data.title : undefined,
      labels: data.labels.map((label: unknown) => String(label)),
      values: data.values,
    }
  } catch {
    return null
  }
}

export default function Chart({ data }: { data: ChartData }) {
  const max = Math.max(...data.values.map(Math.abs), 1)
  const low = Math.min(0, ...data.values)
  const range = Math.max(0, ...data.values) - low || 1
  const x = (index: number) => data.values.length === 1 ? 150 : 5 + index * 290 / (data.values.length - 1)
  const y = (value: number) => 115 - (value - low) / range * 110

  return (
    <figure className="not-prose my-4 max-w-lg" aria-label={data.title || 'Chart'}>
      {data.title && <figcaption className="mb-2 font-semibold">{data.title}</figcaption>}
      {data.type === 'line' && (
        <svg viewBox="0 0 300 120" className="mb-2 w-full" aria-hidden="true">
          <polyline fill="none" stroke="currentColor" strokeWidth="1.5" points={data.values.map((value, index) => `${x(index)},${y(value)}`).join(' ')} />
          {data.values.map((value, index) => <circle key={index} cx={x(index)} cy={y(value)} r="2.5" fill="currentColor" />)}
        </svg>
      )}
      <ul className="space-y-1 text-sm">
        {data.values.map((value, index) => (
          <li key={index} className="flex items-center gap-2">
            <span className="w-24 flex-none truncate sm:w-36" title={data.labels[index]}>{data.labels[index]}</span>
            <span className="min-w-0 flex-1">
              {data.type === 'bar' && <span className="block h-3 rounded-sm bg-current" style={{ width: `${Math.abs(value) / max * 100}%` }} />}
            </span>
            <span className="flex-none tabular-nums">{value}</span>
          </li>
        ))}
      </ul>
    </figure>
  )
}
