import React, { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  CheckCircle2,
  FolderOpen,
  GitBranch,
  Apple,
  Laptop,
  ShieldCheck,
  Smartphone,
  Sparkles,
  SquareTerminal,
  Wifi,
  Check,
  ChevronDown,
  Compass,
  Folder,
  MonitorSmartphone,
  QrCode,
  Share,
  SquarePlus,
} from 'lucide-react';

// Installers are built in CI and attached to GitHub Releases (see .github/workflows/release.yml).
// "releases/latest/download/<name>" always points at the newest release's file.
const GITHUB_REPO: string = (import.meta as any).env?.VITE_GITHUB_REPO || 'ashish-dasiga/LazyTerminal';
const RELEASE_DOWNLOAD_BASE = `https://github.com/${GITHUB_REPO}/releases/latest/download`;
export const APK_URL = `${RELEASE_DOWNLOAD_BASE}/LazyTerminal.apk`;
export const EXE_URL = `${RELEASE_DOWNLOAD_BASE}/LazyTerminal-Windows-Setup.exe`;
export const DMG_URL = `${RELEASE_DOWNLOAD_BASE}/LazyTerminal-Mac.dmg`;

type DeviceKind = 'android' | 'iphone' | 'windows' | 'mac' | 'other';

function detectDevice(): DeviceKind {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iphone';
  // iPadOS Safari says "Macintosh" but has a touch screen.
  if (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1) return 'iphone';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Macintosh/i.test(ua)) return 'mac';
  return 'other';
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

const STEPS: Record<'apk' | 'exe' | 'dmg' | 'ios', string[]> = {
  dmg: [
    'Open LazyTerminal-Mac.dmg and drag Lazy Terminal into Applications.',
    'The first time, open it, click Done, then go to System Settings > Privacy & Security and click Open Anyway. The app is free and not notarized by Apple.',
    'Lazy Terminal shows a QR code and a 6-digit pairing code. If macOS asks, allow incoming network connections.',
  ],
  exe: [
    'Run LazyTerminal-Windows-Setup.exe. If Windows SmartScreen appears, choose More info, then Run anyway.',
    'Follow the setup wizard: accept the license, pick a folder, and keep the shortcuts.',
    'Lazy Terminal opens and shows a QR code and a 6-digit pairing code. Allow it through the firewall on private networks.',
  ],
  apk: [
    'Open the downloaded LazyTerminal.apk on your phone.',
    'If asked, allow your browser or Files app to install unknown apps, then tap Install.',
    'Connect the phone to the same Wi-Fi as your PC, open Lazy Terminal, and tap Scan QR Code.',
  ],
  ios: [
    'Install Lazy Terminal on your Windows PC or Mac first. The iPhone app comes from your PC.',
    'Open the iPhone Camera, point it at the QR code on your PC, and tap the link. Safari opens Lazy Terminal, already connected.',
    'Tap Share, then Add to Home Screen, for an app icon that opens full screen.',
  ],
};

type DemoId = 'terminal' | 'files' | 'git' | 'ai';

interface DemoLine {
  text: string;
  tone?: 'cmd' | 'ok' | 'dim' | 'accent' | 'user';
}

