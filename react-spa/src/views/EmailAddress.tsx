/** An e-mail address that wraps after the `@` before it is cut anywhere else. */
export function EmailAddress({ address, className = '' }: { address: string; className?: string }) {
  const domainStart = address.indexOf('@') + 1;
  return (
    <span className={`[overflow-wrap:anywhere] ${className}`}>
      {address.slice(0, domainStart)}
      <wbr />
      {address.slice(domainStart)}
    </span>
  );
}
