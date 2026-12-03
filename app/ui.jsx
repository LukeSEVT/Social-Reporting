import {
  ArrowDownRight,
  ArrowUpRight,
  AudioLines,
  Camera,
  ChevronDown,
  Layers3,
  Play,
} from "lucide-react";

export const META = {
  instagram: {
    name: "Instagram",
    metric: "Views",
    unit: "views",
    accent: "#7660cf",
    detail: "Post and Reel views",
    extras: { reach: "Daily reach", likes: "Likes", comments: "Comments" },
  },
  linkedin: {
    name: "LinkedIn",
    metric: "Post impressions",
    unit: "impressions",
    accent: "#598aa9",
    detail: "Organic post impressions",
    extras: {
      clicks: "Clicks",
      shares: "Shares",
      likes: "Likes",
      comments: "Comments",
    },
  },
  youtube: {
    name: "YouTube Shorts",
    metric: "Views",
    unit: "views",
    accent: "#cb888c",
    detail: "Shorts views",
    extras: {
      engagedViews: "Engaged views",
      watchMinutes: "Watch minutes",
      likes: "Likes",
      comments: "Comments",
    },
  },
};
export const fmt = (v) =>
  Number.isFinite(v) ? Intl.NumberFormat("en-US").format(Math.round(v)) : "—";
export const compact = (v) =>
  v < 1000
    ? fmt(v)
    : Intl.NumberFormat("en-US", {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(v);
export const dateText = (s, year = false) =>
  s
    ? new Date(s.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        ...(year ? { year: "numeric" } : {}),
        timeZone: "UTC",
      })
    : "—";
export function Mark() {
  return (
    <svg viewBox="0 0 42 42" width="32" height="32" aria-hidden="true">
      <rect width="42" height="42" rx="10" fill="#25232b" />
      <path
        d="M7 25h5l5-12 3 18 6-21 4 14h5"
        fill="none"
        stroke="#d4c3ff"
        strokeWidth="2.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function Platform({ platform: p }) {
  return (
    <span className={"platform " + p} aria-hidden="true">
      {p === "instagram" ? (
        <Camera size={17} strokeWidth={2.2} />
      ) : p === "linkedin" ? (
        <b>in</b>
      ) : (
        <svg width="20" height="16" viewBox="0 0 24 18">
          <rect x="1" y="1" width="22" height="16" rx="4" fill="currentColor" />
          <path d="m10 5 6 4-6 4z" fill="#fff" />
        </svg>
      )}
    </span>
  );
}
export function Change({ n }) {
  return Number.isFinite(n) ? (
    <span className={"change " + (n < 0 ? "negative" : "")}>
      {n < 0 ? <ArrowDownRight /> : <ArrowUpRight />}
      {Math.abs(n).toFixed(1)}%
    </span>
  ) : (
    <span className="muted small">No comparison</span>
  );
}
export function Select({ value, onChange, label, children }) {
  return (
    <label className="selectWrap">
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {children}
      </select>
      <ChevronDown size={14} />
    </label>
  );
}
export function Empty({ children }) {
  return (
    <div className="empty">
      <Layers3 size={22} />
      <p>{children}</p>
    </div>
  );
}
export function TypeIcon({ type }) {
  return /short|reel|video/i.test(type || "") ? (
    <Play size={11} />
  ) : (
    <Layers3 size={11} />
  );
}
export function Kicker({ children }) {
  return (
    <div className="kicker">
      <AudioLines size={13} />
      {children}
    </div>
  );
}
