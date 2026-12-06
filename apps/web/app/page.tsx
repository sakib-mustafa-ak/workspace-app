import Link from 'next/link';
import { WorkspaceLogo } from '@/components/workspace-logo';
import { SiteFooter } from '@/components/site-footer';
import { ThemeSwitch } from '@/components/theme-switch';
import { MotionReveal } from '@/components/motion-reveal';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Workspace OS',
  description:
    'The collaborative workspace for real-time boards, tasks, and shared context — layers of work, kept in one place.',
  openGraph: {
    title: 'Workspace OS',
    description:
      'The collaborative workspace for real-time boards, tasks, and shared context — layers of work, kept in one place.',
    type: 'website',
  },
};

const features = [
  {
    label: 'Live canvas',
    body: 'A shared board where everyone sees edits as they happen. Draw, comment, and move work together without refresh races.',
  },
  {
    label: 'Tasks & checklists',
    body: 'Turn notes into tracked work with tasks, subtask checklists, and statuses that show up where your team is looking.',
  },
  {
    label: 'Workspace-scoped search',
    body: 'Find a board, a task, a comment — scoped to the workspace you are in, so results stay relevant, not global.',
  },
  {
    label: 'Team access, clearly drawn',
    body: 'Invite teammates, assign roles, and keep ownership explicit. Every workspace decides who is in and who owns what.',
  },
  {
    label: 'AI where context lives',
    body: 'Summarize a board or surface fresh ideas from what the workspace has already captured — not from a blank prompt.',
  },
  {
    label: 'An audit trail you can export',
    body: 'Changes are recorded against the workspace. Teams that need oversight can export their audit log at any time.',
  },
];

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-surface-950 text-surface-100">
      <header className="sticky top-0 z-40 border-b border-surface-800/70 bg-surface-950/70 backdrop-blur-xl">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-10">
          <Link href="/" className="flex items-center gap-3" aria-label="Workspace OS home">
            <WorkspaceLogo className="h-8 w-8" />
            <span className="hidden text-sm font-semibold tracking-wide sm:inline">Workspace OS</span>
          </Link>
          <nav aria-label="Main navigation" className="flex items-center gap-3 text-sm sm:gap-4">
            <ThemeSwitch compact />
            <Link href="/auth/login" className="text-surface-300 transition-colors hover:text-surface-100">
              Sign in
            </Link>
            <Link
              href="/auth/register"
              className="action-interaction rounded-lg bg-primary-600 px-4 py-2 text-sm font-medium text-white transition-all hover:bg-primary-500"
            >
              Create account
            </Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="relative overflow-hidden border-b border-surface-800/70">
          <div className="relative mx-auto grid w-full max-w-6xl gap-14 px-6 pb-20 pt-20 sm:px-10 lg:grid-cols-2 lg:items-center lg:pb-28 lg:pt-28">
            <MotionReveal>
              <p className="mb-6 inline-flex items-center gap-2 rounded-full border border-surface-800 bg-surface-900/60 px-3 py-1 text-xs font-medium uppercase tracking-[0.22em] text-primary-300">
                <span className="h-1.5 w-1.5 rounded-full bg-primary-400" />
                Real-time collaborative workspace
              </p>
              <h1 className="max-w-lg text-4xl font-bold leading-[1.05] tracking-tight sm:text-5xl">
                Work that stays layered, not lost.
              </h1>
              <p className="mt-6 max-w-md text-lg leading-relaxed text-surface-400">
                Boards, tasks, and context in one shared surface. Changes reach
                everyone the moment they happen — so the whole team is always
                on the same layer.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link
                  href="/auth/register"
                  className="gold-accent action-interaction rounded-lg px-5 py-3 text-sm font-medium transition-colors"
                >
                  Create your workspace
                </Link>
                <Link
                  href="/auth/login"
                  className="rounded-lg border border-surface-700 bg-surface-900/50 px-5 py-3 text-sm font-medium text-surface-200 transition-colors hover:border-surface-600 hover:bg-surface-900"
                >
                  Sign in
                </Link>
              </div>
            </MotionReveal>

            <MotionReveal className="relative" delay={70}>
              <div aria-hidden="true"><LayerStack /></div>
            </MotionReveal>
          </div>
        </section>

        <section className="border-b border-surface-800/70">
          <div className="mx-auto w-full max-w-6xl px-6 py-20 sm:px-10">
            <p className="mb-2 text-xs font-medium uppercase tracking-[0.22em] text-surface-500">
              What it does
            </p>
            <h2 className="max-w-xl text-3xl font-bold tracking-tight sm:text-4xl">
              Everything your team actually works in, stacked in one place.
            </h2>
            <div className="mt-12 grid gap-px overflow-hidden rounded-2xl border border-surface-800 bg-surface-800 sm:grid-cols-2 lg:grid-cols-3">
              {features.map((f, index) => (
                <MotionReveal key={f.label} delay={(index % 3) * 45} className="surface-interaction bg-surface-950 p-6">
                  <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg border border-surface-800 bg-surface-900">
                    <WorkspaceLogo className="h-5 w-5" name={f.label.charAt(0)} />
                  </div>
                  <h3 className="text-base font-semibold">{f.label}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-surface-400">{f.body}</p>
                </MotionReveal>
              ))}
            </div>
          </div>
        </section>

        <section className="border-b border-surface-800/70" aria-labelledby="access-title">
          <div className="mx-auto w-full max-w-6xl px-6 py-20 sm:px-10">
            <h2 id="access-title" className="max-w-xl text-3xl font-bold tracking-tight sm:text-4xl">Collaboration without subscriptions.</h2>
            <p className="mt-4 max-w-2xl text-sm leading-relaxed text-surface-400">
              Create workspaces, boards, and tasks without paid tiers or subscription limits.
              Team roles and board permissions still decide who can see and edit your work.
              No payment details are required.
            </p>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}

