// The docs page: the repository's own Markdown (README.md, docs/*.md), bundled at build time and rendered here, so
// the site and the repository can never disagree. Links are rewritten to stay in-site where they can.

import { Marked, type Tokens } from "marked";
import { useEffect, useMemo, useState } from "react";
import readme from "../../README.md?raw";
import { DOCS, REPO } from "./content";

const DASHBOARD = "https://juazeiro.onrender.com/app/";

const files = import.meta.glob("../../docs/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const source = (file: string) => (file === "README.md" ? readme : files[`../../${file}`] ?? "");

/** GitHub's heading anchors: lowercase, drop punctuation and emoji, spaces to dashes ("🚀 Quick start" → "-quick-start"). */
const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[^\p{L}\p{N}\- ]/gu, "")
    .replace(/ /g, "-");

/**
 * Maps a link found in `file` to where it should go on the site:
 * another doc → docs/?doc=<slug>, an image under docs/assets → the site root (the landing's publicDir),
 * any other repository path → GitHub, absolute URLs and #anchors unchanged.
 */
function rewrite(href: string, file: string): string {
  if (/^[a-z]+:/i.test(href) || href.startsWith("#") || href.startsWith("//")) return href;
  const [pathPart, hash = ""] = href.split("#");
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : "";
  const repoPath = new URL(pathPart!, `https://repo/${dir}`).pathname.slice(1);
  const frag = hash ? `#${hash}` : "";
  const doc = DOCS.find((d) => d.file === repoPath);
  if (doc) return `?doc=${doc.slug}${frag}`;
  if (repoPath.startsWith("docs/assets/")) return `../${repoPath.slice("docs/assets/".length)}`;
  return `${REPO}/blob/main/${repoPath}${frag}`;
}

function render(file: string): string {
  const marked = new Marked({
    gfm: true,
    walkTokens(token) {
      if (token.type === "link" || token.type === "image") token.href = rewrite(token.href, file);
      // Raw HTML in the README (<img>, <source srcset>) points at docs/assets too.
      if (token.type === "html") {
        token.text = token.text.replace(/(src|srcset|href)="([^"]+)"/g, (_m: string, attr: string, url: string) => `${attr}="${rewrite(url, file)}"`);
      }
    },
    renderer: {
      heading({ tokens, depth }: Tokens.Heading) {
        const html = this.parser.parseInline(tokens);
        return `<h${depth} id="${slugify(html)}">${html}</h${depth}>\n`;
      },
    },
  });
  return marked.parse(source(file)) as string;
}

const current = () => {
  const slug = new URLSearchParams(location.search).get("doc");
  return DOCS.find((d) => d.slug === slug) ?? DOCS[0]!;
};

export function DocsPage() {
  const [doc, setDoc] = useState(current);
  const html = useMemo(() => render(doc.file), [doc]);

  // In-site doc links switch the article without a reload; back/forward keep working.
  useEffect(() => {
    const onPop = () => setDoc(current());
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest("a");
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
      const url = new URL(a.href);
      if (url.origin !== location.origin || url.pathname !== location.pathname || !url.searchParams.has("doc")) return;
      e.preventDefault();
      history.pushState(null, "", url);
      setDoc(current());
    };
    window.addEventListener("popstate", onPop);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("popstate", onPop);
      document.removeEventListener("click", onClick);
    };
  }, []);

  useEffect(() => {
    document.title = `${doc.title} · Juazeiro docs`;
    const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [doc]);

  return (
    <>
      <nav className="nav">
        <div className="wrap nav-inner">
          <a href="../" className="nav-brand">
            <img src="../brand/juazeiro-mark.svg" alt="" />
            <span>Juazeiro</span>
            <span className="docs-badge">docs</span>
          </a>
          <div className="links">
            <a href="../">Home</a>
            <a href={REPO}>GitHub</a>
            <a className="btn btn-sm primary" href={DASHBOARD}>Dashboard</a>
          </div>
        </div>
      </nav>
      <div className="wrap docs-layout">
        <aside className="docs-side" aria-label="Documentation">
          <ul>
            {DOCS.map((d) => (
              <li key={d.slug}>
                <a href={`?doc=${d.slug}`} aria-current={d.slug === doc.slug ? "page" : undefined}>
                  {d.title}
                </a>
              </li>
            ))}
          </ul>
          <a className="docs-source" href={`${REPO}/blob/main/${doc.file}`}>
            View {doc.file} on GitHub
          </a>
        </aside>
        <article className="md" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </>
  );
}
