import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  getManagerOrders,
  preparingOrder,
  readyOrder,
} from "../../service/orderService";
import "./CSS/PreparingStaffKDS.css";

const FILTERS = [
  { key: "active", label: "Active" },
  { key: "new", label: "New" },
  { key: "prep", label: "Prep" },
  { key: "ready", label: "Ready" },
];

const statusMeta = {
  new: { label: "NEW", card: "st-new", header: "hdr-new" },
  prep: { label: "PREP", card: "st-prep", header: "hdr-prep" },
  ready: { label: "READY", card: "st-ready", header: "hdr-ready" },
};

function parsePrepTime(order) {
  const text = String(order.prep_time || "NOW").trim();
  const createdAt = new Date(order.created_at).getTime();
  const pickupAt = order.pickup_time ? new Date(order.pickup_time).getTime() : 0;
  if (pickupAt) return pickupAt;

  const match = text.match(/(\d+)\s*(?:min|minute|minutes)?/i);
  if (match) {
    return createdAt + Number(match[1]) * 60 * 1000;
  }

  return null;
}

function getLeadMinutes(pcs) {
  if (pcs >= 200) return 80;
  if (pcs >= 100) return 40;
  if (pcs >= 50) return 25;
  if (pcs >= 30) return 15;
  return 10;
}

function isOrderDue(order, now) {
  if (
    order.status === "ready" ||
    !order.prepTimeMs ||
    (order.type !== "CALL" && order.type !== "LATER")
  ) {
    return false;
  }
  const pcs = order.items.reduce((sum, item) => sum + item.qty, 0);
  return now >= order.prepTimeMs - getLeadMinutes(pcs) * 60000;
}

function normalizeOrder(order) {
  const status =
    order.status === "accepted"
      ? "new"
      : order.status === "preparing"
      ? "prep"
      : "ready";
  const prepTimeMs = parsePrepTime(order);

  return {
    id: order.id,
    token: order.token_number || order.order_number || order.id,
    status,
    type:
      order.order_type === "walkin"
        ? order.order_taking_method === "call"
          ? "CALL"
          : "WALK IN"
        : "ONLINE",
    createdAt: new Date(order.created_at).getTime(),
    customer: order.customer_name || "Walk-in",
    phone: order.customer_phone || "",
    commonNote: order.notes || "",
    prepTime: order.prep_time || "NOW",
    prepTimeMs,
    items: (order.items || []).map((item) => ({
      qty: Number(item.quantity) || 1,
      name: item.item_name || "Item",
      variant: item.variant_name || "",
      note: item.note || "",
      category: item.category_name || item.category?.name || "OTHER",
    })),
  };
}

