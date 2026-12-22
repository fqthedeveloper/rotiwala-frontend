import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import api from "../../service/api";
import {
  getCategoriesByShop,
  getPublicMenuItems,
} from "../../service/menuItemService";
import {
  getPosMeta,
  getPosContacts,
  savePosContact,
  togglePosContactFav,
  getPosHistory,
  placePosOrder,
  cancelPosOrder,
} from "../../service/walkInService";
import "./CSS/WalkInOrder.css";
import { buildWebSocketUrl } from "../../utils/webSocketUrl";

const NOTE_PRESETS = [
  "No Onion Garlic",
  "No Kothmir",
  "Patla Chahiye",
  "Extra Butter",
  "Less Spicy",
  "Well Done",
  "Parcel Separate",
];

const CANCEL_REASONS = [
  "Customer Changed Mind",
  "Wrong Entry",
  "Duplicate Order",
  "Out of Stock",
  "Delay / Too Late",
];

const DEMO_PHONEBOOK = [
  { name: "Imran Patel", phone: "9860112233" },
  { name: "Farhan Qureshi", phone: "9545223344" },
  { name: "Suresh More", phone: "9730445566" },
];

function genCustomerCode() {
  const d = new Date();
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `RK${yy}${mm}`;
}

function formatTimeNow() {
  const d = new Date();
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${String(h).padStart(2, "0")}:${m} ${ap}`;
}

function formatTimePlus(mins) {
  const d = new Date(Date.now() + mins * 60000);
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${String(h).padStart(2, "0")}:${m} ${ap}`;
}

function cleanNum(val) {
  const n = Number(val || 0);
  if (!Number.isFinite(n)) return 0;
  return Number.isInteger(n) ? n : Math.round(n * 100) / 100;
}

function shortVariantLabel(rawName) {
  const name = (rawName || "").trim();
  if (/regular|normal|medium/i.test(name)) return "Reg";
  if (/large/i.test(name)) return "Large";
  if (/butter/i.test(name)) return "Butter";
  if (/batter/i.test(name)) return "Batter";
  if (/small/i.test(name)) return "Small";
  if (/half/i.test(name)) return "Half";
  if (/full/i.test(name)) return "Full";
  const words = name.split(/\s+/);
  return words[0] || name;
}

function normalizeMenu(rawItems, cats) {
  const catMap = {};
  (cats || []).forEach((c) => {
    catMap[String(c.id)] = c.name;
  });

  return (rawItems || []).map((item) => {
    const activeVars = (item.variants || []).filter(
      (v) => v.is_active !== false && v.is_available !== false
    );
    const variants =
      activeVars.length > 0
        ? activeVars.map((v) => ({
            id: v.id,
            label: shortVariantLabel(v.name),
            fullLabel: v.name,
            price: cleanNum(v.price),
          }))
        : [
            {
              id: "std",
              label: "",
              fullLabel: "",
              price: cleanNum(item.base_price ?? item.final_price ?? 0),
            },
          ];

    return {
      id: item.id,
      name: item.name,
      cat: item.category_name || catMap[String(item.category)] || "Other",
      catId: item.category,
      isAvailable: item.is_available !== false,
      variants,
    };
  });
}

function buildVCardString(contacts, shopName = "Parcels Point - Roti Waale") {
  const lines = [];
  contacts.forEach((c) => {
    lines.push("BEGIN:VCARD");
    lines.push("VERSION:3.0");
    lines.push(`N:${c.name} (${c.code});;;;`);
    lines.push(`FN:${c.name} (${c.code})`);
    lines.push(`ORG:${shopName}`);
    lines.push(`TEL;TYPE=CELL:+91${c.phone}`);
    lines.push(`NOTE:Customer Code: ${c.code} | Parcels Point POS`);
    lines.push("END:VCARD");
  });
  return lines.join("\r\n");
}

