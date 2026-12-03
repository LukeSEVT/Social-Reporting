"use client";
import { useState } from "react";
import { ArrowUpRight, Link2, Plus, RefreshCw, Unplug } from "lucide-react";
import { META, Platform, dateText } from "./ui";
import { Modal } from "./content";

export async function api(path, method = "GET", body) {
  const res = await fetch("/api/" + path, {
    method,
    headers: body ? { "Content-Type": "application/json", "X-Signalnote-Origin": window.location.origin } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data.error || "The request could not be completed.");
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
export function Connections({ brand, configured, newBrand, reload }) {
  const sample = brand.id === "sample",
    [dialog, D] = useState(null),
    [url, U] = useState(""),
    [busy, B] = useState(false),
    [err, E] = useState(""),
    [note, N] = useState("");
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
                    U("");
                    E("");
                  }}
                >
                  <Plus size={14} />
                  {configured[p] ? "Connect account" : "Connection setup"}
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
                report data from this workspace?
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
          ) : configured[dialog.platform] ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                act(async () => {
                  const { url: dest } = await api("connect", "POST", {
                    platform: dialog.platform,
                    brandId: brand.id,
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
          ) : (
            <>
              <p>
                This connector isn’t configured yet. A workspace owner must
                configure its OAuth app before you can sign in.
              </p>
              <p className="muted">
                {dialog.platform === "linkedin"
                  ? "LinkedIn requires approved Community Management access for Company Page reporting."
                  : dialog.platform === "instagram"
                    ? "Instagram requires a professional account and approved insights permissions for external clients."
                    : "YouTube requires an OAuth client with the Data and Analytics APIs enabled."}
              </p>
              <button className="btn" onClick={() => D(null)}>
                Got it
              </button>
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