function LayerStack() {
  return (
    <div className="relative mx-auto max-w-md">
      <div className="relative space-y-4">
        <div className="surface-interaction rounded-xl border border-surface-700 bg-surface-900 p-4">
          <div className="mb-3 flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-primary-400" />
            <span className="text-xs font-semibold text-surface-200">Research</span>
            <span className="ml-auto text-xs text-surface-500">3 people editing</span>
          </div>
          <div className="space-y-2">
            <div className="h-2 w-3/4 rounded bg-surface-700/70" />
            <div className="h-2 w-1/2 rounded bg-surface-700/50" />
            <div className="h-2 w-2/3 rounded bg-primary-600/40" />
          </div>
        </div>
        <div className="ml-8 surface-interaction rounded-xl border border-surface-700 bg-surface-900 p-4">
          <div className="mb-3 flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-primary-400" />
            <span className="text-xs font-semibold text-surface-200">Launch plan</span>
          </div>
          <div className="grid grid-cols-1 gap-2">
            <div className="flex items-center justify-between rounded-lg border border-surface-800 bg-surface-950/60 px-3 py-2">
              <span className="text-xs text-surface-300">Draft announcement</span>
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">Done</span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-surface-800 bg-surface-950/60 px-3 py-2">
              <span className="text-xs text-surface-300">Confirm pricing</span>
              <span className="rounded bg-red-400/15 px-1.5 py-0.5 text-[10px] font-medium text-red-400">Blocked</span>
            </div>
          </div>
        </div>
      </div>
      <div className="relative -mt-2 ml-16 w-2/3 surface-interaction rounded-xl border border-surface-700 bg-surface-900 p-4">
        <div className="mb-2 flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-primary-400" />
          <span className="h-1.5 w-1.5 rounded-full bg-surface-600" />
          <span className="h-1.5 w-1.5 rounded-full bg-surface-600" />
        </div>
        <div className="h-20 w-full rounded-lg border border-surface-800 bg-surface-950/60" />
      </div>
    </div>
  );
}
