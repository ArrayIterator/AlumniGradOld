import { LuArrowRight, LuCalendarDays, LuGraduationCap, LuMessagesSquare } from "react-icons/lu";
import type { PageData } from "../shared/types";

export function App({ page }: { page: PageData }) {
  return <div className="min-h-screen bg-slate-50 text-slate-900">
    <header className="border-b border-slate-200 bg-white">
      <nav className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5" aria-label="Main navigation">
        <a href="/" className="flex items-center gap-2 text-xl font-bold"><LuGraduationCap aria-hidden /> AlumniGrad</a>
        <div className="flex gap-6 text-sm font-medium">
          {page.modules.forum && <a href="/forum">Forum</a>}
        </div>
      </nav>
    </header>
    <main className="mx-auto max-w-6xl px-6 py-20">
      {page.path === "/" ? <>
        <p className="mb-4 text-sm font-semibold uppercase tracking-widest text-indigo-700">Your community, for life</p>
        <h1 className="max-w-3xl text-5xl font-bold tracking-tight sm:text-6xl">Connections that continue beyond graduation.</h1>
        <p className="mt-6 max-w-2xl text-lg text-slate-600">AlumniGrad brings your alumni community together to share stories, discover events, and keep learning.</p>
        {page.modules.forum && <a href="/forum" className="mt-8 inline-flex items-center gap-2 rounded-lg bg-indigo-700 px-5 py-3 font-semibold text-white">Explore the forum <LuArrowRight aria-hidden /></a>}
        <div className="mt-20 grid gap-6 sm:grid-cols-2">
          <section className="rounded-xl border border-slate-200 bg-white p-6"><LuMessagesSquare className="text-2xl text-indigo-700" aria-hidden /><h2 className="mt-4 text-xl font-semibold">Share your story</h2><p className="mt-2 text-slate-600">Celebrate the ideas and experiences that connect your community.</p></section>
          <section className="rounded-xl border border-slate-200 bg-white p-6"><LuCalendarDays className="text-2xl text-indigo-700" aria-hidden /><h2 className="mt-4 text-xl font-semibold">Stay connected</h2><p className="mt-2 text-slate-600">Make space for meaningful conversations and future gatherings.</p></section>
        </div>
      </> : <article><h1 className="text-4xl font-bold">{page.title}</h1><p className="mt-6 whitespace-pre-wrap text-slate-700">{page.body}</p></article>}
    </main>
    <footer className="border-t border-slate-200 px-6 py-8 text-center text-sm text-slate-500">AlumniGrad · Connecting communities</footer>
  </div>;
}