const DEMOS: Array<{ id: DemoId; icon: React.ReactNode; title: string; body: string; header: string; lines: DemoLine[] }> = [
  {
    id: 'terminal',
    icon: <SquareTerminal className="w-5 h-5" />,
    title: 'Real terminal',
    body: 'PowerShell and CMD on Windows, or zsh on a Mac. Sessions keep running when the phone sleeps.',
    header: 'PowerShell · my-app',
    lines: [
      { text: 'PS C:\\Users\\you\\my-app> npm run dev', tone: 'cmd' },
      { text: '  VITE v7 ready in 412 ms', tone: 'ok' },
      { text: '  ➜  Local:   http://localhost:5173/', tone: 'accent' },
      { text: '  ➜  Preview on your phone: tap Preview', tone: 'dim' },
      { text: 'PS C:\\Users\\you\\my-app> git status --short', tone: 'cmd' },
      { text: ' M src/App.tsx', tone: 'accent' },
      { text: '?? src/DarkMode.tsx', tone: 'dim' },
    ],
  },
  {
    id: 'files',
    icon: <FolderOpen className="w-5 h-5" />,
    title: 'Your whole PC',
    body: 'Browse every drive and folder, open and edit files with syntax colours, and preview web apps you run on the PC.',
    header: 'Files · C:\\Users\\you\\my-app',
    lines: [
      { text: '▸ node_modules', tone: 'dim' },
      { text: '▾ src', tone: 'cmd' },
      { text: '    App.tsx            4 KB', tone: 'accent' },
      { text: '    DarkMode.tsx       1 KB', tone: 'ok' },
      { text: '    main.tsx           1 KB', tone: 'dim' },
      { text: '  package.json         2 KB', tone: 'dim' },
      { text: '  README.md            3 KB', tone: 'dim' },
    ],
  },
  {
    id: 'git',
    icon: <GitBranch className="w-5 h-5" />,
    title: 'Git and GitHub',
    body: 'See changes, commit, push and pull, or clone and create GitHub repositories straight from the phone.',
    header: 'Source control · main',
    lines: [
      { text: 'Changes (2)', tone: 'cmd' },
      { text: '  M  src/App.tsx', tone: 'accent' },
      { text: '  A  src/DarkMode.tsx', tone: 'ok' },
      { text: 'Message: Add a dark mode toggle', tone: 'user' },
      { text: '✓ Committed 3f2a9c1', tone: 'ok' },
      { text: '✓ Pushed to origin/main', tone: 'ok' },
    ],
  },
  {
    id: 'ai',
    icon: <Sparkles className="w-5 h-5" />,
    title: 'AI coding agents',
    body: 'Use Claude Code, Gemini CLI, Antigravity or Codex with the sign-ins already on your PC, and approve each tool from the phone.',
    header: 'AI · Claude Code',
    lines: [
      { text: 'you › add a dark mode toggle to the header', tone: 'user' },
      { text: '● Reading src/App.tsx', tone: 'dim' },
      { text: '● Writing src/DarkMode.tsx', tone: 'dim' },
      { text: '● Editing src/App.tsx (+12 −2)', tone: 'dim' },
      { text: 'Done. The toggle is in the header and', tone: 'ok' },
      { text: 'remembers your choice.', tone: 'ok' },
    ],
  },
];

const IPHONE_STEPS = [
  { title: 'Scan the QR code', body: 'Open the iPhone Camera and point it at the QR code in Lazy Terminal on your PC.' },
  { title: 'Tap the link', body: 'Safari opens Lazy Terminal from your PC and connects by itself. No App Store, no account.' },
  { title: 'Add to Home Screen', body: 'Tap Share, then Add to Home Screen. Lazy Terminal gets its own icon.' },
  { title: 'Open it like an app', body: 'It opens full screen. Type the 6-digit code from your PC the first time.' },
];

const FAQ = [
  {
    q: 'Is it really free?',
    a: 'Yes. Lazy Terminal is free and needs no account. It runs on your own PC and Wi-Fi, so there is nothing to pay for.',
  },
  {
    q: 'Does it work on iPhone and iPad?',
    a: 'Yes. Your PC serves the phone app to Safari, and Add to Home Screen gives it an icon. An App Store app would need a paid Apple account, so this route keeps it free.',
  },
  {
    q: 'Does my code go to the cloud?',
    a: 'No. The phone talks straight to your PC over your Wi-Fi. Pairing uses a QR code or a 6-digit code that changes after each use.',
  },
  {
    q: 'Which AI tools can I use?',
    a: 'Any of Claude Code, Gemini CLI, Antigravity or Codex installed on your PC, with the sign-ins already there. Antigravity and Gemini CLI have free options.',
  },
];

