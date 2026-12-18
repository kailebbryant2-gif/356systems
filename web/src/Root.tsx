import { useEffect, useState, type ReactNode } from 'react';
import { ARROW_LOGO, AnalyzePage, IconArrow, type AnalyzePrefill } from './App';
import { FinderPage } from './Finder';
import { apiUrl, isNative } from './native';

type Route = 'home' | 'find' | 'pipeline' | 'analyze';
const routeFromHash = (): Route => {
  const h = window.location.hash.replace(/^#\/?/, '');
  return h.startsWith('find') ? 'find' : h.startsWith('pipeline') ? 'pipeline' : h.startsWith('analyze') ? 'analyze' : 'home';
};

const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** "Install app": the browser's own prompt where it has one (Android, desktop Chrome/Edge), instructions on iPhone/iPad. */
function InstallApp() {
  const [prompt, setPrompt] = useState<any>(null);
  const [installed, setInstalled] = useState(isStandalone);
  const [showIos, setShowIos] = useState(false);
  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e);
    };
    const onInstalled = () => setInstalled(true);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);
  if (isNative || installed || (!prompt && !isIos())) return null;
  return (
    <div className="install">
      <button
        className="btn-ghost install-btn"
        onClick={async () => {
          if (prompt) {
            prompt.prompt();
            const r = await prompt.userChoice.catch(() => null);
            if (r?.outcome === 'accepted') setInstalled(true);
            setPrompt(null);
          } else setShowIos((v) => !v);
        }}
      >
        <IconDownload /> Install the app
      </button>
      {showIos && (
        <p className="install-ios">
          In Safari, tap <IconShare /> <strong>Share</strong>, then <strong>Add to Home Screen</strong>.
        </p>
      )}
    </div>
  );
}

const svgProps = { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;
const IconDownload = () => (
  <svg {...svgProps} width={18} height={18}>
    <path d="M12 4v11" />
    <path d="M7 10.5l5 5 5-5" />
    <path d="M5 20h14" />
  </svg>
);
const IconShare = () => (
  <svg {...svgProps} width={16} height={16} style={{ verticalAlign: '-3px' }}>
    <path d="M12 15V3" />
    <path d="M8 7l4-4 4 4" />
    <path d="M6 11H5v10h14V11h-1" />
  </svg>
);
const IconHomeTab = () => (
  <svg {...svgProps}>
    <path d="M3 11l9-7 9 7" />
    <path d="M5 10v10h14V10" />
  </svg>
);
const IconList = () => (
  <svg {...svgProps}>
    <path d="M9 6h11M9 12h11M9 18h11" />
    <path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" />
  </svg>
);

const IconSearch = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M20 20l-4.2-4.2" />
  </svg>
);
const IconCalc = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="5" y="3" width="14" height="18" rx="2.5" />
    <path d="M8.5 7h7M8.5 11h.01M12 11h.01M15.5 11h.01M8.5 14.5h.01M12 14.5h.01M15.5 14.5h.01M8.5 18h.01M12 18h3.5" />
  </svg>
);

function Home({ go }: { go: (r: Route) => void }) {
  return (
    <main>
      <section className="hero">
        <div className="eyebrow">
          <span className="pulse" /> Acquisition toolkit
        </div>
        <h1>
          Find it. Run it. <span className="hl">Offer with confidence.</span>
        </h1>
        <p>Search for single-family homes and multifamily buildings that aren’t on the market, then underwrite any deal down to the offer.</p>
      </section>
      <div className="choices">
        <button className="choice card" onClick={() => go('find')}>
          <span className="choice-icon"><IconSearch /></span>
          <span className="choice-title">Find</span>
          <span className="choice-text">Search single-family homes and multifamily buildings by area, ranked by prospecting indicators like long ownership and absentee owners. Save deals to your pipeline.</span>
          <span className="choice-go">Find deals <IconArrow /></span>
        </button>
        <button className="choice card" onClick={() => go('analyze')}>
          <span className="choice-icon"><IconCalc /></span>
          <span className="choice-title">Analyze</span>
          <span className="choice-text">Enter an address and your all-in cost. Get the ARV, the 75% check, rent, expenses, mortgage and cash flow.</span>
          <span className="choice-go">Analyze a deal <IconArrow /></span>
        </button>
      </div>
      <InstallApp />
      <p className="legal-links">
        <a href={apiUrl('/privacy.html')} target="_blank" rel="noopener noreferrer">Privacy</a>
        <span aria-hidden>·</span>
        <a href={apiUrl('/support.html')} target="_blank" rel="noopener noreferrer">Support</a>
      </p>
    </main>
  );
}

export function App() {
  const [route, setRoute] = useState<Route>(routeFromHash);
  const [prefill, setPrefill] = useState<AnalyzePrefill | null>(null);
  const [visited, setVisited] = useState<Set<Route>>(() => new Set([routeFromHash()]));

  useEffect(() => {
    const on = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    setVisited((v) => (v.has(route) ? v : new Set([...v, route])));
    window.scrollTo({ top: 0 });
  }, [route]);

  const go = (r: Route) => {
    window.location.hash = r === 'home' ? '/' : `/${r}`;
  };
  const analyze = (p: Omit<AnalyzePrefill, 'key'>) => {
    setPrefill({ ...p, key: Date.now() });
    go('analyze');
  };
  const finder = route === 'find' || route === 'pipeline';
  const tab = (r: Route, label: string, icon: ReactNode, on = route === r) => (
    <a href={r === 'home' ? '#/' : `#/${r}`} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>
      {icon}
      <span>{label}</span>
    </a>
  );

  return (
    <div className="shell">
      <div className="glow" aria-hidden />
      <div className="page">
        <header className="top">
          <a className="logo" href="#/" onClick={(e) => (e.preventDefault(), go('home'))}>
            <span className="logo-mark">{ARROW_LOGO}</span> Dealwise
          </a>
          <nav className="tabs" aria-label="Sections">
            <a href="#/find" className={finder ? 'on' : ''} aria-current={finder ? 'page' : undefined}>Find</a>
            <a href="#/analyze" className={route === 'analyze' ? 'on' : ''} aria-current={route === 'analyze' ? 'page' : undefined}>Analyze</a>
          </nav>
        </header>
        <div className="by by-line">by Multifamily Methods</div>

        {route === 'home' && <Home go={go} />}
        {/* Pages stay mounted once opened, so switching tabs keeps your search and results. */}
        {(visited.has('find') || visited.has('pipeline')) && (
          <div hidden={!finder}>
            <FinderPage onAnalyze={analyze} view={route === 'pipeline' ? 'pipeline' : 'search'} onView={(v) => go(v === 'pipeline' ? 'pipeline' : 'find')} />
          </div>
        )}
        {visited.has('analyze') && (
          <div hidden={route !== 'analyze'}>
            <AnalyzePage prefill={prefill} />
          </div>
        )}
      </div>

      {/* App-style tab bar on phones (replaces the header tabs there). */}
      <nav className="tabbar" aria-label="Sections">
        {tab('home', 'Home', <IconHomeTab />)}
        {tab('find', 'Find', <IconSearch />)}
        {tab('pipeline', 'Pipeline', <IconList />)}
        {tab('analyze', 'Analyze', <IconCalc />)}
      </nav>
    </div>
  );
}
