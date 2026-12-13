import { useEffect, useState } from 'react';

export function Toast({ text }: { text: string }) {
  const [visible, setVisible] = useState(true);
  // Valid: the timer is cleared when the toast unmounts. A comment that says
  // setInterval( must not count as code.
  useEffect(() => {
    const id = setTimeout(() => setVisible(false), 3000);
    return () => clearTimeout(id);
  }, []);
  return visible ? <div role="status">{text}</div> : null;
}