const PORTAL_CSS = `
@keyframes lt-float { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-8px) } }
@keyframes lt-aurora { 0% { transform: translate(-50%,0) rotate(0deg) } 100% { transform: translate(-50%,0) rotate(360deg) } }
@keyframes lt-blink { 50% { opacity: 0 } }
@keyframes lt-progress { from { transform: scaleX(0) } to { transform: scaleX(1) } }
@keyframes lt-pop { from { opacity: 0; transform: translateY(6px) scale(.98) } to { opacity: 1; transform: none } }
.lt-float { animation: lt-float 6s ease-in-out infinite }
.lt-aurora { animation: lt-aurora 40s linear infinite }
.lt-caret { animation: lt-blink 1s steps(1) infinite }
.lt-progress { transform-origin: left; animation: lt-progress linear forwards }
.lt-pop { animation: lt-pop .35s ease-out both }
.lt-reveal { opacity: 0; transform: translateY(18px); transition: opacity .6s ease, transform .6s ease }
.lt-reveal.lt-in { opacity: 1; transform: none }
.lt-spot { background-image: radial-gradient(420px circle at var(--mx,50%) var(--my,0%), rgba(244,143,177,.10), transparent 45%) }
@media (prefers-reduced-motion: reduce) {
  .lt-float, .lt-aurora, .lt-caret, .lt-progress, .lt-pop { animation: none !important }
  .lt-reveal { opacity: 1; transform: none; transition: none }
}
`;

/** Fades sections in as they scroll into view (everything shows at once without JS support). */
function useReveal() {
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>('.lt-reveal'));
    if (typeof IntersectionObserver === 'undefined' || prefersReducedMotion()) {
      els.forEach((el) => el.classList.add('lt-in'));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add('lt-in');
            io.unobserve(e.target);
          }
        });
      },
      { threshold: 0.12 }
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
}

function trackSpotlight(e: React.MouseEvent<HTMLElement>) {
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`);
  e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`);
}

