import { useState } from 'react';

export function ShareButton() {
  const [copied, setCopied] = useState(false);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt('Copy this link', window.location.href);
    }
  };
  return (
    <button type="button" className="button" onClick={() => void copy()}>
      {copied ? 'Link copied' : 'Share'}
    </button>
  );
}
