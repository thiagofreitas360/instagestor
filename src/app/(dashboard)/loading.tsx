// Loading instantâneo para todas as abas da área logada.
// Sem este arquivo, o App Router não mostra NADA ao trocar de aba até a página
// terminar de renderizar no servidor (buscas pesadas incluídas) — é o "aperto e
// não acontece nada, às vezes nem vai". Com ele, a troca é imediata: aparece o
// esqueleto na hora e o conteúdo entra via streaming; o menu continua clicável.
export default function DashboardLoading() {
  return (
    <div className="route-skeleton page-stack" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Carregando…</span>

      <div className="sk sk-hero" aria-hidden="true">
        <div className="sk-line sk-line-lg" style={{ width: "42%" }} />
        <div className="sk-line" style={{ width: "26%" }} />
      </div>

      {[0, 1].map((card) => (
        <div className="sk sk-card" key={card} aria-hidden="true">
          <div className="sk-line sk-line-md" style={{ width: "30%" }} />
          <div className="sk-line" style={{ width: "100%" }} />
          <div className="sk-line" style={{ width: "92%" }} />
          <div className="sk-line" style={{ width: "96%" }} />
          <div className="sk-line" style={{ width: "68%" }} />
        </div>
      ))}

      <style>{`
        .route-skeleton { animation: sk-fade .18s ease-out; }
        .route-skeleton .sk { border: 1px solid var(--border); border-radius: var(--radius-lg, 18px); background: var(--surface); padding: 22px; display: grid; gap: 12px; }
        .route-skeleton .sk-hero { gap: 16px; }
        .route-skeleton .sk-line { height: 12px; border-radius: 999px; background: var(--surface-hover); position: relative; overflow: hidden; }
        .route-skeleton .sk-line-md { height: 18px; }
        .route-skeleton .sk-line-lg { height: 30px; }
        .route-skeleton .sk-line::after { content: ""; position: absolute; inset: 0; transform: translateX(-100%); background: linear-gradient(90deg, transparent, rgb(148 163 184 / 0.18), transparent); animation: sk-shimmer 1.25s infinite; }
        @keyframes sk-shimmer { 100% { transform: translateX(100%); } }
        @keyframes sk-fade { from { opacity: 0 } to { opacity: 1 } }
        @media (prefers-reduced-motion: reduce) { .route-skeleton, .route-skeleton .sk-line::after { animation: none } }
      `}</style>
    </div>
  );
}
