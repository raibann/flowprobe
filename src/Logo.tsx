/** An "F" drawn as a flow: one line that branches to two blocks. Same shape as public/favicon.svg. */
export const Logo = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <rect width="24" height="24" rx="6" className="fill-primary" />
    <path d="M8 19V9a3 3 0 0 1 3-3h4.5M8 13h4" className="fill-none stroke-primary-foreground" strokeWidth="2.4" strokeLinecap="round" />
    <g className="fill-primary-foreground"><circle cx="16.5" cy="6" r="2.3" /><circle cx="13.5" cy="13" r="2.3" /></g>
  </svg>
)
