"use client";
import { useState, useEffect, useRef } from "react";
import { ArrowUpRight, Link2, Plus, RefreshCw, Unplug } from "lucide-react";
import { META, Platform, dateText } from "./ui";
import { Modal } from "./content";
import {launchLink, LINK_CHANGED, LINK_INTENT, readIntent, announceLink} from "./link-flow";

export async function api(path, method = "GET", body) {
  const res = await fetch("/api/" + path, {
    method,
    headers: body ? { "Content-Type": "application/json", "X-Signalnote-Origin": window.location.origin } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(Error(data.error || "The request could not be completed."),{status:res.status});
  return data;
}
export function BrandForm({ onClose, onCreated }) {
  const [name, N] = useState(""),
    [err, E] = useState(""),
    [busy, B] = useState(false);
  return (
    <Modal title="Create a brand workspace" onClose={onClose}>
      <p className="muted">
        Group the social accounts you manage under one brand.
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          B(true);
          E("");
          try {
            const data = await api("brands", "POST", { name: name.trim() });
            await onCreated(data, name.trim());
          } catch (e) {
            E(e.message);
          } finally {
            B(false);
          }
        }}
      >
        <label className="field">
          Brand name
          <input
            autoFocus
            required
            maxLength={100}
            value={name}
            onChange={(e) => N(e.target.value)}
            placeholder="e.g. Northline Studio"
          />
        </label>
        {err && (
          <p role="alert" className="error">
            {err}
          </p>
        )}
        <button disabled={busy || !name.trim()} className="btn primary">
          {busy ? "Creating…" : "Create workspace"}
          <Plus size={15} />
        </button>
      </form>
    </Modal>
  );
}
export function Connections({ brand, configured, zernioReady, newBrand, reload, requestedPlatform, clearRequested }) {
  const sample = brand.id === "sample",
    [dialog, D] = useState(null),
    [url, U] = useState(""),
    [busy, B] = useState(false),
    [err, E] = useState(""),
    [note, N] = useState(""),
    [options, setOptions] = useState(null);
  const popup = useRef(null);
  useEffect(()=>{
    if(!sample && requestedPlatform && META[requestedPlatform]){
      D({platform:requestedPlatform});
      setOptions(null);
      clearRequested();
      const current=new URL(location.href);
      current.searchParams.delete("link");
      history.replaceState(null,"",current.pathname+current.search+"#connections");
    }
  },[sample,requestedPlatform,clearRequested]);
  useEffect(()=>{
    const changed = e => {
      if(e.key!==LINK_CHANGED || !e.newValue) return;
      try { if(JSON.parse(e.newValue).brandId!==brand.id) return } catch { return }
      popup.current=null;
      N("Connection completed. Check the sync status below.");
    };
    const timer=setInterval(()=>{
      if(popup.current?.closed){
        popup.current=null;
        reload().catch(e=>E(e.message));
        N("Connection window closed. Check your linked accounts below.");
      }
    },900);
    window.addEventListener("storage",changed);
    return ()=>{clearInterval(timer);window.removeEventListener("storage",changed)};
  },[brand.id,reload]);
  const act = async (fn) => {
    B(true);
    E("");
    N("");
    try {
      await fn();
    } catch (e) {
      E(e.message);
    } finally {
      B(false);
    }
  };
  return (
    <>
      <section className="panel connections">
        <div className="panelHeading">
          <div className="titleLine">
            <span className="tileIcon">
              <Link2 size={17} />
            </span>
            <h2>Platform connections</h2>
          </div>
          {sample && (
            <button className="btn" onClick={newBrand}>
              <Plus size={15} />
              Create workspace
            </button>
          )}
        </div>
        {sample && (
          <p className="info">
            You’re exploring sample accounts. Create a workspace to connect your
            own.
          </p>
        )}
        {Object.entries(META).map(([p, m]) => {
          const accounts = brand.accounts.filter((a) => a.platform === p);
          return (
            <div className="connRow" key={p}>
              <div className="connHeading">
                <Platform platform={p} />
                <div>
                  <h3>{m.name}</h3>
                  <span className="muted small">
                    {
                      {
                        instagram: "Business or Creator account",
                        linkedin: "Company Page administrator",
                        youtube: "Channel owner",
                      }[p]
                    }
                  </span>
                </div>
              </div>
              {accounts.map((a) => (
                <div key={a.id} className="connAccount">
                  <span>
                    {a.name}
                    <small>
                      {sample
                        ? "Sample account"
                        : a.lastSync
                          ? `Last synced ${dateText(a.lastSync, true)}`
                          : "Awaiting first import"}
                    </small>
                    {a.error && <small className="error">{a.error}</small>}
                  </span>
                  {!sample && (
                    <div className="actions">
                      <button
                        disabled={busy}
                        className="btn"
                        onClick={() =>
                          act(async () => {
                            await api("sync", "POST", { id: a.id });
                            await reload();
                            N("Account refreshed.");
                          })
                        }
                      >
                        <RefreshCw size={13} />
                        Refresh
                      </button>
                      <button
                        className="iconBtn"
                        aria-label={`Disconnect ${a.name}`}
                        onClick={() => {
                          D({ disconnect: a });
                          E("");
                        }}
                      >
                        <Unplug size={15} />
                      </button>
                    </div>
                  )}
                </div>
              ))}
              {!sample && (
                <button
                  className="btn"
                  onClick={() => {
                    D({ platform: p });
                    setOptions(null);
                    U("");
                    E("");
                  }}
                >
                  <Plus size={14} />
          Connect account
                </button>
              )}
            </div>
          );
        })}
      </section>
      {!dialog && err && (
        <p role="alert" className="error">
          {err}
        </p>
      )}
      {note && <p role="status">{note}</p>}
      {dialog && (
        <Modal
          title={
            dialog.disconnect
              ? "Disconnect account"
              : `Connect ${META[dialog.platform].name}`
          }
          onClose={() => !busy && D(null)}
        >
          {dialog.disconnect ? (
            <>
              <p>
                Disconnect {dialog.disconnect.name} and remove its imported
                report data from this workspace? {dialog.disconnect.managed && !dialog.disconnect.importedPreexisting && "This also unlinks it from this brand’s Zernio profile."}
              </p>
              <button
                disabled={busy}
                className="btn primary"
                onClick={() =>
                  act(async () => {
                    await api("connections", "DELETE", {
                      id: dialog.disconnect.id,
                    });
                    D(null);
                    await reload();
                    N("Account disconnected.");
                  })
                }
              >
                Disconnect
              </button>
            </>
          ) : (dialog.direct || dialog.platform==="youtube") && configured[dialog.platform] ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                act(async () => {
                  const { url: dest } = await api("connect", "POST", {
                    platform: dialog.platform,
                    brandId: brand.id,
                    mode: "direct",
                    profileUrl: url || undefined,
                  });
                  location.assign(dest);
                });
              }}
            >
              <p>
                You’ll authorize access with the provider and select an account
                you manage.
              </p>
              <label className="field">
                Profile URL (optional)
                <input
                  type="url"
                  value={url}
                  onChange={(e) => U(e.target.value)}
                  placeholder="https://…"
                />
              </label>
              <button disabled={busy} className="btn primary">
                Continue to provider <ArrowUpRight size={15} />
              </button>
            </form>
          ) : dialog.platform==="youtube" ? (
            <p>Zernio reports channel-wide views, not Shorts-only analytics. To report on Shorts, configure Signalnote’s direct YouTube connector. No Zernio connection is needed for this channel.</p>
          ) : (
            <>
              <p>{zernioReady ? `Zernio is already authorized. Continue to ${META[dialog.platform].name} to approve access to your account.` : `Authorize Zernio once for this workspace. You’ll then continue to ${META[dialog.platform].name} to approve access to your account.`}</p>
              <p className="muted">{dialog.platform==="instagram"?"Use an Instagram Business or Creator account.":dialog.platform==="linkedin"?"Choose a Company Page you administer, not a personal profile.":"Choose a channel you manage. Only identifiable Shorts appear in Shorts reports."} Available history depends on what the platform returns.</p>
              <button className="btn primary" disabled={busy} onClick={()=>act(async()=>{
                const child=await launchLink({brandId:brand.id,platform:dialog.platform,ready:zernioReady,api});
                popup.current=child;
                D(null);
                if(child) N("Finish signing in in the connection window. Your accounts will refresh here when you return.");
              })}>
                {zernioReady ? `Continue to ${META[dialog.platform].name}` : "Sign in with Zernio"} <ArrowUpRight size={15}/>
              </button>
              {zernioReady && <button className="textBtn" disabled={busy} onClick={()=>act(async()=>{
                popup.current=await launchLink({brandId:brand.id,platform:dialog.platform,ready:false,api});
                D(null);
                N("Finish authorizing Signalnote in the Zernio window.");
              })}>Authorize Zernio again</button>}
              {configured[dialog.platform] && <button className="textBtn" onClick={()=>D({...dialog,direct:true})}>Use direct platform connection instead</button>}
              {zernioReady && <>
                <p className="small muted">Already connected in Zernio, or using a free workspace that can’t create profiles from an app? Link the account in <a className="inlineLink" href="https://zernio.com/dashboard" target="_blank" rel="noopener noreferrer">your Zernio dashboard</a>, then import it here.</p>
                <button className="btn" disabled={busy} onClick={()=>act(async()=>{
                  const data=await api("zernio/import/options","POST",{brandId:brand.id,platform:dialog.platform});
                  setOptions(data.accounts);
                })}>{options?"Refresh linked accounts":"Find accounts linked in Zernio"}</button>
                {options?.length===0 && <p role="status">No eligible accounts found. Check the social account is linked in Zernio and belongs to the right profile.</p>}
                {options?.length>0 && <ul>{options.map(a=><li key={a.id}><button className="textBtn" disabled={busy} onClick={()=>act(async()=>{
                  await api("zernio/import","POST",{brandId:brand.id,platform:dialog.platform,accountId:a.id,profileId:a.profileId});
                  await reload();D(null);N("Account imported. Check the sync status below.");
                  const intent=readIntent();
                  if(intent){sessionStorage.removeItem(LINK_INTENT);announceLink(brand.id,dialog.platform);if(intent.popup)window.close()}
                })}>Import {a.name}{a.profileName?` · ${a.profileName}`:""}</button></li>)}</ul>}
              </>}
            </>
          )}
          {err && (
            <p className="error" role="alert">
              {err}
            </p>
          )}
        </Modal>
      )}
    </>
  );
}
