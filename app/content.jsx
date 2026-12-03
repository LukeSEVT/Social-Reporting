"use client";
import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ExternalLink,
  GalleryVerticalEnd,
  Image as ImageIcon,
  Search,
  X,
} from "lucide-react";
import { dateText, Empty, fmt, META, Select, TypeIcon, Platform } from "./ui";

export function Modal({ title, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      aria-label={title}
    >
      <div className="dialogHead">
        <h2>{title}</h2>
        <button className="iconBtn" onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
const https = (u) => {
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
};
function Thumb({ post: p }) {
  return (
    <span className="thumb">
      {p.thumbnail?.startsWith("/thumbs/") || https(p.thumbnail) ? (
        <img
          alt=""
          src={p.thumbnail}
          referrerPolicy="no-referrer"
          loading="lazy"
        />
      ) : (
        <ImageIcon size={20} />
      )}
    </span>
  );
}
export function Content({ rows, library, goLibrary, platform, sample }) {
  const [query, Q] = useState(""),
    [scope, S] = useState("all"),
    [selected, P] = useState(null);
  const groups = ["period", "lifetime"]
    .map((mode) => ({
      mode,
      items: rows
        .filter(
          (p) =>
            p.scope === mode &&
            (!library ||
              ((scope === "all" || scope === mode) &&
                p.title.toLowerCase().includes(query.toLowerCase()))),
        )
        .sort((a, b) => (b.value ?? -1) - (a.value ?? -1)),
    }))
    .filter((g) => g.items.length);
  const m = META[platform];
  return (
    <>
      <section className="panel contentPanel">
        <div className="panelHeading">
          <div>
            <div className="titleLine">
              <span className="tileIcon">
                <GalleryVerticalEnd size={16} />
              </span>
              <h2>{library ? "All content" : "Top content"}</h2>
            </div>
            <p>
              {library
                ? "Browse and inspect individual posts."
                : `Your top-performing ${m.name} content.`}
            </p>
          </div>
          {!library && (
            <button className="textBtn" onClick={goLibrary}>
              View all <ArrowRight size={14} />
            </button>
          )}
        </div>
        {library && (
          <div className="filterRow">
            <label className="search">
              <Search size={16} />
              <input
                aria-label="Search content"
                placeholder="Search posts…"
                value={query}
                onChange={(e) => Q(e.target.value)}
              />
            </label>
            <Select label="Measurement scope" value={scope} onChange={S}>
              <option value="all">All measurements</option>
              <option value="period">Selected period</option>
              <option value="lifetime">Lifetime</option>
            </Select>
          </div>
        )}
        {!groups.length ? (
          <Empty>
            {query
              ? "No posts match your search."
              : "No content available for this selection."}
          </Empty>
        ) : (
          groups.map(({ mode, items }) => (
            <div key={mode}>
              {(mode === "lifetime" || groups.length > 1) && (
                <div className="scopeLabel">
                  {mode === "lifetime"
                    ? "Lifetime totals · not restricted to the date range"
                    : "Activity in selected period"}
                </div>
              )}
              <div className="tableScroll">
                <table>
                  <thead>
                    <tr>
                      <th>Content</th>
                      <th>Published</th>
                      <th>{m.metric}</th>
                      <th>Likes</th>
                      <th>Comments</th>
                      <th aria-label="Details" />
                    </tr>
                  </thead>
                  <tbody>
                    {items.slice(0, library ? items.length : 5).map((p) => (
                      <tr key={p.id}>
                        <td>
                          <button className="postLink" onClick={() => P(p)}>
                            <Thumb post={p} />
                            <span>
                              <b>{p.title || "Untitled post"}</b>
                              <small>
                                <TypeIcon type={p.type} />
                                {p.type || "Post"}
                              </small>
                            </span>
                          </button>
                        </td>
                        <td>{dateText(p.date, true)}</td>
                        <td className="num">{fmt(p.value)}</td>
                        <td>{fmt(p.likes)}</td>
                        <td>{fmt(p.comments)}</td>
                        <td>
                          <button
                            className="iconBtn rowArrow"
                            aria-label={`Details for ${p.title}`}
                            onClick={() => P(p)}
                          >
                            <ArrowRight size={15} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))
        )}
        {groups.length > 0 && (
          <p className="swipeHint">Swipe the table to see all metrics →</p>
        )}
      </section>
      {selected && (
        <Modal title="Content details" onClose={() => P(null)}>
          <div className="postDetail">
            <Platform platform={platform} />
            <strong>{m.name}</strong> · {selected.type}
          </div>
          <h3>{selected.title}</h3>
          <p className="muted">
            Published {dateText(selected.date, true)} ·{" "}
            {selected.scope === "lifetime"
              ? "Lifetime totals"
              : "Activity in selected period"}
          </p>
          <div className="detailStats">
            {[
              [m.metric, selected.value],
              ["Likes", selected.likes],
              ["Comments", selected.comments],
            ].map(([k, v]) => (
              <div key={k}>
                <small>{k}</small>
                <b>{fmt(v)}</b>
              </div>
            ))}
          </div>
          {!sample && https(selected.url) ? (
            <a
              className="btn"
              target="_blank"
              rel="noopener noreferrer"
              href={selected.url}
            >
              View original post <ExternalLink size={14} />
            </a>
          ) : (
            <p className="small muted">
              {sample
                ? "Illustrative post from the sample workspace."
                : "Original link unavailable."}
            </p>
          )}
        </Modal>
      )}
    </>
  );
}