export function SimpleDownloadPortal() {
  const [downloadingApk, setDownloadingApk] = useState(false);
  const [downloadingExe, setDownloadingExe] = useState(false);
  const [downloadingDmg, setDownloadingDmg] = useState(false);
  const [iconUrl, setIconUrl] = useState('/icon.jpeg');
  const [device, setDevice] = useState<DeviceKind>('other');
  const [version, setVersion] = useState<string | null>(null);
  useReveal();

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const p = window.location.pathname;
      const base = p.endsWith('/') ? p : p + '/';
      setIconUrl(`${base}icon.jpeg`);
    }
    setDevice(detectDevice());

    // Show the latest released version when GitHub is reachable; the links work without it.
    let cancelled = false;
    fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data.tag_name === 'string') setVersion(data.tag_name);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const flash = (set: (v: boolean) => void) => () => {
    set(true);
    setTimeout(() => set(false), 2500);
  };

  const scrollToIphone = () => {
    document.getElementById('iphone')?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  };

  const apkCard = (
    <DownloadCard
      key="apk"
      href={APK_URL}
      onClick={flash(setDownloadingApk)}
      started={downloadingApk}
      title="Download APK"
      platform="Android phone"
      detail="Android 5 or newer"
      recommended={device === 'android'}
      icon={<Smartphone className="w-6 h-6" />}
      steps={STEPS.apk}
      testId="download-apk"
    />
  );

  const exeCard = (
    <DownloadCard
      key="exe"
      href={EXE_URL}
      onClick={flash(setDownloadingExe)}
      started={downloadingExe}
      title="Download EXE"
      platform="Windows PC"
      detail="Windows 10 or 11 · 64-bit"
      recommended={device === 'windows'}
      icon={<Laptop className="w-6 h-6" />}
      steps={STEPS.exe}
      testId="download-exe"
    />
  );

  const dmgCard = (
    <DownloadCard
      key="dmg"
      href={DMG_URL}
      onClick={flash(setDownloadingDmg)}
      started={downloadingDmg}
      title="Download for Mac"
      platform="Mac"
      detail="macOS 12 or newer · any Mac"
      recommended={device === 'mac'}
      icon={<Apple className="w-6 h-6" />}
      steps={STEPS.dmg}
      testId="download-dmg"
    />
  );

  // iPhone has nothing to download: the PC app serves it. The button shows the walkthrough.
  const iphoneCard = (
    <DownloadCard
      key="ios"
      onClick={scrollToIphone}
      started={false}
      title="Set up iPhone"
      platform="iPhone or iPad"
      detail="No download · opens in Safari"
      recommended={device === 'iphone'}
      icon={<MonitorSmartphone className="w-6 h-6" />}
      steps={STEPS.ios}
      testId="setup-iphone"
    />
  );

  // Put the download for the visitor's own device first.
  const cards =
    device === 'android'
      ? [apkCard, exeCard, dmgCard, iphoneCard]
      : device === 'iphone'
        ? [iphoneCard, exeCard, dmgCard, apkCard]
        : device === 'mac'
          ? [dmgCard, exeCard, apkCard, iphoneCard]
          : [exeCard, dmgCard, apkCard, iphoneCard];

  return (
    <div className="relative min-h-screen min-h-[100dvh] w-full bg-black text-zinc-100 overflow-x-hidden font-sans">
      <style>{PORTAL_CSS}</style>
      {/* slowly turning glow behind the hero, in the cat's pink */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[760px] overflow-hidden">
        <div
          className="lt-aurora absolute left-1/2 top-[-260px] w-[1100px] h-[1100px] opacity-50 blur-[110px]"
          style={{
            background:
              'conic-gradient(from 0deg, rgba(244,143,177,0.20), rgba(99,102,241,0.14), rgba(56,189,248,0.10), rgba(244,143,177,0.20))',
            borderRadius: '50%',
          }}
        />
        <div
          className="absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'linear-gradient(rgba(255,255,255,.6) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.6) 1px, transparent 1px)',
            backgroundSize: '44px 44px',
            maskImage: 'radial-gradient(ellipse at 50% 0%, black 20%, transparent 70%)',
            WebkitMaskImage: 'radial-gradient(ellipse at 50% 0%, black 20%, transparent 70%)',
          }}
        />
      </div>

      <main className="relative mx-auto w-full max-w-6xl px-5 sm:px-8">
        {/* Hero */}
        <section className="pt-10 sm:pt-16 pb-10 flex flex-col items-center text-center">
          <img
            src={iconUrl}
            alt="Lazy Terminal Icon"
            className="lt-float w-40 h-auto sm:w-52 select-none mix-blend-screen"
            onError={(e) => {
              (e.target as HTMLImageElement).src = './icon.jpeg';
            }}
          />
          <h1 className="mt-6 text-4xl sm:text-6xl font-bold tracking-tight text-white">Lazy Terminal</h1>
          <p className="mt-4 max-w-xl text-base sm:text-lg text-zinc-300 leading-relaxed">
            Code on your computer from the couch. Your phone runs the terminal, files, Git and AI tools on your Windows
            PC or Mac over Wi-Fi.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-xs">
            <Pill icon={<ShieldCheck className="w-3.5 h-3.5" />}>Free, no account</Pill>
            <Pill icon={<Wifi className="w-3.5 h-3.5" />}>Stays on your Wi-Fi</Pill>
            <Pill icon={<Apple className="w-3.5 h-3.5" />}>Android and iPhone</Pill>
            <Pill>{version ? `Latest: ${version}` : 'Latest release'}</Pill>
          </div>
        </section>

        {/* Downloads */}
        <section aria-label="Downloads" className="grid gap-5 md:grid-cols-2 lg:grid-cols-4">
          {cards}
        </section>

        {/* Live demo */}
        <FeatureShowcase />

        {/* How it works */}
        <section className="lt-reveal mt-20">
          <h2 className="text-center text-sm font-semibold uppercase tracking-[0.2em] text-zinc-500">How it works</h2>
          <ol className="mt-6 grid gap-4 sm:grid-cols-3">
            {[
              ['Install on your PC', 'The PC app runs quietly and shows a QR code and a 6-digit pairing code.'],
              ['Get it on your phone', 'Android: install the APK. iPhone: nothing to install. Use the same Wi-Fi as your PC.'],
              ['Scan and go', 'Point the phone at the QR code once. Your phone now controls the PC.'],
            ].map(([title, body], i) => (
              <li
                key={title}
                onMouseMove={trackSpotlight}
                className="lt-spot rounded-2xl border border-white/10 bg-white/[0.03] p-5 transition hover:border-white/20 hover:-translate-y-0.5"
              >
                <span className="inline-flex w-7 h-7 items-center justify-center rounded-full bg-pink-300/15 text-pink-200 text-xs font-mono font-semibold">
                  {i + 1}
                </span>
                <p className="mt-3 text-sm font-semibold text-white">{title}</p>
                <p className="mt-1 text-sm text-zinc-400 leading-relaxed">{body}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* iPhone walkthrough */}
        <IphoneGuide />

        {/* FAQ */}
        <section className="lt-reveal mt-20" aria-label="Questions">
          <h2 className="text-center text-sm font-semibold uppercase tracking-[0.2em] text-zinc-500">Questions</h2>
          <div className="mt-6 mx-auto max-w-3xl divide-y divide-white/10 rounded-2xl border border-white/10 bg-white/[0.02]">
            {FAQ.map((f) => (
              <FaqItem key={f.q} q={f.q} a={f.a} />
            ))}
          </div>
        </section>

        <footer className="mt-16 mb-10 flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-white/10 pt-6 text-xs text-zinc-500">
          <span>Nothing leaves your network. No cloud relay, no sign-up, no fees.</span>
          <span className="font-mono">
            {`> lazy terminal`}
            <span className="lt-caret">▍</span>
          </span>
        </footer>
      </main>
    </div>
  );
}

