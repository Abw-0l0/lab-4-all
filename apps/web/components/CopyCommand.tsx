"use client";

import { useEffect, useRef, useState } from "react";

/** one shell command with a copy button */
export default function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const code = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      // no clipboard access: select the command so it can be copied by hand
      if (code.current) window.getSelection()?.selectAllChildren(code.current);
    }
  };

  return (
    <div className="flex min-w-0 items-center gap-2 rounded-[22px] border border-line bg-black py-1 pr-1 pl-4 font-mono text-[clamp(13px,3.8vw,15px)] text-white sm:gap-3 sm:pl-5">
      <span className="text-accent select-none" aria-hidden="true">
        $
      </span>
      <code ref={code} className="no-bar min-w-0 flex-1 overflow-x-auto whitespace-nowrap">
        {command}
      </code>
      <button type="button" onClick={copy} className="pill flex-none px-3 font-sans sm:px-[18px]" aria-label={`Copy ${command}`}>
        <span aria-live="polite" className="min-w-[6ch] text-center">
          {copied ? "Copied" : "Copy"}
        </span>
      </button>
    </div>
  );
}
