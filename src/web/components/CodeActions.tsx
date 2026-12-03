// コードの見出しから、手元の差分・GitHub・VS Code・vim へ移るボタン（app.js:1641-1711）
import { useEffect, useState } from 'preact/hooks';
import { app, closePopups, ui } from '../app.ts';
import { githubUrl, headMissingNote, headMissingOnGithub } from '../doc/source.ts';
import { shellQuote } from '../md/text.ts';

export function CodeActions({ file, from = 0, to = 0, diff = true }: { file: string; from?: number; to?: number; diff?: boolean }) {
  const { source, root, headOnRemote } = app().info;
  const [href, setHref] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    githubUrl(source, headOnRemote, file, from, to)
      .then((u) => live && setHref(u))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [file, from, to]);
  const missing = headMissingOnGithub(source, headOnRemote);
  const abs = root ? `${root}/${file}` : file;
  const copyVim = () => {
    const cmd = `vim ${from ? `+${from} ` : ''}${shellQuote(abs)}`;
    navigator.clipboard?.writeText(cmd).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <span class="code-actions">
      {diff && source && (
        <button
          type="button"
          title="このファイルの実際の差分を開く"
          onClick={() => {
            closePopups();
            ui.diff.value = { file, from, to };
          }}
        >
          差分
        </button>
      )}
      {source?.repo && missing && source.head && (
        <span class="gh-off" title={headMissingNote({ ...source, head: source.head })} aria-disabled="true">
          GitHub
        </span>
      )}
      {source?.repo && !missing && (source.pr || source.head) && (
        <a
          target="_blank"
          rel="noopener noreferrer"
          title={source.pr ? `PR #${source.pr} の差分の該当行を開く` : 'GitHub でファイルの該当行を開く'}
          href={href ?? (source.pr ? `https://github.com/${source.repo}/pull/${source.pr}/files` : `https://github.com/${source.repo}`)}
        >
          GitHub
        </a>
      )}
      {root && (
        <a href={`vscode://file${encodeURI(abs)}${from ? `:${from}` : ''}`} title="手元の作業ツリーのファイルを VS Code で開く（PR のブランチとは中身が違うことがある）">
          VS Code
        </a>
      )}
      <button type="button" title="vim で開くコマンドをコピーする" onClick={copyVim}>
        {copied ? 'コピーしました' : 'vim'}
      </button>
    </span>
  );
}