const TONE: Record<NonNullable<DemoLine['tone']>, string> = {
  cmd: 'text-zinc-100',
  ok: 'text-emerald-300',
  dim: 'text-zinc-500',
  accent: 'text-sky-300',
  user: 'text-pink-200',
};

/** Feature list on one side, a phone on the other that types out what each feature looks like. */
function FeatureShowcase() {
  const [active, setActive] = useState(0);
  const [typed, setTyped] = useState(0);
  const [paused, setPaused] = useState(false);
  const demo = DEMOS[active];
  const total = demo.lines.reduce((n, l) => n + l.text.length, 0);

  // Type the current demo, hold it, then move on (unless the visitor picked one).
  useEffect(() => {
    if (prefersReducedMotion()) {
      setTyped(total);
      return;
    }
    if (typed < total) {
      const t = setTimeout(() => setTyped((n) => Math.min(total, n + 2)), 22);
      return () => clearTimeout(t);
    }
    if (paused) return;
    const t = setTimeout(() => {
      setActive((a) => (a + 1) % DEMOS.length);
      setTyped(0);
    }, 2600);
    return () => clearTimeout(t);
  }, [typed, total, paused]);

  const pick = (i: number) => {
    setActive(i);
    setTyped(0);
    setPaused(true);
  };

  let left = typed;
  return (
    <section className="lt-reveal mt-20" aria-label="What you can do">
      <h2 className="text-center text-sm font-semibold uppercase tracking-[0.2em] text-zinc-500">What you can do</h2>
      <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_340px] items-center">
        <div className="grid gap-3 sm:grid-cols-2" role="tablist" aria-label="Features">
          {DEMOS.map((d, i) => (
            <button
              key={d.id}
              type="button"
              role="tab"
              aria-selected={i === active}
              data-testid={`feature-${d.id}`}
              onClick={() => pick(i)}
              onMouseMove={trackSpotlight}
              className={`lt-spot relative overflow-hidden flex gap-4 rounded-2xl border p-5 text-left cursor-pointer transition ${
                i === active
                  ? 'border-pink-300/40 bg-white/[0.07]'
                  : 'border-white/10 bg-white/[0.03] hover:border-white/20 hover:bg-white/[0.05]'
              }`}
            >
              <div
                className={`shrink-0 w-10 h-10 rounded-xl flex items-center justify-center transition ${
                  i === active ? 'bg-pink-200 text-black' : 'bg-white text-black'
                }`}
              >
                {d.icon}
              </div>
              <div>
                <p className="text-sm font-semibold text-white">{d.title}</p>
                <p className="mt-1 text-sm text-zinc-400 leading-relaxed">{d.body}</p>
              </div>
              {i === active && !paused && typed >= total && (
                <span
                  aria-hidden
                  className="lt-progress absolute left-0 bottom-0 h-0.5 w-full bg-pink-300/70"
                  style={{ animationDuration: '2600ms' }}
                />
              )}
            </button>
          ))}
        </div>

        {/* phone */}
        <div className="mx-auto w-[300px] sm:w-[320px]" aria-live="polite">
          <div className="rounded-[2.6rem] border border-white/15 bg-zinc-950 p-3 shadow-[0_0_80px_-20px_rgba(244,143,177,0.35)]">
            <div className="relative rounded-[2rem] bg-[#0d0f14] overflow-hidden h-[440px] flex flex-col">
              <div className="mx-auto mt-2 h-5 w-24 rounded-full bg-black" />
              <div className="px-4 pt-3 pb-2 flex items-center justify-between border-b border-white/5">
                <span className="text-[11px] font-semibold text-zinc-300">{demo.header}</span>
                <span className="flex items-center gap-1 text-[10px] text-emerald-300">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" /> PC
                </span>
              </div>
              <div key={demo.id} className="lt-pop flex-1 px-4 py-3 font-mono text-[11.5px] leading-[1.7] text-left">
                {demo.lines.map((line, i) => {
                  const shown = line.text.slice(0, Math.max(0, left));
                  const typing = left > 0 && left < line.text.length;
                  left -= line.text.length;
                  if (!shown) return null;
                  return (
                    <div key={i} className={`whitespace-pre-wrap break-all ${TONE[line.tone || 'cmd']}`}>
                      {shown}
                      {typing && <span className="lt-caret">▍</span>}
                    </div>
                  );
                })}
                {typed >= total && <span className="lt-caret text-zinc-400">▍</span>}
              </div>
              <div className="grid grid-cols-4 border-t border-white/5 py-2 text-zinc-500">
                {DEMOS.map((d, i) => (
                  <span key={d.id} className={`flex justify-center ${i === active ? 'text-pink-200' : ''}`}>
                    {d.icon}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Step-by-step iPhone setup with a phone that shows each step. */
function IphoneGuide() {
  const [step, setStep] = useState(0);
  const [auto, setAuto] = useState(true);

  useEffect(() => {
    if (!auto || prefersReducedMotion()) return;
    const t = setTimeout(() => setStep((s) => (s + 1) % IPHONE_STEPS.length), 3800);
    return () => clearTimeout(t);
  }, [step, auto]);

  return (
    <section id="iphone" className="lt-reveal mt-20 scroll-mt-6" aria-label="iPhone setup">
      <h2 className="text-center text-sm font-semibold uppercase tracking-[0.2em] text-zinc-500">On iPhone</h2>
      <p className="mt-3 text-center text-zinc-300 max-w-xl mx-auto text-sm sm:text-base leading-relaxed">
        No App Store and no download. The Lazy Terminal app on your PC serves the iPhone app over your Wi-Fi.
      </p>
      <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_300px] items-center">
        <ol className="grid gap-3">
          {IPHONE_STEPS.map((s, i) => (
            <li key={s.title}>
              <button
                type="button"
                data-testid={`iphone-step-${i + 1}`}
                aria-current={i === step ? 'step' : undefined}
                onClick={() => {
                  setStep(i);
                  setAuto(false);
                }}
                className={`relative overflow-hidden w-full flex gap-4 rounded-2xl border p-4 text-left cursor-pointer transition ${
                  i === step ? 'border-sky-300/40 bg-white/[0.07]' : 'border-white/10 bg-white/[0.03] hover:border-white/20'
                }`}
              >
                <span
                  className={`shrink-0 inline-flex w-8 h-8 items-center justify-center rounded-full text-xs font-mono font-semibold transition ${
                    i < step ? 'bg-emerald-300/20 text-emerald-200' : i === step ? 'bg-sky-200 text-black' : 'bg-white/10 text-zinc-300'
                  }`}
                >
                  {i < step ? <Check className="w-4 h-4" /> : i + 1}
                </span>
                <span>
                  <span className="block text-sm font-semibold text-white">{s.title}</span>
                  <span className="block mt-0.5 text-sm text-zinc-400 leading-relaxed">{s.body}</span>
                </span>
                {i === step && auto && (
                  <span
                    key={step}
                    aria-hidden
                    className="lt-progress absolute left-0 bottom-0 h-0.5 w-full bg-sky-300/70"
                    style={{ animationDuration: '3800ms' }}
                  />
                )}
              </button>
            </li>
          ))}
        </ol>
        <div className="mx-auto w-[260px]">
          <div className="rounded-[2.4rem] border border-white/15 bg-zinc-950 p-3 shadow-[0_0_80px_-20px_rgba(56,189,248,0.35)]">
            <div className="relative rounded-[1.9rem] bg-[#0d0f14] overflow-hidden h-[420px]">
              <div key={step} className="lt-pop absolute inset-0 flex flex-col">
                <IphoneScreen step={step} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function IphoneScreen({ step }: { step: number }) {
  if (step === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-gradient-to-b from-zinc-900 to-black">
        <div className="relative w-40 h-40 rounded-2xl border-2 border-yellow-300/80 flex items-center justify-center">
          <QrCode className="w-24 h-24 text-white" />
        </div>
        <div className="mt-5 rounded-full bg-black/70 border border-white/15 px-3 py-1.5 text-[11px] text-zinc-200 flex items-center gap-1.5">
          <Compass className="w-3.5 h-3.5 text-sky-300" /> Open “192.168.1.20” in Safari
        </div>
        <div className="mt-6 w-14 h-14 rounded-full border-4 border-white/80" />
      </div>
    );
  }
  if (step === 1) {
    return (
      <div className="flex-1 flex flex-col bg-[#121419]">
        <div className="m-2 rounded-xl bg-zinc-800/80 px-3 py-1.5 text-[11px] text-zinc-300 text-center font-mono">
          192.168.1.20:9871/phone
        </div>
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
          <div className="w-12 h-12 rounded-full bg-emerald-400/15 flex items-center justify-center">
            <Check className="w-6 h-6 text-emerald-300" />
          </div>
          <p className="mt-3 text-sm font-semibold text-white">Connected to MY-PC</p>
          <p className="mt-1 text-[11px] text-zinc-400">Terminal, files, Git and AI are ready.</p>
        </div>
        <div className="flex justify-around border-t border-white/5 py-2.5 text-zinc-500">
          <Share className="w-4 h-4 text-sky-300" />
          <Folder className="w-4 h-4" />
          <SquareTerminal className="w-4 h-4" />
        </div>
      </div>
    );
  }
  if (step === 2) {
    return (
      <div className="flex-1 flex flex-col justify-end bg-black/60">
        <div className="rounded-t-2xl bg-zinc-800 p-3 space-y-1.5">
          <div className="text-[11px] text-zinc-400 px-1 pb-1">192.168.1.20</div>
          {['Copy', 'Add to Reading List', 'Add to Home Screen', 'Find on Page'].map((label) => (
            <div
              key={label}
              className={`flex items-center justify-between rounded-lg px-3 py-2 text-[12px] ${
                label === 'Add to Home Screen' ? 'bg-sky-500/25 text-white ring-1 ring-sky-300/60' : 'bg-zinc-700/60 text-zinc-200'
              }`}
            >
              {label}
              {label === 'Add to Home Screen' && <SquarePlus className="w-4 h-4" />}
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="flex-1 grid grid-cols-4 content-start gap-4 p-5 pt-10 bg-gradient-to-br from-indigo-950 via-zinc-900 to-pink-950">
      {['bg-emerald-500', 'bg-sky-500', 'bg-amber-500', 'bg-rose-500', 'bg-violet-500', 'bg-lime-500', 'bg-cyan-600'].map((c, i) => (
        <span key={i} className={`aspect-square rounded-xl ${c} opacity-60`} />
      ))}
      <span className="flex flex-col items-center gap-1">
        <span className="aspect-square w-full rounded-xl bg-black ring-2 ring-pink-200/80 flex items-center justify-center">
          <SquareTerminal className="w-5 h-5 text-pink-200" />
        </span>
        <span className="text-[9px] text-white">LazyTerminal</span>
      </span>
    </div>
  );
}

function FaqItem({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-4 px-5 py-4 text-left text-sm font-medium text-white cursor-pointer hover:bg-white/[0.03]"
      >
        {q}
        <ChevronDown className={`w-4 h-4 shrink-0 text-zinc-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      <div className={`grid transition-all duration-300 ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
        <p className="overflow-hidden px-5 text-sm text-zinc-400 leading-relaxed">
          <span className="block pb-4">{a}</span>
        </p>
      </div>
    </div>
  );
}

function Pill({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-3 py-1 text-zinc-300">
      {icon}
      {children}
    </span>
  );
}

interface DownloadCardProps {
  /** Omitted for iPhone, which has nothing to download: the button runs onClick instead. */
  href?: string;
  onClick: () => void;
  started: boolean;
  title: string;
  platform: string;
  detail: string;
  recommended: boolean;
  icon: React.ReactNode;
  steps: string[];
  testId: string;
}

function DownloadCard({ href, onClick, started, title, platform, detail, recommended, icon, steps, testId }: DownloadCardProps) {
  return (
    <div
      data-testid={testId}
      onMouseMove={trackSpotlight}
      className={`lt-spot relative flex flex-col rounded-3xl border p-6 text-left transition duration-300 hover:-translate-y-1 hover:border-white/25 ${
        recommended ? 'border-pink-300/40 bg-white/[0.06]' : 'border-white/10 bg-white/[0.03]'
      }`}
    >
      {recommended && (
        <span className="absolute -top-3 right-6 rounded-full bg-pink-200 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-black">
          For this device
        </span>
      )}
      <div className="flex items-center gap-3">
        <div className="w-12 h-12 rounded-2xl bg-white/10 text-white flex items-center justify-center">{icon}</div>
        <div>
          <p className="text-lg font-semibold text-white">{platform}</p>
          <p className="text-xs text-zinc-400">{detail}</p>
        </div>
      </div>

      {(() => {
        const cls =
          'group mt-5 flex items-center justify-center gap-2 rounded-2xl bg-white px-5 py-3.5 text-sm font-semibold text-black hover:bg-zinc-200 hover:shadow-[0_0_30px_-6px_rgba(255,255,255,0.5)] active:scale-[0.98] transition cursor-pointer';
        const label = started ? (
          <>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Download started
          </>
        ) : (
          <>
            <ArrowDownToLine
              className={`w-4 h-4 transition-transform ${href ? 'group-hover:translate-y-0.5' : '-rotate-90 group-hover:translate-x-0.5'}`}
            />{' '}
            {title}
          </>
        );
        return href ? (
          <a href={href} onClick={onClick} className={cls}>
            {label}
          </a>
        ) : (
          <button type="button" onClick={onClick} className={cls}>
            {label}
          </button>
        );
      })()}

      <ol className="mt-5 space-y-2.5">
        {steps.map((step, i) => (
          <li key={i} className="flex gap-3 text-sm text-zinc-400 leading-relaxed">
            <span className="shrink-0 mt-0.5 w-5 h-5 rounded-full border border-white/15 text-[10px] text-zinc-300 flex items-center justify-center font-mono">
              {i + 1}
            </span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export default SimpleDownloadPortal;
