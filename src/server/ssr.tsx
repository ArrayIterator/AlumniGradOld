import { renderToString } from "react-dom/server";
import { App } from "../client/App";
import type { PageData } from "../shared/types";

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]!);
const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

export function renderPage(page: PageData, siteUrl: string) {
  const canonical = new URL(page.path, siteUrl).href;
  const structured = { "@context": "https://schema.org", "@type": "WebPage", name: page.title, description: page.description, url: canonical };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(page.title)}</title><meta name="description" content="${escape(page.description)}"><link rel="canonical" href="${escape(canonical)}"><meta property="og:title" content="${escape(page.title)}"><meta property="og:description" content="${escape(page.description)}"><meta property="og:url" content="${escape(canonical)}"><meta property="og:type" content="website"><meta name="twitter:card" content="summary"><link rel="stylesheet" href="/assets/index.css"><script type="application/ld+json">${json(structured)}</script></head><body><div id="root">${renderToString(<App page={page} />)}</div><script id="page-data" type="application/json">${json(page)}</script><script type="module" src="/assets/index.js"></script></body></html>`;
}
