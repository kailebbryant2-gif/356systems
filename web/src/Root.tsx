import { useEffect, useState } from 'react';
import { ARROW_LOGO, AnalyzePage, IconArrow, type AnalyzePrefill } from './App';
import { FinderPage } from './Finder';

type Route = 'home' | 'find' | 'analyze';
const routeFromHash = (): Route => {
  const h = window.location.hash.replace(/^#\/?/, '');
  return h.startsWith('find') ? 'find' : h.startsWith('analyze') ? 'analyze' : 'home';
};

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

  return (
    <div className="shell">
      <div className="glow" aria-hidden />
      <div className="page">
        <header className="top">
          <a className="logo" href="#/" onClick={(e) => (e.preventDefault(), go('home'))}>
            <span className="logo-mark">{ARROW_LOGO}</span> Dealwise
          </a>
          <nav className="tabs" aria-label="Sections">
            <a href="#/find" className={route === 'find' ? 'on' : ''} aria-current={route === 'find' ? 'page' : undefined}>Find</a>
            <a href="#/analyze" className={route === 'analyze' ? 'on' : ''} aria-current={route === 'analyze' ? 'page' : undefined}>Analyze</a>
          </nav>
        </header>
        <div className="by by-line">by Multifamily Methods</div>

        {route === 'home' && <Home go={go} />}
        {/* Pages stay mounted once opened, so switching tabs keeps your search and results. */}
        {visited.has('find') && (
          <div hidden={route !== 'find'}>
            <FinderPage onAnalyze={analyze} />
          </div>
        )}
        {visited.has('analyze') && (
          <div hidden={route !== 'analyze'}>
            <AnalyzePage prefill={prefill} />
          </div>
        )}
      </div>
    </div>
  );
}
