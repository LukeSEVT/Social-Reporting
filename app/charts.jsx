"use client";
import { useId, useState } from "react";
import { ChartNoAxesCombined, Check } from "lucide-react";
import { fmt, compact, dateText, Empty, META, Select } from "./ui";

// Monotonic-in-y cubic segments; missing dates split both stroke and fill.
function paths(values, X, Y) {
  const groups = [];
  let g = [];
  values.forEach((v, i) => {
    if (Number.isFinite(v)) g.push([X(i), Y(v)]);
    else if (g.length) {
      groups.push(g);
      g = [];
    }
  });
  if (g.length) groups.push(g);
  return groups.map((gr) => ({
    first: gr[0],
    last: gr.at(-1),
    d: gr.reduce((s, [x, y], i) => {
      if (!i) return `M${x},${y}`;
      const [px, py] = gr[i - 1],
        m = (x + px) / 2;
      return `${s} C${m},${py} ${m},${y} ${x},${y}`;
    }, ""),
  }));
}
export function Spark({ points, color }) {
  const id = useId(),
    vals = points.map((p) => p.value),
    valid = vals.filter(Number.isFinite);
  if (!valid.length) return null;
  const lo = Math.min(...valid),
    hi = Math.max(...valid);
  const line = paths(
    vals,
    (i) => (i / (vals.length - 1 || 1)) * 120,
    (v) => 35 - ((v - lo) / (hi - lo || 1)) * 29,
  );
  return (
    <svg className="spark" viewBox="0 0 120 40" aria-hidden="true">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor={color} stopOpacity=".17" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {line.map((p, i) => (
        <g key={i}>
          <path
            d={`${p.d} L${p.last[0]},40 L${p.first[0]},40 Z`}
            fill={`url(#${id})`}
          />
          <path d={p.d} stroke={color} fill="none" strokeWidth="1.8" />
        </g>
      ))}
    </svg>
  );
}
export function Trend({ account, r }) {
  const [compare, setCompare] = useState(true),
    [active, setActive] = useState(null),
    [field, setField] = useState("value");
  const id = useId(),
    m = META[account.platform],
    fields = Object.entries(m.extras).filter(([k]) =>
      account.days.some((d) => Number.isFinite(d[k])),
    );
  const map = new Map(account.days.map((d) => [d.date, d]));
  const points = r.points.map((p) => {
    if (field === "value") return p;
    const d = new Date(p.date + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() - r.points.length);
    return {
      ...p,
      value: map.get(p.date)?.[field],
      previous: map.get(d.toISOString().slice(0, 10))?.[field],
    };
  });
  const vals = points.map((p) => p.value),
    prev = points.map((p) => p.previous);
  const rawMax = Math.max(
    1,
    ...vals.filter(Number.isFinite),
    ...(compare ? prev.filter(Number.isFinite) : []),
  );
  const magnitude = 10 ** Math.floor(Math.log10(rawMax / 3)),
    step = Math.ceil(rawMax / 3 / magnitude) * magnitude,
    max = step * 3;
  const H = 150,
    W = 1000,
    X = (i) => (i / (points.length - 1 || 1)) * W,
    Y = (v) => H - 4 - (v / max) * (H - 9);
  const line = paths(vals, X, Y),
    baseline = paths(prev, X, Y),
    pos = points[active] ? active : null;
  const ticks =
    points.length === 7
      ? [0, 1, 2, 3, 4, 5, 6]
      : Array.from(
          new Set([
            0,
            ...[0.2, 0.4, 0.6, 0.8, 1].map((f) =>
              Math.round((points.length - 1) * f),
            ),
          ]),
        );
  const inspect = (e) => {
    const b = e.currentTarget.getBoundingClientRect();
    setActive(
      Math.max(
        0,
        Math.min(
          points.length - 1,
          Math.round(((e.clientX - b.left) / b.width) * (points.length - 1)),
        ),
      ),
    );
  };
  return (
    <section className="panel trend">
      <div className="panelHeading">
        <div>
          <div className="titleLine">
            <span className="tileIcon">
              <ChartNoAxesCombined size={17} />
            </span>
            <h2>Performance trend</h2>
          </div>
          <p>
            {m.name} · Daily{" "}
            {(field === "value" ? m.metric : m.extras[field]).toLowerCase()}
          </p>
        </div>
        <Select value={field} onChange={setField} label="Chart metric">
          <option value="value">{m.metric}</option>
          {fields.map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      </div>
      {!line.length ? (
        <Empty>
          No daily {field === "value" ? m.unit : m.extras[field].toLowerCase()}{" "}
          available for this period.
        </Empty>
      ) : (
        <>
          <div className="legend">
            <span>
              <i />
              Selected period
            </span>
            <button
              aria-pressed={compare}
              onClick={() => setCompare(!compare)}
              className={!compare ? "off" : ""}
            >
              <i />
              Previous period
            </button>
          </div>
          <div className="graph">
            <div className="yticks">
              {[3, 2, 1, 0].map((t) => (
                <span key={t}>{compact(t * step)}</span>
              ))}
            </div>
            <div
              className="plot"
              tabIndex={0}
              role="group"
              aria-label="Daily performance. Use arrow keys to inspect dates."
              onPointerDown={inspect}
              onPointerMove={inspect}
              onPointerCancel={()=>setActive(null)}
              onPointerLeave={(e) => {
                if (e.pointerType === "mouse") setActive(null);
              }}
              onBlur={() => setActive(null)}
              onKeyDown={(e) => {
                if (["ArrowRight", "ArrowLeft"].includes(e.key)) {
                  e.preventDefault();
                  setActive(
                    Math.max(
                      0,
                      Math.min(
                        points.length - 1,
                        (pos ?? -1) + (e.key === "ArrowRight" ? 1 : -1),
                      ),
                    ),
                  );
                }
              }}
            >
              <svg
                viewBox={`0 0 ${W} ${H}`}
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                    <stop stopColor="#9775ed" stopOpacity=".20" />
                    <stop offset="1" stopColor="#a68beb" stopOpacity=".025" />
                  </linearGradient>
                </defs>
                {[0, 1, 2, 3].map((t) => (
                  <line
                    key={t}
                    x1="0"
                    x2={W}
                    y1={Y(t * step)}
                    y2={Y(t * step)}
                    stroke="#e8e7ed"
                    strokeDasharray="3 4"
                  />
                ))}
                {line.map((p, i) => (
                  <path
                    key={i}
                    d={`${p.d} L${p.last[0]},${H} L${p.first[0]},${H} Z`}
                    fill={`url(#${id})`}
                  />
                ))}
                {compare &&
                  baseline.map((p, i) => (
                    <path
                      key={i}
                      d={p.d}
                      fill="none"
                      stroke="#bab5c7"
                      strokeWidth="1.8"
                      strokeDasharray="5 6"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                {line.map((p, i) => (
                  <path
                    key={i}
                    d={p.d}
                    fill="none"
                    stroke="#8060ce"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </svg>
              {pos !== null && (
                <div
                  className={
                    "crosshair " + (pos > points.length * 0.72 ? "right" : "")
                  }
                  style={{ left: `${X(pos) / 10}%` }}
                >
                  <div className="tooltip" role="status">
                    {dateText(points[pos].date)}
                    <b>
                      {fmt(vals[pos])}{" "}
                      {field === "value"
                        ? m.unit
                        : m.extras[field].toLowerCase()}
                    </b>
                    {compare && <small>Previous: {fmt(prev[pos])}</small>}
                  </div>
                </div>
              )}
              <div className="xticks">
                {ticks.map((i) => (
                  <span key={i} style={{left:`${X(i)/10}%`}}>{dateText(points[i]?.date)}</span>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
      <div className="coverage">
        <Check size={13} />{" "}
        {points.filter((p) => Number.isFinite(p.value)).length} of{" "}
        {r.points.length} reporting days available
        <span>
          {r.end ? `Through ${dateText(r.end, true)}` : "No report yet"}
        </span>
      </div>
    </section>
  );
}