function triggerDownloadVCard(vcf) {
  try {
    const blob = new Blob([vcf], { type: "text/vcard;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "parcels_point_contacts.vcf";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    /* copy button remains available */
  }
}

export default function WalkInOrder() {
  const navigate = useNavigate();
  const shopId = localStorage.getItem("selected_shop");

  // ---------- Server Data ----------
  const [loadingMenu, setLoadingMenu] = useState(true);
  const [menu, setMenu] = useState([]);
  const [categories, setCategories] = useState([]);
  const [nextToken, setNextToken] = useState(1);
  const [shopMeta, setShopMeta] = useState({
    name: "Roti Waale",
    upi_id: "",
    upi_qr_url: null,
  });
  const [coupons, setCoupons] = useState([]);

  // ---------- Active Bill State ----------
  const [editingOrderId, setEditingOrderId] = useState(null);
  const [editingToken, setEditingToken] = useState(null);
  const [orderType, setOrderType] = useState("WALK_IN"); // WALK_IN | CALL
  const [timing, setTiming] = useState("NOW"); // NOW | LATER
  const [prepTime, setPrepTime] = useState("");
  const [customer, setCustomer] = useState({ name: "", phone: "" });
  const [cart, setCart] = useState([]);
  const [commonNote, setCommonNote] = useState("");
  const [discount, setDiscount] = useState({ type: "none", value: 0, code: "" });
  const [payMode, setPayMode] = useState("CASH"); // CASH | UPI | CREDIT | PARTS | PENDING
  const [parts, setParts] = useState({ cash: 0, upi: 0, credit: 0, pending: 0 });
  const [activeCat, setActiveCat] = useState("ALL");
  const [submitting, setSubmitting] = useState(false);

  // ---------- Drawer & Modals ----------
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [modal, setModal] = useState(null);
  // clear | qty | rate | note | time | search | cat | disc-split | parts | cust | phonebook | export | history | cancel | receipt

  // Qty Keypad
  const [qtyKey, setQtyKey] = useState(null);
  const [qtyBuf, setQtyBuf] = useState("1");

  // Rate Edit
  const [rateKey, setRateKey] = useState(null);
  const [rateInput, setRateInput] = useState("0");

  // Unified Notes
  const [noteTarget, setNoteTarget] = useState("COMMON");
  const [tempCommonNote, setTempCommonNote] = useState("");
  const [tempItemNotes, setTempItemNotes] = useState({});

  // Prep Time
  const [customTimeInput, setCustomTimeInput] = useState("");

  // Search Menu
  const [menuSearchQuery, setMenuSearchQuery] = useState("");

  // Disc / Split
  const [discTab, setDiscTab] = useState("discount");
  const [discType, setDiscType] = useState("percent");
  const [discInputVal, setDiscInputVal] = useState("");
  const [splitMode, setSplitMode] = useState("person");
  const [splitPeople, setSplitPeople] = useState(2);
  const [splitPercents, setSplitPercents] = useState([50, 50]);
  const [splitItems, setSplitItems] = useState({});

  // Parts draft inputs
  const [draftParts, setDraftParts] = useState({ cash: "", upi: "", credit: "", pending: "" });

  // Customer Contacts Modal
  const [contacts, setContacts] = useState([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [custQuery, setCustQuery] = useState("");
  const [custTab, setCustTab] = useState("FAV");
  const [custNewName, setCustNewName] = useState("");
  const [custNewFav, setCustNewFav] = useState(false);
  const [custWarn, setCustWarn] = useState("");
  const [lastVCard, setLastVCard] = useState("");
  const [totalContactsCount, setTotalContactsCount] = useState(0);
  const phoneInputRef = useRef(null);

  // History Modal
  const [historyOrders, setHistoryOrders] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [histTab, setHistTab] = useState("COMPLETED");
  const [histQuery, setHistQuery] = useState("");
  const [cancelOrderId, setCancelOrderId] = useState(null);

  // Receipt Modal
  const [receiptOrder, setReceiptOrder] = useState(null);
  const [receiptKind, setReceiptKind] = useState("BILL");
  const [receiptResetAfter, setReceiptResetAfter] = useState(false);

  // Toast + Undo
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const undoRef = useRef(null);

  // Swipe-left-to-delete
  const [swipeRowKey, setSwipeRowKey] = useState(null);
  const [dragOffset, setDragOffset] = useState({ key: null, dx: 0 });
  const swipeStartRef = useRef({ active: false, startX: 0, key: null, dx: 0 });

  // WebSocket
  const socketRef = useRef(null);
  const reconnectRef = useRef(true);
  const reconnectTimerRef = useRef(null);

  const showToast = useCallback((msg, withUndo = false) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ msg, withUndo });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      undoRef.current = null;
    }, 3200);
  }, []);

  // ---------- Load Meta, Menu & Contacts ----------
  const loadMeta = useCallback(async () => {
    try {
      const data = await getPosMeta(shopId || null);
      if (data?.next_token != null) setNextToken(data.next_token);
      if (data?.shop) setShopMeta(data.shop);
      if (Array.isArray(data?.coupons)) setCoupons(data.coupons);
    } catch (err) {
      console.error("POS meta load error:", err);
    }
  }, [shopId]);

  const loadMenu = useCallback(async () => {
    setLoadingMenu(true);
    try {
      let cats = [];
      if (shopId) {
        try {
          cats = (await getCategoriesByShop(shopId)) || [];
        } catch {
          cats = [];
        }
      }
      setCategories(cats);

      let rawItems = [];
      try {
        const res = await api.get("/menu/items/");
        if (Array.isArray(res.data)) rawItems = res.data;
        else if (Array.isArray(res.data?.results)) rawItems = res.data.results;
      } catch {
        const pub = await getPublicMenuItems({ shop: shopId });
        if (Array.isArray(pub)) rawItems = pub;
        else if (Array.isArray(pub?.results)) rawItems = pub.results;
      }
      setMenu(normalizeMenu(rawItems, cats));
    } catch (err) {
      console.error("POS menu load error:", err);
      showToast("Failed to load menu items");
    } finally {
      setLoadingMenu(false);
    }
  }, [shopId, showToast]);

  const loadContacts = useCallback(async (q = "", tab = "ALL") => {
    setContactsLoading(true);
    try {
      const data = await getPosContacts({ q, tab });
      setContacts(data?.contacts || []);
      if (data?.total_count != null) setTotalContactsCount(data.total_count);
    } catch (err) {
      console.error("POS contacts load error:", err);
    } finally {
      setContactsLoading(false);
    }
  }, []);

  const loadHistory = useCallback(
    async (tab = "COMPLETED", q = "") => {
      setHistoryLoading(true);
      try {
        const data = await getPosHistory({ tab, q, shopId: shopId || null });
        setHistoryOrders(data?.orders || []);
        if (data?.next_token != null) setNextToken(data.next_token);
      } catch (err) {
        console.error("POS history load error:", err);
      } finally {
        setHistoryLoading(false);
      }
    },
    [shopId]
  );

  useEffect(() => {
    loadMeta();
    loadMenu();
    loadContacts("", "ALL");
  }, [loadMeta, loadMenu, loadContacts]);

  // WebSocket live token & history sync
  const connectSocket = useCallback(() => {
    try {
      const ws = new WebSocket(
        buildWebSocketUrl("/ws/manager/orders/")
      );
      socketRef.current = ws;
      ws.onclose = () => {
        if (!reconnectRef.current) return;
        reconnectTimerRef.current = setTimeout(() => {
          if (reconnectRef.current) connectSocket();
        }, 5000);
      };
      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === "new_order" || data.type === "order_update") {
            loadMeta();
          }
        } catch {
          /* ignore malformed event */
        }
      };
    } catch {
      /* ignore WS init error */
    }
  }, [loadMeta]);

  useEffect(() => {
    reconnectRef.current = true;
    connectSocket();
    return () => {
      reconnectRef.current = false;
      clearTimeout(reconnectTimerRef.current);
      socketRef.current?.close();
    };
  }, [connectSocket]);

  // ---------- Computed Values ----------
  const totals = useMemo(() => {
    const subtotal = cart.reduce((s, l) => s + cleanNum(l.price) * l.qty, 0);
    let discountAmt = 0;
    if (discount.type === "percent") {
      const pct = Math.min(100, Math.max(0, Number(discount.value) || 0));
      discountAmt = Math.round(subtotal * (pct / 100));
    } else if (discount.type === "flat") {
      discountAmt = Math.min(subtotal, Math.max(0, Math.round(Number(discount.value) || 0)));
    } else if (discount.type === "coupon") {
      const cp = coupons.find(
        (c) => c.code.toUpperCase() === (discount.code || "").toUpperCase()
      );
      if (cp) {
        if (cp.type === "percent") {
          discountAmt = Math.round(subtotal * (Math.min(100, Number(cp.value) || 0) / 100));
        } else {
          discountAmt = Math.min(subtotal, Math.round(Number(cp.value) || 0));
        }
        if (cp.max_discount != null) {
          discountAmt = Math.min(discountAmt, Math.round(Number(cp.max_discount)));
        }
      }
    }
    const total = Math.max(0, cleanNum(subtotal - discountAmt));
    return { subtotal: cleanNum(subtotal), discountAmt, total };
  }, [cart, discount, coupons]);

  const hasCustomer = useMemo(
    () => Boolean(customer.name.trim() && /^\d{10}$/.test(customer.phone.trim())),
    [customer]
  );

  const isCustMandatory = useMemo(() => {
    if (orderType === "CALL" || timing === "LATER") return true;
    if (payMode === "CREDIT" || payMode === "PENDING") return true;
    if (
      payMode === "PARTS" &&
      (Number(parts.credit) > 0 || Number(parts.pending) > 0)
    ) {
      return true;
    }
    return false;
  }, [orderType, timing, payMode, parts]);

  const itemNotesCount = useMemo(
    () => cart.filter((l) => Boolean(l.note && l.note.trim())).length,
    [cart]
  );

  const visibleMenu = useMemo(() => {
    if (activeCat === "ALL") return menu;
    return menu.filter((m) => m.cat === activeCat);
  }, [menu, activeCat]);

  const catNames = useMemo(() => {
    const names = new Set(["ALL"]);
    categories.forEach((c) => c.name && names.add(c.name));
    menu.forEach((m) => m.cat && names.add(m.cat));
    return Array.from(names);
  }, [categories, menu]);

  // ---------- Helpers ----------
  const closeModal = () => setModal(null);

  const resetBillState = useCallback(() => {
    setEditingOrderId(null);
    setEditingToken(null);
    setOrderType("WALK_IN");
    setTiming("NOW");
    setPrepTime("");
    setCustomer({ name: "", phone: "" });
    setCart([]);
    setCommonNote("");
    setDiscount({ type: "none", value: 0, code: "" });
    setPayMode("CASH");
    setParts({ cash: 0, upi: 0, credit: 0, pending: 0 });
    setSwipeRowKey(null);
    setDragOffset({ key: null, dx: 0 });
  }, []);

  // ---------- Cart Actions ----------
  const addItem = (item, variant) => {
    if (!item || !item.isAvailable) return;
    if (navigator.vibrate) {
      try {
        navigator.vibrate(15);
      } catch {
        /* ignore */
      }
    }
    const v = variant || item.variants[0];
    const key = `${item.id}__${v.id}`;
    setCart((prev) => {
      const idx = prev.findIndex((l) => l.key === key);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
        return next;
      }
      return [
        ...prev,
        {
          key,
          itemId: item.id,
          variantId: v.id,
          name: item.name,
          variantLabel: v.label || "",
          origPrice: v.price,
          price: v.price,
          qty: 1,
          note: "",
        },
      ];
    });
    setSwipeRowKey(null);
  };

  const removeLine = (key) => {
    setCart((prev) => {
      const idx = prev.findIndex((l) => l.key === key);
      if (idx === -1) return prev;
      const line = prev[idx];
      undoRef.current = { line: { ...line }, idx };
      showToast(`${line.name} removed`, true);
      const next = [...prev];
      next.splice(idx, 1);
      return next;
    });
    setSwipeRowKey(null);
  };

  const handleUndoDelete = () => {
    const u = undoRef.current;
    if (!u) return;
    setCart((prev) => {
      const next = [...prev];
      next.splice(Math.min(u.idx, next.length), 0, u.line);
      return next;
    });
    undoRef.current = null;
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(null);
  };

  const incQty = (key) => {
    setCart((prev) =>
      prev.map((l) => (l.key === key ? { ...l, qty: l.qty + 1 } : l))
    );
  };

  const decQty = (key) => {
    const target = cart.find((l) => l.key === key);
    if (!target) return;
    if (target.qty <= 1) removeLine(key);
    else {
      setCart((prev) =>
        prev.map((l) => (l.key === key ? { ...l, qty: l.qty - 1 } : l))
      );
    }
  };

  // ---------- Swipe Left Handlers ----------
  const handleSwipeStart = (clientX, key) => {
    swipeStartRef.current = { active: true, startX: clientX, key, dx: 0 };
  };

  const handleSwipeMove = useCallback(
    (clientX) => {
      const st = swipeStartRef.current;
      if (!st.active || !st.key) return;
      let dx = clientX - st.startX;
      if (dx > 0) dx = swipeRowKey === st.key ? Math.min(0, -82 + dx) : 0;
      if (dx < -92) dx = -92;
      st.dx = dx;
      setDragOffset({ key: st.key, dx });
    },
    [swipeRowKey]
  );

  const handleSwipeEnd = useCallback(() => {
    const st = swipeStartRef.current;
    if (!st.active) return;
    if (st.dx < -40) setSwipeRowKey(st.key);
    else setSwipeRowKey(null);
    swipeStartRef.current = { active: false, startX: 0, key: null, dx: 0 };
    setDragOffset({ key: null, dx: 0 });
  }, []);

  useEffect(() => {
    const onMove = (e) => handleSwipeMove(e.clientX);
    const onUp = () => handleSwipeEnd();
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [handleSwipeMove, handleSwipeEnd]);

  // ---------- Modal Openers ----------
  const openClearConfirm = () => {
    if (cart.length === 0 && !hasCustomer) {
      showToast("Bill is already empty");
      return;
    }
    setModal("clear");
  };

  const openQtyModal = (key) => {
    const line = cart.find((l) => l.key === key);
    if (!line) return;
    setQtyKey(key);
    setQtyBuf(String(line.qty));
    setModal("qty");
  };

  const openRateModal = (key) => {
    const line = cart.find((l) => l.key === key);
    if (!line) return;
    setRateKey(key);
    setRateInput(String(line.price));
    setModal("rate");
  };

  const openNoteModal = () => {
    setNoteTarget("COMMON");
    setTempCommonNote(commonNote);
    const map = {};
    cart.forEach((l) => {
      map[l.key] = l.note || "";
    });
    setTempItemNotes(map);
    setModal("note");
  };

  const openCustModal = (warn = "") => {
    setCustWarn(warn);
    setCustQuery(customer.phone || "");
    setCustNewName("");
    setCustNewFav(false);
    setModal("cust");
    loadContacts("", "ALL");
    setTimeout(() => phoneInputRef.current?.focus(), 80);
  };

  const openPartsModal = () => {
    setDraftParts({
      cash: parts.cash ? String(parts.cash) : "",
      upi: parts.upi ? String(parts.upi) : "",
      credit: parts.credit ? String(parts.credit) : "",
      pending: parts.pending ? String(parts.pending) : "",
    });
    setModal("parts");
  };

  const openDiscSplitModal = () => {
    setDiscTab("discount");
    const nextType = discount.type === "none" ? "percent" : discount.type;
    setDiscType(nextType);
    if (nextType === "coupon") setDiscInputVal(discount.code || "");
    else setDiscInputVal(discount.type === nextType && discount.value ? String(discount.value) : "");
    setModal("disc-split");
  };

  const openHistoryModal = (tab = histTab) => {
    setHistTab(tab);
    setModal("history");
    loadHistory(tab, histQuery);
  };

  // ---------- Customer Modal Logic ----------
  const custDigits = custQuery.replace(/\D/g, "");
  const exactPhoneMatch = useMemo(() => {
    if (custDigits.length !== 10) return null;
    return contacts.find((c) => c.phone === custDigits) || null;
  }, [contacts, custDigits]);

  const partialMatches = useMemo(() => {
    const q = custQuery.trim().toLowerCase();
    if (!q || custDigits.length === 10) return [];
    return contacts.filter(
      (c) =>
        c.phone.includes(custDigits || q) ||
        c.name.toLowerCase().includes(q)
    );
  }, [contacts, custQuery, custDigits]);

  const directoryContacts = useMemo(() => {
    if (custTab === "FAV") return contacts.filter((c) => c.isFav);
    return contacts;
  }, [contacts, custTab]);

  // Debounced server contact search when typing
  useEffect(() => {
    if (modal !== "cust") return;
    const t = setTimeout(() => {
      if (custQuery.trim().length >= 2) {
        loadContacts(custQuery.trim(), "ALL");
      }
    }, 250);
    return () => clearTimeout(t);
  }, [custQuery, modal, loadContacts]);

  const handleSelectContact = (c) => {
    setCustomer({ name: c.name, phone: c.phone });
    closeModal();
  };

  const handleToggleFav = async (contactId) => {
    // Optimistic toggle
    setContacts((prev) =>
      prev.map((c) => (c.id === contactId ? { ...c, isFav: !c.isFav } : c))
    );
    try {
      const res = await togglePosContactFav(contactId);
      if (res?.contact) {
        setContacts((prev) =>
          prev.map((c) => (c.id === contactId ? res.contact : c))
        );
      }
    } catch {
      loadContacts(custQuery.trim(), "ALL");
      showToast("Failed to update favourite");
    }
  };

  const handleSaveNewContact = async () => {
    const ph = custDigits.slice(0, 10);
    const nm = custNewName.trim();
    if (ph.length !== 10 || !nm) {
      showToast("Enter valid 10-digit number and name");
      return;
    }
    try {
      const res = await savePosContact({
        phone: ph,
        name: nm,
        is_fav: custNewFav,
      });
      const saved = res?.contact;
      if (saved) {
        setContacts((prev) => {
          const filtered = prev.filter((c) => c.id !== saved.id);
          return [saved, ...filtered];
        });
        setCustomer({ name: saved.name, phone: saved.phone });
        setTotalContactsCount((n) => (res?.created ? n + 1 : n));
        closeModal();
        showToast(`Saved ${saved.name} (${saved.code})`);
      }
    } catch (err) {
      showToast(err.response?.data?.error || "Failed to save customer");
    }
  };

  const handlePickFromPhonebook = async () => {
    if (navigator.contacts && typeof navigator.contacts.select === "function") {
      try {
        const res = await navigator.contacts.select(["name", "tel"], {
          multiple: false,
        });
        if (res && res.length > 0) {
          const n = (res[0].name && res[0].name[0]) || "Customer";
          const p = ((res[0].tel && res[0].tel[0]) || "")
            .replace(/\D/g, "")
            .slice(-10);
          if (p.length === 10) {
            const savedRes = await savePosContact({
              phone: p,
              name: n,
              is_fav: false,
            });
            if (savedRes?.contact) {
              setCustomer({
                name: savedRes.contact.name,
                phone: savedRes.contact.phone,
              });
              closeModal();
              showToast(
                `Imported ${savedRes.contact.name} (${savedRes.contact.code})`
              );
              return;
            }
          }
        }
      } catch {
        /* fallback to demo preview */
      }
    }
    setModal("phonebook");
  };

  const handleImportDemoPhonebook = async (dc) => {
    try {
      const savedRes = await savePosContact({
        phone: dc.phone,
        name: dc.name,
        is_fav: false,
      });
      if (savedRes?.contact) {
        setContacts((prev) => {
          const filtered = prev.filter((c) => c.id !== savedRes.contact.id);
          return [savedRes.contact, ...filtered];
        });
        setCustomer({
          name: savedRes.contact.name,
          phone: savedRes.contact.phone,
        });
        closeModal();
        showToast(
          `Imported ${savedRes.contact.name} (${savedRes.contact.code})`
        );
      }
    } catch {
      showToast("Failed to import contact");
    }
  };

  const handleOpenExport = () => {
    const vcf = buildVCardString(contacts, `${shopMeta.name || "Parcels Point"} - Roti Waale`);
    setLastVCard(vcf);
    triggerDownloadVCard(vcf);
    setModal("export");
  };

  const handleCopyVCard = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(lastVCard);
      } else {
        const ta = document.createElement("textarea");
        ta.value = lastVCard;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      showToast("vCard copied to clipboard!");
    } catch {
      showToast("Copy failed");
    }
  };

  // ---------- Validate & Place Order ----------
  const validateBeforeOrder = () => {
    if (cart.length === 0) {
      showToast("Add at least 1 item to bill");
      return false;
    }
    if (timing === "LATER" && !prepTime) {
      setModal("time");
      showToast("Select Prep / Pickup Time first");
      return false;
    }
    if (isCustMandatory && !hasCustomer) {
      openCustModal("Customer details are required for this order.");
      return false;
    }
    if (payMode === "PARTS") {
      const sum =
        (Number(parts.cash) || 0) +
        (Number(parts.upi) || 0) +
        (Number(parts.credit) || 0) +
        (Number(parts.pending) || 0);
      if (Math.abs(sum - totals.total) > 0.01) {
        openPartsModal();
        showToast(`Complete Parts payment split (₹${totals.total})`);
        return false;
      }
    }
    return true;
  };

  const submitOrder = async (kind) => {
    if (submitting) return;
    if (!validateBeforeOrder()) return;

    setSubmitting(true);
    try {
      const payload = {
        order_id: editingOrderId || null,
        status_kind: kind === "KOT" ? "HELD" : "COMPLETED",
        order_type: orderType,
        timing,
        prep_time: timing === "LATER" ? prepTime : "NOW",
        customer: hasCustomer
          ? { name: customer.name.trim(), phone: customer.phone.trim() }
          : { name: "", phone: "" },
        items: cart.map((c) => ({
          itemId: c.itemId,
          variantId: c.variantId,
          name: c.name,
          variantLabel: c.variantLabel,
          origPrice: c.origPrice,
          price: c.price,
          qty: c.qty,
          note: c.note || "",
        })),
        common_note: commonNote,
        discount,
        pay_mode: payMode,
        parts,
        shop_id: shopId || null,
      };

      const res = await placePosOrder(payload);
      if (res?.order) {
        if (res.next_token != null) setNextToken(res.next_token);
        setReceiptOrder(res.order);
        setReceiptKind(kind);
        setReceiptResetAfter(true);
        setModal("receipt");
      } else {
        showToast(res?.error || "Could not save order");
      }
    } catch (err) {
      showToast(err.response?.data?.error || "Failed to save order");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReceiptClose = () => {
    const shouldReset = receiptResetAfter;
    setReceiptResetAfter(false);
    closeModal();
    if (shouldReset) {
      resetBillState();
      loadMeta();
    }
  };

  const handlePrintThermal = () => {
    if (!receiptOrder) return;
    const ord = receiptOrder;
    const isKOT = receiptKind === "KOT";
    const custLine = ord.customer?.name
      ? `${ord.customer.name} • ${ord.customer.phone}`
      : "Walk-in";
    const lines = (ord.items || [])
      .map((it) => {
        const lbl = it.variantLabel
          ? `${it.name} (${it.variantLabel})`
          : it.name;
        const row = isKOT
          ? `<div style="font-weight:900;">${it.qty} x ${lbl}</div>`
          : `<div style="display:flex;justify-content:space-between;"><span>${it.qty}x ${lbl}</span><span>₹${cleanNum(it.price * it.qty)}</span></div>`;
        const note = it.note
          ? `<div style="font-size:11px;padding-left:8px;">* ${it.note}</div>`
          : "";
        return row + note;
      })
      .join("");

    const payInfo =
      ord.payMode === "PARTS"
        ? `Cash ₹${ord.parts?.cash || 0}, UPI ₹${ord.parts?.upi || 0}${ord.parts?.credit ? `, Credit ₹${ord.parts.credit}` : ""}${ord.parts?.pending ? `, Pending ₹${ord.parts.pending}` : ""}`
        : ord.payMode;

    const w = window.open("", "_blank", "width=340,height=600");
    if (!w) {
      showToast("Allow popups to print receipt");
      return;
    }
    w.document.write(`
      <html><head><title>Token #${ord.token}</title>
      <style>
        body { font-family: "Courier New", monospace; width: 280px; margin: 0 auto; padding: 10px; font-size: 12px; color: #000; }
        .hr { border-top: 1px dashed #333; margin: 6px 0; }
        .c { text-align: center; }
        .row { display: flex; justify-content: space-between; }
      </style></head>
      <body>
        <div class="c"><strong>PARCELS POINT</strong><br>${shopMeta.name || "Roti Waale"} • Token #${ord.token}</div>
        <div class="hr"></div>
        <div class="row"><span>${ord.orderType === "CALL" ? "CALL" : "WALK IN"} / ${ord.timing}</span><span>${ord.prepTime || ord.timeStr}</span></div>
        <div>Customer: ${custLine}</div>
        <div class="hr"></div>
        ${lines}
        ${ord.commonNote ? `<div class="hr"></div><div><strong>COMMON NOTE:</strong> ${ord.commonNote}</div>` : ""}
        ${
          !isKOT
            ? `<div class="hr"></div>
               <div class="row"><span>Subtotal</span><span>₹${ord.subtotal}</span></div>
               ${ord.discountAmt > 0 ? `<div class="row"><span>Discount</span><span>-₹${ord.discountAmt}</span></div>` : ""}
               <div class="row" style="font-size:14px;font-weight:900;"><span>TOTAL</span><span>₹${ord.total}</span></div>
               <div class="row"><span>Payment</span><span>${payInfo}</span></div>`
            : ""
        }
        <div class="hr"></div>
        <div class="c" style="font-size:10px;">Thank You! Visit Again</div>
        <script>window.onload=function(){window.print();setTimeout(function(){window.close();},400);}<\/script>
      </body></html>
    `);
    w.document.close();
  };

  // ---------- History Actions ----------
  const handleEditOrder = (ord) => {
    setEditingOrderId(ord.id);
    setEditingToken(ord.token);
    setOrderType(ord.orderType === "CALL" ? "CALL" : "WALK_IN");
    setTiming(ord.timing === "LATER" ? "LATER" : "NOW");
    setPrepTime(ord.prepTime || "");
    setCustomer({
      name: ord.customer?.name || "",
      phone: ord.customer?.phone || "",
    });
    setCart((ord.items || []).map((it) => ({ ...it })));
    setCommonNote(ord.commonNote || "");
    setDiscount(ord.discount || { type: "none", value: 0, code: "" });
    setPayMode(ord.payMode || "CASH");
    setParts(ord.parts || { cash: 0, upi: 0, credit: 0, pending: 0 });
    closeModal();
    showToast(`Editing Token #${ord.token}`);
  };

  const handleConfirmCancelOrder = async (reason) => {
    if (!cancelOrderId) return;
    try {
      await cancelPosOrder(cancelOrderId, reason);
      showToast("Order cancelled");
      setCancelOrderId(null);
      openHistoryModal(histTab);
    } catch (err) {
      showToast(err.response?.data?.error || "Failed to cancel order");
    }
  };

  // ---------- Draft Parts Helper ----------
  const draftPartsSum =
    (Number(draftParts.cash) || 0) +
    (Number(draftParts.upi) || 0) +
    (Number(draftParts.credit) || 0) +
    (Number(draftParts.pending) || 0);
  const draftPartsRem = cleanNum(totals.total - draftPartsSum);

  const fillPartRest = (field) => {
    const cur = {
      cash: Number(draftParts.cash) || 0,
      upi: Number(draftParts.upi) || 0,
      credit: Number(draftParts.credit) || 0,
      pending: Number(draftParts.pending) || 0,
    };
    const other = cur.cash + cur.upi + cur.credit + cur.pending - cur[field];
    const nextVal = Math.max(0, cleanNum(totals.total - other));
    setDraftParts((prev) => ({ ...prev, [field]: String(nextVal) }));
  };

  const activeQtyLine = cart.find((l) => l.key === qtyKey);
  const activeRateLine = cart.find((l) => l.key === rateKey);

  // ---------- Render ----------
  return (
    <div className="pp-pos-root">
      <div className="pp-pos-shell">
        {/* 1. TOP HEADER */}
        <header className="top-header">
          <button
            type="button"
            className="icon-btn-hamburger"
            onClick={() => setDrawerOpen(true)}
            aria-label="Menu"
          >
            ☰
          </button>
          <div className="brand-center">
            <span className="brand-title">PARCELS POINT</span>
            <span className={`token-pill${editingOrderId ? " editing" : ""}`}>
              {editingOrderId ? `Editing #${editingToken}` : `Token #${nextToken}`}
            </span>
          </div>
          <button type="button" className="clear-btn" onClick={openClearConfirm}>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6l-1 14H6L5 6" />
              <path d="M10 11v6" />
              <path d="M14 11v6" />
              <path d="M9 6V4h6v2" />
            </svg>
            <span>Clear</span>
          </button>
        </header>

        {/* SUB BAR */}
        <div className="sub-bar">
          <button
            type="button"
            className={`sub-chip${!hasCustomer && isCustMandatory ? " required" : ""}`}
            onClick={() => openCustModal("")}
          >
            <span className="sub-chip-label">Customer:</span>
            <span className="sub-chip-val">
              {hasCustomer ? `${customer.name} • ${customer.phone}` : "Walk-in"}
            </span>
          </button>
          <button
            type="button"
            className={`sub-chip time-chip${timing === "LATER" && !prepTime ? " required" : ""}`}
            onClick={() => setModal("time")}
          >
            <span className="sub-chip-label">Prep Time:</span>
            <span className="sub-chip-val">
              {timing === "LATER" ? prepTime || "Select Time" : "NOW"}
            </span>
          </button>
        </div>

        {/* 2. LIVE BILL TABLE */}
        <section className="bill-section">
          <div className="bill-head">
            <span>ITEM</span>
            <span className="col-r">RATE</span>
            <span className="col-c">QTY</span>
            <span className="col-r">AMT</span>
          </div>
          <div className="bill-body">
            {cart.length === 0 ? (
              <div className="bill-empty">Tap any item below to start billing</div>
            ) : (
              cart.map((line) => {
                const label = line.variantLabel
                  ? `${line.name} (${line.variantLabel})`
                  : line.name;
                const isDragging = dragOffset.key === line.key;
                const tx = isDragging
                  ? dragOffset.dx
                  : swipeRowKey === line.key
                  ? -82
                  : 0;
                return (
                  <div className="swipe-row" key={line.key}>
                    <button
                      type="button"
                      className="swipe-delete-bg"
                      onClick={() => removeLine(line.key)}
                    >
                      DELETE
                    </button>
                    <div
                      className={`swipe-content${isDragging ? " dragging" : ""}`}
                      style={{ transform: `translateX(${tx}px)` }}
                      onTouchStart={(e) => {
                        if (e.touches?.length === 1) {
                          handleSwipeStart(e.touches[0].clientX, line.key);
                        }
                      }}
                      onTouchMove={(e) => {
                        if (e.touches?.length === 1) {
                          handleSwipeMove(e.touches[0].clientX);
                        }
                      }}
                      onTouchEnd={handleSwipeEnd}
                      onMouseDown={(e) => handleSwipeStart(e.clientX, line.key)}
                    >
                      <div className="line-item-cell">
                        <div className="line-name">{label}</div>
                        {line.note && <div className="line-note">↳ {line.note}</div>}
                      </div>
                      <button
                        type="button"
                        className="rate-btn"
                        onClick={() => openRateModal(line.key)}
                      >
                        {line.price !== line.origPrice && (
                          <span className="rate-orig">₹{line.origPrice}</span>
                        )}
                        <span>₹{line.price}</span>
                      </button>
                      <div className="qty-stepper">
                        <button
                          type="button"
                          className="qty-btn"
                          onClick={() => decQty(line.key)}
                        >
                          −
                        </button>
                        <button
                          type="button"
                          className="qty-num"
                          onClick={() => openQtyModal(line.key)}
                        >
                          {line.qty}
                        </button>
                        <button
                          type="button"
                          className="qty-btn"
                          onClick={() => incQty(line.key)}
                        >
                          +
                        </button>
                      </div>
                      <div className="amt-cell">₹{cleanNum(line.price * line.qty)}</div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          <button type="button" className="note-strip" onClick={openNoteModal}>
            <span>📝</span>
            <span className="note-strip-text">
              {commonNote && itemNotesCount > 0
                ? `Note: ${commonNote} (+${itemNotesCount} item note${itemNotesCount > 1 ? "s" : ""})`
                : commonNote
                ? `Common: ${commonNote}`
                : itemNotesCount > 0
                ? `${itemNotesCount} item-wise note${itemNotesCount > 1 ? "s" : ""} added`
                : "Note: Add cooking instruction..."}
            </span>
            {(commonNote || itemNotesCount > 0) && (
              <span className="note-badge">
                {itemNotesCount + (commonNote ? 1 : 0)}
              </span>
            )}
          </button>
        </section>

        {/* 3. TOGGLES ROW */}
        <section className="toggles-row">
          <div className="seg-pill">
            <button
              type="button"
              className={`seg-btn${orderType === "WALK_IN" ? " active" : ""}`}
              onClick={() => setOrderType("WALK_IN")}
            >
              WALK IN
            </button>
            <button
              type="button"
              className={`seg-btn${orderType === "CALL" ? " active" : ""}`}
              onClick={() => {
                setOrderType("CALL");
                if (!hasCustomer) {
                  openCustModal("Customer details are mandatory for CALL orders.");
                }
              }}
            >
              CALL
            </button>
          </div>
          <div className="seg-pill">
            <button
              type="button"
              className={`seg-btn${timing === "NOW" ? " active" : ""}`}
              onClick={() => setTiming("NOW")}
            >
              NOW
            </button>
            <button
              type="button"
              className={`seg-btn${timing === "LATER" ? " active" : ""}`}
              onClick={() => {
                setTiming("LATER");
                setModal("time");
              }}
            >
              LATER
            </button>
          </div>
        </section>

        {/* 4. MENU AREA + SLIM TOOLBAR */}
        <main className="menu-workspace">
          <div className="menu-scroll">
            {activeCat !== "ALL" && (
              <div className="cat-indicator">
                <span>Category: {activeCat}</span>
                <button
                  type="button"
                  onClick={() => setActiveCat("ALL")}
                  style={{ fontWeight: 900, color: "#6B1D2A" }}
                >
                  Show All ✕
                </button>
              </div>
            )}

            {loadingMenu ? (
              <div className="menu-loading">Loading menu items...</div>
            ) : visibleMenu.length === 0 ? (
              <div className="menu-loading">No menu items found.</div>
            ) : (
              <div className="menu-grid">
                {visibleMenu.map((item) => {
                  let totalQty = 0;
                  const varQty = {};
                  cart.forEach((c) => {
                    if (c.itemId === item.id) {
                      totalQty += c.qty;
                      varQty[c.variantId] = c.qty;
                    }
                  });

                  const isSingle = item.variants.length === 1;
                  return (
                    <div
                      key={item.id}
                      className={`item-card${totalQty > 0 ? " selected" : ""}${!item.isAvailable ? " unavailable" : ""}`}
                      onClick={() => item.isAvailable && addItem(item, item.variants[0])}
                    >
                      {totalQty > 0 && (
                        <span className="card-qty-badge">{totalQty}</span>
                      )}
                      <div className="card-title">{item.name}</div>
                      {!item.isAvailable ? (
                        <div className="card-oos">Out of Stock</div>
                      ) : isSingle ? (
                        <div className="card-single-price">
                          ₹{item.variants[0].price}
                        </div>
                      ) : (
                        <div className="variant-row">
                          {item.variants.map((v) => (
                            <button
                              key={v.id}
                              type="button"
                              className={`var-pill${varQty[v.id] ? " active" : ""}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                addItem(item, v);
                              }}
                            >
                              {v.label} ₹{v.price}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <aside className="side-toolbar">
            <button
              type="button"
              className="tool-btn"
              onClick={() => openHistoryModal("COMPLETED")}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="9" />
                <polyline points="12 7 12 12 15 14" />
              </svg>
              <span>History</span>
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={() => openCustModal("")}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
              <span>Cust</span>
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={() => {
                setMenuSearchQuery("");
                setModal("search");
              }}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="11" cy="11" r="7" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <span>Search</span>
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={() => setModal("cat")}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
                <rect x="14" y="14" width="7" height="7" rx="1" />
              </svg>
              <span>Cat</span>
            </button>
            <button
              type="button"
              className="tool-btn round-all"
              onClick={() => setActiveCat("ALL")}
            >
              ALL
            </button>
            <button
              type="button"
              className={`tool-btn disc-split${totals.discountAmt > 0 ? " has-disc" : ""}`}
              onClick={openDiscSplitModal}
            >
              <span>Disc/</span>
              <span>Split</span>
            </button>
          </aside>
        </main>

        {/* 5. BOTTOM PAYMENT BAR */}
        <footer className="bottom-bar">
          <div className="pay-row">
            {["CASH", "UPI", "CREDIT", "PARTS", "PENDING"].map((mode) => (
              <button
                key={mode}
                type="button"
                className={`pay-pill${payMode === mode ? " active" : ""}`}
                onClick={() => {
                  setPayMode(mode);
                  if (mode === "PARTS") openPartsModal();
                  else if (
                    (mode === "CREDIT" || mode === "PENDING") &&
                    !hasCustomer
                  ) {
                    openCustModal(
                      `Customer details are mandatory for ${mode} payment.`
                    );
                  }
                }}
              >
                {mode}
              </button>
            ))}
          </div>
          <div className="action-row">
            <button
              type="button"
              className="btn-hold"
              disabled={submitting}
              onClick={() => submitOrder("KOT")}
            >
              HOLD / KOT
            </button>
            <button
              type="button"
              className={`btn-print${editingOrderId ? " editing" : ""}`}
              disabled={submitting}
              onClick={() => submitOrder("BILL")}
            >
              {submitting
                ? "SAVING..."
                : `${editingOrderId ? "UPDATE BILL" : "PRINT BILL"} • ₹${totals.total}`}
            </button>
          </div>
        </footer>

        {/* DRAWER */}
        {drawerOpen && (
          <div
            className="drawer-backdrop"
            onClick={(e) => e.target === e.currentTarget && setDrawerOpen(false)}
          >
            <div className="drawer-panel">
              <div className="drawer-head">
                <h2>PARCELS POINT</h2>
                <p>{shopMeta.name || "Roti Waale"} • Fast Billing POS</p>
              </div>
              <div className="drawer-list">
                <button
                  type="button"
                  className="drawer-item active"
                  onClick={() => setDrawerOpen(false)}
                >
                  <span>Billing</span>
                  <span className="drawer-badge">Active</span>
                </button>
                <button
                  type="button"
                  className="drawer-item"
                  onClick={() => {
                    setDrawerOpen(false);
                    openHistoryModal("COMPLETED");
                  }}
                >
                  <span>Orders</span>
                  <span className="drawer-badge">History</span>
                </button>
                <button
                  type="button"
                  className="drawer-item"
                  onClick={() => {
                    setDrawerOpen(false);
                    navigate("/manager/orders");
                  }}
                >
                  <span>All Orders</span>
                  <span className="drawer-badge">Kitchen</span>
                </button>
                <button
                  type="button"
                  className="drawer-item"
                  onClick={() => {
                    setDrawerOpen(false);
                    navigate("/manager/expenses");
                  }}
                >
                  <span>Expenses</span>
                  <span className="drawer-badge">Panel</span>
                </button>
                <button
                  type="button"
                  className="drawer-item"
                  onClick={() => {
                    setDrawerOpen(false);
                    navigate("/manager/staff");
                  }}
                >
                  <span>Presenty</span>
                  <span className="drawer-badge">Staff</span>
                </button>
                <button
                  type="button"
                  className="drawer-item"
                  onClick={() => {
                    setDrawerOpen(false);
                    navigate("/manager/settings/order-capacity");
                  }}
                >
                  <span>Settings</span>
                  <span className="drawer-badge">Shop</span>
                </button>
                <button
                  type="button"
                  className="drawer-item"
                  onClick={() => {
                    setDrawerOpen(false);
                    navigate("/manager/dashboard");
                  }}
                >
                  <span>Dashboard</span>
                  <span className="drawer-badge">Back</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* MODAL SHEETS */}
        {modal && (
          <div
            className="modal-backdrop"
            onClick={(e) => {
              if (e.target !== e.currentTarget) return;
              if (modal === "receipt") handleReceiptClose();
              else closeModal();
            }}
          >
            <div className="modal-sheet">
              {/* CLEAR CONFIRM */}
              {modal === "clear" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Clear Entire Bill?</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={closeModal}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <p style={{ fontSize: 13.5, color: "#555" }}>
                      This will remove all items, notes, customer, and reset the
                      current order.
                    </p>
                  </div>
                  <div className="modal-foot">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={closeModal}
                    >
                      Keep Bill
                    </button>
                    <button
                      type="button"
                      className="btn-danger"
                      onClick={() => {
                        closeModal();
                        resetBillState();
                        showToast("Bill cleared");
                      }}
                    >
                      Clear All
                    </button>
                  </div>
                </>
              )}

              {/* QTY KEYPAD */}
              {modal === "qty" && activeQtyLine && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">
                      Qty:{" "}
                      {activeQtyLine.variantLabel
                        ? `${activeQtyLine.name} (${activeQtyLine.variantLabel})`
                        : activeQtyLine.name}
                    </span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={closeModal}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <div className="keypad-display">{qtyBuf || "0"}</div>
                    <div
                      className="chip-wrap"
                      style={{ justifyContent: "center" }}
                    >
                      {[5, 10].map((v) => (
                        <button
                          key={`add${v}`}
                          type="button"
                          className="preset-chip"
                          onClick={() =>
                            setQtyBuf(String((Number(qtyBuf) || 0) + v))
                          }
                        >
                          +{v}
                        </button>
                      ))}
                      {[20, 50, 100].map((v) => (
                        <button
                          key={`set${v}`}
                          type="button"
                          className="preset-chip"
                          onClick={() => setQtyBuf(String(v))}
                        >
                          {v}
                        </button>
                      ))}
                    </div>
                    <div className="keypad-grid">
                      {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
                        <button
                          key={d}
                          type="button"
                          className="kp-btn"
                          onClick={() =>
                            setQtyBuf((b) => (b === "0" ? d : b + d).slice(0, 4))
                          }
                        >
                          {d}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="kp-btn kp-fn"
                        onClick={() => setQtyBuf("0")}
                      >
                        CLR
                      </button>
                      <button
                        type="button"
                        className="kp-btn"
                        onClick={() =>
                          setQtyBuf((b) => (b === "0" ? "0" : `${b}0`).slice(0, 4))
                        }
                      >
                        0
                      </button>
                      <button
                        type="button"
                        className="kp-btn kp-fn"
                        onClick={() => setQtyBuf((b) => b.slice(0, -1) || "0")}
                      >
                        ⌫
                      </button>
                    </div>
                  </div>
                  <div className="modal-foot">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={closeModal}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => {
                        const qVal = Number(qtyBuf) || 0;
                        if (qVal <= 0) removeLine(qtyKey);
                        else {
                          setCart((prev) =>
                            prev.map((l) =>
                              l.key === qtyKey ? { ...l, qty: qVal } : l
                            )
                          );
                        }
                        closeModal();
                      }}
                    >
                      OK • Set Qty
                    </button>
                  </div>
                </>
              )}

              {/* RATE EDIT */}
              {modal === "rate" && activeRateLine && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Edit Rate</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={closeModal}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <div style={{ fontSize: 13, fontWeight: 700 }}>
                      {activeRateLine.variantLabel
                        ? `${activeRateLine.name} (${activeRateLine.variantLabel})`
                        : activeRateLine.name}{" "}
                      <span style={{ color: "#6E5F61" }}>
                        (Original: ₹{activeRateLine.origPrice})
                      </span>
                    </div>
                    <label className="field-label">New Per-Item Price (₹)</label>
                    <input
                      className="text-input"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      value={rateInput}
                      onChange={(e) => setRateInput(e.target.value)}
                      autoFocus
                    />
                    <div className="chip-wrap">
                      <button
                        type="button"
                        className="preset-chip"
                        onClick={() =>
                          setRateInput(
                            String(Math.max(0, (Number(rateInput) || 0) - 2))
                          )
                        }
                      >
                        −₹2
                      </button>
                      <button
                        type="button"
                        className="preset-chip"
                        onClick={() =>
                          setRateInput(
                            String(Math.max(0, (Number(rateInput) || 0) - 5))
                          )
                        }
                      >
                        −₹5
                      </button>
                      <button
                        type="button"
                        className="preset-chip"
                        onClick={() =>
                          setRateInput(String(activeRateLine.origPrice))
                        }
                      >
                        Reset ₹{activeRateLine.origPrice}
                      </button>
                    </div>
                  </div>
                  <div className="modal-foot">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={closeModal}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => {
                        const newPrice = Math.max(0, Number(rateInput) || 0);
                        setCart((prev) =>
                          prev.map((l) =>
                            l.key === rateKey ? { ...l, price: newPrice } : l
                          )
                        );
                        closeModal();
                      }}
                    >
                      Update Rate
                    </button>
                  </div>
                </>
              )}

              {/* UNIFIED COOKING NOTES */}
              {modal === "note" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Cooking Notes</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={closeModal}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <div className="pill-scroll">
                      <button
                        type="button"
                        className={`pill-tab${noteTarget === "COMMON" ? " active" : ""}`}
                        onClick={() => setNoteTarget("COMMON")}
                      >
                        Common Note
                      </button>
                      {cart.map((l) => (
                        <button
                          key={l.key}
                          type="button"
                          className={`pill-tab${noteTarget === l.key ? " active" : ""}`}
                          onClick={() => setNoteTarget(l.key)}
                        >
                          {l.variantLabel
                            ? `${l.name} (${l.variantLabel})`
                            : l.name}
                        </button>
                      ))}
                    </div>
                    <div
                      style={{ fontSize: 11, fontWeight: 700, color: "#6B1D2A" }}
                    >
                      {noteTarget === "COMMON"
                        ? "Applies to ALL items in this order on KOT"
                        : "Applies ONLY to this selected item on KOT"}
                    </div>
                    <textarea
                      className="textarea-input"
                      placeholder="Type instruction..."
                      value={
                        noteTarget === "COMMON"
                          ? tempCommonNote
                          : tempItemNotes[noteTarget] || ""
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        if (noteTarget === "COMMON") setTempCommonNote(val);
                        else {
                          setTempItemNotes((prev) => ({
                            ...prev,
                            [noteTarget]: val,
                          }));
                        }
                      }}
                    />
                    <div className="chip-wrap">
                      {NOTE_PRESETS.map((txt) => (
                        <button
                          key={txt}
                          type="button"
                          className="preset-chip"
                          onClick={() => {
                            if (noteTarget === "COMMON") {
                              setTempCommonNote((cur) =>
                                cur.trim() ? `${cur.trim()}, ${txt}` : txt
                              );
                            } else {
                              setTempItemNotes((prev) => {
                                const cur = (prev[noteTarget] || "").trim();
                                return {
                                  ...prev,
                                  [noteTarget]: cur ? `${cur}, ${txt}` : txt,
                                };
                              });
                            }
                          }}
                        >
                          {txt}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="modal-foot">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        if (noteTarget === "COMMON") setTempCommonNote("");
                        else {
                          setTempItemNotes((prev) => ({
                            ...prev,
                            [noteTarget]: "",
                          }));
                        }
                      }}
                    >
                      Clear This Note
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => {
                        setCommonNote(tempCommonNote.trim());
                        setCart((prev) =>
                          prev.map((l) => ({
                            ...l,
                            note: (tempItemNotes[l.key] || "").trim(),
                          }))
                        );
                        closeModal();
                      }}
                    >
                      Save Note
                    </button>
                  </div>
                </>
              )}

              {/* PREP / PICKUP TIME */}
              {modal === "time" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Prep / Pickup Time</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={closeModal}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <div className="chip-wrap">
                      {[30, 60, 120].map((m) => (
                        <button
                          key={m}
                          type="button"
                          className="preset-chip"
                          onClick={() => {
                            setTiming("LATER");
                            setPrepTime(formatTimePlus(m));
                            closeModal();
                          }}
                        >
                          {m === 30 ? "+30 min" : `+${m / 60} hr`} (
                          {formatTimePlus(m)})
                        </button>
                      ))}
                      {["02:30 PM", "07:00 PM"].map((slot) => (
                        <button
                          key={slot}
                          type="button"
                          className="preset-chip"
                          onClick={() => {
                            setTiming("LATER");
                            setPrepTime(slot);
                            closeModal();
                          }}
                        >
                          {slot}
                        </button>
                      ))}
                    </div>
                    <label className="field-label" style={{ marginTop: 6 }}>
                      Or Pick Custom Time
                    </label>
                    <input
                      className="text-input"
                      type="time"
                      value={customTimeInput}
                      onChange={(e) => setCustomTimeInput(e.target.value)}
                    />
                  </div>
                  <div className="modal-foot">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={closeModal}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => {
                        if (!customTimeInput) {
                          showToast("Select a time first");
                          return;
                        }
                        const [hStr, mStr] = customTimeInput.split(":");
                        let hh = Number(hStr);
                        const ap = hh >= 12 ? "PM" : "AM";
                        hh = hh % 12 || 12;
                        setPrepTime(`${String(hh).padStart(2, "0")}:${mStr} ${ap}`);
                        setTiming("LATER");
                        closeModal();
                      }}
                    >
                      Set Time
                    </button>
                  </div>
                </>
              )}

              {/* SEARCH MENU ITEM */}
              {modal === "search" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Search Menu Item</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={closeModal}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <input
                      className="text-input"
                      type="text"
                      placeholder="Type naan, roti, paratha..."
                      value={menuSearchQuery}
                      onChange={(e) => setMenuSearchQuery(e.target.value)}
                      autoFocus
                    />
                    <div className="cust-list">
                      {menu
                        .filter((item) => {
                          const q = menuSearchQuery.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            item.name.toLowerCase().includes(q) ||
                            item.cat.toLowerCase().includes(q)
                          );
                        })
                        .map((item) => (
                          <div className="cust-row" key={item.id}>
                            <div className="cust-row-main">
                              <div className="cust-row-name">{item.name}</div>
                              <div className="cust-row-phone">{item.cat}</div>
                            </div>
                            <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                              {item.isAvailable ? (
                                item.variants.map((v) => (
                                  <button
                                    key={v.id}
                                    type="button"
                                    className="preset-chip"
                                    onClick={() => {
                                      addItem(item, v);
                                      showToast("Item added");
                                    }}
                                  >
                                    {v.label
                                      ? `${v.label} ₹${v.price}`
                                      : `Add ₹${v.price}`}
                                  </button>
                                ))
                              ) : (
                                <span style={{ fontSize: 10, color: "#D93025", fontWeight: 700 }}>
                                  OOS
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                </>
              )}

              {/* FILTER CATEGORY */}
              {modal === "cat" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Filter Category</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={closeModal}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <div className="cat-grid">
                      {catNames.map((c) => (
                        <button
                          key={c}
                          type="button"
                          className={`pill-tab${activeCat === c ? " active" : ""}`}
                          onClick={() => {
                            setActiveCat(c);
                            closeModal();
                          }}
                        >
                          {c}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* DISCOUNT & SPLIT BILL */}
              {modal === "disc-split" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Discount &amp; Split Bill</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={closeModal}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <div className="tab-bar">
                      <button
                        type="button"
                        className={`tab-btn${discTab === "discount" ? " active" : ""}`}
                        onClick={() => setDiscTab("discount")}
                      >
                        Discount
                      </button>
                      <button
                        type="button"
                        className={`tab-btn${discTab === "split" ? " active" : ""}`}
                        onClick={() => setDiscTab("split")}
                      >
                        Split Bill
                      </button>
                    </div>

                    {discTab === "discount" ? (
                      <>
                        <div className="summary-box">
                          <span>Subtotal: ₹{totals.subtotal}</span>
                          <span>Final: ₹{totals.total}</span>
                        </div>
                        <div className="tab-bar">
                          {[
                            { id: "percent", label: "% Percent" },
                            { id: "flat", label: "₹ Flat" },
                            { id: "coupon", label: "Coupon" },
                          ].map((t) => (
                            <button
                              key={t.id}
                              type="button"
                              className={`tab-btn${discType === t.id ? " active" : ""}`}
                              onClick={() => {
                                setDiscType(t.id);
                                setDiscInputVal(
                                  t.id === "coupon"
                                    ? discount.code || ""
                                    : discount.type === t.id && discount.value
                                    ? String(discount.value)
                                    : ""
                                );
                              }}
                            >
                              {t.label}
                            </button>
                          ))}
                        </div>

                        {discType === "coupon" ? (
                          <>
                            <label className="field-label">Coupon Code</label>
                            <input
                              className="text-input"
                              type="text"
                              placeholder="Enter coupon code"
                              value={discInputVal}
                              onChange={(e) =>
                                setDiscInputVal(e.target.value.toUpperCase())
                              }
                            />
                            {coupons.length > 0 ? (
                              <div className="chip-wrap">
                                {coupons.map((cp) => (
                                  <button
                                    key={cp.code}
                                    type="button"
                                    className="preset-chip"
                                    onClick={() => {
                                      setDiscount({
                                        type: "coupon",
                                        value: cp.value,
                                        code: cp.code,
                                      });
                                      setDiscInputVal(cp.code);
                                      showToast(`Coupon ${cp.code} applied`);
                                    }}
                                  >
                                    {cp.code} (
                                    {cp.type === "percent"
                                      ? `${cp.value}%`
                                      : `₹${cp.value}`}
                                    )
                                  </button>
                                ))}
                              </div>
                            ) : (
                              <div style={{ fontSize: 11, color: "#6E5F61" }}>
                                No active coupons for this shop yet.
                              </div>
                            )}
                          </>
                        ) : (
                          <>
                            <label className="field-label">
                              {discType === "percent"
                                ? "Discount Percentage (%)"
                                : "Flat Discount Amount (₹)"}
                            </label>
                            <input
                              className="text-input"
                              type="number"
                              min="0"
                              placeholder="Enter value"
                              value={discInputVal}
                              onChange={(e) => setDiscInputVal(e.target.value)}
                            />
                          </>
                        )}

                        {totals.discountAmt > 0 && (
                          <div className="summary-box ok">
                            <span>Active Discount</span>
                            <span>−₹{totals.discountAmt}</span>
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="tab-bar">
                          {[
                            { id: "person", label: "Person Wise" },
                            { id: "percent", label: "% Wise" },
                            { id: "item", label: "Item Wise" },
                          ].map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              className={`tab-btn${splitMode === m.id ? " active" : ""}`}
                              onClick={() => setSplitMode(m.id)}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>

                        {splitMode === "person" && (
                          <>
                            <div className="summary-box">
                              <span>People: {splitPeople}</span>
                              <span>
                                ₹{Math.ceil(totals.total / Math.max(1, splitPeople))} / person
                              </span>
                            </div>
                            <div
                              className="chip-wrap"
                              style={{ justifyContent: "center" }}
                            >
                              {[2, 3, 4, 5, 6].map((n) => (
                                <button
                                  key={n}
                                  type="button"
                                  className="preset-chip"
                                  onClick={() => setSplitPeople(n)}
                                >
                                  {n}
                                </button>
                              ))}
                            </div>
                          </>
                        )}

                        {splitMode === "percent" && (
                          <>
                            {splitPercents.map((pct, i) => (
                              <div className="part-row" key={i}>
                                <span className="part-label">Part {i + 1}</span>
                                <input
                                  className="text-input"
                                  type="number"
                                  min="0"
                                  max="100"
                                  value={pct}
                                  onChange={(e) => {
                                    const val = Number(e.target.value) || 0;
                                    setSplitPercents((prev) =>
                                      prev.map((p, idx) => (idx === i ? val : p))
                                    );
                                  }}
                                />
                                <span style={{ textAlign: "right", fontWeight: 800 }}>
                                  ₹{Math.round(totals.total * (pct / 100))}
                                </span>
                              </div>
                            ))}
                            <button
                              type="button"
                              className="btn-util"
                              onClick={() =>
                                setSplitPercents((prev) => [...prev, 0])
                              }
                            >
                              + Add Split
                            </button>
                            {(() => {
                              const pSum = splitPercents.reduce(
                                (s, p) => s + (Number(p) || 0),
                                0
                              );
                              return (
                                <div
                                  className={`summary-box ${pSum === 100 ? "ok" : "err"}`}
                                >
                                  <span>Total %</span>
                                  <span>{pSum}%</span>
                                </div>
                              );
                            })()}
                          </>
                        )}

                        {splitMode === "item" && (
                          <>
                            {cart.length === 0 ? (
                              <div className="empty-hint">No items in cart</div>
                            ) : (
                              cart.map((l) => (
                                <label
                                  key={l.key}
                                  className="cust-row"
                                  style={{ cursor: "pointer" }}
                                >
                                  <div
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: 8,
                                    }}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={Boolean(splitItems[l.key])}
                                      onChange={(e) =>
                                        setSplitItems((prev) => ({
                                          ...prev,
                                          [l.key]: e.target.checked,
                                        }))
                                      }
                                    />
                                    <span className="cust-row-name">
                                      {l.name}
                                      {l.variantLabel ? ` (${l.variantLabel})` : ""} ×
                                      {l.qty}
                                    </span>
                                  </div>
                                  <span style={{ fontWeight: 800 }}>
                                    ₹{cleanNum(l.price * l.qty)}
                                  </span>
                                </label>
                              ))
                            )}
                            <div className="summary-box ok">
                              <span>Selected Group</span>
                              <span>
                                ₹
                                {cart.reduce(
                                  (s, l) =>
                                    splitItems[l.key]
                                      ? s + cleanNum(l.price * l.qty)
                                      : s,
                                  0
                                )}
                              </span>
                            </div>
                          </>
                        )}
                      </>
                    )}
                  </div>
                  <div className="modal-foot">
                    {discTab === "discount" ? (
                      <>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => {
                            setDiscount({ type: "none", value: 0, code: "" });
                            setDiscInputVal("");
                          }}
                        >
                          Clear Disc
                        </button>
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => {
                            if (discType === "coupon") {
                              const code = discInputVal.trim().toUpperCase();
                              const cp = coupons.find((c) => c.code === code);
                              if (!cp) {
                                showToast("Invalid coupon code");
                                return;
                              }
                              setDiscount({
                                type: "coupon",
                                value: cp.value,
                                code: cp.code,
                              });
                            } else {
                              setDiscount({
                                type: discType,
                                value: Math.max(0, Number(discInputVal) || 0),
                                code: "",
                              });
                            }
                            closeModal();
                          }}
                        >
                          Apply Discount
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={closeModal}
                      >
                        Done
                      </button>
                    )}
                  </div>
                </>
              )}

              {/* 4-WAY PARTS PAYMENT */}
              {modal === "parts" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">4-Way Parts Payment</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={closeModal}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <div
                      className={`summary-box ${Math.abs(draftPartsRem) < 0.01 ? "ok" : "err"}`}
                    >
                      <span>Bill Total: ₹{totals.total}</span>
                      <span>Remaining: ₹{draftPartsRem}</span>
                    </div>
                    {[
                      { key: "cash", label: "Cash" },
                      { key: "upi", label: "UPI" },
                      { key: "credit", label: "Credit" },
                      { key: "pending", label: "Pending" },
                    ].map((row) => (
                      <div className="part-row" key={row.key}>
                        <span className="part-label">{row.label}</span>
                        <input
                          className="text-input"
                          type="number"
                          min="0"
                          value={draftParts[row.key]}
                          onChange={(e) =>
                            setDraftParts((prev) => ({
                              ...prev,
                              [row.key]: e.target.value,
                            }))
                          }
                        />
                        <button
                          type="button"
                          className="btn-fill"
                          onClick={() => fillPartRest(row.key)}
                        >
                          Fill Rest
                        </button>
                      </div>
                    ))}
                    <div style={{ fontSize: 11, color: "#6E5F61" }}>
                      Note: If Credit &gt; 0 or Pending &gt; 0, Customer details
                      are mandatory.
                    </div>
                  </div>
                  <div className="modal-foot">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() =>
                        setDraftParts({
                          cash: "",
                          upi: "",
                          credit: "",
                          pending: "",
                        })
                      }
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => {
                        if (Math.abs(draftPartsRem) > 0.01) {
                          showToast(`Total must equal ₹${totals.total}`);
                          return;
                        }
                        const savedParts = {
                          cash: Number(draftParts.cash) || 0,
                          upi: Number(draftParts.upi) || 0,
                          credit: Number(draftParts.credit) || 0,
                          pending: Number(draftParts.pending) || 0,
                        };
                        setParts(savedParts);
                        closeModal();
                        if (
                          (savedParts.credit > 0 || savedParts.pending > 0) &&
                          !hasCustomer
                        ) {
                          openCustModal(
                            "Customer details are required for Credit / Pending split."
                          );
                        }
                      }}
                    >
                      Save Split
                    </button>
                  </div>
                </>
              )}

              {/* UPGRADED CUSTOMER CONTACTS MODAL */}
              {modal === "cust" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Customer Contacts</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={closeModal}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    {custWarn && (
                      <div className="summary-box err">
                        <span>{custWarn}</span>
                      </div>
                    )}
                    <label className="field-label">
                      Mobile Number (10 digits) or Search Name
                    </label>
                    <input
                      ref={phoneInputRef}
                      className="text-input"
                      type="tel"
                      maxLength={10}
                      inputMode="numeric"
                      placeholder="Enter 10-digit mobile number..."
                      value={custQuery}
                      onChange={(e) => setCustQuery(e.target.value)}
                    />

                    {/* Dynamic Match / New Contact Card */}
                    {custDigits.length === 10 ? (
                      exactPhoneMatch ? (
                        <div className="cust-match-card">
                          <div className="cust-badge-ok">
                            ✓ Saved Customer Found
                          </div>
                          <div
                            className="cust-row"
                            style={{ borderColor: "#A9DBBC" }}
                          >
                            <div
                              className="cust-row-main"
                              onClick={() => handleSelectContact(exactPhoneMatch)}
                            >
                              <div className="cust-row-name">
                                {exactPhoneMatch.name}
                                <span className="cust-row-code">
                                  ({exactPhoneMatch.code})
                                </span>
                              </div>
                              <div className="cust-row-phone">
                                {exactPhoneMatch.phone}
                              </div>
                            </div>
                            <button
                              type="button"
                              className={`star-btn${exactPhoneMatch.isFav ? " fav" : ""}`}
                              onClick={() => handleToggleFav(exactPhoneMatch.id)}
                            >
                              {exactPhoneMatch.isFav ? "★" : "☆"}
                            </button>
                          </div>
                          <button
                            type="button"
                            className="btn-primary green"
                            onClick={() => handleSelectContact(exactPhoneMatch)}
                          >
                            OK • Select Customer
                          </button>
                        </div>
                      ) : (
                        <div className="cust-new-card">
                          <div className="cust-badge-new">
                            <span>New Contact</span>
                            <span className="cust-code-pill">
                              Code: {genCustomerCode()}
                            </span>
                          </div>
                          <input
                            className="text-input"
                            type="text"
                            placeholder="Enter customer name..."
                            value={custNewName}
                            onChange={(e) => setCustNewName(e.target.value)}
                          />
                          <label
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 7,
                              fontSize: 12.5,
                              fontWeight: 700,
                              cursor: "pointer",
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={custNewFav}
                              onChange={(e) => setCustNewFav(e.target.checked)}
                            />
                            Mark as Favourite (★)
                          </label>
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={handleSaveNewContact}
                          >
                            OK • Save &amp; Select
                          </button>
                        </div>
                      )
                    ) : partialMatches.length > 0 ? (
                      <div>
                        <div
                          style={{
                            fontSize: 10.5,
                            fontWeight: 800,
                            color: "#6B1D2A",
                            marginBottom: 4,
                          }}
                        >
                          Matching Saved Contacts ({partialMatches.length})
                        </div>
                        <div className="cust-list">
                          {partialMatches.map((c) => (
                            <div className="cust-row" key={c.id}>
                              <div
                                className="cust-row-main"
                                onClick={() => handleSelectContact(c)}
                              >
                                <div className="cust-row-name">
                                  {c.name}
                                  <span className="cust-row-code">
                                    ({c.code})
                                  </span>
                                </div>
                                <div className="cust-row-phone">{c.phone}</div>
                              </div>
                              <button
                                type="button"
                                className={`star-btn${c.isFav ? " fav" : ""}`}
                                onClick={() => handleToggleFav(c.id)}
                              >
                                {c.isFav ? "★" : "☆"}
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    <div className="tab-bar">
                      <button
                        type="button"
                        className={`tab-btn${custTab === "FAV" ? " active" : ""}`}
                        onClick={() => setCustTab("FAV")}
                      >
                        ★ Favourites
                      </button>
                      <button
                        type="button"
                        className={`tab-btn${custTab === "ALL" ? " active" : ""}`}
                        onClick={() => setCustTab("ALL")}
                      >
                        All Contacts ({totalContactsCount || contacts.length})
                      </button>
                    </div>

                    <div className="cust-list">
                      {contactsLoading && contacts.length === 0 ? (
                        <div className="empty-hint">Loading contacts...</div>
                      ) : directoryContacts.length === 0 ? (
                        <div className="empty-hint">No contacts here yet.</div>
                      ) : (
                        directoryContacts.map((c) => (
                          <div className="cust-row" key={c.id}>
                            <div
                              className="cust-row-main"
                              onClick={() => handleSelectContact(c)}
                            >
                              <div className="cust-row-name">
                                {c.name}
                                <span className="cust-row-code">({c.code})</span>
                              </div>
                              <div className="cust-row-phone">{c.phone}</div>
                            </div>
                            <button
                              type="button"
                              className={`star-btn${c.isFav ? " fav" : ""}`}
                              onClick={() => handleToggleFav(c.id)}
                              aria-label="Toggle favourite"
                            >
                              {c.isFav ? "★" : "☆"}
                            </button>
                          </div>
                        ))
                      )}
                    </div>

                    <div className="cust-util-row">
                      <button
                        type="button"
                        className="btn-util"
                        onClick={handlePickFromPhonebook}
                      >
                        📒 Add from Contact
                      </button>
                      <button
                        type="button"
                        className="btn-util"
                        onClick={handleOpenExport}
                      >
                        📤 Export All Contact
                      </button>
                    </div>
                  </div>
                  {hasCustomer && !isCustMandatory && (
                    <div className="modal-foot">
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          setCustomer({ name: "", phone: "" });
                          closeModal();
                        }}
                      >
                        Switch to Walk-in
                      </button>
                    </div>
                  )}
                </>
              )}

              {/* PHONEBOOK DEMO PREVIEW */}
              {modal === "phonebook" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Phone Book (Demo Preview)</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={() => openCustModal("")}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <div style={{ fontSize: 11.5, color: "#6E5F61" }}>
                      Direct phone book opens on supported mobile browsers. Pick
                      a sample contact below to import with auto-code{" "}
                      <strong>{genCustomerCode()}</strong>:
                    </div>
                    <div className="cust-list">
                      {DEMO_PHONEBOOK.map((d) => (
                        <div className="cust-row" key={d.phone}>
                          <div
                            className="cust-row-main"
                            onClick={() => handleImportDemoPhonebook(d)}
                          >
                            <div className="cust-row-name">{d.name}</div>
                            <div className="cust-row-phone">{d.phone}</div>
                          </div>
                          <button
                            type="button"
                            className="preset-chip"
                            onClick={() => handleImportDemoPhonebook(d)}
                          >
                            Import
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="modal-foot">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => openCustModal("")}
                    >
                      Back
                    </button>
                  </div>
                </>
              )}

              {/* EXPORT VCARD */}
              {modal === "export" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Export All Contacts (.vcf)</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={() => openCustModal("")}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <div className="summary-box ok">
                      <span>Total Saved Contacts</span>
                      <span>{contacts.length}</span>
                    </div>
                    <div className="vcard-pre">{lastVCard}</div>
                  </div>
                  <div className="modal-foot">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={handleCopyVCard}
                    >
                      Copy vCard
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => {
                        triggerDownloadVCard(lastVCard);
                        showToast("Downloading .vcf...");
                      }}
                    >
                      Download .vcf
                    </button>
                  </div>
                </>
              )}

              {/* ORDER HISTORY */}
              {modal === "history" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Order History</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={closeModal}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <input
                      className="text-input"
                      type="text"
                      placeholder="Search Token #, Name, or Phone..."
                      value={histQuery}
                      onChange={(e) => {
                        const val = e.target.value;
                        setHistQuery(val);
                        loadHistory(histTab, val);
                      }}
                    />
                    <div className="tab-bar">
                      <button
                        type="button"
                        className={`tab-btn${histTab === "COMPLETED" ? " active" : ""}`}
                        onClick={() => {
                          setHistTab("COMPLETED");
                          loadHistory("COMPLETED", histQuery);
                        }}
                      >
                        Completed
                      </button>
                      <button
                        type="button"
                        className={`tab-btn${histTab === "HELD" ? " active" : ""}`}
                        onClick={() => {
                          setHistTab("HELD");
                          loadHistory("HELD", histQuery);
                        }}
                      >
                        Held KOT
                      </button>
                    </div>
                    <div className="cust-list">
                      {historyLoading ? (
                        <div className="empty-hint">Loading orders...</div>
                      ) : historyOrders.length === 0 ? (
                        <div className="empty-hint">No orders found</div>
                      ) : (
                        historyOrders.map((o) => {
                          const sClass =
                            o.status === "COMPLETED"
                              ? "done"
                              : o.status === "HELD"
                              ? "held"
                              : "cancelled";
                          const sText =
                            o.status === "COMPLETED" ? o.payMode : o.status;
                          const custStr = o.customer?.name
                            ? `${o.customer.name} • ${o.customer.phone}`
                            : "Walk-in";
                          const itemsText = (o.items || [])
                            .map(
                              (it) =>
                                `${it.name}${it.variantLabel ? ` (${it.variantLabel})` : ""} ×${it.qty}`
                            )
                            .join(", ");
                          return (
                            <div
                              key={o.id}
                              className={`hist-card${o.status === "CANCELLED" ? " cancelled" : ""}`}
                            >
                              <div className="hist-top">
                                <span className="hist-token">
                                  Token #{o.token} • ₹{o.total}
                                </span>
                                <span className={`status-tag ${sClass}`}>
                                  {sText}
                                </span>
                              </div>
                              <div className="hist-meta">
                                {custStr} • {o.timeStr}
                                {o.prepTime ? ` • Prep ${o.prepTime}` : ""}
                              </div>
                              <div className="hist-items">{itemsText}</div>
                              {o.status === "COMPLETED" ? (
                                <div className="hist-actions">
                                  <button
                                    type="button"
                                    className="hist-btn edit"
                                    onClick={() => handleEditOrder(o)}
                                  >
                                    ✏️ Edit Order
                                  </button>
                                  <button
                                    type="button"
                                    className="hist-btn"
                                    onClick={() => {
                                      setReceiptOrder(o);
                                      setReceiptKind("BILL");
                                      setReceiptResetAfter(false);
                                      setModal("receipt");
                                    }}
                                  >
                                    Reprint
                                  </button>
                                  <button
                                    type="button"
                                    className="hist-btn cancel"
                                    onClick={() => {
                                      setCancelOrderId(o.id);
                                      setModal("cancel");
                                    }}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : o.status === "HELD" ? (
                                <div className="hist-actions">
                                  <button
                                    type="button"
                                    className="hist-btn edit"
                                    onClick={() => handleEditOrder(o)}
                                  >
                                    Resume / Bill
                                  </button>
                                  <button
                                    type="button"
                                    className="hist-btn cancel"
                                    onClick={() => {
                                      setCancelOrderId(o.id);
                                      setModal("cancel");
                                    }}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <div
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 700,
                                    color: "#D93025",
                                  }}
                                >
                                  Reason: {o.cancelReason || "Cancelled"}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </>
              )}

              {/* CANCEL REASON */}
              {modal === "cancel" && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">Select Cancel Reason</span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={() => openHistoryModal(histTab)}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <div className="cancel-list">
                      {CANCEL_REASONS.map((r) => (
                        <button
                          key={r}
                          type="button"
                          className="btn-secondary"
                          onClick={() => handleConfirmCancelOrder(r)}
                        >
                          {r}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* THERMAL RECEIPT / KOT */}
              {modal === "receipt" && receiptOrder && (
                <>
                  <div className="modal-head">
                    <span className="modal-title">
                      {receiptKind === "KOT"
                        ? "Kitchen Order Ticket (KOT)"
                        : "Thermal Bill Receipt"}
                    </span>
                    <button
                      type="button"
                      className="modal-close"
                      onClick={handleReceiptClose}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="modal-body">
                    <div className="receipt-box">
                      <div className="receipt-center">
                        <strong>PARCELS POINT</strong>
                        <br />
                        {shopMeta.name || "Roti Waale"} • Token #{receiptOrder.token}
                      </div>
                      <div className="receipt-hr" />
                      <div className="receipt-line">
                        <span>
                          {receiptOrder.orderType === "CALL" ? "CALL" : "WALK IN"} /{" "}
                          {receiptOrder.timing}
                        </span>
                        <span>{receiptOrder.prepTime || receiptOrder.timeStr}</span>
                      </div>
                      <div>
                        Customer:{" "}
                        {receiptOrder.customer?.name
                          ? `${receiptOrder.customer.name} • ${receiptOrder.customer.phone}`
                          : "Walk-in"}
                      </div>
                      <div className="receipt-hr" />
                      {(receiptOrder.items || []).map((it, idx) => {
                        const lbl = it.variantLabel
                          ? `${it.name} (${it.variantLabel})`
                          : it.name;
                        return (
                          <div key={idx}>
                            {receiptKind === "KOT" ? (
                              <div className="receipt-line">
                                <strong>
                                  {it.qty} x {lbl}
                                </strong>
                              </div>
                            ) : (
                              <div className="receipt-line">
                                <span>
                                  {it.qty}x {lbl}
                                </span>
                                <span>₹{cleanNum(it.price * it.qty)}</span>
                              </div>
                            )}
                            {it.note && (
                              <div className="receipt-note">* {it.note}</div>
                            )}
                          </div>
                        );
                      })}
                      {receiptOrder.commonNote && (
                        <>
                          <div className="receipt-hr" />
                          <div>
                            <strong>COMMON NOTE:</strong> {receiptOrder.commonNote}
                          </div>
                        </>
                      )}
                      {receiptKind === "BILL" && (
                        <>
                          <div className="receipt-hr" />
                          <div className="receipt-line">
                            <span>Subtotal</span>
                            <span>₹{receiptOrder.subtotal}</span>
                          </div>
                          {receiptOrder.discountAmt > 0 && (
                            <div className="receipt-line">
                              <span>Discount</span>
                              <span>−₹{receiptOrder.discountAmt}</span>
                            </div>
                          )}
                          <div
                            className="receipt-line"
                            style={{ fontSize: 14, fontWeight: 900 }}
                          >
                            <span>TOTAL</span>
                            <span>₹{receiptOrder.total}</span>
                          </div>
                          <div className="receipt-line" style={{ fontSize: 11 }}>
                            <span>Payment</span>
                            <span>
                              {receiptOrder.payMode === "PARTS"
                                ? `Cash ₹${receiptOrder.parts?.cash || 0}, UPI ₹${receiptOrder.parts?.upi || 0}${receiptOrder.parts?.credit ? `, Credit ₹${receiptOrder.parts.credit}` : ""}${receiptOrder.parts?.pending ? `, Pending ₹${receiptOrder.parts.pending}` : ""}`
                                : receiptOrder.payMode}
                            </span>
                          </div>
                          {(receiptOrder.payMode === "UPI" ||
                            (receiptOrder.payMode === "PARTS" &&
                              Number(receiptOrder.parts?.upi) > 0)) && (
                            <>
                              <div className="qr-wrap">
                                {shopMeta.upi_qr_url ? (
                                  <img
                                    src={shopMeta.upi_qr_url}
                                    alt="UPI QR"
                                  />
                                ) : (
                                  <svg width="88" height="88" viewBox="0 0 88 88">
                                    <rect
                                      width="88"
                                      height="88"
                                      fill="#fff"
                                      stroke="#222"
                                      strokeWidth="2"
                                    />
                                    <rect x="8" y="8" width="22" height="22" fill="#222" />
                                    <rect x="12" y="12" width="14" height="14" fill="#fff" />
                                    <rect x="15" y="15" width="8" height="8" fill="#222" />
                                    <rect x="58" y="8" width="22" height="22" fill="#222" />
                                    <rect x="62" y="12" width="14" height="14" fill="#fff" />
                                    <rect x="65" y="15" width="8" height="8" fill="#222" />
                                    <rect x="8" y="58" width="22" height="22" fill="#222" />
                                    <rect x="12" y="62" width="14" height="14" fill="#fff" />
                                    <rect x="15" y="65" width="8" height="8" fill="#222" />
                                    <rect x="38" y="10" width="8" height="8" fill="#222" />
                                    <rect x="38" y="38" width="12" height="12" fill="#222" />
                                    <rect x="58" y="42" width="8" height="8" fill="#222" />
                                    <rect x="42" y="62" width="14" height="8" fill="#222" />
                                    <rect x="64" y="64" width="12" height="12" fill="#222" />
                                  </svg>
                                )}
                              </div>
                              <div
                                className="receipt-center"
                                style={{ fontSize: 10 }}
                              >
                                Scan UPI QR to Pay
                                {shopMeta.upi_id ? ` • ${shopMeta.upi_id}` : ""}
                              </div>
                            </>
                          )}
                        </>
                      )}
                      <div className="receipt-hr" />
                      <div className="receipt-center" style={{ fontSize: 10 }}>
                        Thank You! Visit Again
                      </div>
                    </div>
                  </div>
                  <div className="modal-foot">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={handlePrintThermal}
                    >
                      🖨️ Print
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={handleReceiptClose}
                    >
                      {receiptResetAfter ? "Done & New Bill" : "Close"}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* TOAST */}
        {toast && (
          <div className="toast-wrap">
            <div className="toast">
              <span>{toast.msg}</span>
              {toast.withUndo && (
                <button
                  type="button"
                  className="toast-undo"
                  onClick={handleUndoDelete}
                >
                  UNDO
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
