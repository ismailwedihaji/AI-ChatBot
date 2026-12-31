export default function LoadingDots({ label }: { label: string }) {
  return (
    <div role="status" className="flex items-center gap-2 text-sm text-neutral-500">
      <span aria-hidden="true" className="flex flex-none items-center gap-1 pt-1">
        {[0, 150, 300].map(delay => (
          <span key={delay} style={{ animationDelay: `${delay}ms` }} className="h-1.5 w-1.5 animate-bounce rounded-full bg-current motion-reduce:animate-none" />
        ))}
      </span>
      <span>{label}</span>
    </div>
  )
}
