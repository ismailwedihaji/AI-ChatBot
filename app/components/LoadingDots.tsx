export default function LoadingDots({ label }: { label: string }) {
  return (
    <div role="status" className="flex items-center gap-2 text-sm text-neutral-500">
      <span aria-hidden="true" className="h-2 w-2 flex-none animate-pulse rounded-full bg-current motion-reduce:animate-none" />
      <span>{label}</span>
    </div>
  )
}
