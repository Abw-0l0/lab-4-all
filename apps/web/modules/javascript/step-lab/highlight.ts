const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const KW =
  "const|let|var|function|async|await|return|if|else|for|while|do|new|of|in|try|catch|finally|throw|break|continue|true|false|null|undefined|this|typeof|class|extends|super|static|get|set|yield|import|export|from|as|default|delete|instanceof|switch|case";
const TOK = new RegExp(
  `(\\/\\/.*$)|('(?:[^'\\\\]|\\\\.)*'|"(?:[^"\\\\]|\\\\.)*"|\`(?:[^\`\\\\]|\\\\.)*\`)|\\b(${KW})\\b|\\b(\\d+(?:\\.\\d+)?)\\b|([A-Za-z_$][\\w$]*)(?=\\s*\\()`,
  "g",
);

/** one source line as highlighted HTML (escaped first, so it is safe to inject) */
export const highlight = (line: string) =>
  esc(line).replace(TOK, (_m, c, s, k, n, f) =>
    c ? `<span class="tk-c">${c}</span>` : s ? `<span class="tk-s">${s}</span>` : k ? `<span class="tk-k">${k}</span>` : n ? `<span class="tk-n">${n}</span>` : `<span class="tk-f">${f}</span>`,
  );