function elapsedText(createdAt, now) {
  const seconds = Math.max(0, Math.floor((now - createdAt) / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function formatClock(timestamp) {
  if (!timestamp) return "-";
  return new Date(timestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function PreparingStaffKDS() {
  const navigate = useNavigate();
  const [orders, setOrders] = useState([]);
  const [filter, setFilter] = useState("active");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [zoomOrderId, setZoomOrderId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionId, setActionId] = useState(null);
  const [pressingId, setPressingId] = useState(null);
  const [toast, setToast] = useState(null);
  const [now, setNow] = useState(0);
  const [soundEnabled, setSoundEnabled] = useState(
    () => localStorage.getItem("kds_sound") !== "off"
  );
  const [speakingId, setSpeakingId] = useState(null);
  const holdTimerRef = useRef(null);
  const suppressClickRef = useRef(false);
  const toastTimerRef = useRef(null);
  const audioCtxRef = useRef(null);
  const alertedRef = useRef(new Set());

  const showToast = useCallback((message) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(message);
    toastTimerRef.current = setTimeout(() => setToast(null), 2400);
  }, []);

  const loadOrders = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await getManagerOrders();
      const list = Array.isArray(data) ? data : data?.results || [];
      setNow(Date.now());
      setOrders(
        list
          .filter((order) =>
            ["accepted", "preparing", "ready"].includes(order.status)
          )
          .map(normalizeOrder)
      );
      setError("");
    } catch (err) {
      setError(err?.response?.data?.error || "Unable to load kitchen orders.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initialLoad = setTimeout(() => loadOrders(), 0);
    const poll = setInterval(() => loadOrders(true), 5000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(initialLoad);
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [loadOrders]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
      window.speechSynthesis?.cancel();
    };
  }, []);

  const counts = useMemo(
    () => ({
      active: orders.filter((order) => order.status !== "ready").length,
      new: orders.filter((order) => order.status === "new").length,
      prep: orders.filter((order) => order.status === "prep").length,
      ready: orders.filter((order) => order.status === "ready").length,
    }),
    [orders]
  );

  const visibleOrders = useMemo(() => {
    if (filter === "active") return orders.filter((order) => order.status !== "ready");
    return orders.filter((order) => order.status === filter);
  }, [filter, orders]);

  const qtyGroups = useMemo(() => {
    const totals = {};
    orders
      .filter((order) => order.status === "new" || order.status === "prep")
      .forEach((order) =>
        order.items.forEach((item) => {
          const category = item.category || "OTHER";
          totals[category] ||= {};
          totals[category][item.name || "Item"] =
            (totals[category][item.name || "Item"] || 0) + item.qty;
        })
      );
    return Object.entries(totals)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([category, items]) => [
        category,
        Object.entries(items).sort(([a], [b]) => a.localeCompare(b)),
      ]);
  }, [orders]);

  const playChime = useCallback(() => {
    if (!soundEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = audioCtxRef.current || new Ctx();
      audioCtxRef.current = ctx;
      if (ctx.state === "suspended") ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = ctx.currentTime;
      osc.type = "sine";
      osc.frequency.setValueAtTime(784, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.exponentialRampToValueAtTime(0.14, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.26);
    } catch {
      // Browser audio restrictions are handled by the user gesture.
    }
  }, [soundEnabled]);

  const playAlarm = useCallback(() => {
    if (!soundEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = audioCtxRef.current || new Ctx();
      audioCtxRef.current = ctx;
      if (ctx.state === "suspended") ctx.resume();
      [0, 0.22, 0.48, 0.72].forEach((offset, index) => {
        const start = ctx.currentTime + offset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(index % 2 === 0 ? 880 : 1175, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.2, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.18);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.19);
      });
    } catch {
      // Browser audio restrictions are handled by the user gesture.
    }
  }, [soundEnabled]);

  useEffect(() => {
    if (!now) return;
    const dueOrder = orders.find(
      (order) => isOrderDue(order, now) && !alertedRef.current.has(order.id)
    );
    if (!dueOrder) return;
    alertedRef.current.add(dueOrder.id);
    const alertTimer = setTimeout(() => {
      playAlarm();
      navigator.vibrate?.(120);
      showToast(`Token #${dueOrder.token} DUE! Prep starts now`);
    }, 0);
    return () => clearTimeout(alertTimer);
  }, [now, orders, playAlarm, showToast]);

  const advanceOrder = useCallback(
    async (id) => {
      const order = orders.find((item) => item.id === id);
      if (!order) return;
      if (order.status === "ready") {
        showToast("Hold the card to open order details");
        return;
      }

      setActionId(id);
      try {
        if (order.status === "new") {
          await preparingOrder(id);
          showToast(`#${order.token} moved to PREP`);
        } else {
          await readyOrder(id);
          showToast(`#${order.token} moved to READY`);
          playChime();
        }
        await loadOrders(true);
      } catch (err) {
        showToast(err?.response?.data?.error || "Order action failed");
      } finally {
        setActionId(null);
      }
    },
    [loadOrders, orders, playChime, showToast]
  );

  const startHold = (event, id) => {
    if (event.target.closest(".speak-btn")) return;
    if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
    setPressingId(id);
    holdTimerRef.current = setTimeout(() => {
      suppressClickRef.current = true;
      setPressingId(null);
      setZoomOrderId(id);
      navigator.vibrate?.(25);
      setTimeout(() => {
        suppressClickRef.current = false;
      }, 650);
    }, 500);
  };

  const clearHold = () => {
    if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
    holdTimerRef.current = null;
    setPressingId(null);
  };

  const handleCardClick = (id) => {
    if (suppressClickRef.current) return;
    advanceOrder(id);
  };

  const toggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    localStorage.setItem("kds_sound", next ? "on" : "off");
    showToast(next ? "Sound ON" : "Sound OFF");
    if (next) playChime();
  };

  const speakOrder = (order) => {
    if (!("speechSynthesis" in window)) {
      showToast("Speech is not supported on this browser");
      return;
    }
    window.speechSynthesis.cancel();
    const text = `Token ${order.token}. ${order.items
      .map((item) => `${item.qty} ${item.name}`)
      .join(", ")}`;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 0.95;
    utterance.onstart = () => setSpeakingId(order.id);
    utterance.onend = () => setSpeakingId(null);
    utterance.onerror = () => setSpeakingId(null);
    window.speechSynthesis.speak(utterance);
  };

  const zoomOrder = orders.find((order) => order.id === zoomOrderId);
  const totalLiveQty = qtyGroups.reduce(
    (sum, [, items]) =>
      sum + items.reduce((categorySum, [, qty]) => categorySum + qty, 0),
    0
  );

  return (
    <div className="kds-root">
      {error && <div className="error-banner visible">{error}</div>}

      <header className="top-header">
        <div className="hdr-row-1">
          <div className="hdr-left">
            <button
              type="button"
              className="icon-btn"
              aria-label="Open Live Qty Sidebar"
              onClick={() => setSidebarOpen(true)}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>
            <span className="brand-title">Parcels Point KDS</span>
          </div>
          <div className="hdr-right">
            <button type="button" className="hdr-btn add-btn" onClick={() => navigate("/manager/walkin")}>
              + Order
            </button>
            <button
              type="button"
              className={`hdr-btn sound-btn${soundEnabled ? "" : " sound-off"}`}
              aria-label="Toggle Sound"
              onClick={toggleSound}
            >
              {soundEnabled ? "🔊" : "🔇"}
            </button>
            <button type="button" className="hdr-btn" onClick={() => loadOrders()}>
              Reset
            </button>
          </div>
        </div>
        <div className="hdr-row-2">
          <div className="tabs-group">
            {FILTERS.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`filter-tab${filter === item.key ? " active" : ""}`}
                onClick={() => setFilter(item.key)}
              >
                {item.label}
                <span className="tab-count">{counts[item.key]}</span>
              </button>
            ))}
          </div>
          <button type="button" className="qty-pill-btn" onClick={() => setSidebarOpen(true)}>
            Qty
          </button>
        </div>
      </header>

      <div
        className={`sb-backdrop${sidebarOpen ? " open" : ""}`}
        onClick={() => setSidebarOpen(false)}
      />
      <aside className={`qty-sidebar${sidebarOpen ? " open" : ""}`}>
        <div className="sb-hdr">
          <div>
            <div className="sb-title">LIVE QTY TO MAKE</div>
            <div className="sb-total">
              {totalLiveQty} pcs
            </div>
          </div>
          <button type="button" className="sb-close" onClick={() => setSidebarOpen(false)}>
            ×
          </button>
        </div>
        <div className="sb-body">
          {qtyGroups.map(([category, items]) => (
            <div key={category}>
              <div className="sb-cat">{category}</div>
              {items.map(([name, qty]) => (
                <div className="sb-row" key={name}>
                  <span>{name}</span>
                  <span className="sb-qty">{qty}</span>
                </div>
              ))}
            </div>
          ))}
          {qtyGroups.length === 0 && <div className="empty-box">No live quantities</div>}
          <div className="sb-legend">
            <div className="leg-title">STATUS &amp; LEAD RULES</div>
            <div className="leg-row"><span className="leg-dot" style={{ background: "#EA580C" }} />New (&lt;8m)</div>
            <div className="leg-row"><span className="leg-dot" style={{ background: "#DC2626" }} />Urgent / Due Alarm</div>
            <div className="leg-row"><span className="leg-dot" style={{ background: "#2563EB" }} />Prep (Cooking)</div>
            <div className="leg-row"><span className="leg-dot" style={{ background: "#059669" }} />Ready (No Timer)</div>
          </div>
        </div>
      </aside>

      <main className="grid-container">
        {loading ? (
          <div className="empty-box">Loading kitchen orders...</div>
        ) : visibleOrders.length === 0 ? (
          <div className="empty-box">No orders in this tab</div>
        ) : (
          <div className="orders-grid">
            {visibleOrders.map((order) => {
              const meta = statusMeta[order.status];
              const isDue = isOrderDue(order, now);
              const liveQty = order.items.reduce(
                (sum, item) => sum + item.qty,
                0
              );
              const leadMinutes = getLeadMinutes(liveQty);
              return (
                <article
                  key={order.id}
                  className={`kds-card ${meta.card}${pressingId === order.id ? " pressing" : ""}${isDue ? " is-due" : ""}`}
                  onPointerDown={(event) => startHold(event, order.id)}
                  onPointerUp={clearHold}
                  onPointerCancel={clearHold}
                  onPointerLeave={clearHold}
                  onClick={() => handleCardClick(order.id)}
                  onContextMenu={(event) => event.preventDefault()}
                >
                  <div className={`card-hdr ${meta.header}`}>
                    <div className="hdr-left-meta">
                      <span className="token-txt">#{order.token}</span>
                      <span className="status-pill">{meta.label}</span>
                      {isDue && <span className="due-badge">🔔 DUE</span>}
                    </div>
                    <div className="hdr-right-meta">
                      <span className="timer-txt">
                        {order.status === "ready" ? "READY" : elapsedText(order.createdAt, now)}
                      </span>
                      <button
                        type="button"
                        className={`speak-btn${speakingId === order.id ? " is-speaking" : ""}`}
                        aria-label="Read order aloud"
                        onClick={(event) => {
                          event.stopPropagation();
                          speakOrder(order);
                        }}
                      >
                        🔊
                      </button>
                    </div>
                    <div className="hold-bar-track"><div className="hold-bar" /></div>
                  </div>
                  <div className="card-body">
                    {order.items.map((item, index) => (
                      <div className="item-row" key={`${order.id}-${index}`}>
                        <span className="item-qty">{item.qty}×</span>
                        {item.name}
                        {item.variant && <span className="item-var">{item.variant}</span>}
                        {item.note && <span className="item-note">↳ {item.note}</span>}
                      </div>
                    ))}
                    {order.commonNote && <div className="common-note-box">COMMON: {order.commonNote}</div>}
                  </div>
                  <div className="card-footer">
                    <div className="foot-r1">
                      <span
                        className={`type-pill ${
                          order.type === "WALK IN"
                            ? "type-walkin"
                            : order.type === "CALL"
                            ? "type-call"
                            : "type-later"
                        }`}
                      >
                        {order.type}
                      </span>
                      <span className="prep-time-txt">Prep: {order.prepTime}</span>
                      {order.prepTimeMs && (
                        <span className="lead-rule-txt">
                          {liveQty}pcs·{leadMinutes}m
                        </span>
                      )}
                    </div>
                    <div className="foot-r2">
                      <span className="cust-name">{order.customer}</span>
                      <span className="foot-time">{formatClock(order.createdAt)}</span>
                    </div>
                  </div>
                  {actionId === order.id && <div className="card-loading">UPDATING...</div>}
                </article>
              );
            })}
          </div>
        )}
      </main>

      {zoomOrder && (
        <div className="zoom-overlay open" onClick={(event) => event.target === event.currentTarget && setZoomOrderId(null)}>
          <div className={`zoom-hdr ${statusMeta[zoomOrder.status].header}`}>
              <button type="button" className="zoom-back-btn" onClick={() => setZoomOrderId(null)}>
                ← Back
              </button>
              <div className="zoom-center">
                <span className="zoom-token">#{zoomOrder.token}</span>
                <span className="status-pill">{statusMeta[zoomOrder.status].label}</span>
              </div>
              <button
                type="button"
                className={`speak-btn zoom-speak-btn${speakingId === zoomOrder.id ? " is-speaking" : ""}`}
                onClick={() => speakOrder(zoomOrder)}
              >
                🔊
              </button>
          </div>
          <div className="zoom-body">
              <div className="zoom-meta-grid">
                <div className="meta-box"><div className="meta-lbl">Order Type</div><div className="meta-val">{zoomOrder.type}</div></div>
                <div className="meta-box"><div className="meta-lbl">Prep Time</div><div className="meta-val">{zoomOrder.prepTime}</div></div>
                <div className="meta-box"><div className="meta-lbl">Qty / Lead Rule</div><div className="meta-val">
                  {zoomOrder.prepTimeMs
                    ? `${zoomOrder.items.reduce((sum, item) => sum + item.qty, 0)}pcs · ${getLeadMinutes(zoomOrder.items.reduce((sum, item) => sum + item.qty, 0))}m`
                    : "No lead rule"}
                </div></div>
                <div className="meta-box"><div className="meta-lbl">Received</div><div className="meta-val">{formatClock(zoomOrder.createdAt)}</div></div>
                <div className="meta-box full"><div className="meta-lbl">Customer & Phone</div><div className="meta-val">{zoomOrder.customer} • {zoomOrder.phone || "-"}</div></div>
              </div>
              <div className="zoom-items">
                {zoomOrder.items.map((item, index) => (
                  <div className="zoom-item-row" key={`${zoomOrder.id}-${index}`}>
                    <span className="item-qty">{item.qty}×</span>
                    {item.name}
                    {item.variant && <span className="item-var">{item.variant}</span>}
                    {item.note && <span className="item-note">↳ {item.note}</span>}
                  </div>
                ))}
                {zoomOrder.commonNote && (
                  <div className="zoom-common-note">COMMON: {zoomOrder.commonNote}</div>
                )}
              </div>
          </div>
          <div className="zoom-actions">
              {zoomOrder.status === "new" && (
                <button type="button" className="zoom-act-btn zoom-btn-adv-prep" onClick={() => advanceOrder(zoomOrder.id)}>
                  Start Prep →
                </button>
              )}
              {zoomOrder.status === "prep" && (
                <button type="button" className="zoom-act-btn zoom-btn-adv-ready" onClick={() => advanceOrder(zoomOrder.id)}>
                  Mark Ready ✓
                </button>
              )}
              {zoomOrder.status === "ready" && (
                <button type="button" className="zoom-act-btn zoom-btn-rev" onClick={() => setZoomOrderId(null)}>
                  Close
                </button>
              )}
          </div>
        </div>
      )}

      {toast && <div className="toast-wrap"><div className="toast">{toast}</div></div>}
    </div>
  );
}
