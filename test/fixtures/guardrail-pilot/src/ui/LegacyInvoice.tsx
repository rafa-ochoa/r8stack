export function LegacyInvoice({ issued, due }: { issued: Date; due: Date }) {
  return (
    <dl>
      <dt>Issued</dt><dd>{issued.toLocaleDateString()}</dd>
      <dt>Due</dt><dd>{due.toLocaleDateString()}</dd>
    </dl>
  );
}
