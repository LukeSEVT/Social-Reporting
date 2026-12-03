"use client";
import { useCallback, useEffect, useState } from "react";
import {
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FlaskConical,
  Grid2X2,
  Layers3,
  Link2,
  Plus,
  Radio,
} from "lucide-react";
import { report, sampleBrand } from "../lib/report";
import {
  Mark,
  Platform,
  META,
  Empty,
  Select,
  Change,
  Kicker,
  fmt,
  dateText,
} from "./ui";
import { Spark, Trend } from "./charts";
import { Content } from "./content";
import { Connections, BrandForm, api } from "./connections";
import { LINK_CHANGED, LINK_INTENT, readIntent, announceLink } from "./link-flow";

const nav = [
  ["Overview", Grid2X2],
  ["Content", Layers3],
  ["Connections", Link2],
];
function exportData(brand, accounts, n) {
  const rows = [
    [
      "Brand",
      "Platform",
      "Account",
      "Start",
      "End",
      "Metric",
      "Value",
      "Scope",
      "Content",
      "Likes",
      "Comments",
      "Days available",
    ],
  ];
  accounts.forEach((a) => {
    const r = report(a, n),
      m = META[a.platform];
    rows.push([
      brand.name,
      m.name,
      a.name,
      r.start,
      r.end,
      m.metric,
      r.total,
      "period",
      "",
      "",
      "",
      r.covered,
    ]);
    r.posts.forEach((p) =>
      rows.push([
        brand.name,
        m.name,
        a.name,
        p.scope === "period" ? r.start : "",
        p.scope === "period" ? r.end : "",
        m.metric,
        p.value,
        p.scope,
        p.title,
        p.likes,
        p.comments,
        "",
      ]),
    );
  });
  const esc = (v) =>
      `"${String(v ?? "")
        .replace(/^[=+\-@\t\r]/, "'$&")
        .replaceAll('"', '""')}"`,
    url = URL.createObjectURL(
      new Blob(
        ["\ufeff" + rows.map((row) => row.map(esc).join(",")).join("\r\n")],
        { type: "text/csv;charset=utf-8" },
      ),
    ),
    a = document.createElement("a");
  a.href = url;
  a.download = `${brand.id === "sample" ? "sample-" : ""}social-report-${n}d.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}
export default function Page() {
  const [ws, W] = useState({ brands: [], configured: {}, viewer: "" }),
    [brandId, B] = useState(null),
    [view, V] = useState("Overview"),
    [days, N] = useState(30),
    [chosen, A] = useState(""),
    [brandForm, F] = useState(false),
    [requestedPlatform, requestPlatform] = useState(null),
    [linkError, setLinkError] = useState(""),
    [error, E] = useState(""),
    [open, O] = useState(false);
  const refresh = useCallback(async () => {
    const d = await api("workspace");
    W(d);
    E("");
    return d;
  }, []);
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const intent=readIntent();
    const onHash = () => {
      const s = location.hash.slice(1).toLowerCase();
      V(nav.find(([name]) => name.toLowerCase() === s)?.[0] || "Overview");
    };
    onHash();
    window.addEventListener("hashchange", onHash);
    const onLinked = e => {
      if(e.key===LINK_CHANGED && e.newValue) refresh().catch(e=>E(e.message));
    };
    window.addEventListener("storage",onLinked);
    const requested=q.get("link");
    const supported=["instagram","youtube","linkedin"].includes(requested);
    if(supported){requestPlatform(requested);V("Connections");}
    const b =
      q.get("brand") ||
      q.get("brandId") ||
      intent?.brandId ||
      localStorage.getItem("signal-brand") ||
      "sample";
    if (b === "sample") B(b);
    let active=true;
    refresh()
      .then(async (d) => {
        if(!active)return;
        B(d.brands.some((x) => x.id === b) ? b : supported && d.brands.length===1 ? d.brands[0].id : "sample");
        if(q.has("link_error") || q.has("connectError")){
          sessionStorage.removeItem(LINK_INTENT);
          const reason=q.get("connectError");
          setLinkError(({limit:"Zernio is authorized, but its plan or account limit blocked a new connection. Link the account in Zernio, then choose Find accounts linked in Zernio.",socialStart:"Zernio is authorized, but the social sign-in page could not be opened. Try again from Connections.",duplicate:"That account is already linked in Zernio. Check this workspace’s connections or choose another account.",organization:"Please select a LinkedIn Company Page, not a personal profile.",multiple:"Select one social account at a time.",cancelled:"Sign-in was cancelled. No account was imported."})[reason] || "The connection was not completed. Try Connect account again and finish each authorization screen.");
          history.replaceState(null,"",`/?brand=${encodeURIComponent(b)}#connections`);
        }
        if(q.get("zernio")==="connected" && intent && d.zernioReady && d.brands.some(x=>x.id===intent.brandId)){
          history.replaceState(null,"",`/?brand=${encodeURIComponent(intent.brandId)}#connections`);
          V("Connections");
          try {
            const {url}=await api("connect","POST",{brandId:intent.brandId,platform:intent.platform});
            location.replace(url);
          } catch(e) {
            setLinkError(e.status===402 ? "Zernio needs billing for this API action. You can stay on the free plan: link your account in Zernio and choose Find accounts linked in Zernio." : e.message);
            requestPlatform(intent.platform);
          }
        }else if (q.has("connected")) {
          sessionStorage.removeItem(LINK_INTENT);
          history.replaceState(null,"",`/?brand=${encodeURIComponent(b)}#connections`);
          V("Connections");
          announceLink(b,intent?.platform);
          if(intent?.popup)window.close();
        }
      })
      .catch((e) => E(e.message));
    return () => {active=false;window.removeEventListener("hashchange", onHash);window.removeEventListener("storage",onLinked)};
  }, []);
  const brand =
      [sampleBrand, ...ws.brands].find((b) => b.id === brandId) || sampleBrand,
    accounts = brand.accounts.filter((a) => META[a.platform]),
    account = accounts.find((a) => a.id === chosen) || accounts[0],
    sample = brand.id === "sample",
    r = account ? report(account, days) : null,
    go = (s) => {
      V(s);
      location.hash = s.toLowerCase();
      O(false);
    };
  const pick = (b) => {
    B(b);
    A("");
    O(false);
    localStorage.setItem("signal-brand", b);
  };
  const titles = {
    Overview: "Performance overview",
    Content: "Content library",
    Connections: "Account connections",
  };
  if (!brandId)
    return (
      <main className="loading">
        <div className="wordmark">
          <Mark />
          Signalnote
        </div>
        <p role="status">{error || "Opening your workspace…"}</p>
        {error && (
          <button className="btn" onClick={() => location.reload()}>
            Retry
          </button>
        )}
      </main>
    );
  return (
    <>
      <header className="top">
        <div className="topIn">
          <div className="brandNav">
            <a
              href="#overview"
              className="wordmark"
              aria-label="Signalnote overview"
            >
              <Mark />
              Signalnote
            </a>
            <span className="divider" />
            <div className="brandMenu">
              <button
                className="brandSwitch"
                onClick={() => O(!open)}
                aria-expanded={open}
              >
                <span className="brandAvatar">{brand.name.slice(0, 1)}</span>
                <span className="brandName">{brand.name}</span>
                <ChevronDown size={14} />
              </button>
              {open && (
                <>
                  <button
                    className="dismiss"
                    aria-label="Close workspace menu"
                    onClick={() => O(false)}
                  />
                  <div className="popover">
                    <small>WORKSPACES</small>
                    {[sampleBrand, ...ws.brands].map((b) => (
                      <button key={b.id} onClick={() => pick(b.id)}>
                        <span className="brandName">{b.name}</span>
                        {b.id === brand.id && <Check size={14} />}
                      </button>
                    ))}
                    <button
                      onClick={() => {
                        O(false);
                        F(true);
                      }}
                    >
                      <Plus size={14} />
                      Create workspace
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="topRight">
            {sample && (
              <span className="sampleTag">
                <FlaskConical size={13} />
                Sample workspace
              </span>
            )}
            <div className="avatar" title={ws.viewer || "Workspace viewer"}>
              {(ws.viewer || "Workspace")
                .trim()
                .split(/\s+/)
                .slice(0, 2)
                .map((s) => s[0])
                .join("")
                .toUpperCase()}
            </div>
          </div>
        </div>
      </header>
      <div className="navBar">
        <nav aria-label="Dashboard navigation">
          {nav.map(([s, I]) => (
            <a
              href={"#" + s.toLowerCase()}
              key={s}
              onClick={() => go(s)}
              aria-current={view === s ? "page" : undefined}
              className={view === s ? "active" : ""}
            >
              <I size={16} />
              {s}
            </a>
          ))}
        </nav>
      </div>
      <main>
        <div className="hero">
          <div>
            <Kicker>WORKSPACE ANALYTICS</Kicker>
            <h1>{titles[view]}</h1>
            <p>
              {view === "Overview"
                ? "A clear picture of how your social channels are performing."
                : view === "Content"
                  ? "Explore the posts and videos behind your performance."
                  : "Manage the accounts that power your workspace reports."}
            </p>
          </div>
          {view !== "Connections" && accounts.length > 0 && (
            <div className="heroActions">
              <div className="range">
                <CalendarDays size={15} />
                <Select
                  label="Reporting period"
                  value={days}
                  onChange={(v) => N(Number(v))}
                >
                  {[7, 30, 90].map((n) => (
                    <option key={n} value={n}>
                      Last {n} days
                    </option>
                  ))}
                </Select>
              </div>
              <button
                className="btn export"
                disabled={!accounts.length}
                onClick={() => exportData(brand, accounts, days)}
              >
                <Download size={15} />
                Export CSV
              </button>
            </div>
          )}
        </div>
        {error && (
          <div role="alert" className="info">
            Private workspace unavailable: {error}{" "}
            <button
              className="textBtn"
              onClick={() => refresh().catch((e) => E(e.message))}
            >
              Retry
            </button>
          </div>
        )}
        {view === "Connections" ? (
          <>{linkError&&<p role="alert" className="info">{linkError} <button className="textBtn" onClick={()=>setLinkError("")}>Dismiss</button></p>}<Connections
            key={brand.id}
            brand={brand}
            configured={ws.configured}
            zernioReady={ws.zernioReady}
            requestedPlatform={requestedPlatform}
            clearRequested={()=>requestPlatform(null)}
            newBrand={() => F(true)}
            reload={refresh}
          /></>
        ) : !account ? (
          <section className="panel blank">
            <Empty>
              Connect your first social account to see performance here.
            </Empty>
            <button className="btn primary" onClick={() => go("Connections")}>
              Manage connections <ArrowUpRight size={14} />
            </button>
          </section>
        ) : (
          <>
            {view === "Overview" && (
              <>
                <div className="sectionLine">
                  <h2>Channel summary</h2>
                  <small>vs. previous {days} days</small>
                </div>
                <div className="cards">
                  {accounts.map((a) => {
                    const m = META[a.platform],
                      v = report(a, days),
                      selected = a.id === account.id;
                    return (
                      <button
                        key={a.id}
                        onClick={() => A(a.id)}
                        className={"card " + (selected ? "selected" : "")}
                        aria-pressed={selected}
                      >
                        <div className="cardTop">
                          <div>
                            <Platform platform={a.platform} />
                            <b>{m.name}</b>
                          </div>
                          {selected ? (
                            <span className="selectedDot">
                              <Check size={10} strokeWidth={3} />
                            </span>
                          ) : (
                            <ChevronRight size={15} color="#b4b1bc" />
                          )}
                        </div>
                        <div className="cardBody">
                          <div>
                            <span className="metricLabel">
                              {m.metric}
                              {accounts.filter((b) => b.platform === a.platform)
                                .length > 1
                                ? ` · ${a.name}`
                                : ""}
                            </span>
                            <strong>{fmt(v.total)}</strong>
                          </div>
                          <Spark points={v.points} color={m.accent} />
                        </div>
                        <div className="cardFoot">
                          <Change n={v.change} />
                          <span>
                            {v.covered === days
                              ? "vs. previous period"
                              : `${v.covered} of ${days} days`}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
                <Trend key={`${account.id}-${days}`} r={r} account={account} />
              </>
            )}
            {view === "Content" && (
              <div className="libraryBar">
                <Select value={account.id} label="Content account" onChange={A}>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {META[a.platform].name} · {a.name}
                    </option>
                  ))}
                </Select>
                <small>
                  {dateText(r.start)} – {dateText(r.end, true)}
                </small>
              </div>
            )}
            <Content
              key={account.id + view + days}
              rows={r.posts}
              library={view === "Content"}
              goLibrary={() => go("Content")}
              platform={account.platform}
              sample={sample}
            />
          </>
        )}
        <footer>
          <span>
            <Radio size={13} />
            Signalnote reporting
          </span>
          <span>
            {sample ? "Sample data · " : ""}
            {brand.name}
          </span>
        </footer>
      </main>
      {brandForm && (
        <BrandForm
          onClose={() => F(false)}
          onCreated={async (data, name) => {
            const d = await refresh();
            const b =
              d.brands.find((b) => b.id === (data.id || data.brand?.id)) ||
              d.brands.find((b) => b.name === name);
            if (b) pick(b.id);
            F(false);
            go("Connections");
          }}
        />
      )}
    </>
  );
}
